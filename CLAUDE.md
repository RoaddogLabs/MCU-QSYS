# MCU-QSYS

Node bridge between an MCU motorized-fader surface (SSL UF8 via SSL 360°) and Q-SYS over QRC. See README.md for setup, configuration and troubleshooting.

## Run and check
- `node bridge.js show.yaml` runs the bridge. Add `DEBUG=1` for raw QRC and MIDI logs.
- After any edit, run `node --check` on `bridge.js`, `qrc.js` and `mcu.js`.
- There is no test suite. Anything that touches the Core or the surface needs a manual run by me, so tell me what to check instead of assuming it works.

## Rules
- Use Position (0 to 1) for faders, never dB.
- Do not change touch or release handling in `bridge.js` without a `DEBUG` log showing the behavior. It is tuned to the UF8's touch bounce and surface position reports.
- `easymidi` takes sysex as a plain array, not an object.
- Keep `show.yaml` indented with spaces, never tabs.
- Do not add dependencies without asking.
- Do not commit credentials. If `show.yaml` ever needs a QRC user and password, move them out of the tracked file.

## Known facts
- Mixer meters are not readable as named controls, so meters are not implemented.
- The UF8 did not answer an MCU device query, so there is no handshake.
- Controls inside a mixer component are not reachable by name. They must be linked to Named Controls.

## Next tasks
- Dual-Core failover in `qrc.js` (rotate between Cores, use only one reporting State `Active`), with `cores:` in `show.yaml`.
- Soft keys with a `press` action that triggers named controls.
