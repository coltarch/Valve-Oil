"""An update takes a release from a paired printer that has it, through vo-peers, and otherwise from GitHub in the same
run (openspec/changes/pair-printers, install-and-update and "A release is downloaded once"). What a paired printer sends
is installed only with the checksum GitHub gave, so it can cost an update time but never its outcome.

vo-peers and GitHub are servers on the loopback, and the updater's clock is a fake one."""
from __future__ import annotations

import contextlib
import hashlib
import io
import os
import subprocess
import tarfile
import threading
import types
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

from installer.runtime import auto_update, peers_service
from installer.runtime.cli import resolve_runtime_paths
from installer.tests.helpers import temp_path

DAY = 24 * 3600


def archive() -> bytes:
    """A release large enough to notice how fast it arrives."""
    written = io.BytesIO()
    with tarfile.open(fileobj=written, mode="w:gz") as tar:
        for name, data in (("install.sh", b"#!/bin/sh\n"), ("release", b"new"), ("filler", os.urandom(2 << 20))):
            member = tarfile.TarInfo(f"valve-oil/{name}")
            member.size = len(data)
            tar.addfile(member, io.BytesIO(data))
    return written.getvalue()


ARCHIVE = archive()
CHECKSUM = hashlib.sha256(ARCHIVE).hexdigest()


