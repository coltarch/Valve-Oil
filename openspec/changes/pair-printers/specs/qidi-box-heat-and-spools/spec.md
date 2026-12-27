# Spec Delta

## MODIFIED Requirements

### Requirement: Spool library on the printer
While spools are kept on the printer, Valve Oil SHALL count the filament used from the spool in each QIDI Box slot and from the external spool, with or without a Box, without asking the operator anything or writing to the console. A spool's use SHALL be the grams its extruded length makes, from a typical density for its material and a 1.75 mm diameter. The library MUST NOT delay, pause, or fail a print, or stop Klipper or Moonraker from starting.

#### Scenario: A spool is used for the first time
- **WHEN** a slot whose spool the library doesn't know is loaded, or the external spool is
- **THEN** the library starts counting a new spool with the slot's filament and colors, and with its tag when it has one

#### Scenario: A tagged spool comes back
- **WHEN** a tagged spool is taken out, and its tag is later read in any slot or by the USB tag reader
- **THEN** its use carries on from where it was, however long it was out

#### Scenario: An untagged spool is taken out
- **WHEN** a Box slot's untagged spool is taken out
- **THEN** a spool the operator gave a weight is kept to pick when it goes back in, and one without is dropped
- **AND** a spool that runs out while loaded is charged for the filament still feeding first

#### Scenario: The external spool is changed
- **WHEN** the external spool is changed for an untagged one
- **THEN** use is counted on the same spool until the operator starts a new one, since the printer can't tell

#### Scenario: A slot's filament is corrected
- **WHEN** the operator changes the filament or color of a slot whose spool is counted
- **THEN** the spool takes them too

#### Scenario: The library doesn't answer
- **WHEN** the library's service is stopped or restarts, or its file can't be read, including during a print or pause
- **THEN** the print carries on, the slots show no use, and a file that can't be read is left as it is
- **AND** use of a spool already in its slot is charged once the library answers, unless Moonraker restarted first
- **AND** a slot loaded meanwhile is counted from when the library answers

#### Scenario: Power is lost
- **WHEN** the printer loses power during a print
- **THEN** the library opens again with every spool, missing at most the last few minutes of use

#### Scenario: Update and uninstall
- **WHEN** Valve Oil is updated, or QIDI's firmware is, or Valve Oil is uninstalled and installed again
- **THEN** every spool is still in the library

#### Scenario: Another device asks for the library
- **WHEN** a device on the network that isn't a printer sharing spools with this one asks for the library without going through Moonraker
- **THEN** it can't read or change it

### Requirement: Size and speed of the spool library
The library SHALL take at most 100 bytes of storage for each spool, averaged over a large library, and at most 250 bytes while spools are shared with paired printers. The time and memory used to read a tag, charge a spool, or show a page of spools SHALL NOT grow in step with the number of spools, anywhere on the printer or in either UI. Neither UI SHALL load the whole library.

#### Scenario: A million spools
- **WHEN** the library holds a million tagged spools
- **THEN** it takes at most 100 MB, and reading a tag, charging a spool, and opening or searching the earlier spools show no wait the operator would notice

#### Scenario: What a UI reads
- **WHEN** Valve Oil UI or the VO screen shows the slots
- **THEN** it reads only the slots' and the external spool's own spools
- **AND** the earlier spools are read a page at a time, only while they are open, and searched and sorted on the printer

#### Scenario: Printing
- **WHEN** a print uses the library's spools
- **THEN** each spool's use is written at most once a minute, and nothing is written while nothing is extruded
- **AND** each paired printer sharing spools writes it at most once a minute too

#### Scenario: Sharing a large library
- **WHEN** a paired printer has the library already and one spool changes
- **THEN** only that spool is sent, whatever the library holds
