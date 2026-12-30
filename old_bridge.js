// Usage: node bridge.js show.yaml
import fs from 'node:fs';
import yaml from 'js-yaml';
import { QRC } from './qrc.js';
import { MCU } from './mcu.js';


const show = yaml.load(fs.readFileSync(process.argv[2], 'utf8'));
const SLOTS = show.surface.slots ?? 8;
const strips = show.strips;
const bankCtl = show.banks?.state_ctl;
const holdMs = show.touch?.ignore_feedback_ms ?? 150;

const qrc = new QRC({ host: show.core, user: show.user, pass: show.pass });
const mcu = new MCU(show.surface);

let bank = 0;
const touched = new Set();       // slots currently touched
const settleUntil = new Map();   // slot -> time before which Q-SYS echoes are ignored
const releaseTimers = new Map();   // slot -> pending release timer
const baseline = new Map();      // slot -> first position reported after touch-down
const moved = new Set();         // slots where the fader has travelled since touch-down
const lastSent = new Map();      // control name -> last value we wrote (echo suppression)
const cache = new Map();         // control name -> last known {Position, Value, String}

const stripAt = (slot) => strips[bank * SLOTS + slot];
const slotOf = (ctlName, key) => {
  for (let s = 0; s < SLOTS; s++) if (stripAt(s)?.[key] === ctlName) return s;
  return -1;
};



function drawSlot(slot) {
  const st = stripAt(slot);
  if (!st) { mcu.setFader(slot, 0); mcu.setScribble(slot, ''); return; }
  if (!touched.has(slot)) mcu.setFader(slot, cache.get(st.fader)?.Position ?? 0);
  mcu.setLED('mute', slot, !!cache.get(st.mute)?.Value);
  mcu.setLED('solo', slot, !!cache.get(st.solo)?.Value);
  mcu.setScribble(slot, cache.get(st.label_ctl)?.String ?? st.label ?? '');
}

function drawLabels() {
  for (let s = 0; s < SLOTS; s++) {
    const st = stripAt(s);
    mcu.setScribble(s, st ? (cache.get(st.label_ctl)?.String ?? st.label ?? '') : '');
  }
}

function drawAll() {
  for (let s = 0; s < SLOTS; s++) drawSlot(s);
}

const maxBank = () => Math.max(0, Math.ceil(strips.length / SLOTS) - 1);

function setBank(n, fromQsys = false) {
  n = Math.min(Math.max(0, n), maxBank());
  if (n === bank) return;
  bank = n;
  touched.clear(); baseline.clear(); moved.clear();   // a held fader doesn't carry across banks
  drawLabels();
  drawAll();
  if (bankCtl && !fromQsys) qrc.setValue(bankCtl, bank).catch(console.error);  // keep Q-SYS in step
}
let lastActivity = 0;
mcu.on('activity', () => {
  const now = Date.now();
  const wasIdle = now - lastActivity > 10000;
  lastActivity = now;
  if (wasIdle) { mcu.query(); setTimeout(() => { drawLabels(); drawAll(); }, 150); }
});

async function rebuildGroups() {
  const all = strips.flatMap((s) => [s.fader, s.mute, s.solo, s.label_ctl].filter(Boolean));
  await qrc.group('main', [...all, bankCtl].filter(Boolean), show.poll ?? 0.05);
  // meters: visible strips only, faster poll
  const vis = [...Array(SLOTS).keys()].map(stripAt).filter(Boolean).map((s) => s.meter).filter(Boolean);
  await qrc.group('meters', vis, 0.05);
}

