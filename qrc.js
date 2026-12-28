// Minimal Q-SYS QRC client: JSON-RPC 2.0 over TCP 1710, null-terminated messages.
import net from 'node:net';
import { EventEmitter } from 'node:events';

const ts = () => new Date().toISOString().slice(11, 23);

export class QRC extends EventEmitter {
  constructor({ host, port = 1710, user, pass }) {
    super();
    Object.assign(this, { host, port, user, pass });
    this.nextId = 1;
    this.pending = new Map();
    this.groups = new Map(); // id -> {names, rate}, replayed on reconnect
  }

  connect() {
    this.buf = '';
    this.sock = net.connect(this.port, this.host);
    this.sock.setEncoding('utf8');

    this.sock.on('connect', async () => {
      try {
        if (this.user) await this.call('Logon', { User: this.user, Password: this.pass });
        for (const [id, g] of this.groups) await this._startGroup(id, g);
        // Core drops idle sockets, so keep it alive
        this.keepAlive = setInterval(() => this._send({ jsonrpc: '2.0', method: 'NoOp', params: {} }), 20000);
        this.emit('ready');
      } catch (e) { this.emit('error', e); }
    });

    this.sock.on('data', (chunk) => {
      this.buf += chunk;
      let i;
      while ((i = this.buf.indexOf('\0')) >= 0) {
        const raw = this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 1);
        if (raw.trim()) this._handle(JSON.parse(raw));
      }
    });

    const retry = () => {
      clearInterval(this.keepAlive);
      this.emit('disconnected');
      setTimeout(() => this.connect(), 2000);
    };
    //this.sock.on('error', () => {});
    this.sock.on('error', (e) => console.error('QRC socket error:', e.code || e.message));
    this.sock.on('close', retry);
  }

  //_send(obj) { this.sock?.writable && this.sock.write(JSON.stringify(obj) + '\0'); }
  
	_send(obj) {
    if (process.env.DEBUG) console.log(ts(), '>>', JSON.stringify(obj));
    this.sock?.writable && this.sock.write(JSON.stringify(obj) + '\0');
  }

  call(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this._send({ jsonrpc: '2.0', id, method, params });
    });
  }

  _handle(msg) {
  
  const emptyPoll = msg.method === 'ChangeGroup.Poll' && !msg.params?.Changes?.length;
    if (process.env.DEBUG && !emptyPoll) console.log(ts(), '<<', JSON.stringify(msg));
    // AutoPoll results arrive as ChangeGroup.Poll messages (verify shape on your firmware)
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
    if (this.sock?.writable) await this._startGroup(id, g);
  }

  async _startGroup(id, { names, rate }) {
    //await this.call('ChangeGroup.Clear', { Id: id });
    // Clear fails if the group doesn't exist yet (first run), which is fine
   try { await this.call('ChangeGroup.Clear', { Id: id }); } catch {}
   if (!names.length) return;
   await this.call('ChangeGroup.AddControl', { Id: id, Controls: names });
     await this.call('ChangeGroup.AutoPoll', { Id: id, Rate: rate });
    //if (names.length) await this.call('ChangeGroup.AddControl', { Id: id, Controls: names });
    //await this.call('ChangeGroup.AutoPoll', { Id: id, Rate: rate });
  }

  // VERIFY FIRST: Position on Control.Set. If your firmware only accepts Value,
  // convert position -> dB with the strip's fader_scale (or use Component.Set).
  setPosition(name, position) { return this.call('Control.Set', { Name: name, Position: position }); }
  setValue(name, value) { return this.call('Control.Set', { Name: name, Value: value }); }
}
