// Q-SYS QRC client: JSON-RPC 2.0 over TCP 1710, null-terminated messages.
// Takes one Core or a list (a redundant pair). Only a Core reporting State "Active" is used;
// if it drops or stops being Active, the client rotates to the next one and replays its change groups.
import net from 'node:net';
import { EventEmitter } from 'node:events';

const ts = () => new Date().toISOString().slice(11, 23);

export class QRC extends EventEmitter {
  constructor({ host, port = 1710, user, pass, connectTimeoutMs = 3000, retryMs = 1500 }) {
    super();
    Object.assign(this, { port, user, pass, connectTimeoutMs, retryMs });
    this.hosts = [].concat(host);
    this.hostIdx = 0;
    this.nextId = 1;
    this.pending = new Map();
    this.groups = new Map();   // id -> {names, rate}, replayed on every (re)connect
    this.ready = false;
    this.activeHost = null;
  }

  connect() {
    const host = this.hosts[this.hostIdx];
    const sock = net.connect({ host, port: this.port });
    this.sock = sock;
    this.buf = '';
    this.ready = false;
    sock.setEncoding('utf8');
    sock.setTimeout(this.connectTimeoutMs);   // covers an unreachable host and a stalled handshake

    sock.on('timeout', () => {
      if (!this.ready) { console.warn(`${host}: no response in ${this.connectTimeoutMs} ms, trying next Core`); sock.destroy(); }
    });

    sock.on('connect', async () => {
      try {
        if (this.user) await this.call('Logon', { User: this.user, Password: this.pass });
        // A standby or idle Core accepts connections but is not running the design
        const st = await this.call('StatusGet', 0).catch(() => null);
        if (st?.State && st.State !== 'Active') {
          console.warn(`${host} reports ${st.State}, trying next Core`);
          return sock.destroy();
        }
        if (sock !== this.sock) return;
        sock.setTimeout(0);
        this.ready = true;
        this.activeHost = host;
        for (const [id, g] of this.groups) await this._startGroup(id, g);
        this.keepAlive = setInterval(() => this._send({ jsonrpc: '2.0', method: 'NoOp', params: {} }), 20000);
        this.emit('ready', host);
      } catch (e) {
        if (e.message !== 'connection closed') console.error(`${host}:`, e.message);
        sock.destroy();
      }
    });

    sock.on('data', (chunk) => {
      this.buf += chunk;
      let i;
      while ((i = this.buf.indexOf('\0')) >= 0) {
        const raw = this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 1);
        if (!raw.trim()) continue;
        try { this._handle(JSON.parse(raw)); } catch (e) { console.error('bad QRC message:', e.message); }
      }
    });

    sock.on('error', (e) => console.error(`QRC socket error (${host}):`, e.code || e.message));

    sock.on('close', () => {
      if (sock !== this.sock) return;
      clearInterval(this.keepAlive);
      for (const p of this.pending.values()) p.reject(new Error('connection closed'));
      this.pending.clear();
      const wasReady = this.ready;
      this.ready = false;
      if (wasReady) this.emit('disconnected');
      // with a pair, always try the other Core next; it only gets used if it reports Active
      if (this.hosts.length > 1) this.hostIdx = (this.hostIdx + 1) % this.hosts.length;
      setTimeout(() => this.connect(), wasReady ? 500 : this.retryMs);
    });
  }

  _send(obj) {
    if (process.env.DEBUG) console.log(ts(), '>>', JSON.stringify(obj));
    this.sock?.writable && this.sock.write(JSON.stringify(obj) + '\0');
  }

  call(method, params) {
    if (!this.sock?.writable) return Promise.reject(new Error('not connected'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this._send({ jsonrpc: '2.0', id, method, params });
    });
  }

  _handle(msg) {
    const emptyPoll = msg.method === 'ChangeGroup.Poll' && !msg.params?.Changes?.length;
    if (process.env.DEBUG && !emptyPoll) console.log(ts(), '<<', JSON.stringify(msg));

    if (msg.method === 'EngineStatus') {
      // the connected Core stopped being Active (failover happened): move to the other one
      if (this.ready && msg.params?.State && msg.params.State !== 'Active') {
        console.warn(`${this.activeHost} is now ${msg.params.State}, switching Core`);
        this.sock.destroy();
      }
      return;
    }

    const poll = msg.method === 'ChangeGroup.Poll' ? msg.params : msg.result?.Changes ? msg.result : null;
    if (poll) {
      for (const c of poll.Changes) this.emit('change', poll.Id, c);
      if (msg.id == null) return;
    }
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
  }

  // Register a change group. rate is seconds between polls (0.05 = 20 Hz).
  async group(id, names, rate) {
    const g = { names, rate };
    this.groups.set(id, g);
    if (this.ready) await this._startGroup(id, g);
  }

  async _startGroup(id, { names, rate }) {
    // Clear fails if the group doesn't exist yet, which is normal on a fresh Core
    try { await this.call('ChangeGroup.Clear', { Id: id }); } catch {}
    if (!names.length) return;
    const r = await this.call('ChangeGroup.AddControl', { Id: id, Controls: names });
    if (r?.UnknownControls?.length) console.warn(`[${id}] unknown controls:`, r.UnknownControls.join(', '));
    await this.call('ChangeGroup.AutoPoll', { Id: id, Rate: rate });
  }

  // While no Core is connected these are dropped quietly, so a surface being moved doesn't flood the log
  setPosition(name, position) {
    return this.ready ? this.call('Control.Set', { Name: name, Position: position }) : Promise.resolve(null);
  }
  setValue(name, value) {
    return this.ready ? this.call('Control.Set', { Name: name, Value: value }) : Promise.resolve(null);
  }
}