class Clock:
    """time, as the updater uses it: every look at the monotonic clock takes `step` seconds."""

    def __init__(self, step: float = 0.0) -> None:
        self.now, self.step, self.slept = 1000.0, step, []

    def monotonic(self) -> float:
        self.now += self.step
        return self.now

    def sleep(self, seconds: float) -> None:
        self.slept.append(seconds)
        self.now += seconds


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args) -> None:
        pass

    def do_GET(self) -> None:
        self.server.asked.append(self.path)
        if self.path == "/github.tar.gz":
            self.send(200, self.server.github)
        elif self.path == f"/release/{CHECKSUM}":
            answers = self.server.answers
            self.send(*(answers.pop(0) if len(answers) > 1 else answers[0]))
        else:
            self.send(404)

    def send(self, status: int, body: bytes = b"", length: int | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Length", str(len(body) if length is None else length))
        if self.server.keep:
            self.send_header("X-VO-Keep", "1")
        self.end_headers()
        with contextlib.suppress(ConnectionError):
            self.wfile.write(body)


class ReleaseCopyTests(unittest.TestCase):
    def setUp(self) -> None:
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.server.asked, self.server.answers, self.server.keep, self.server.github = [], [(404,)], True, ARCHIVE
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.address = f"http://127.0.0.1:{self.server.server_port}"
        self.home = temp_path("vo-release-copies-")
        self.paths = resolve_runtime_paths(bundle_root=self.home / "valve-oil",
                                           environ={"VO_PRINTER_DATA_ROOT": str(self.home / "printer_data")})
        self.group = self.paths.printer_data_root / peers_service.GROUP_FILE
        self.group.parent.mkdir(parents=True)
        self.group.write_text("{}", encoding="utf-8")
        self.kept = self.home / auto_update.RELEASE_DIRECTORY
        self.free = 5 * 10**9
        self.old_bundle()

    def old_bundle(self) -> None:
        self.paths.bundle_root.mkdir(exist_ok=True)
        (self.paths.bundle_root / "release").write_text("old", encoding="utf-8")

    def update(self, *, clock: Clock | None = None, peers: str | None = None, installer_exit: int = 0) -> Clock:
        clock = clock or Clock()
        fake_time = types.SimpleNamespace(monotonic=clock.monotonic, sleep=clock.sleep, time=auto_update.time.time)
        with mock.patch.object(auto_update, "PEER_RELEASE_URL", (peers or self.address) + "/release/"), \
                mock.patch.object(auto_update, "time", fake_time), self.disk():
            auto_update.run_latest_installer(
                paths=self.paths, archive_url=self.address + "/github.tar.gz", expected_checksum=CHECKSUM,
                urlopen=auto_update.urllib.request.urlopen, environ={},
                run=lambda *_args, **_kwargs: subprocess.CompletedProcess([], installer_exit))
        return clock

    def disk(self):
        return mock.patch.object(auto_update.shutil, "disk_usage", lambda _path: types.SimpleNamespace(free=self.free))

    def assert_installed(self) -> None:
        self.assertEqual((self.paths.bundle_root / "release").read_text(encoding="utf-8"), "new")
        self.assertEqual(list(auto_update.staging_root(self.paths).iterdir()), [])

    def kept_files(self) -> list[str]:
        return sorted(path.name for path in self.kept.iterdir()) if self.kept.is_dir() else []

    def test_a_paired_printers_copy_is_installed_and_kept_for_the_others(self):
        self.server.answers = [(200, ARCHIVE)]
        self.update()
        self.assert_installed()
        self.assertEqual(self.server.asked, [f"/release/{CHECKSUM}"])
        self.assertEqual(self.kept_files(), [f"{CHECKSUM}.tar.gz"])
        self.assertEqual((self.kept / f"{CHECKSUM}.tar.gz").read_bytes(), ARCHIVE)

    def test_a_copy_that_cant_be_had_ends_with_githubs_in_the_same_run(self):
        other = ARCHIVE[:-1] + bytes([ARCHIVE[-1] ^ 1])
        # vo-peers also answers 404 while the printer that has it prints.
        for name, answer, step in (("none has it", (404,), 0), ("another checksum", (200, other), 0),
                                   ("cut off", (200, ARCHIVE[: 1 << 20], len(ARCHIVE)), 0),
                                   ("too slow", (200, ARCHIVE), 5), ("vo-peers fails", (500, b"{}"), 0)):
            with self.subTest(name):
                self.old_bundle()
                self.server.asked.clear()
                self.server.answers = [answer]
                self.update(clock=Clock(step))
                self.assert_installed()
                self.assertEqual(self.server.asked, [f"/release/{CHECKSUM}", "/github.tar.gz"])
                self.assertEqual((self.kept / f"{CHECKSUM}.tar.gz").read_bytes(), ARCHIVE)

    def test_a_copy_larger_than_any_release_is_given_up(self):
        self.server.answers = [(200, ARCHIVE)]
        with mock.patch.object(auto_update, "PEER_LARGEST_BYTES", 1 << 20):
            self.update()
        self.assert_installed()
        self.assertIn("/github.tar.gz", self.server.asked)

    def test_a_stopped_vo_peers_costs_nothing(self):
        self.update(peers="http://127.0.0.1:1")
        self.assert_installed()
        self.assertEqual((self.server.asked, self.kept_files()), (["/github.tar.gz"], []))

    def test_a_printer_that_was_never_paired_asks_nobody_and_keeps_nothing(self):
        self.group.unlink()
        self.update()
        self.assert_installed()
        self.assertEqual((self.server.asked, self.kept_files()), (["/github.tar.gz"], []))

    def test_an_update_waits_for_a_download_under_way_but_not_past_ten_minutes(self):
        self.server.answers = [(202,), (202,), (202,), (200, ARCHIVE)]
        clock = self.update()
        self.assert_installed()
        self.assertEqual((clock.slept, "/github.tar.gz" in self.server.asked), ([10, 10, 10], False))
        self.old_bundle()
        self.server.answers = [(202,)]
        clock = self.update()
        self.assert_installed()
        self.assertEqual((sum(clock.slept), self.server.asked[-1]), (600, "/github.tar.gz"))

    def test_nothing_unverified_is_installed_or_kept(self):
        bad = ARCHIVE + b"x"
        self.server.answers, self.server.github = [(200, bad)], bad
        with self.assertRaises(auto_update.AutoUpdateError):
            self.update()
        self.assertEqual((self.paths.bundle_root / "release").read_text(encoding="utf-8"), "old")
        self.assertEqual(self.kept_files(), [])
        self.assertEqual(list(auto_update.staging_root(self.paths).iterdir()), [])

    def test_the_archive_is_kept_only_for_paired_printers_and_with_room_for_it(self):
        self.server.keep = False
        self.update()
        self.assertEqual(self.kept_files(), [])
        self.server.keep, self.free = True, 10**9 - 1
        self.old_bundle()
        self.update()
        self.assert_installed()
        self.assertEqual(self.kept_files(), [])

    def test_a_failed_installer_puts_the_bundle_back_and_the_others_still_get_the_release(self):
        with self.assertRaises(auto_update.AutoUpdateError):
            self.update(installer_exit=1)
        self.assertEqual((self.paths.bundle_root / "release").read_text(encoding="utf-8"), "old")
        self.assertEqual(self.kept_files(), [f"{CHECKSUM}.tar.gz"])

    def test_only_the_newest_is_kept_and_none_past_7_days_or_without_room(self):
        def keep(ages: dict[str, float]) -> None:
            self.kept.mkdir(parents=True, exist_ok=True)
            for name, days in ages.items():
                (self.kept / name).write_bytes(b"archive")
                at = auto_update.time.time() - days * DAY
                os.utime(self.kept / name, (at, at))
            with self.disk():
                auto_update.prune_kept_releases(self.paths)

        keep({"a.tar.gz": 2, "b.tar.gz": 1, "c.tar.gz": 3})
        self.assertEqual(self.kept_files(), ["b.tar.gz"])
        keep({"b.tar.gz": 6.9})
        self.assertEqual(self.kept_files(), ["b.tar.gz"])
        for days in (7.1, -30):  # and one from before the clock was set back
            keep({"b.tar.gz": days})
            self.assertEqual(self.kept_files(), [])
        self.free = 10**9 - 1
        keep({"b.tar.gz": 1})
        self.assertEqual(self.kept_files(), [])
        # A link in its place is left alone, and so is what it leads to.
        outside = self.home / "elsewhere"
        outside.mkdir()
        (outside / "mine").write_text("mine", encoding="utf-8")
        self.kept.rmdir()
        self.kept.symlink_to(outside)
        keep({})
        self.assertTrue((outside / "mine").exists())


if __name__ == "__main__":
    unittest.main()
