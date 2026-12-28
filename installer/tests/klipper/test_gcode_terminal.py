"""Klipper's G-code terminal (klippy.serial), which nothing on the printer reads."""
from __future__ import annotations

import contextlib
import fcntl
import logging
import os
import pty
import termios
import tty
import types
import unittest

from installer.tests.helpers import REPO_ROOT, load_source

GCODE = load_source("terminal_valve_oil_gcode", REPO_ROOT / "klipper/klippy/gcode.py")


class GCodeTerminalTests(unittest.TestCase):
    def setUp(self):
        # As klippy's util.create_pty opens it.
        self.host, self.terminal = pty.openpty()
        self.addCleanup(os.close, self.host)
        self.addCleanup(os.close, self.terminal)
        fcntl.fcntl(self.host, fcntl.F_SETFL, fcntl.fcntl(self.host, fcntl.F_GETFL) | os.O_NONBLOCK)
        tty.setraw(self.terminal)
        self.commands = []
        dispatch = types.SimpleNamespace(
            get_mutex=contextlib.nullcontext, register_output_handler=lambda handler: None,
            _process_commands=self.commands.extend)
        reactor = types.SimpleNamespace(register_fd=lambda fd, callback: object())
        printer = types.SimpleNamespace(
            lookup_object=lambda name: dispatch, get_start_args=lambda: {"gcode_fd": self.host},
            get_reactor=lambda: reactor, register_event_handler=lambda event, callback: None)
        self.io = GCODE.GCodeIO(printer)

    def fill(self):
        for _ in range(100_000):
            self.io._respond_raw("// a reply nothing reads")
            if not self.io.pipe_is_active:
                return
        self.fail("the terminal never filled")

    def test_unread_replies_stop_with_one_line_and_no_traceback(self):
        with self.assertLogs(level=logging.INFO) as logs:
            self.fill()
            self.io._respond_raw("// another")
        self.assertEqual(len(logs.records), 1)
        self.assertEqual(logs.records[0].levelno, logging.INFO)
        self.assertIsNone(logs.records[0].exc_info)

    def test_a_command_brings_the_replies_back(self):
        with self.assertLogs(level=logging.INFO):
            self.fill()
        termios.tcflush(self.terminal, termios.TCIFLUSH)
        os.write(self.terminal, b"STATUS\n")
        self.io._process_data(0.)
        self.assertEqual(self.commands, ["STATUS"])
        self.io._respond_raw("ok")
        self.assertEqual(os.read(self.terminal, 100), b"ok\n")

    def test_another_write_error_still_logs_its_traceback(self):
        self.io.fd = -1
        with self.assertLogs(level=logging.INFO) as logs:
            self.io._respond_raw("ok")
        self.assertIsNotNone(logs.records[0].exc_info)
        self.assertFalse(self.io.pipe_is_active)


if __name__ == "__main__":
    unittest.main()
