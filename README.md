# Q-SYS to MCU Surface Bridge

A small Node bridge that lets Mackie Control (MCU) motorized-fader surfaces control Q-SYS named controls in both directions. Tested with an SSL UF1 and UF8 through SSL 360°, with two layers (16 channels) and a redundant Core pair.

```
SSL UF8 <-USB-> SSL 360 (V-MIDI ports) <-MIDI-> bridge <-QRC TCP 1710-> Q-SYS Core(s)
```

## Files

| File | Purpose |
|---|---|
| `bridge.js` | Entry point: loads `show.yaml`, opens one surface per layer, connects to the Core |
| `surface.js` | Everything for one surface (one SSL layer): touch handling, feedback, buttons, labels |
| `qrc.js` | QRC client: JSON-RPC over TCP 1710, change groups, reconnect, dual-Core failover |
| `mcu.js` | MCU driver over MIDI: faders, touch, LEDs, scribble strips |
| `show.yaml` | Per-show configuration and control mapping |
| `surface.test.mjs` | Logic tests for `surface.js` (mock surface and Core, no hardware) |
| `qrc.test.mjs` | Failover tests for `qrc.js` (fake Cores on loopback) |

## Requirements

- Node.js 18 or newer
- A Q-SYS Core (or redundant pair) running a design that has the named controls below
- An MCU-capable surface. This setup uses an SSL UF1/UF8 with SSL 360° on the same machine

```
npm install
```

## SSL 360 setup (UF1/UF8)

Each SSL layer is its own DAW on its own pair of V-MIDI ports. For every layer you want the bridge to drive:

1. On the 360° **DAW setup page**, add a DAW with the **Logic** profile. That is the MCU mode. There is no option named "Mackie".
2. On the **UF1/UF8 page**, assign that DAW to a layer.

Without the layer assignment the V-MIDI ports exist but nothing is behind them. The surface stays on its start-up screen and a moved fader snaps to the bottom.

Layer 1 uses Port 1, layer 2 uses Port 5 and layer 3 uses Port 9. Keep 360° running while the bridge runs, and close any other app that opens the V-MIDI ports.

### Finding the port names

```
node -e "import('easymidi').then(m=>{console.log('IN:',m.default.getInputs());console.log('OUT:',m.default.getOutputs())})"
```

Copy the names exactly into `show.yaml`. The input is the "Source" port and the output is the "Destination" port.

### Switching layers

The bridge cannot change the active layer. Layers are switched on the UF8 itself, and I found no documented way to do it remotely. Each layer's motors and labels update as you switch.

## Q-SYS design setup

Every control the bridge touches must be a **named control** that is reachable from outside the design (Script Access external, with a Code Name). Controls inside a mixer component are not reachable this way. Link each one to a Named Control.

Per strip you need a fader, and optionally mute, solo, and a text control for the scribble label.

The bridge uses **Position** (0 to 1) for faders, not dB, so the surface motor matches the control's own taper.

## Configuration (`show.yaml`)

```yaml
show: example
cores: [192.168.1.100, 192.168.1.101]   # primary, backup. A single `core: 10.0.0.5` also works
# poll: 0.05                            # seconds between polls (optional)
# heartbeat_ctl: Bridge_Heartbeat       # must exist in the design (optional)
touch: { ignore_feedback_ms: 200 }

surfaces:
  - name: layer1
    portIn: "SSL V-MIDI Port 1 Source"
    portOut: "SSL V-MIDI Port 1 Destination"
    slots: 8                  # 1 for a UF1
    strips:
      - { fader: Ch01_Fader, mute: Ch01_Mute, solo: Ch01_Solo, label: "Lead Vox" }
      # label_ctl: SomeTextControl   (use instead of label: to follow a Q-SYS text control)
    buttons:                  # optional soft keys
      - { note: 94, action: press, target: Scene_1 }

  - name: layer2
    portIn: "SSL V-MIDI Port 5 Source"
    portOut: "SSL V-MIDI Port 5 Destination"
    slots: 8
    strips:
      - { fader: Ch09_Fader, mute: Ch09_Mute, solo: Ch09_Solo, label: "Ch 9" }
```

Notes:

