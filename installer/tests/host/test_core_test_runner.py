"""scripts/run_installer_core_tests.py: which tests run where, and that each Klipper module that sends G-code needs a
flow test that has it send some."""
from __future__ import annotations

import contextlib
import io
import json
import operator
import os
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

from installer.tests.gcode_flow import gcode_senders
from scripts import run_installer_core_tests as runner


class PartsTests(unittest.TestCase):
    def test_a_test_that_builds_the_fake_printer_runs_under_the_printers_python(self):
        """QIDI's modules load nowhere else. The crash check builds one inside a function of a helper."""
        printer = runner.printer_modules()
        for name in ("gcode_flow.test_box_load", "klipper.test_user_macros", "safety.test_crash", "safety.test_ordering"):
            self.assertIn("installer.tests." + name, printer)
        for name in ("gcode_flow.test_reactor", "host.test_core_test_runner", "lifecycle.test_installer_compatibility"):
            self.assertNotIn("installer.tests." + name, printer)
            self.assertIn("installer.tests." + name, runner.test_modules())

    def test_named_tests_run_in_their_own_part(self):
        self.assertEqual(
            runner._named(["installer/tests/gcode_flow/test_lights.py", "installer.tests.host.test_camera.Some.test"]),
            {"native": ["installer.tests.host.test_camera.Some.test"],
             "printer": ["installer.tests.gcode_flow.test_lights"]})
        with self.assertRaisesRegex(SystemExit, "test_no_such_module"):
            runner._named(["installer.tests.host.test_no_such_module"])


    def test_running_a_named_test_leaves_the_saved_times(self):
        """The next full run plans its order and its shards from them."""
        with tempfile.TemporaryDirectory() as folder:
            durations = Path(folder) / "times.json"
            durations.write_text('{"installer.tests.host.test_camera": 5}', encoding="utf-8")
            with contextlib.redirect_stdout(io.StringIO()):
                runner.run_modules(["installer.tests.interface"], 1, durations, keep_times=False)
            self.assertEqual(json.loads(durations.read_text(encoding="utf-8")), {"installer.tests.host.test_camera": 5})


class SendersTests(unittest.TestCase):
    """A scheduled print passed its module's own tests and failed on the printer, as nothing had run what it sends
    (issue #977)."""

    def test_a_module_no_flow_test_has_send_g_code_fails_the_run(self):
        check = gcode_senders.problems
        self.assertEqual(check({"covered"}, {"covered", "listed"}, {"listed"}), [])
        self.assertRegex("".join(check({"covered"}, {"covered", "new"}, set())), r"new\.py .*Add one")
        self.assertRegex("".join(check({"covered"}, {"covered"}, {"covered"})), r"covered .*Take it out")
        self.assertRegex("".join(check({"covered"}, {"covered"}, {"removed"})), r"removed .*Take it out")

    def test_every_listed_module_sends_g_code(self):
        self.assertEqual(gcode_senders.NOT_RUN - gcode_senders.sending_modules(), set())

    def test_the_safety_checks_command_sweep_doesnt_count(self):
        """It ran CLEAR_NOZZLE only where its cache was gone, so the check passed on one machine and failed in CI."""
        noted = {}

        def ran(module):
            noted[module] = os.environ.get(gcode_senders.SEEN_ENV)
            return module, 1, True, ""
        with mock.patch.object(runner, "_run_module", ran), mock.patch.dict("os.environ", {gcode_senders.SEEN_ENV: "x"}):
            for module in ("installer.tests.safety.test_ordering", "installer.tests.gcode_flow.test_lights"):
                runner.run_module(module)
        self.assertEqual(list(noted.values()), [None, "x"])

    def test_the_module_that_asked_is_noted_once_it_sends(self):
        class Dispatch:
            def __init__(self):
                self.ran = []

            def run_script(self, script):
                self.ran.append(script)

            def run_script_from_command(self, script):
                self.ran.append(script)

        def module(name, code):
            made = types.ModuleType(name)
            exec(code, made.__dict__)
            return made

        with tempfile.TemporaryDirectory() as folder, mock.patch.object(gcode_senders, "_seen", set()), \
                mock.patch.dict("os.environ", {gcode_senders.SEEN_ENV: folder}):
            gcode = gcode_senders.watched(Dispatch)()
            send = "def send(gcode):\n    gcode.run_script('A')\n"
            module("extras.vo_direct", send).send(gcode)
            # Handed to another module, as vo_bed_dry does.
            handed = module("extras.vo_handed", "def sender(gcode):\n    return gcode.run_script_from_command\n").sender(gcode)
            self.assertEqual({path.name for path in Path(folder).iterdir()}, {"direct"})
            handed("B")
            module("extras.gcode_macro", send).send(gcode)
            # QIDI's compiled code has no frame, so what it sends shows the caller, which names no sender.
            module("extras.vo_caller", "def call(qidi, gcode):\n    qidi(gcode)\n").call(
                operator.methodcaller("run_script", "C"), gcode)
            self.assertEqual({path.name for path in Path(folder).iterdir()}, {"direct", "handed"})
            self.assertEqual(gcode.ran, ["A", "B", "A", "C"])


if __name__ == "__main__":
    unittest.main()
