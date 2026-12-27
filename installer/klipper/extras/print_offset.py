# Print Z offset bookkeeping for Valve Oil.
#
# QIDI saves the runtime Z offset at the end of every print, cancelled ones
# included (_km_apply_print_offset SAVE=1), so an adjustment made on the
# touchscreen during a print carries over to the next one. A filament
# profile's SET_GCODE_OFFSET Z_ADJUST= in its start G-code was saved with it
# whenever the print was cancelled: the profile's end G-code, which takes the
# adjustment back, never ran, and the saved offset grew with each cancel.
#
# This module adds up the Z_ADJUST the print file sends, from its own lines or
# a macro one calls, as `file_z_adjust`, and SAVE saves the runtime offset
# without it. An adjustment from the console, Fluidd, Valve Oil UI, or the
# touchscreen is still saved. An absolute Z= from anywhere, which print
# start's offset capture and reapply send, starts the count again at 0.
#
# A pause saves the G-code state, the Z offset with it, and the resume puts it
# back, so an offset changed while the print was paused was lost, and the
# print's end didn't save it. A change during a pause now goes into the states
# the resume restores too, with the height it goes back to, so the rest of the
# layer it paused in is at the new offset.

COMMAND = "SET_GCODE_OFFSET"
# Klipper's PAUSE saves the first. QIDI's saves one of its own, which a printer
# profile's pause_state names where it isn't this.
KLIPPER_PAUSE_STATE = "PAUSE_STATE"
QIDI_PAUSE_STATE = "_KM_PAUSE_OVERRIDE_STATE"


class PrintOffset:
    def __init__(self, config):
        self.printer = config.get_printer()
        self.gcode = self.printer.lookup_object("gcode")
        self.sdcard = None
        self.original = None
        self.file_z_adjust = 0.
        self.printer.register_event_handler("klippy:connect", self._connect)

    def _connect(self):
        self.sdcard = self.printer.lookup_object("virtual_sdcard", None)
        original = self.gcode.register_command(COMMAND, None)
        if original is None:
            return
        self.original = original
        self.gcode.register_command(
            COMMAND, self.cmd_SET_GCODE_OFFSET,
            desc=getattr(self.gcode, "gcode_help", {}).get(COMMAND))

    def get_status(self, eventtime):
        return {"file_z_adjust": self.file_z_adjust}

    def _from_print_file(self):
        if self.sdcard is None:
            return False
        is_cmd_from_sd = getattr(self.sdcard, "is_cmd_from_sd", None)
        return is_cmd_from_sd is not None and bool(is_cmd_from_sd())

    def _change_paused_offset(self, delta):
        """Raise the print a resume goes back to by DELTA mm."""
        profile = self.printer.lookup_object("gcode_macro _vo_printer", None)
        name = getattr(profile, "variables", {}).get("pause_state",
                                                     QIDI_PAUSE_STATE)
        states = self.printer.lookup_object("gcode_move").saved_states
        for state in (states.get(KLIPPER_PAUSE_STATE), states.get(name)):
            if state is not None:
                for key in ("homing_position", "base_position",
                            "last_position"):
                    state[key][2] += delta

    def cmd_SET_GCODE_OFFSET(self, gcmd):
        gcode_move = self.printer.lookup_object("gcode_move")
        before = gcode_move.homing_position[2]
        try:
            self.original(gcmd)
        finally:
            # Klipper changes the offset before MOVE=1's move, which can fail.
            delta = gcode_move.homing_position[2] - before
            pause_resume = self.printer.lookup_object("pause_resume", None)
            if delta and getattr(pause_resume, "is_paused", False):
                self._change_paused_offset(delta)
        # As Klipper's own command, Z= wins over Z_ADJUST=.
        if gcmd.get_float("Z", None) is not None:
            self.file_z_adjust = 0.
            return
        adjust = gcmd.get_float("Z_ADJUST", None)
        if adjust is not None and self._from_print_file():
            self.file_z_adjust += adjust


def load_config(config):
    return PrintOffset(config)
