"""The Z offset a print saves at its end, on every printer and from both slicer packs, when the print file and the
operator have both adjusted it during the print (Valve Oil's print_offset module)."""
from __future__ import annotations

import unittest

from installer.tests.gcode_flow import checks, slicer
from installer.tests.gcode_flow.printer import FIRMWARE, FlowPrinter
from installer.tests.gcode_flow.qidi import BoxSetup
from installer.tests.gcode_flow.test_box_flows import LOADED

PRINTERS = (*FIRMWARE, "q2")
SAVED = -.1
# A filament profile's start G-code adjustment, taken back by its end G-code.
FILAMENT = .05
# The operator's adjustment from the touchscreen during the print.
OPERATOR = -.02


class PrintOffsetTests(checks.FlowTestCase):
    def printer(self, printer_id):
        printer = FlowPrinter(printer_id, box=BoxSetup(), variables={"z_offset": SAVED})
        printer.set_filament_detected(True)
        sdcard = printer.lookup_object("virtual_sdcard")
        printer.offsets = []

        def console(script):
            """A client's command, run as Moonraker runs it, between two of the file's lines."""
            def run(gcmd):
                sdcard.cmd_from_sd = False
                try:
                    printer.gcode.run_script_from_command(script)
                finally:
                    sdcard.cmd_from_sd = True
            return run

        def offset(gcmd):
            printer.offsets.append(printer.status("gcode_move")["homing_origin"].z)

        printer.gcode.register_command("_TEST_OPERATOR_ADJUST", console(f"SET_GCODE_OFFSET Z_ADJUST={OPERATOR} MOVE=1"))
        # As test_cancel's _TEST_STOP: the cancel stops the print where the file has it.
        printer.gcode.register_command("_TEST_CANCEL", lambda gcmd: printer.gcode.run_script_from_command("CANCEL_PRINT"))
        printer.gcode.register_command("_TEST_OFFSET", offset)
        return printer

    def job(self, slicer_name, printer, *, end):
        """The slicer's start G-code, the filament profile's start G-code adjusting Z, a layer with the operator's
        adjustment, then `end`."""
        start = slicer.print_from_start(slicer_name, printer.printer_id, filaments=[slicer.Filament()], tool=0)
        lines = start.text.split("\n")
        lines.insert(start.change_lines, f"SET_GCODE_OFFSET Z_ADJUST={FILAMENT}")
        lines += ["G1 X155 Y150 E0.5 F3000", "_TEST_OPERATOR_ADJUST",
                  "G1 X160 Y150 E0.5 F3000", "_TEST_OFFSET"]
        return "\n".join(lines + end) + "\n"

    def test_a_cancel_doesnt_save_the_filament_profiles_adjustment(self):
        """Operator report, 2026-12-08: a filament profile adjusts Z in its start G-code and takes it back in its end
        G-code. A cancelled print never ran the end G-code, and its end saved the adjusted offset, so the saved
        offset grew by the profile's adjustment with each cancel. The operator's own adjustment is still saved."""
        for printer_id in FIRMWARE:
            for slicer_name in slicer.PACKS:
                with self.subTest(printer=printer_id, slicer=slicer_name):
                    printer = self.printer(printer_id)
                    printer.print_file(self.job(slicer_name, printer, end=["_TEST_CANCEL"]))
                    checks.assert_no_errors(self, printer)
                    self.assertEqual(printer.status("print_stats")["state"], "cancelled")
                    self.assertAlmostEqual(printer.offsets[0], SAVED + FILAMENT + OPERATOR)
                    self.assertAlmostEqual(printer.variables()["z_offset"], SAVED + OPERATOR)

    def test_a_finished_print_saves_the_operators_adjustment(self):
        """A print that finishes runs the profile's end G-code before the slicer's, and saves what it saved before:
        the operator's adjustment on top of the saved offset."""
        for printer_id in FIRMWARE:
            for slicer_name in slicer.PACKS:
                with self.subTest(printer=printer_id, slicer=slicer_name):
                    printer = self.printer(printer_id)
                    # The slicer's end G-code ends with PRINT_END, which saves the offset.
                    printer.print_file(self.job(slicer_name, printer, end=[
                        f"SET_GCODE_OFFSET Z_ADJUST={-FILAMENT}", "PRINT_END"]))
                    checks.assert_no_errors(self, printer)
                    self.assertEqual(printer.status("print_stats")["state"], "complete")
                    self.assertAlmostEqual(printer.variables()["z_offset"], SAVED + OPERATOR)


