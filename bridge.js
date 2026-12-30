// Usage: node bridge.js show.yaml
import fs from 'node:fs';
import yaml from 'js-yaml';
import { QRC } from './qrc.js';
import { MCU } from './mcu.js';
import { createSurface } from './surface.js';

const show = yaml.load(fs.readFileSync(process.argv[2], 'utf8'));

// New format: a `surfaces:` list, one entry per SSL layer.
// Old format (single `surface:` plus `strips:`) still works as one surface.
const defs = show.surfaces ?? [{ name: 'layer1', ...show.surface, strips: show.strips, buttons: show.buttons }];
const holdMs = show.touch?.ignore_feedback_ms ?? 200;

const qrc = new QRC({ host: show.cores ?? show.core, user: show.user, pass: show.pass });

const surfaces = [];
for (const d of defs) {
  if (!d.port && !(d.portIn && d.portOut)) {
    console.error(`surface ${d.name}: no portIn/portOut in show.yaml, skipping it`);
    continue;
  }
  try {
    const mcu = new MCU({ port: d.port, portIn: d.portIn, portOut: d.portOut });
    surfaces.push(createSurface({
      name: d.name, mcu, qrc, strips: d.strips ?? [], slots: d.slots ?? 8, holdMs, buttons: d.buttons ?? [],
    }));
    console.log(`surface ${d.name}: opened ${d.portIn ?? d.port}`);
  } catch (e) {
    // one missing layer (e.g. not assigned in 360) must not take down the others
    console.error(`surface ${d.name}: cannot open MIDI ports (${e.message}), skipping it`);
  }
}
if (!surfaces.length) { console.error('No surfaces could be opened.'); process.exit(1); }

qrc.on('change', (_group, c) => surfaces.forEach((s) => s.onChange(c)));

let firstReady = true;
qrc.on('ready', async () => {
  console.log('QRC connected');
  try {
    if (firstReady) {
      firstReady = false;
      const names = [...new Set(surfaces.flatMap((s) => s.controls()))];
      // check one at a time: one bad name rejects a combined Control.Get
      const missing = [];
      for (const n of names) {
        try { await qrc.call('Control.Get', [n]); } catch { missing.push(n); }
      }
      if (missing.length) console.warn('MISSING controls (not in design):', missing.join(', '));
      await qrc.group('main', names, show.poll ?? 0.05);   // qrc.js replays this itself on reconnect
    }
    surfaces.forEach((s) => s.redraw());
  } catch (e) { console.error('startup failed:', e.message); }
});

qrc.on('disconnected', () => console.log('QRC lost, retrying'));
qrc.on('error', console.error);

// heartbeat so the design can alarm if the bridge goes quiet
if (show.heartbeat_ctl) {
  let n = 0;
  setInterval(() => qrc.setValue(show.heartbeat_ctl, (n = (n + 1) % 1000)).catch(() => {}), 2000);
}

qrc.connect();
