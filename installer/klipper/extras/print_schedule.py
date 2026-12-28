# One print scheduled to start at a set time, from Valve Oil UI's print
# dialog or the VO screen's print options.
#
#   VO_PRINT_SCHEDULE FILE=<file> AT=<seconds since the epoch>
#                     [SLOTS=<tool>:<slot>,...] [MESH_PROFILE=<saved mesh,
#                     or "" for an adaptive mesh>] [POLAR_COOLER=0|1]
#   VO_PRINT_SCHEDULE CANCEL=1
#   VO_PRINT_SCHEDULE DISMISS=1
#
# A schedule holds the file, its start time, and the choices the print
# dialog makes for one print: each tool's Box slot (16 is the external
# spool), the bed mesh, and the polar cooler. At the start time it does what
# Start in the dialog does: the slots' SAVE_VARIABLE lines, VO_PRINT_CHOICE, and
# SDCARD_PRINT_FILE. vo_print_guard holds that start to the rules every print
# start follows, so it doesn't start while the installer runs, filament dries on
# the bed, or a probe offset reset waits.
#
# QIDI's virtual_sdcard opens every print from printer_data/.cache by its bare
# name, never from gcodes. For Start, Moonraker empties .cache, copies the file
# there, and names a 3MF's plate (moonraker_klippy_apis.py), so the schedule does
# the same first. Without it the file isn't there, or an older one of that name
# prints.
#
# There is one schedule at a time, and a new one replaces it. It is refused
# while a print runs, is paused, or QIDI extracts a 3MF, and for a time that
# has passed or is more than MAX_AHEAD away. Any print that starts before the
# start time, from a slicer, either UI, or QIDI's power-loss resume, drops the
# schedule, since that print's part is then on the bed.
#
# The schedule is saved (vo_print_schedule), so it survives a Klipper restart
# and a power cut. A print starts no later than GRACE after its time: when
# Klipper is stopped at the start time, or the start is refused, it tries again
# every RETRY until then, and then drops the schedule. A schedule whose time
# passed by more than GRACE while Klipper wasn't running is dropped when
# Klipper starts, never started late.
#
# A schedule dropped without the operator cancelling it leaves a notice
# (vo_print_schedule_notice), the file, the time, and why: print_started,
# missed, or failed with Klipper's message. Valve Oil UI and the VO screen
# show it until the operator dismisses it, schedules again, or a print starts.
#
# The status reports the scheduled file and its time in seconds since the
# epoch ("" and None without one), and the notice or None.

import logging
import os
import shutil
import time
import xml.etree.ElementTree
import zipfile

# How far ahead a print may be scheduled, seconds.
MAX_AHEAD = 7 * 24 * 3600.
# How long after its time a print may still start, seconds.
GRACE = 10 * 60.
# Between start attempts while Klipper is stopped or the start is refused.
RETRY = 30.
# The longest the timer sleeps, so a clock set while it waits is followed.
LONGEST_WAIT = 60.
VARIABLE = "vo_print_schedule"
NOTICE_VARIABLE = "vo_print_schedule_notice"
EXTERNAL_SLOT = 16
# Copied between pauses, as virtual_sdcard extracts a 3MF, so a slow write
# doesn't hold up Klipper.
COPY_SIZE = 256 * 1024
RUNNING = ("printing", "paused", "extracting")
# print_stats states a print leaves when it starts.
IDLE = ("standby", "complete", "cancelled", "error")


def _file(name):
    return (name or "").lstrip("/")


def _quoted(value):
    """Always quoted, so Klipper reads a name such as 1e5 or one with spaces
    as the text it is (print-choice.ts)."""
    return '"%s"' % (value.replace("\\", "\\\\").replace('"', '\\"'),)


def _plate(path):
    """The plate a 3MF was sliced from, as Moonraker's start reads it."""
    try:
        with zipfile.ZipFile(path) as archive:
            root = xml.etree.ElementTree.fromstring(
                archive.read("Metadata/slice_info.config"))
        for item in root.iter("metadata"):
            if item.get("key") == "index":
                return max(1, int(item.get("value", "1")))
    except Exception as e:
        logging.info("vo_print_schedule: no plate read from %s: %s", path, e)
    return 1


