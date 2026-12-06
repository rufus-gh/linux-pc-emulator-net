// Cloud-variable server for the Scratch 486 PC's network card. The packaged project (TurboWarp) connects its cloud
// variables to ws://localhost:9082; this server passes the Ethernet frames in "☁ net_tx" to slirp_helper (which joins
// them to the internet through this computer's connection) and sends the frames coming back in "☁ net_rx".
// Encoding (the project's net_sync procedure): every byte is 3 decimal digits.
//   ☁ net_tx = "1" + 6-digit ack (last net_rx batch Scratch took) + "1" + 6-digit message number + bytes
//   ☁ net_rx = "1" + 6-digit batch number + bytes      (the next batch goes only after this one is acknowledged)
// Bytes are frames, each as a 2-byte length + the frame, the same format slirp_helper and netstack.mjs use on stdin/stdout.
// Only connections from this computer are accepted, and the guest can't reach this computer's own services.
// It can also serve a project file, so turbowarp.org can open it by link (TurboWarp only connects cloud variables
// for projects opened that way, not for ones loaded from a file):
//   https://turbowarp.org/1?project_url=http://localhost:9082/project.sb3&cloud_host=ws://localhost:9082
// Only pages from the origins in ORIGINS may connect or download (default: turbowarp.org, and local files - the
// packaged HTML player), so other websites you visit can't use this bridge.
// usage: node cloud_bridge.mjs [port] [project.sb3]
import http from 'http';
import fs from 'fs';
import crypto from 'crypto';
import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const PORT = Number(process.argv[2] || 9082);
const SB3 = process.argv[3] ? path.resolve(process.argv[3]) : null;
const ORIGINS = (process.env.ORIGINS || 'https://turbowarp.org,null').split(',').map(s => s.trim());
// browsers always send Origin; a request without one comes from a program on this computer
const originOK = (o) => o === undefined || ORIGINS.includes(o);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAX_BATCH = 24000;          // bytes per net_rx batch (72,000 digits)

// The network: slirp_helper (libslirp) if it has been built, else netstack.mjs (plain Node.js, works on Windows too).
// NET=node or NET=slirp picks one.
const SLIRP = path.join(HERE, 'slirp_helper');
const useSlirp = process.env.NET === 'slirp' || (process.env.NET !== 'node' && fs.existsSync(SLIRP));
const helper = useSlirp
  ? spawn(SLIRP, [], { stdio: ['pipe', 'pipe', 'inherit'] })
  : spawn(process.execPath, [path.join(HERE, 'netstack.mjs')], { stdio: ['pipe', 'pipe', 'inherit'] });
helper.on('error', (e) => { console.log('could not start the network helper:', e.message); process.exit(1); });
helper.on('exit', (c) => { console.log('network helper exited', c); process.exit(1); });
let fromNet = Buffer.alloc(0);     // whole frames waiting to go to Scratch
let partial = Buffer.alloc(0);
helper.stdout.on('data', (d) => {
  partial = Buffer.concat([partial, d]);
  let off = 0;
  while (partial.length - off >= 2) {
    const n = partial.readUInt16BE(off);
    if (partial.length - off < 2 + n) break;
    off += 2 + n;
  }
  fromNet = Buffer.concat([fromNet, partial.subarray(0, off)]);
  partial = partial.subarray(off);
  trySend();
});

const stats = { toNetFrames: 0, toNetBytes: 0, fromNetBytes: 0, batches: 0, t0: Date.now() };
let client = null, outSeq = 0, acked = true, lastTxSeq = -1, needSync = true;

