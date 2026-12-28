// Mackie Control (MCU) driver via easymidi. Emits slot-based events (0-7).
// Note map: rec 0x00, solo 0x08, mute 0x10, select 0x18, fader touch 0x68 (all +slot)
import easymidi from 'easymidi';
import { EventEmitter } from 'node:events';

const ts = () => new Date().toISOString().slice(11, 23);
const BASE = { rec: 0x00, solo: 0x08, mute: 0x10, select: 0x18 };
const TOUCH = 0x68;

export class MCU extends EventEmitter {
  constructor({ port, portIn = port, portOut = port }) {
    super();
    this.inp = new easymidi.Input(portIn);
    this.out = new easymidi.Output(portOut);
    this.inp.on('message', () => this.emit('activity'));
    if (process.env.DEBUG) this.inp.on('message', (m) => console.log(ts(), 'MIDI in', JSON.stringify(m)));

    this.inp.on('pitch', (m) => {
      if (m.channel < 8) this.emit('fader', m.channel, m.value / 16383);
    });

    this.inp.on('noteon', (m) => {
      const n = m.note, down = m.velocity > 0;
      if (n >= TOUCH && n < TOUCH + 8) return this.emit('touch', n - TOUCH, down);
      if (!down) return;
      for (const [kind, base] of Object.entries(BASE)) {
        if (n >= base && n < base + 8) return this.emit('button', kind, n - base);
      }
      this.emit('key', n); // transport, soft keys, bank buttons, etc.
    });
  }

  setFader(slot, pos) {
  if (process.env.DEBUG) console.log(ts(), 'MIDI out fader', slot, pos);
    this.out.send('pitch', { channel: slot, value: Math.round(Math.min(1, Math.max(0, pos)) * 16383) });

  }

  // MCU device query: asks the surface to announce itself
  query() {
    if (process.env.DEBUG) console.log(ts(), 'MIDI out query');
    this.out.send('sysex', [0xf0, 0x00, 0x00, 0x66, 0x14, 0x00, 0xf7]);
  }
  setLED(kind, slot, on) {
    this.out.send('noteon', { channel: 0, note: BASE[kind] + slot, velocity: on ? 127 : 0 });
  }

  // 7 chars per strip; top line offset 0x00, bottom line 0x38
  setScribble(slot, text, line = 0) {
    const bytes = [...text.padEnd(7).slice(0, 7)].map((c) => c.charCodeAt(0) & 0x7f);
    const offset = (line ? 0x38 : 0x00) + slot * 7;
    this.out.send('sysex', [0xf0, 0x00, 0x00, 0x66, 0x14, 0x12, offset, ...bytes, 0xf7]);
  }

  // level 0..1 -> MCU meter 0..12 via channel pressure: (slot << 4) | level
  setMeter(slot, level) {
    const v = Math.round(Math.min(1, Math.max(0, level)) * 12);
    this.out.send('channel aftertouch', { channel: 0, pressure: (slot << 4) | v });
  }
}
