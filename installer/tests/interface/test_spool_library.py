"""Moonraker's spool library component against the filament service that keeps the spools (openspec/changes/add-spool-library,
qidi-box-heat-and-spools), with a stand-in for what Klipper does with the answers. What each side does alone is in
installer/tests/host/test_spool_library.py and rust/vo-services/src/filaments/spools/."""
from __future__ import annotations

import asyncio
import contextlib
import http.client
import importlib
import io
import json
import logging
import re
import shutil
import socket
import sys
import time
import types
import unittest
import zipfile
from dataclasses import replace

from installer.runtime import moonraker_fixes, moonraker_spoolman
from installer.tests.helpers import FIXTURES_ROOT, temp_path
from installer.tests.interface.harness import Printer, Service, WebSocketClient, for_each_implementation, port
from installer.tests.interface.status_printer import LOGS, PRINTER_DATA, StatusCase
from installer.tests.moonraker_fakes import Response, Server, moonraker_modules

PORT = port(7135)
SPOOLS = f"{PRINTER_DATA}/valve_oil/spools.db"
UID = "04A1B2C3D4E5F6"
PLA = {"library": None, "vendor": "Tuba", "name": "Tuba PLA", "material": "PLA", "colors": ["FF0000"]}
PETG = {"library": None, "vendor": "Tuba", "name": "Tuba PETG", "material": "PETG", "colors": ["00FF00", "0000FF"]}
# A metre of 1.75 mm filament, in grams, by its density.
METRE = {"PLA": 2.98, "PETG": 3.05}


class LibrarySocket(WebSocketClient):
    port = PORT


class Connection:
    """Tornado's WebSocket connection, on the harness's client."""

    close_code = close_reason = None

    def __init__(self, url):
        address, path = re.fullmatch(r"ws://([^/]+)(/.*)", url).groups()
        self.client = LibrarySocket.connect(path=path, host=address, origin=None)
        if " 101 " not in self.client.head:
            raise OSError(self.client.head)

    async def read_message(self):
        try:
            opcode, payload = await asyncio.to_thread(self.client.message, 60)
            if opcode == 1:
                return payload.decode()
        except (OSError, EOFError):
            pass
        self.client.close()
        return None

    def close(self, code=None, reason=None):
        with contextlib.suppress(OSError):
            self.client.socket.shutdown(socket.SHUT_RDWR)


class Http:
    """Moonraker's HTTP client."""

    async def request(self, method, url, body=None, **options):
        return await asyncio.to_thread(self._request, method, url, body)

    async def get(self, url, **options):
        return await self.request("GET", url)

    @staticmethod
    def _request(method, url, body):
        address, path = re.fullmatch(r"http://([^/]+)(/.*)", url).groups()
        connection = http.client.HTTPConnection(address, timeout=3)
        try:
            connection.request(method, path, None if body is None else json.dumps(body),
                               {"Content-Type": "application/json"})
            answer = connection.getresponse()
            response = Response(answer.status, json.loads(answer.read()))
            response.headers = dict(answer.headers)
            return response
        except OSError as error:
            failed = Response(503)
            failed.error = str(error)
            return failed
        finally:
            connection.close()


class Klipper:
    """What Klipper's [vo_spool_library] keeps of the answers: each slot's spool, and the loaded slot's active."""

    def __init__(self, methods):
        self.methods, self.spools, self.loaded, self.requests, self.asked = methods, {}, None, 0, {}

    def ask(self, slot, action, *, spool=None, tag=None, filament=PLA):
        self.requests += 1
        self.asked[slot] = f"{self.requests:016x}"
        self.methods["vo_spool_library_slot"](slot=slot, read=self.asked[slot], action=action, spool=spool, tag=tag,
                                              filament=filament)

    def load(self, slot):
        self.loaded = slot
        self.methods["vo_spool_library_set_active"](spool_id=self.spools.get(slot) or None)

    async def run_gcode(self, script, default=None):
        answer = re.fullmatch(r"_VO_SPOOL_LIBRARY_TAG SLOT=(\d+) READ=([0-9a-f]{16}) SPOOL=(\d+)( CHECK=1)?", script)
        if answer is None:
            forgotten = int(re.fullmatch(r"VO_SPOOL_LIBRARY FORGET=(\d+)", script).group(1))
            self.spools = {slot: spool for slot, spool in self.spools.items() if spool != forgotten}
            return
        slot, read = int(answer.group(1)), answer.group(2)
        if self.asked.get(slot) == read and not answer.group(4):
            del self.asked[slot]
            self.spools[slot] = int(answer.group(3))
            if self.loaded == slot:
                self.load(slot)


