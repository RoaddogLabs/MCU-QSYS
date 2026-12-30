// Run: node qrc.test.mjs   (uses fake Cores on 127.0.0.x, no hardware needed)
import net from 'node:net';
import assert from 'node:assert/strict';
import { QRC } from './qrc.js';

const PORT = 17100;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const once = (em, ev, ms = 8000) => new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error(`timeout waiting for ${ev}`)), ms);
  em.once(ev, (...a) => { clearTimeout(t); res(a); });
});

function mockCore(host, initialState) {
  const core = { host, state: initialState, conns: new Set(), seen: [] };
  const send = (c, o) => c.writable && c.write(JSON.stringify(o) + '\0');
  core.server = net.createServer((c) => {
    core.conns.add(c); c.setEncoding('utf8'); let buf = '';
    send(c, { jsonrpc: '2.0', method: 'EngineStatus', params: { State: core.state } });
    c.on('data', (d) => {
      buf += d; let i;
      while ((i = buf.indexOf('\0')) >= 0) {
        const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
        if (m.method !== 'NoOp') core.seen.push(m.method);
        if (m.method === 'StatusGet') send(c, { jsonrpc: '2.0', id: m.id, result: { State: core.state } });
        else if (m.method === 'ChangeGroup.Clear') send(c, { jsonrpc: '2.0', id: m.id, error: { code: 6, message: 'Change group does not exist' } });
        else if (m.method) send(c, { jsonrpc: '2.0', id: m.id, result: true });
      }
    });
    c.on('close', () => core.conns.delete(c));
    c.on('error', () => {});
  });
  core.start = () => new Promise((r) => core.server.listen(PORT, host, r));
  core.stop = () => new Promise((r) => { core.conns.forEach((c) => c.destroy()); core.server.close(() => r()); });
  core.announce = (state) => { core.state = state; core.conns.forEach((c) => send(c, { jsonrpc: '2.0', method: 'EngineStatus', params: { State: state } })); };
  return core;
}

const mk = (hosts) => new QRC({ host: hosts, port: PORT, connectTimeoutMs: 500, retryMs: 100 });
let pass = 0; const ok = (n) => { pass++; console.log('ok -', n); };

// 1: standby Core is skipped, active Core is used, groups are registered on it
{
  const a = mockCore('127.0.0.2', 'Standby'), b = mockCore('127.0.0.3', 'Active');
  await a.start(); await b.start();
  const q = mk(['127.0.0.2', '127.0.0.3']);
  await q.group('main', ['X'], 0.05);          // registered before connect, replayed on ready
  q.connect();
  const [host] = await once(q, 'ready');
  assert.equal(host, '127.0.0.3');
  assert.ok(a.seen.includes('StatusGet') && !a.seen.includes('ChangeGroup.AddControl'));
  assert.ok(b.seen.includes('ChangeGroup.AddControl'));
  ok('standby skipped, active Core used, groups replayed');

  // 2: active Core dies, the other becomes Active: client moves over and replays groups
  a.state = 'Active';
  const dc = once(q, 'disconnected'); const rd = once(q, 'ready');
  await b.stop();
  await dc;
  const [host2] = await rd;
  assert.equal(host2, '127.0.0.2');
  assert.ok(a.seen.includes('ChangeGroup.AddControl'));
  ok('failover on connection loss');

  // 3: connected Core reports it is no longer Active: client switches without a socket drop
  const b2 = mockCore('127.0.0.3', 'Active'); await b2.start();
  const rd3 = once(q, 'ready');
  a.announce('Standby');
  const [host3] = await rd3;
  assert.equal(host3, '127.0.0.3');
  ok('switches when the connected Core stops being Active');

  // 4: control writes during an outage are dropped quietly
  await b2.stop(); await a.stop();
  await once(q, 'disconnected');
  assert.equal(await q.setPosition('X', 0.5), null);
  ok('writes while disconnected resolve quietly');
  q.sock.destroy();
  q.connect = () => {};
}
// 5: dead first address (nothing listening) is skipped
{
  const b = mockCore('127.0.0.3', 'Active'); await b.start();
  const q = mk(['127.0.0.9', '127.0.0.3']);
  q.connect();
  const [host] = await once(q, 'ready');
  assert.equal(host, '127.0.0.3');
  ok('unreachable Core skipped');
  q.connect = () => {}; q.sock.destroy(); await b.stop();
}
// 6: a single Core still reconnects after a drop
{
  const b = mockCore('127.0.0.3', 'Active'); await b.start();
  const q = mk('127.0.0.3');
  q.connect(); await once(q, 'ready');
  const rd = once(q, 'ready');
  b.conns.forEach((c) => c.destroy());
  await rd;
  ok('single Core reconnects');
  q.connect = () => {}; q.sock.destroy(); await b.stop();
}
console.log(`\n${pass} checks passed`);
process.exit(0);
