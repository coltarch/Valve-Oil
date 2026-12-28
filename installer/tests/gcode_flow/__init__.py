"""End-to-end G-code flows: slicer G-code run through Klipper's own G-code, macro, and motion modules with every
installed macro, QIDI's compiled Box modules, and Valve Oil's own, on simulated hardware.

printer.py builds a printer from a real Valve Oil install into a printer's newest stock printer_data; hardware.py
holds the simulated toolhead, heaters, fans, and sensors, and box_hardware.py the Box's; qidi_modules.py downloads
QIDI's compiled modules for each printer and qidi.py runs them; slicer.py expands the slicer packs' templates into a
print; checks.py holds what every flow must hold; gcode_senders.py notes which modules send G-code."""
