from __future__ import annotations

from .errors import InstallerError


OPERATION = "moonraker_metadata_used_extruders"
FILE = "/home/qidi/moonraker/moonraker/components/file_manager/metadata.py"
RESTART_SERVICE = "moonraker.service"

# Fluidd's Box slot dialog lists the tools in a file's used_extruders. QIDI's metadata.py reads them from a
# `; used_extruders =` line that OrcaSlicer never writes, so OrcaSlicer G-code named no tools. A G-code file
# without that line now names the filaments its `; filament used [mm]` footer gives a length.
GCODE_STOCK = (
    "            except ValueError:",
    "                extruders = []",
    "                return extruders",
    "        extruders = []",
    "        return extruders",
)
GCODE_EARLIER = (
    "            except ValueError:",
    "                extruders = []",
    "                return extruders",
    "        # vo: OrcaSlicer writes no used_extruders line; the filaments it used have a length",
    "        line = regex_find_string(r'filament\\sused\\s\\[mm\\]\\s=\\s(%S)\\n', self.footer_data)",
    '        return [i for i, mm in enumerate(regex_find_floats(r"(%F)", line or "")) if mm > 0]',
)
# A 3MF took them from Metadata/plate_N.json, but when OrcaSlicer exports several plates together it writes
# every plate's filaments into the plate selected in its window and none into the others. slice_info.config
# lists each plate's own filaments, numbered from 1.
SLICE_INFO_STOCK = (
    '                    plate_num = len(xml_root.findall("plate"))',
)
SLICE_INFO_EARLIER = (
    '                    plate_num = len(xml_root.findall("plate"))',
    "                    # vo: each plate's own filaments; plate_N.json can hold another plate's",
    "                    metadata['used_extruders'] = sorted({",
    '                        int(filament.get("id")) - 1',
    '                        for filament in plate.findall("filament")',
    '                        if (filament.get("id") or "").isdigit() and int(filament.get("id")) > 0',
    "                    })",
)
PLATE_JSON_STOCK = (
    "                metadata['used_extruders'] = plate_json.get('filament_ids')",
)
PLATE_JSON_PATCHED = (
    "                if not metadata.get('used_extruders'):",
    "                    metadata['used_extruders'] = plate_json.get('filament_ids')",
)
# QIDI's metadata.py has only a file's whole weight, and the print queue counts what each spool still has to give. A
# G-code file's `; filament used [g]` footer and a 3MF plate's filaments have the grams of each, which filament_weights
# lists by tool. Without them, or with no filament that has a weight, as from a profile without a density, it is left
# out.
GCODE_PATCHED = GCODE_EARLIER + (
    "",
    "    # vo: the grams of each filament, by tool",
    "    def parse_filament_weights(self) -> Optional[List[float]]:",
    "        line = regex_find_string(r';\\sfilament\\sused\\s\\[g\\]\\s=\\s(%S)\\n', self.footer_data)",
    '        grams = regex_find_floats(r"(%F)", line or "")',
    "        return grams if any(grams) else None",
)
SLICE_INFO_PATCHED = SLICE_INFO_EARLIER + (
    "                    # vo: and their grams, by tool, 0 for the tools it doesn't use",
    "                    grams = {",
    '                        int(filament.get("id")) - 1: filament.get("used_g") or ""',
    '                        for filament in plate.findall("filament")',
    '                        if re.fullmatch(r"[1-9][0-9]?", filament.get("id") or "")',
    "                    }",
    '                    if all(re.fullmatch(r"[0-9]*\\.?[0-9]+", used) for used in grams.values()):',
    "                        weights = [float(grams.get(tool, 0)) for tool in range(max(grams, default=-1) + 1)]",
    "                        if any(weights):",
    "                            metadata['filament_weights'] = weights",
)
FIELDS_STOCK = (
    "    'used_extruders']",
)
FIELDS_PATCHED = (
    "    'used_extruders',",
    "    'filament_weights']",
)
STOCK = (GCODE_STOCK, SLICE_INFO_STOCK, PLATE_JSON_STOCK, FIELDS_STOCK)
# As releases before the print queue left the file.
EARLIER = (GCODE_EARLIER, SLICE_INFO_EARLIER, PLATE_JSON_PATCHED, FIELDS_STOCK)
PATCHED = (GCODE_PATCHED, SLICE_INFO_PATCHED, PLATE_JSON_PATCHED, FIELDS_PATCHED)
# The 3MF blocks are shaped by the plate-selection patch, which runs first.
PLATE_SELECTION_MARKER = "def _3mf_selected_plate_index(xml_data: str) -> int:"


class MoonrakerUsedExtrudersError(InstallerError):
    pass


def patch_used_extruders(text: str) -> str:
    newline = "\r\n" if "\r\n" in text else "\n"

    def holds(blocks) -> bool:
        return all(text.count(newline.join(block) + newline) == 1 for block in blocks)

    if "def parse_used_extruders(self)" in text and PLATE_SELECTION_MARKER in text:
        if holds(PATCHED):
            return text
        for blocks in (EARLIER, STOCK):
            # This patch's blocks begin with the earlier ones, so an edited copy of it holds those too.
            if "filament_weights" not in text and holds(blocks):
                result = text
                for before, after in zip(blocks, PATCHED):
                    result = result.replace(newline.join(before) + newline, newline.join(after) + newline, 1)
                compile(result, "metadata.py", "exec")
                return result
    raise MoonrakerUsedExtrudersError("Moonraker metadata.py does not match the reviewed QIDI source; preserving it.")
