# MCU-QSYS

Node bridge between MCU motorized-fader surfaces (SSL UF1/UF8 via SSL 360°) and Q-SYS over QRC. See README.md for setup, configuration and troubleshooting.

## Layout
- `bridge.js`: entry point. Loads `show.yaml`, opens one surface per SSL layer, connects to the Core.
- `surface.js`: all per-layer logic (touch, release, feedback, buttons, labels). Takes an injected `mcu` and `qrc`, so it is testable with mocks.
- `qrc.js`: QRC client with dual-Core failover.
- `mcu.js`: MCU driver over MIDI (easymidi).

## Run and check
- `node bridge.js show.yaml` runs the bridge. Add `DEBUG=1` for raw QRC and MIDI logs.
- After any edit run `node --check` on every `.js` file, then `node surface.test.mjs` and `node qrc.test.mjs`.
- `qrc.test.mjs` needs loopback aliases on macOS (see README). Remove them afterward.
- Anything that touches a real Core or surface needs a manual run by me. Tell me what to check instead of assuming it works.

## Rules
- Use Position (0 to 1) for faders, never dB.
- Do not change touch or release handling in `surface.js` without a `DEBUG` log of the behavior and a matching test. It is tuned to the UF8's touch bounce and its position reports at touch-down.
- Keep all touch and feedback state inside `createSurface`. Layers must never share state.
- A layer that cannot open its MIDI ports must be skipped with a warning, never take down the others.
- `easymidi` takes sysex as a plain array, not an object.
- Keep `show.yaml` indented with spaces, never tabs.
- Do not add dependencies without asking.
- Do not commit credentials. If `show.yaml` ever needs a QRC user and password, move them out of the tracked file.

## Known facts
- The active SSL layer is chosen on the UF8. The bridge cannot change it and no remote method is documented.
- In production Designer will not be open. Operators use a UCI on an iPad for EQ routing and cue changes.
- Mixer meters are not readable as named controls, so meters are not implemented.
- The UF8 did not answer an MCU device query, so there is no handshake.
- Controls inside a mixer component are not reachable by name. They must be linked to Named Controls.
- On failover, a Core that reports a State other than `Active` must be skipped.

## Next tasks
- Layer and bank control driven from Q-SYS: page strips within one layer, with the page chosen by a named control. Keep the existing multi-layer config working.
- Meters, once the design has readable level controls.
- Soft key actions beyond `press` and `recall_snapshot`.