class MoonrakerServer(Server):
    """Moonraker's server for the component, its requests and WebSocket going to the service."""

    def __init__(self, loop):
        super().__init__(loop, None)
        self.http_client, self.items = Http(), {}
        self.klippy_apis = Klipper(self.remote_methods)

    def get_event_loop(self):
        return types.SimpleNamespace(
            create_task=self.loop.create_task, get_loop_time=self.loop.time,
            register_timer=lambda callback: types.SimpleNamespace(start=lambda: None, stop=lambda: None))

    def lookup_component(self, name):
        return self if name == "database" else super().lookup_component(name)

    async def get_item(self, namespace, key, default):
        return self.items.get(key, default)

    def insert_item(self, namespace, key, value):
        self.items[key] = value

    def is_verbose_enabled(self):
        return True

    def add_log_rollover_item(self, name, text, log=True):
        logging.info(text)


class Moonraker:
    """The installed component in Moonraker, printing on Klipper's extruder."""

    async def start(self):
        folder = temp_path("vo-spool-library-")
        (folder / "components").mkdir()
        stock = (FIXTURES_ROOT / "moonraker_spoolman.py").read_text()
        (folder / "components/spoolman.py").write_text(moonraker_spoolman.patch_spoolman(stock))
        shutil.copy(moonraker_fixes.SPOOL_LIBRARY_PAYLOAD, folder / "vo_spool_library.py")
        self.log = io.StringIO()
        self.handler = logging.StreamHandler(self.log)
        root = logging.getLogger()
        self.level = root.level
        root.addHandler(self.handler)
        root.setLevel(logging.DEBUG)
        self.server = MoonrakerServer(asyncio.get_running_loop())
        self.klipper, self.epos = self.server.klippy_apis, 0.0
        sys.path.insert(0, str(folder))
        try:
            with moonraker_modules(folder / "components") as tornado:
                async def connect(url, **options):
                    return await asyncio.to_thread(Connection, url)

                tornado.websocket.websocket_connect = connect
                module = importlib.import_module("vo_spool_library")
                module.ADDRESS = f"http://127.0.0.1:{PORT}/spools"
                config = types.SimpleNamespace(get_server=lambda: self.server)
                self.library = module.load_component(config)
        finally:
            sys.path.remove(str(folder))
            sys.modules.pop("vo_spool_library", None)
        self.library.reconnect_delay = 0.05
        await self.library.component_init()
        await self.until(self.library.connected, "the service answered Moonraker")
        return self

    async def close(self):
        await self.library.close()
        logging.getLogger().removeHandler(self.handler)
        logging.getLogger().setLevel(self.level)

    async def until(self, condition, what):
        deadline = time.monotonic() + 10
        while not condition():
            if time.monotonic() > deadline:
                raise AssertionError(f"not within 10 s: {what}\n{self.log.getvalue()}")
            await asyncio.sleep(0.01)

    async def answered(self):
        await self.until(lambda: not self.klipper.asked, "Klipper has each slot's answer")

    async def ask(self, slot, action, **request):
        """The spool a slot has once its request is answered."""
        self.klipper.ask(slot, action, **request)
        await self.answered()
        return self.klipper.spools[slot]

    def extrude(self, metres):
        self.epos += metres * 1000
        self.library._handle_status_update({"toolhead": {"position": [0, 0, 0, self.epos]}}, 0.)

    async def sync(self):
        """What Moonraker's timer does each minute."""
        await self.library.report_extrusion(0.)

    async def call(self, method, path, body=None):
        """server.spoolman.proxy, as the UIs use it."""
        given = {"request_method": method, "path": f"/v1/{path}", "body": body, "use_v2_response": True}
        answer = await self.library._proxy_spoolman_request(types.SimpleNamespace(
            get_str=lambda name, default=None: given.get(name, default), get=given.get,
            get_boolean=lambda name, default=None: given.get(name, default)))
        return answer["response"], answer["error"]

    async def used(self, spool):
        found, error = await self.call("GET", f"spool/{spool}")
        assert error is None, error
        return found["used_weight"]