class PausedAdjustmentTests(checks.FlowTestCase):
    """An offset the operator changes while the print is paused. The resume puts back the G-code state the pause saved,
    which has the offset in it, so the change was lost and never saved."""
    HEIGHT = 5.

    def paused(self, printer_id, box, pause="PAUSE"):
        printer = FlowPrinter(printer_id, box=BoxSetup(**box), variables={"z_offset": SAVED}, filament_detected=True)
        printer.idle()
        # Print start's offset, and its nozzle temperature compensation, which the resume has to keep.
        printer.start_print("\n".join([
            "_km_apply_print_offset RESET=1", "_km_apply_print_offset SET=1", "G90", "G1 Z10 F600", "G92 Z9.96",
            f"G1 X140 Y150 Z{self.HEIGHT:g} F6000", "G1 X141 Y150 E0.5", pause, "G1 X142 Y150 E0.5",
            f"G1 X143 Y150 Z{self.HEIGHT + .2:g} E0.5", "PRINT_END", ""]))
        self.assertTrue(printer.status("pause_resume")["is_paused"])
        return printer

    def finish(self, printer):
        """Resumes the print to its end. Returns the heights of the layer it paused in and the next one."""
        first = len(printer.toolhead.moves)
        printer.command("RESUME")
        printer.reactor.advance(printer.reactor.monotonic() + 60.)
        checks.assert_no_errors(self, printer)
        self.assertEqual(printer.status("print_stats")["state"], "complete")
        ends = [move.end for move in printer.toolhead.moves[first:] if move.extrude > 0]
        return [next(end[2] for end in ends if end[0] == x and end[1] == 150.) for x in (142., 143.)]

    def assert_prints_at(self, printer, offset):
        layer, following = self.finish(printer)
        self.assertAlmostEqual(layer, self.HEIGHT + .04 + offset)
        self.assertAlmostEqual(following, self.HEIGHT + .24 + offset)
        self.assertAlmostEqual(printer.variables()["z_offset"], offset)

    def on_every_printer(self, test):
        for printer_id in PRINTERS:
            for name, box in (("no Box", {}), ("Box", LOADED)):
                with self.subTest(printer=printer_id, box=name):
                    test(printer_id, box)

    def test_the_resume_prints_and_saves_the_new_offset(self):
        """The rest of the layer the print paused in is at the new height too, whether or not the change moved the
        parked nozzle."""
        def test(printer_id, box):
            for move in (0, 1):
                printer = self.paused(printer_id, box)
                printer.operator(f"SET_GCODE_OFFSET Z_ADJUST={OPERATOR} MOVE={move}")
                printer.operator(f"SET_GCODE_OFFSET Z_ADJUST={OPERATOR} MOVE={move}")
                self.assert_prints_at(printer, SAVED + 2 * OPERATOR)
        self.on_every_printer(test)

    def test_an_offset_set_outright_is_kept(self):
        def test(printer_id, box):
            printer = self.paused(printer_id, box)
            printer.operator("SET_GCODE_OFFSET Z=-0.03 MOVE=1")
            self.assert_prints_at(printer, -.03)
        self.on_every_printer(test)

    def test_an_untouched_offset_stays(self):
        self.on_every_printer(lambda printer_id, box: self.assert_prints_at(self.paused(printer_id, box), SAVED))

    def test_klippers_own_pause_keeps_it_too(self):
        """A timelapse pauses with Klipper's own PAUSE, which QIDI's wraps and which saves its own state."""
        for printer_id in PRINTERS:
            with self.subTest(printer=printer_id):
                base = "BASE_PAUSE" if printer_id == "q2" else "_KM_PAUSE_BASE"
                printer = self.paused(printer_id, {}, pause=base)
                printer.operator(f"SET_GCODE_OFFSET Z_ADJUST={OPERATOR} MOVE=1")
                first = len(printer.toolhead.moves)
                printer.command("BASE_RESUME" if printer_id == "q2" else "_KM_RESUME_BASE")
                printer.reactor.advance(printer.reactor.monotonic() + 60.)
                ends = [move.end for move in printer.toolhead.moves[first:] if move.extrude > 0]
                self.assertAlmostEqual(next(end[2] for end in ends if end[0] == 142.),
                                       self.HEIGHT + .04 + SAVED + OPERATOR)

    def test_a_cancel_saves_it(self):
        """The cancel restores the pause's state after the print's end, which clears the offset except on the Q2."""
        def test(printer_id, box):
            printer = self.paused(printer_id, box)
            printer.operator(f"SET_GCODE_OFFSET Z_ADJUST={OPERATOR} MOVE=1")
            printer.command("CANCEL_PRINT")
            self.assertEqual(printer.status("print_stats")["state"], "cancelled")
            self.assertAlmostEqual(printer.variables()["z_offset"], SAVED + OPERATOR)
            self.assertAlmostEqual(printer.status("gcode_move")["homing_origin"].z,
                                   SAVED + OPERATOR if printer_id == "q2" else 0.)
        self.on_every_printer(test)


if __name__ == "__main__":
    unittest.main()
