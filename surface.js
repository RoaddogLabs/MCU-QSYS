// One MCU surface (one SSL layer = one V-MIDI port pair) mapped to a list of Q-SYS strips.
// All touch, release and feedback state is per surface, so layers never interfere.

export function createSurface({ name, mcu, strips, qrc, slots = 8, holdMs = 200, buttons = [] }) {
  const list = strips.slice(0, slots);
  const touched = new Set();          // slots with a finger on the fader
  const baseline = new Map();         // slot -> first position reported after touch-down
  const moved = new Set();            // slots that have travelled since touch-down
  const lastSent = new Map();         // fader control -> last position this touch sent to Q-SYS
  const releaseTimers = new Map();    // slot -> pending release timer (cancelled by a touch bounce)
  const settleUntil = new Map();      // slot -> ignore Q-SYS fader echoes until this time
  const cache = new Map();            // control name -> last known {Position, Value, String}
  const owned = new Set(list.flatMap((s) => [s.fader, s.mute, s.solo, s.label_ctl].filter(Boolean)));

  const slotOf = (ctl, key) => list.findIndex((s) => s[key] === ctl);
  const labelFor = (st) => cache.get(st.label_ctl)?.String ?? st.label ?? '';

  function drawSlot(slot) {
    const st = list[slot];
    if (!st) return;
    const pos = cache.get(st.fader)?.Position;
    if (pos != null && !touched.has(slot)) mcu.setFader(slot, pos);   // never drive a fader we have no value for
    mcu.setLED('mute', slot, !!cache.get(st.mute)?.Value);
    mcu.setLED('solo', slot, !!cache.get(st.solo)?.Value);
    mcu.setScribble(slot, labelFor(st));
  }

  const drawAll = () => list.forEach((_, s) => drawSlot(s));

  // ---- Q-SYS -> surface ----
  function onChange(c) {
    if (!owned.has(c.Name)) return;
    let s = slotOf(c.Name, 'fader');
    if (s >= 0) {
      if (touched.has(s)) return;                       // don't fight the operator, and don't cache a stale echo
      cache.set(c.Name, c);
      if (Date.now() < (settleUntil.get(s) ?? 0)) return;   // late echo of a drag that just ended
      mcu.setFader(s, c.Position);
      return;
    }
    cache.set(c.Name, c);
    if ((s = slotOf(c.Name, 'mute')) >= 0) mcu.setLED('mute', s, !!c.Value);
    else if ((s = slotOf(c.Name, 'solo')) >= 0) mcu.setLED('solo', s, !!c.Value);
    else if ((s = slotOf(c.Name, 'label_ctl')) >= 0) mcu.setScribble(s, c.String ?? '');
  }

  // ---- surface -> Q-SYS ----
  mcu.on('touch', (slot, down) => {
    clearTimeout(releaseTimers.get(slot));              // a touch bounce cancels the pending release
    const st = list[slot];
    if (down) {
      touched.add(slot); baseline.delete(slot); moved.delete(slot);
      if (st) lastSent.delete(st.fader);                // forget any position from an earlier touch
      return;
    }
    // Finger lifted: tell the surface where the fader is right now so it doesn't drive back to an old value
    const p0 = st && lastSent.get(st.fader);
    if (p0 != null) mcu.setFader(slot, p0);
    releaseTimers.set(slot, setTimeout(() => {
      touched.delete(slot);
      const pos = st && (lastSent.get(st.fader) ?? cache.get(st.fader)?.Position);
      if (pos != null) {
        mcu.setFader(slot, pos);
        settleUntil.set(slot, Date.now() + 300);
      }
    }, holdMs));
  });

  mcu.on('fader', (slot, pos) => {
    const st = list[slot];
    if (!st || !touched.has(slot)) return;
    if (!baseline.has(slot)) { baseline.set(slot, pos); return; }   // touch-down report, not a move
    if (!moved.has(slot)) {
      if (Math.abs(pos - baseline.get(slot)) < 0.004) return;        // still just resting a finger
      moved.add(slot);
    }
    lastSent.set(st.fader, pos);
    cache.set(st.fader, { ...cache.get(st.fader), Position: pos });
    qrc.setPosition(st.fader, pos).catch(console.error);
  });

  mcu.on('button', (kind, slot) => {
    const ctl = list[slot]?.[kind];                     // 'mute' and 'solo' map to the strip's controls
    if (!ctl) return;
    qrc.setValue(ctl, cache.get(ctl)?.Value ? 0 : 1).catch(console.error);
  });

  mcu.on('key', (note) => {
    const b = buttons.find((x) => x.note === note);
    if (b && (b.action === 'press' || b.action === 'recall_snapshot')) {
      qrc.setValue(b.target, 1).catch(console.error);
    }
  });

  // The surface can be dark until first touched, so redraw when it wakes up
  let lastActivity = 0;
  mcu.on('activity', () => {
    const now = Date.now();
    const wasIdle = now - lastActivity > 10000;
    lastActivity = now;
    if (wasIdle) setTimeout(drawAll, 150);
  });

  // Push the full state to the surface now and a few more times while it settles
  function redraw() {
    drawAll();
    for (const ms of [300, 1000, 2500]) setTimeout(drawAll, ms);
  }

  return { name, controls: () => [...owned], onChange, redraw, drawAll };
}