class LibraryCase:
    """A test mixin: the service on a temporary printer."""

    implementation = None

    def start_library(self, printer):
        service = Service(replace(self.implementation, service="filaments"), printer).start()
        self.addCleanup(lambda: service.process.poll() is None and service.stop())
        deadline = time.monotonic() + 10
        while True:
            with contextlib.suppress(OSError):
                socket.create_connection(("127.0.0.1", PORT), timeout=0.2).close()
                return service
            if service.process.poll() is not None or time.monotonic() > deadline:
                self.fail("the filament service didn't start")
            time.sleep(0.02)


class Spools(LibraryCase, unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.printer = Printer()
        self.addCleanup(self.printer.remove)
        self.printer.path(SPOOLS).parent.mkdir(parents=True)
        self.service = self.start_library(self.printer)
        self.moonraker = await Moonraker().start()
        self.klipper = self.moonraker.klipper
        self.addAsyncCleanup(self.moonraker.close)

    async def assertUsed(self, spool, metres, material="PLA"):
        self.assertAlmostEqual(await self.moonraker.used(spool), metres * METRE[material], delta=0.02 * metres)

    async def test_each_spool_is_charged_for_what_was_printed_from_it(self):
        moonraker, klipper = self.moonraker, self.klipper
        first = await moonraker.ask(0, "start")
        second = await moonraker.ask(5, "start", filament=PETG)
        self.assertNotEqual(first, second)
        klipper.load(0)
        moonraker.extrude(3)
        klipper.load(5)
        moonraker.extrude(1)
        klipper.load(0)
        moonraker.extrude(2)
        klipper.load(16)  # a slot with no spool
        moonraker.extrude(4)
        await moonraker.sync()
        await self.assertUsed(first, 5)
        await self.assertUsed(second, 1, "PETG")
        self.assertEqual(moonraker.library.pending_reports, {})

    async def test_what_prints_while_the_service_restarts_is_counted(self):
        moonraker, klipper = self.moonraker, self.klipper
        spool = await moonraker.ask(0, "start")
        klipper.load(0)
        moonraker.extrude(1)
        await moonraker.sync()
        self.service.stop()
        await moonraker.until(lambda: not moonraker.library.connected(), "Moonraker saw the service stop")
        moonraker.extrude(2)
        await moonraker.sync()
        # Klipper hears that nobody answered, and asks again later.
        klipper.ask(1, "find", tag=UID)
        await asyncio.gather(*moonraker.library._vo_slot_tasks)
        self.assertNotIn(1, klipper.spools)
        self.service = self.start_library(self.printer)
        await moonraker.until(moonraker.library.connected, "Moonraker connected again")
        moonraker.extrude(1)
        await moonraker.sync()
        await self.assertUsed(spool, 4)
        self.assertEqual(moonraker.library.spool_id, spool)
        self.assertEqual(await moonraker.ask(1, "find", tag=UID), 0)

    async def test_a_tagged_spool_keeps_its_count_in_another_slot(self):
        moonraker, klipper = self.moonraker, self.klipper
        self.assertEqual(await moonraker.ask(2, "find", tag=UID), 0)
        spool = await moonraker.ask(2, "start", tag=UID)
        klipper.load(2)
        moonraker.extrude(2)
        # Out of slot 2, whose next spool has no tag, and into slot 7.
        klipper.load(None)
        other = await moonraker.ask(2, "start", filament=PETG)
        self.assertNotEqual(other, spool)
        self.assertEqual(await moonraker.ask(7, "find", tag=UID), spool)
        klipper.load(7)
        moonraker.extrude(1)
        await moonraker.sync()
        await self.assertUsed(spool, 3)
        await self.assertUsed(other, 0)

    async def test_an_untagged_spool_taken_out_stays_only_with_a_weight(self):
        moonraker, klipper = self.moonraker, self.klipper
        dropped = await moonraker.ask(3, "start")
        klipper.load(3)
        moonraker.extrude(1)
        await moonraker.sync()
        klipper.load(None)
        weighed = await moonraker.ask(3, "start")
        # Nothing says which spool it was, so its count goes with it.
        self.assertEqual((await moonraker.call("GET", f"spool/{dropped}"))[1]["status_code"], 404)
        found, error = await moonraker.call("PATCH", f"spool/{weighed}", {"initial_weight": 1000})
        self.assertIsNone(error)
        self.assertEqual(found["remaining_weight"], 1000)
        klipper.load(3)
        moonraker.extrude(1)
        await moonraker.sync()
        klipper.load(None)
        latest = await moonraker.ask(3, "start")
        page, _ = await moonraker.call("GET", "spool")
        self.assertEqual([spool["id"] for spool in page["spools"]], [weighed])
        await self.assertUsed(weighed, 1)
        # Given back to a slot, it counts on.
        self.assertEqual(await moonraker.ask(3, "give", spool=weighed), weighed)
        klipper.load(3)
        moonraker.extrude(1)
        await moonraker.sync()
        await self.assertUsed(weighed, 2)
        self.assertNotEqual(latest, weighed)

    async def test_a_deleted_spool_leaves_its_slot_and_counts_nothing_more(self):
        moonraker, klipper = self.moonraker, self.klipper
        spool = await moonraker.ask(4, "start", tag=UID)
        klipper.load(4)
        moonraker.extrude(1)
        self.assertIsNone((await moonraker.call("DELETE", f"spool/{spool}"))[1])
        await moonraker.until(lambda: 4 not in klipper.spools, "the spool left its slot")
        self.assertIsNone(moonraker.library.spool_id)
        moonraker.extrude(1)
        await moonraker.sync()
        self.assertEqual(moonraker.library.pending_reports, {})
        # Its tag starts another spool, from nothing, and its number isn't given out again.
        self.assertEqual(await moonraker.ask(4, "find", tag=UID), 0)
        again = await moonraker.ask(4, "start", tag=UID)
        self.assertGreater(again, spool)
        await self.assertUsed(again, 0)


class SupportBundle(LibraryCase, StatusCase):
    def test_a_support_bundle_has_neither_the_spools_nor_a_tags_uid(self):
        library = self.start_library(self.printer)

        async def read_a_tag():
            moonraker = await Moonraker().start()
            await moonraker.ask(2, "find", tag=UID)
            spool = await moonraker.ask(2, "start", tag=UID)
            library.stop()
            await moonraker.until(lambda: not moonraker.library.connected(), "Moonraker saw the service stop")
            moonraker.klipper.ask(2, "find", tag=UID)
            await asyncio.gather(*moonraker.library._vo_slot_tasks)
            await moonraker.close()
            return moonraker, spool

        self.printer.path(SPOOLS).parent.mkdir(parents=True, exist_ok=True)
        moonraker, spool = asyncio.run(read_a_tag())
        self.assertGreater(spool, 0)
        self.assertIn(bytes.fromhex(UID), b"".join(path.read_bytes() for path in
                                                   self.printer.path(SPOOLS).parent.glob("spools.db*")))
        # What each side logged of it is in the bundle.
        self.printer.write(f"{LOGS}/moonraker.log", moonraker.log.getvalue())
        self.printer.write(f"{LOGS}/klippy.log", library.output)
        self.start()
        status, _, data = self.call("GET", "/api/support-bundle")
        self.assertEqual(status, 200)
        with zipfile.ZipFile(io.BytesIO(data)) as bundle:
            files = {name: bundle.read(name) for name in bundle.namelist()}
        self.assertIn(b"Connecting To Spoolman", files["logs/moonraker.log"])
        self.assertFalse([name for name in files if "spools" in name])
        for name, held in files.items():
            with self.subTest(file=name):
                self.assertNotIn(UID.encode(), held.upper())
                self.assertNotIn(bytes.fromhex(UID), held)


for_each_implementation("filaments", globals(), Spools)
for_each_implementation("status", globals(), SupportBundle)
del Spools
