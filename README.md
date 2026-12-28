# Q-SYS to MCU Surface Bridge

A small Node bridge that lets a Mackie Control (MCU) motorized-fader surface control Q-SYS named controls in both directions. Tested with an SSL UF1 and UF8 through SSL 360°.

```
SSL UF8 <-USB-> SSL 360 (V-MIDI ports) <-MIDI-> bridge <-QRC TCP 1710-> Q-SYS Core
```

## Files

| File | Purpose |
|---|---|
| `bridge.js` | Main app: maps strips, handles touch, banking state, labels |
| `qrc.js` | Q-SYS QRC client (JSON-RPC over TCP 1710, change groups, reconnect) |
| `mcu.js` | MCU driver over MIDI (faders, touch, LEDs, scribble strips) |
| `show.yaml` | Per-show configuration and control mapping |

## Requirements

- Node.js 18 or newer
- A Q-SYS Core running a design that has the named controls below
- An MCU-capable surface. This setup uses an SSL UF1/UF8 with SSL 360° running on the same machine

```
npm install
```

## SSL 360 setup (UF1/UF8)

The surface only shows up as a usable MIDI device after both of these are done:

1. On the 360° **DAW setup page**, set the profile to **Logic**. That is the MCU mode. There is no option named "Mackie".
2. On the **UF1/UF8 page**, assign that DAW to a layer, and make that layer active on the surface.

If you skip the layer assignment, the V-MIDI ports exist but nothing is behind them. The surface stays on its start-up screen and the fader snaps to the bottom when moved.

Keep 360° running while the bridge runs, and close any other app that opens the V-MIDI ports.

### Finding the port names

```
node -e "import('easymidi').then(m=>{console.log('IN:',m.default.getInputs());console.log('OUT:',m.default.getOutputs())})"
```

Layer 1 uses Port 1 (`SSL V-MIDI Port 1 Source` for input, `... Destination` for output). Layers 2 and 3 use Ports 5 and 9. Copy the names exactly into `show.yaml`.

## Q-SYS design setup

Every control the bridge touches must be a **named control** that is reachable from outside the design (Script Access external, with a Code Name). Controls inside a mixer component are not reachable this way. Link each one to a Named Control.

Per strip you need a fader, and optionally mute, solo, and a text control for the scribble label.

The bridge uses **Position** (0 to 1) for faders, not dB, so the surface motor matches the control's own taper.

## Configuration (`show.yaml`)

```yaml
show: example
core: 10.0.20.5
poll: 0.05                  # optional, seconds between polls
heartbeat_ctl: Bridge_Heartbeat   # optional, must exist in the design
surface:
  type: mcu
  portIn: "SSL V-MIDI Port 1 Source"
  portOut: "SSL V-MIDI Port 1 Destination"
  slots: 8                  # 1 for a UF1
touch:
  ignore_feedback_ms: 200
strips:
  - { fader: Ch01_Fader, mute: Ch01_Mute, solo: Ch01_Solo, label: "Lead Vox" }
  # label_ctl: SomeTextControl   (use instead of label: to follow a Q-SYS text control)
```

Notes:

- Use `#` to comment out a line. Use spaces only, never tabs.
- `banks:` is optional. Leave it out when everything fits on one bank.
- There is no `meter` support yet. The mixer's meters are drawn from signal level and are not readable as a named control. Leave `meter` off every strip.
- `label` must be 7 characters or fewer for the scribble strip.

## Running

```
node bridge.js show.yaml
```

With raw QRC and MIDI logging (empty polls are filtered out):

```
DEBUG=1 node bridge.js show.yaml 2>&1 | tee log.txt
```

## How touch handling works

The UF8's touch sensor can bounce (touch, release, touch within about 20 ms), and the surface reports its own fader position as soon as it is touched. The bridge handles this so a touch never overwrites Q-SYS:

- Touch-down starts a per-slot "touched" state. A quick release then re-touch cancels the pending release.
- The first fader report after touch-down is treated as the resting position and is not forwarded. Movement past a small threshold starts forwarding.
- While touched, Q-SYS feedback for that fader is ignored so the motor does not fight the operator.
- On release, the final position is sent to the surface right away so it does not drive back to an old value. A short settle window then ignores late Q-SYS echoes of the drag.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Polls arrive but `Changes` is always empty | Control names do not exist. `ChangeGroup.AddControl` accepts unknown names. Look for `UnknownControls` in the debug log |
| `control '...' does not exist` | A name in `show.yaml` (including `heartbeat_ctl`) is not a reachable named control |
| `QRC lost, retrying` loop | The Core is not serving QRC. After a redundancy failover, point `core:` at the active Core |
| Surface stays dark or its fader snaps to the bottom | The Logic profile is not assigned to a layer on the UF page, or the wrong layer is active |
| No `MIDI in` lines | Wrong `portIn`, or another app holds the port |
| Motor moves back briefly after release | Old build without the immediate release write, or stale Q-SYS echoes being applied |
| Q-SYS value jumps on touch | Old build forwarding the touch-down position report |
| `sysex commands should be an array` | `easymidi` takes sysex as a plain array, not an object |

## Unverified or open items

- `Control.Set` with `Position` worked on named controls in testing, but it is not something I confirmed in Q-SYS documentation.
- The `StatusGet` reply format used by the failover check should be confirmed against your Core.
- The UF8 did not answer an MCU device query, so no handshake is implemented.

## To do

- Dual-Core failover (rotate between Cores and only use one reporting `Active`)
- Soft keys with a `press` action to trigger named controls
- Meters, once a readable level control exists in the design
- Banking beyond one bank of strips