def _slots(text):
    """SLOTS=0:3,1:16 as {tool: slot}, or None when it can't be read."""
    slots = {}
    for pair in (text or "").split(","):
        if not pair.strip():
            continue
        tool, sep, slot = pair.partition(":")
        try:
            tool, slot = int(tool), int(slot)
        except ValueError:
            return None
        if not sep or tool < 0 or not 0 <= slot <= EXTERNAL_SLOT:
            return None
        slots[tool] = slot
    return slots


def _schedule(value):
    """A saved schedule, or None when it isn't one."""
    if not isinstance(value, dict) or not isinstance(value.get("file"), str) \
            or not isinstance(value.get("at"), (int, float)):
        return None
    slots = value.get("slots") or {}
    if not isinstance(slots, dict) or not all(
            isinstance(tool, int) and isinstance(slot, int)
            for tool, slot in slots.items()):
        return None
    mesh = value.get("mesh_profile")
    polar = value.get("polar_cooler")
    if (mesh is not None and not isinstance(mesh, str)) \
            or polar not in (None, 0, 1):
        return None
    return {"file": value["file"], "at": float(value["at"]),
            "slots": dict(slots), "mesh_profile": mesh,
            "polar_cooler": polar}


class PrintSchedule:
    def __init__(self, config):
        self.printer = config.get_printer()
        self.reactor = self.printer.get_reactor()
        self.gcode = self.printer.lookup_object("gcode")
        self.print_stats = None
        self.schedule = None
        self.notice = None
        # While the schedule's own start runs.
        self.starting = False
        # The file, size, and time of the copy the schedule last put in .cache.
        self.copied = None
        self.last_error = ""
        # vo-actor: the scheduled start time, with no print running, paused,
        # or extracting since any print start drops the schedule; starts the
        # print through vo_print_guard as the print dialog does.
        self.timer = self.reactor.register_timer(self._check)
        self.printer.register_event_handler("klippy:connect", self._connect)
        self.printer.register_event_handler("klippy:ready", self._ready)
        self.printer.register_event_handler(
            "print_stats:printer_stats_changed", self._print_state)
        self.gcode.register_command(
            "VO_PRINT_SCHEDULE", self.cmd_VO_PRINT_SCHEDULE,
            desc="Schedule a print to start at a set time")

    def _connect(self):
        self.print_stats = self.printer.lookup_object("print_stats", None)

    def _ready(self):
        variables = self._variables()
        self.notice = variables.get(NOTICE_VARIABLE) or None
        saved = variables.get(VARIABLE)
        self.schedule = _schedule(saved)
        if saved and self.schedule is None:
            logging.info("vo_print_schedule: dropped unreadable %r", saved)
            self._save(VARIABLE, None)
        if self.schedule is None:
            return
        if time.time() > self.schedule["at"] + GRACE:
            self._drop("missed")
            return
        self.reactor.update_timer(self.timer, self.reactor.NOW)

    # ------------------------------------------------------------- state
    def _variables(self):
        return getattr(self.printer.lookup_object("save_variables", None),
                       "allVariables", None) or {}

    def _save(self, name, value):
        save_vars = self.printer.lookup_object("save_variables", None)
        if save_vars is None or self._variables().get(name) == value:
            return
        save_vars.cmd_SAVE_VARIABLE(self.gcode.create_gcode_command(
            "SAVE_VARIABLE", "SAVE_VARIABLE",
            {"VARIABLE": name, "VALUE": repr(value)}))

    def _state(self):
        if self.print_stats is None:
            return None
        return self.print_stats.get_status(
            self.reactor.monotonic()).get("state")

    def _set_notice(self, notice):
        self.notice = notice
        self._save(NOTICE_VARIABLE, notice)

    def _clear(self):
        self.schedule = None
        self.last_error = ""
        self.reactor.update_timer(self.timer, self.reactor.NEVER)
        self._save(VARIABLE, None)

    def _drop(self, reason, message=""):
        schedule = self.schedule
        logging.info("vo_print_schedule: dropped %s at %s: %s %s",
                     schedule["file"], schedule["at"], reason, message)
        self._clear()
        self._set_notice({"file": schedule["file"], "at": schedule["at"],
                          "reason": reason, "message": message})
        if reason == "failed":
            self.gcode.respond_raw(
                "!! The print of %s scheduled for %s didn't start: %s" % (
                    schedule["file"], time.strftime(
                        "%Y-%m-%d %H:%M", time.localtime(schedule["at"])),
                    message))

    def _print_state(self, old, new):
        if new not in ("printing", "extracting") or old not in IDLE:
            return
        if self.starting:
            return
        if self.notice is not None:
            self._set_notice(None)
        if self.schedule is not None:
            self._drop("print_started")

    def get_status(self, eventtime):
        schedule = self.schedule or {}
        return {"file": schedule.get("file", ""), "at": schedule.get("at"),
                "notice": self.notice}

    # ------------------------------------------------------------- start
    def _source(self, schedule):
        sdcard = self.printer.lookup_object("virtual_sdcard")
        return os.path.join(sdcard.sdcard_dirname, schedule["file"])

    def _fill_cache(self, source):
        """Leave a copy of the file alone in .cache, where virtual_sdcard opens
        it and QIDI's power-loss resume prints whichever file is first."""
        cache = self.printer.lookup_object("virtual_sdcard").cache_dir
        target = os.path.join(cache, os.path.basename(source))
        if not os.path.isfile(source):
            raise self.printer.command_error(
                "No file named %s." % (self.schedule["file"],))
        info = os.stat(source)
        os.makedirs(cache, exist_ok=True)
        copied = (source, info.st_size, info.st_mtime_ns)
        if self.copied == copied \
                and os.listdir(cache) == [os.path.basename(source)]:
            # Copied for a start that was then refused.
            cached = os.stat(target)
            if (cached.st_size, cached.st_mtime_ns) == copied[1:]:
                return
        self.copied = None
        for name in os.listdir(cache):
            path = os.path.join(cache, name)
            if os.path.isdir(path) and not os.path.islink(path):
                shutil.rmtree(path)
            else:
                os.unlink(path)
        if info.st_size >= shutil.disk_usage(cache).free:
            raise self.printer.command_error(
                "The printer's disk is too full to print this file.")
        with open(source, "rb") as original, open(target, "wb") as copy:
            while True:
                data = original.read(COPY_SIZE)
                if not data:
                    break
                copy.write(data)
                self.reactor.pause(self.reactor.monotonic() + .001)
        shutil.copystat(source, target)
        self.copied = copied

    def _start(self, schedule):
        """Start the print, or raise why it can't. Nothing else starts one
        while its file is copied, since the G-code lock is held. False when
        the schedule or the printer changed while this waited for the lock."""
        with self.gcode.get_mutex():
            if self.schedule is not schedule or self._state() in RUNNING:
                return False
            self.starting = True
            try:
                self._fill_cache(self._source(schedule))
                self.gcode.run_script_from_command(self._script(schedule))
            finally:
                self.starting = False
        return True

    def _script(self, schedule):
        # QIDI's tool map, value_t<tool>, as the print dialog saves it.
        script = ["SAVE_VARIABLE VARIABLE=%s VALUE=\"'slot%d'\""
                  % ("value_t%d" % tool, slot)
                  for tool, slot in sorted(schedule["slots"].items())]
        words = []
        if schedule["mesh_profile"] is not None:
            words.append("MESH_PROFILE=%s" % _quoted(schedule["mesh_profile"]))
        if schedule["polar_cooler"] is not None:
            words.append("POLAR_COOLER=%d" % schedule["polar_cooler"])
        if words:
            script.append("VO_PRINT_CHOICE FILE=%s %s" % (
                _quoted(schedule["file"]), " ".join(words)))
        start = "SDCARD_PRINT_FILE FILENAME=%s" % _quoted(schedule["file"])
        if schedule["file"].lower().endswith(".3mf"):
            start += " PLATEINDEX=%d" % _plate(self._source(schedule))
        script.append(start)
        return "\n".join(script)

    def _check(self, eventtime):
        schedule = self.schedule
        if schedule is None:
            return self.reactor.NEVER
        now = time.time()
        if now < schedule["at"]:
            return eventtime + min(schedule["at"] - now, LONGEST_WAIT)
        if now > schedule["at"] + GRACE:
            if self.last_error:
                self._drop("failed", self.last_error)
            else:
                self._drop("missed")
            return self.reactor.NEVER
        if self.printer.is_shutdown() or self._state() in RUNNING:
            return eventtime + RETRY
        logging.info("vo_print_schedule: starting %s", schedule["file"])
        try:
            if not self._start(schedule):
                return self.reactor.NOW if self.schedule else self.reactor.NEVER
        except Exception as e:
            error = str(e)
        else:
            error = ""
        # A 3MF reads as extracting before it's opened, so only a print that
        # still runs counts as started.
        if not error or self._state() in RUNNING:
            if self.notice is not None:
                self._set_notice(None)
            self._clear()
            return self.reactor.NEVER
        logging.info("vo_print_schedule: %s didn't start: %s",
                     schedule["file"], error)
        self.last_error = error
        if schedule["mesh_profile"] is not None \
                or schedule["polar_cooler"] is not None:
            try:
                self.gcode.run_script("VO_PRINT_CHOICE CLEAR=1")
            except Exception:
                logging.exception("vo_print_schedule: clearing the choice")
        return eventtime + RETRY

    # ----------------------------------------------------------- command
    def cmd_VO_PRINT_SCHEDULE(self, gcmd):
        if gcmd.get_int("CANCEL", 0):
            if self.schedule is not None:
                logging.info("vo_print_schedule: cancelled %s",
                             self.schedule["file"])
                self._clear()
            return
        if gcmd.get_int("DISMISS", 0):
            self._set_notice(None)
            return
        filename = _file(gcmd.get("FILE", ""))
        if not filename:
            raise gcmd.error("VO_PRINT_SCHEDULE needs FILE= and AT=")
        at = gcmd.get_float("AT")
        now = time.time()
        if at <= now:
            raise gcmd.error("That time has passed. Choose a later one.")
        if at > now + MAX_AHEAD:
            raise gcmd.error("A print can be scheduled up to 7 days ahead.")
        if self._state() in RUNNING:
            raise gcmd.error("A print is running. Schedule the next one "
                             "when it has ended.")
        sdcard = self.printer.lookup_object("virtual_sdcard", None)
        if sdcard is not None and not os.path.isfile(
                os.path.join(sdcard.sdcard_dirname, filename)):
            raise gcmd.error("No file named %s." % (filename,))
        slots = _slots(gcmd.get("SLOTS", ""))
        if slots is None:
            raise gcmd.error("SLOTS takes tool:slot pairs, such as 0:3,1:16.")
        mesh = gcmd.get("MESH_PROFILE", None)
        polar = gcmd.get_int("POLAR_COOLER", None, minval=0, maxval=1)
        choice = self.printer.lookup_object("vo_print_choice", None)
        if choice is not None:
            choice.check(self.reactor.monotonic(), mesh, polar, gcmd.error)
        self.schedule = {"file": filename, "at": at, "slots": slots,
                         "mesh_profile": mesh, "polar_cooler": polar}
        self.last_error = ""
        self._save(VARIABLE, self.schedule)
        self._set_notice(None)
        self.reactor.update_timer(self.timer, self.reactor.NOW)
        logging.info("vo_print_schedule: %s at %s", filename, at)
        gcmd.respond_info("%s will start at %s." % (filename, time.strftime(
            "%Y-%m-%d %H:%M", time.localtime(at))))


def load_config(config):
    return PrintSchedule(config)