// ---- Q-SYS -> surface ----
qrc.on('change', (group, c) => {
  if (group === 'meters') {
    const s = slotOf(c.Name, 'meter');
    if (s >= 0) mcu.setMeter(s, c.Position ?? 0);
    return;
  }
  const fs = slotOf(c.Name, 'fader');
  if (!(fs >= 0 && touched.has(fs))) cache.set(c.Name, c);
  if (c.Name === bankCtl) {
    setBank(Math.round(c.Value), true);
    return;
  }
  let s;
  if ((s = slotOf(c.Name, 'fader')) >= 0) {
    if (touched.has(s) || Date.now() < (settleUntil.get(s) ?? 0) || lastSent.get(c.Name) === c.Position) return;
    mcu.setFader(s, c.Position);
  } else if ((s = slotOf(c.Name, 'mute')) >= 0) mcu.setLED('mute', s, !!c.Value);
  else if ((s = slotOf(c.Name, 'solo')) >= 0) mcu.setLED('solo', s, !!c.Value);
  else if ((s = slotOf(c.Name, 'label_ctl')) >= 0) mcu.setScribble(s, c.String);
});

// ---- surface -> Q-SYS ----
mcu.on('touch', (slot, down) => {
  clearTimeout(releaseTimers.get(slot));       // a bounce cancels the pending release
  if (down) {
    touched.add(slot); baseline.delete(slot); moved.delete(slot);
  } else {
    // tell the surface immediately where the fader physically is, so it doesn't drive back to the old host value
    const st0 = stripAt(slot);
    const p0 = st0 && lastSent.get(st0.fader);
    if (p0 != null) mcu.setFader(slot, p0);

    releaseTimers.set(slot, setTimeout(() => {
      touched.delete(slot);
      const st = stripAt(slot);
      const pos = st && (lastSent.get(st.fader) ?? cache.get(st.fader)?.Position);
      if (pos != null) {
        mcu.setFader(slot, pos);
        settleUntil.set(slot, Date.now() + 300);
      }

    }, holdMs));
  }
});

mcu.on('fader', (slot, pos) => {
  const st = stripAt(slot);
  if (!st || !touched.has(slot)) return;
  if (!baseline.has(slot)) { baseline.set(slot, pos); return; }   // touch-down report, not a move
  if (!moved.has(slot)) {
    if (Math.abs(pos - baseline.get(slot)) < 0.004) return;
    moved.add(slot);
  }
  lastSent.set(st.fader, pos);
  cache.set(st.fader, { ...cache.get(st.fader), Position: pos });  // so release never snaps to a stale value
  qrc.setPosition(st.fader, pos).catch(console.error);
});

mcu.on('button', (kind, slot) => {
  const st = stripAt(slot);
  const name = st?.[kind];
  if (!name) return;
  qrc.setValue(name, cache.get(name)?.Value ? 0 : 1).catch(console.error);
});

mcu.on('key', (note) => {
  const b = show.buttons?.find((x) => x.note === note);
  if (b?.action === 'recall_snapshot') qrc.setValue(b.target, 1);
  if (b?.action === 'press') qrc.setValue(b.target, 1).catch(console.error);
  if (b?.action === 'bank_up') setBank(bank + 1);
  if (b?.action === 'bank_down') setBank(bank - 1);
});

// ---- lifecycle ----

qrc.on('ready', async () => {
  console.log('QRC connected');
    const names = [...new Set([bankCtl, ...strips.flatMap((s) =>
      [s.fader, s.mute, s.solo, s.meter, s.label_ctl].filter(Boolean))].filter(Boolean))];
    const res = await qrc.call('Control.Get', names);
    for (const r of res) {
      if (r.Error || r.Value === undefined) console.warn('MISSING control:', r.Name, r.Error ?? '');
    }
  await rebuildGroups(); // initial poll delivers a full state dump, which redraws the surface
  drawLabels();
  mcu.query();
  for (const ms of [300, 1000, 2500]) setTimeout(drawAll, ms);
});

qrc.on('disconnected', () => console.log('QRC lost, retrying'));

qrc.on('error', console.error);

// heartbeat so the design can alarm if the bridge goes quiet
if (show.heartbeat_ctl) {
  let n = 0;
  setInterval(() => qrc.setValue(show.heartbeat_ctl, (n = (n + 1) % 1000)).catch(() => {}), 2000);
}

qrc.connect();