function digits(buf) {
  let s = '';
  for (const b of buf) s += b < 10 ? '00' + b : b < 100 ? '0' + b : String(b);
  return s;
}
function trySend() {
  if (!client || !acked || fromNet.length === 0 || needSync) return;
  let n = 0;
  while (n < fromNet.length) {
    const f = 2 + fromNet.readUInt16BE(n);
    if (n > 0 && n + f > MAX_BATCH) break;
    n += f;
  }
  const batch = fromNet.subarray(0, n);
  fromNet = fromNet.subarray(n);
  outSeq = outSeq % 999999 + 1;
  acked = false;
  stats.fromNetBytes += batch.length; stats.batches++;
  if (process.env.TRACE) console.log(`batch ${stats.batches} ${batch.length} bytes at ${((Date.now() - stats.t0) / 1000).toFixed(2)}s`);
  sendJSON(client, { method: 'set', name: '☁ net_rx', value: String(1000000 + outSeq) + digits(batch) });
}
function onSet(name, value) {
  if (name !== '☁ net_tx') return;
  const v = String(value);
  if (v.length < 14) return;
  const ack = Number(v.slice(1, 7)), seq = Number(v.slice(8, 14));
  if (needSync) { outSeq = ack; acked = true; needSync = false; }
  if (seq !== lastTxSeq) {
    lastTxSeq = seq;
    const bytes = Buffer.alloc((v.length - 14) / 3);
    for (let i = 0; i < bytes.length; i++) bytes[i] = Number(v.substr(14 + i * 3, 3));
    if (bytes.length) {
      helper.stdin.write(bytes);
      for (let o = 0; o + 2 <= bytes.length; o += 2 + bytes.readUInt16BE(o)) stats.toNetFrames++;
      stats.toNetBytes += bytes.length;
    }
  }
  if (ack === outSeq) acked = true;
  trySend();
}
setInterval(() => {
  const s = (Date.now() - stats.t0) / 1000;
  if (stats.batches || stats.toNetFrames)
    console.log(`[${s.toFixed(0)}s] to internet: ${stats.toNetFrames} frames, ${stats.toNetBytes} bytes; from internet: ${stats.fromNetBytes} bytes in ${stats.batches} batches`);
}, 10000);

// ---- a minimal WebSocket server (text frames only), enough for TurboWarp's cloud protocol ----
function sendJSON(sock, obj) {
  const data = Buffer.from(JSON.stringify(obj) + '\n');
  let head;
  if (data.length < 126) head = Buffer.from([0x81, data.length]);
  else if (data.length < 65536) { head = Buffer.alloc(4); head[0] = 0x81; head[1] = 126; head.writeUInt16BE(data.length, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(data.length), 2); }
  sock.write(Buffer.concat([head, data]));
}
const server = http.createServer((req, res) => {
  const origin = req.headers.origin;
  if (!originOK(origin)) { console.log('refused a download for', origin); res.writeHead(403); return res.end(); }
  const cors = origin ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Private-Network': 'true', 'Vary': 'Origin' } : {};
  if (req.method === 'OPTIONS') { res.writeHead(204, { ...cors, 'Access-Control-Allow-Methods': 'GET', 'Access-Control-Allow-Headers': '*' }); return res.end(); }
  if (SB3 && (req.method === 'GET' || req.method === 'HEAD') && req.url.split('?')[0] === '/project.sb3') {
    let st; try { st = fs.statSync(SB3); } catch { res.writeHead(404, cors); return res.end('project file not found\n'); }
    if (req.method === 'GET') console.log(`sending ${path.basename(SB3)} (${(st.size / 1e6).toFixed(1)} MB)`);
    res.writeHead(200, { ...cors, 'Content-Type': 'application/x.scratch.sb3', 'Content-Length': st.size });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(SB3).pipe(res);
  }
  res.writeHead(404, cors); res.end(SB3 ? 'try /project.sb3\n' : 'no project file given\n');
});
server.on('upgrade', (req, sock) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) return sock.destroy();
  if (!originOK(req.headers.origin)) {
    console.log('refused a connection from', req.headers.origin, '(allowed:', ORIGINS.join(' '), '- set ORIGINS to change)');
    sock.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return;
  }
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  sock.setNoDelay(true);
  let buf = Buffer.alloc(0), msg = [];
  console.log('Scratch connected');
  client = sock; needSync = true; acked = false; lastTxSeq = -1;
  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = buf[0] & 0x80, op = buf[0] & 15, masked = buf[1] & 0x80;
      let len = buf[1] & 127, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      const mask = masked ? buf.subarray(off, off + 4) : null;
      if (masked) off += 4;
      if (buf.length < off + len) return;
      const payload = Buffer.from(buf.subarray(off, off + len));
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      buf = buf.subarray(off + len);
      if (op === 8) { sock.end(); return; }
      if (op === 9) { sock.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload])); continue; }
      if (op === 0 || op === 1) {
        msg.push(payload);
        if (fin) {
          const text = Buffer.concat(msg).toString(); msg = [];
          for (const line of text.split('\n')) {
            if (!line) continue;
            let m; try { m = JSON.parse(line); } catch { continue; }
            if (m.method === 'set') onSet(m.name, m.value);
          }
        }
      }
    }
  });
  sock.on('close', () => { if (client === sock) client = null; console.log('Scratch disconnected'); });
  sock.on('error', () => {});
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Scratch 486 network bridge on ws://localhost:${PORT} (only this computer can connect)`);
  if (SB3) console.log(`Open: https://turbowarp.org/1?project_url=http://localhost:${PORT}/project.sb3&cloud_host=ws://localhost:${PORT}`);
});
