import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import { createSurface } from './surface.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function mockMcu() {
  const m = new EventEmitter(); m.log = [];
  for (const k of ['setFader', 'setLED', 'setScribble']) m[k] = (...a) => m.log.push([k, ...a]);
  return m;
}
function mockQrc() { const q = { sets: [] };
  q.setPosition = async (n, p) => q.sets.push(['pos', n, p]);
  q.setValue = async (n, v) => q.sets.push(['val', n, v]);
  return q; }
const faders = (m) => m.log.filter((l) => l[0] === 'setFader');
const strips1 = [{ fader: 'A_F', mute: 'A_M', solo: 'A_S', label: 'One' }, { fader: 'B_F', mute: 'B_M' }];
const strips2 = [{ fader: 'C_F', mute: 'C_M' }];
let pass = 0; const ok = (n) => { pass++; console.log('ok -', n); };

// 1: Q-SYS change moves only the owning layer's motor
{
  const m1 = mockMcu(), m2 = mockMcu(), q = mockQrc();
  const s1 = createSurface({ name: 'l1', mcu: m1, strips: strips1, qrc: q, holdMs: 20 });
  const s2 = createSurface({ name: 'l2', mcu: m2, strips: strips2, qrc: q, holdMs: 20 });
  const c = { Name: 'C_F', Position: 0.4 };
  s1.onChange(c); s2.onChange(c);
  assert.equal(faders(m1).length, 0); assert.deepEqual(faders(m2), [['setFader', 0, 0.4]]);
  ok('layer isolation');
}
// 2: redraw never drives a fader with no known value
{
  const m = mockMcu(); const s = createSurface({ name: 'l', mcu: m, strips: strips1, qrc: mockQrc() });
  s.drawAll();
  assert.equal(faders(m).length, 0);
  assert.deepEqual(m.log.find((l) => l[0] === 'setScribble'), ['setScribble', 0, 'One']);
  ok('no fader write before first poll, label still drawn');
}
// 3: touch without moving does not change Q-SYS, and release confirms the Q-SYS value
{
  const m = mockMcu(), q = mockQrc(); const s = createSurface({ name: 'l', mcu: m, strips: strips1, qrc: q, holdMs: 20 });
  s.onChange({ Name: 'A_F', Position: 0.24 }); m.log.length = 0;
  m.emit('touch', 0, true); m.emit('fader', 0, 0.62);    // stale resting position reported at touch-down
  m.emit('touch', 0, false);
  await sleep(40);
  assert.equal(q.sets.length, 0);
  assert.deepEqual(faders(m).at(-1), ['setFader', 0, 0.24]);
  ok('touch alone keeps Q-SYS value, release restores motor');
}
// 4: a drag forwards positions; release writes the final one with no stale value in between
{
  const m = mockMcu(), q = mockQrc(); const s = createSurface({ name: 'l', mcu: m, strips: strips1, qrc: q, holdMs: 20 });
  s.onChange({ Name: 'A_F', Position: 0.24 }); m.log.length = 0;
  m.emit('touch', 0, true); m.emit('fader', 0, 0.20);
  for (const p of [0.30, 0.45, 0.60]) m.emit('fader', 0, p);
  s.onChange({ Name: 'A_F', Position: 0.30 });            // laggy echo mid-drag must be ignored
  assert.equal(faders(m).length, 0);
  assert.deepEqual(q.sets.map((x) => x[2]), [0.30, 0.45, 0.60]);
  m.emit('touch', 0, false);
  assert.deepEqual(faders(m).at(-1), ['setFader', 0, 0.60]);   // immediate, before the timer
  await sleep(40);
  s.onChange({ Name: 'A_F', Position: 0.45 });            // late echo inside settle window ignored
  assert.deepEqual(faders(m).filter((f) => f[2] === 0.45), []);
  ok('drag forwards, ignores mid-drag and late echoes, release confirms final');
}
// 5: touch bounce keeps the touch alive
{
  const m = mockMcu(), q = mockQrc(); const s = createSurface({ name: 'l', mcu: m, strips: strips1, qrc: q, holdMs: 40 });
  s.onChange({ Name: 'A_F', Position: 0.24 });
  m.emit('touch', 0, true); m.emit('fader', 0, 0.24);
  m.emit('touch', 0, false); await sleep(10); m.emit('touch', 0, true);   // bounce
  await sleep(60);
  m.emit('fader', 0, 0.70); m.emit('fader', 0, 0.75);
  assert.deepEqual(q.sets.map((x) => x[2]), [0.75]);       // 0.70 is the new resting baseline after the bounce
  ok('touch bounce does not drop the drag');
}
// 6: stale lastSent from an earlier drag is not replayed after a Designer move
{
  const m = mockMcu(), q = mockQrc(); const s = createSurface({ name: 'l', mcu: m, strips: strips1, qrc: q, holdMs: 20 });
  s.onChange({ Name: 'A_F', Position: 0.24 });
  m.emit('touch', 0, true); m.emit('fader', 0, 0.2); m.emit('fader', 0, 0.5); m.emit('touch', 0, false); await sleep(40);
  await sleep(300);
  s.onChange({ Name: 'A_F', Position: 0.9 });              // moved in Designer
  m.log.length = 0;
  m.emit('touch', 0, true); m.emit('fader', 0, 0.5); m.emit('touch', 0, false); await sleep(40);
  assert.deepEqual(faders(m).at(-1), ['setFader', 0, 0.9]);
  ok('release after a Designer move goes to the current Q-SYS value');
}
// 7: mute button toggles from cached state; unknown buttons ignored
{
  const m = mockMcu(), q = mockQrc(); const s = createSurface({ name: 'l', mcu: m, strips: strips1, qrc: q });
  s.onChange({ Name: 'A_M', Value: 1 });
  m.emit('button', 'mute', 0); m.emit('button', 'solo', 1); m.emit('button', 'select', 0);
  assert.deepEqual(q.sets, [['val', 'A_M', 0]]);
  ok('mute toggles, strips without solo/select ignored');
}
// 8: configured key presses a named control
{
  const m = mockMcu(), q = mockQrc();
  createSurface({ name: 'l', mcu: m, strips: strips1, qrc: q, buttons: [{ note: 94, action: 'press', target: 'Scene_1' }] });
  m.emit('key', 94); m.emit('key', 1);
  assert.deepEqual(q.sets, [['val', 'Scene_1', 1]]);
  ok('key press action');
}
console.log(`\n${pass} checks passed`);
process.exit(0);