- Use `#` to comment out a line. Use spaces only, never tabs, and indent consistently.
- The old single-surface format (`surface:` plus a top-level `strips:`) still works and loads as one layer.
- If a layer's ports can't be opened (for example it isn't assigned in 360°), the bridge warns and runs the others.
- There is no meter support. The mixer's meters are drawn from signal level and are not readable as a named control.
- `label` must be 7 characters or fewer for the scribble strip.
- Soft key note numbers vary by surface. Run with `DEBUG=1`, press the key and read the note from the `MIDI in` line.

## Running

```
node bridge.js show.yaml
```

With raw QRC and MIDI logging (empty polls are filtered out):

```
DEBUG=1 node bridge.js show.yaml 2>&1 | tee log.txt
```

## Redundant Cores

With a list under `cores:` the bridge only talks to a Core that reports State `Active`:

- A Core that accepts the connection but reports Standby or Idle is skipped.
- If the connection drops, or the connected Core announces it is no longer Active, the bridge tries the next Core, replays its change group there and redraws every surface.
- A Core that does not answer within 3 seconds is skipped.
- Fader moves during an outage are dropped quietly, and the surface resyncs to Q-SYS when a Core is back. Expect a few seconds of dead faders during the switch.

## How touch handling works

The UF8's touch sensor can bounce (touch, release, touch within about 20 ms), and the surface reports its own fader position as soon as it is touched. The bridge handles this so a touch never overwrites Q-SYS:

- Touch-down starts a per-slot "touched" state. A quick release then re-touch cancels the pending release.
- The first fader report after touch-down is treated as the resting position and is not forwarded. Movement past a small threshold starts forwarding.
- While touched, Q-SYS feedback for that fader is ignored so the motor does not fight the operator.
- On release, the final position is sent to the surface immediately so it does not drive back to an old value. A short settle window then ignores late Q-SYS echoes of the drag.

All of this lives in `surface.js` and is per layer, so layers never affect each other.

## Tests

```
node surface.test.mjs
node qrc.test.mjs
```

`surface.test.mjs` needs nothing. `qrc.test.mjs` runs fake Cores on `127.0.0.2`, `.3` and `.9`. On macOS you must first add the loopback aliases, and remove them afterward:

```
sudo ifconfig lo0 alias 127.0.0.2 up
sudo ifconfig lo0 alias 127.0.0.3 up
...
sudo ifconfig lo0 -alias 127.0.0.2
sudo ifconfig lo0 -alias 127.0.0.3
```

## Running as a service (macOS)

Use a launchd LaunchAgent, not a system daemon, because SSL 360° and its MIDI ports belong to your login session. Keep the project outside `~/Documents`, `~/Desktop` and `~/Downloads`, since background processes are blocked from reading them. Add SSL 360° to Login Items so it starts too. Until it has created the V-MIDI ports the bridge exits and launchd restarts it every few seconds.

The bridge does not recover if you unplug the surface or restart 360° while it is running. Restart it with `launchctl kickstart -k gui/$(id -u)/<label>`.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Polls arrive but `Changes` is always empty | Control names do not exist. Look for the `unknown controls` warning at startup |
| `MISSING controls (not in design)` | A name in `show.yaml` (including `heartbeat_ctl`) is not a reachable named control |
| `reports Standby, trying next Core` | Expected with a redundant pair. The bridge moves on to the active Core |
| `QRC socket error ... ECONNREFUSED` for every Core | No Core is serving QRC. Check the design is running and the IPs |
| Surface stays dark or its fader snaps to the bottom | The Logic profile is not assigned to a layer on the UF page, or the wrong layer is active |
| `cannot open MIDI ports ... undefined` | `portIn` or `portOut` missing for that surface in `show.yaml` |
| `YAMLException: bad indentation` | Mixed old and new layouts, or tabs. Compare with the example above |
| No `MIDI in` lines | Wrong `portIn`, or another app holds the port |
| `sysex commands should be an array` | `easymidi` takes sysex as a plain array, not an object |

## To verify on your system

- `Control.Set` with `Position` worked on named controls in testing, but it is not something I confirmed in Q-SYS documentation.
- The `StatusGet` reply that the failover check reads (`State`) was not confirmed on a real redundant pair. If it errors, the bridge still uses that Core.

## Planned

- Layer and bank control that can be driven from Q-SYS. The UF8's layer is chosen on the surface, so this would mean paging strips within one layer, with the page chosen by a Q-SYS control
- Meters, once a readable level control exists in the design
- Soft keys beyond `press` and `recall_snapshot`
