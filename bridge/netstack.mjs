// A small user-mode network for the emulated PC, in plain Node.js (no libslirp, no npm packages), so the bridge also
// runs on Windows. It does the same job as slirp_helper and speaks the same format: Ethernet frames on stdin and
// stdout, each as a 2-byte big-endian length + the frame.
//
// The guest network is QEMU's usual one: guest 10.0.2.15, gateway 10.0.2.2, DNS 10.0.2.3 (netmask 255.255.255.0).
//   ARP     answered for the gateway and DNS addresses
//   TCP     each guest connection becomes a normal connection from this computer (net.connect)
//   UDP     DNS to 10.0.2.3 is answered from this computer's own resolver (dns.lookup); other UDP is relayed
//   ICMP    pings to 10.0.2.2/.3 are answered here; pings to other hosts run this computer's ping command once and
//           send back a reply only if that ping got one
// Like slirp_helper, the guest can't reach this computer's own localhost services.
// usage: node netstack.mjs   (normally started by cloud_bridge.mjs)
import net from 'net';
import dgram from 'dgram';
import dns from 'dns';
import { execFile } from 'child_process';

const GW_MAC = Buffer.from([0x52, 0x55, 0x0a, 0x00, 0x02, 0x02]);
let guestMac = Buffer.from([0x52, 0x54, 0x00, 0x12, 0x34, 0x56]);
const ip = (a, b, c, d) => ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
const GUEST = ip(10, 0, 2, 15), GW = ip(10, 0, 2, 2), DNS_IP = ip(10, 0, 2, 3);
const dotted = (n) => `${n >>> 24}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`;
const parseIP = (s) => { const p = s.split('.').map(Number); return ip(p[0], p[1], p[2], p[3]); };
const MSS = 1460;
const TRACE = !!process.env.TRACE;
const log = (...a) => { if (TRACE) console.error('[netstack]', ...a); };

// addresses the guest may not reach: 0/8, 10.0.2.0/24 (this virtual network), loopback, multicast and above
function blocked(dst) {
  const a = dst >>> 24;
  return a === 0 || a === 127 || a >= 224 || (dst >>> 8) === (ip(10, 0, 2, 0) >>> 8);
}

// ---------- framing ----------
function sendFrame(f) {
  const h = Buffer.alloc(2); h.writeUInt16BE(f.length);
  process.stdout.write(Buffer.concat([h, f]));
}
let inbuf = Buffer.alloc(0);
process.stdin.on('data', (d) => {
  inbuf = inbuf.length ? Buffer.concat([inbuf, d]) : d;
  let off = 0;
  while (inbuf.length - off >= 2) {
    const n = inbuf.readUInt16BE(off);
    if (inbuf.length - off < 2 + n) break;
    try { onFrame(inbuf.subarray(off + 2, off + 2 + n)); } catch (e) { log('bad frame', e.message); }
    off += 2 + n;
  }
  inbuf = inbuf.subarray(off);
});
process.stdin.on('end', () => process.exit(0));

// ---------- checksums and headers ----------
function csum(buf, start = 0, end = buf.length, init = 0) {
  let s = init;
  for (let i = start; i + 1 < end; i += 2) s += buf.readUInt16BE(i);
  if ((end - start) & 1) s += buf[end - 1] << 8;
  while (s > 0xffff) s = (s & 0xffff) + (s >>> 16);
  return s;
}
const fin16 = (s) => (~s) & 0xffff;
let ipId = 1;
function sendIP(proto, src, dst, payload, ttl = 64) {
  const f = Buffer.alloc(14 + 20 + payload.length);
  guestMac.copy(f, 0); GW_MAC.copy(f, 6); f.writeUInt16BE(0x0800, 12);
  f[14] = 0x45; f.writeUInt16BE(20 + payload.length, 16); f.writeUInt16BE(ipId = (ipId + 1) & 0xffff, 18);
  f.writeUInt16BE(0x4000, 20); f[22] = ttl; f[23] = proto;
  f.writeUInt32BE(src, 26); f.writeUInt32BE(dst, 30);
  f.writeUInt16BE(fin16(csum(f, 14, 34)), 24);
  payload.copy(f, 34);
  sendFrame(f);
}
function pseudo(src, dst, proto, len) {
  return (src >>> 16) + (src & 0xffff) + (dst >>> 16) + (dst & 0xffff) + proto + len;
}

// ---------- incoming frames ----------
function onFrame(f) {
  if (f.length < 14) return;
  const type = f.readUInt16BE(12);
  if (type === 0x0806) return onARP(f);
  if (type !== 0x0800 || f.length < 34) return;
  f.copy(guestMac, 0, 6, 12);
  const ihl = (f[14] & 15) * 4, tot = f.readUInt16BE(16);
  if ((f.readUInt16BE(20) & 0x3fff) !== 0) return;          // fragments: not supported (the guest sends none with MTU 1500)
  const proto = f[23], src = f.readUInt32BE(26), dst = f.readUInt32BE(30);
  const p = f.subarray(14 + ihl, 14 + tot);
  if (proto === 6) onTCP(src, dst, p);
  else if (proto === 17) onUDP(src, dst, p);
  else if (proto === 1) onICMP(src, dst, p);
}

function onARP(f) {
  if (f.length < 42 || f.readUInt16BE(20) !== 1) return;     // requests only
  const tpa = f.readUInt32BE(38);
  if (tpa !== GW && tpa !== DNS_IP) return;
  const r = Buffer.alloc(42);
  f.copy(r, 0, 6, 12); GW_MAC.copy(r, 6); r.writeUInt16BE(0x0806, 12);
  r.writeUInt16BE(1, 14); r.writeUInt16BE(0x0800, 16); r[18] = 6; r[19] = 4; r.writeUInt16BE(2, 20);
  GW_MAC.copy(r, 22); r.writeUInt32BE(tpa, 28);
  f.copy(r, 32, 22, 28); f.copy(r, 38, 28, 32);
  sendFrame(r);
}

// ---------- ICMP ----------
let pingsRunning = 0;
function onICMP(src, dst, p) {
  if (p.length < 8 || p[0] !== 8) return;                    // echo requests only
  const reply = (ttl) => {
    const r = Buffer.from(p); r[0] = 0; r.writeUInt16BE(0, 2); r.writeUInt16BE(fin16(csum(r)), 2);
    sendIP(1, dst, src, r, ttl);
  };
  if (dst === GW || dst === DNS_IP) return reply(64);
  if (blocked(dst) || pingsRunning >= 4) return;
  pingsRunning++;
  const host = dotted(dst);
  const args = process.platform === 'win32' ? ['-n', '1', '-w', '3000', host]
    : process.platform === 'darwin' ? ['-c', '1', '-t', '3', host] : ['-c', '1', '-W', '3', host];
  execFile('ping', args, { timeout: 5000, windowsHide: true }, (err, stdout) => {
    pingsRunning--;
    const m = /ttl[=\s]+(\d+)/i.exec(String(stdout || ''));     // a real reply line has a TTL; errors and timeouts don't
    if (m) reply(Math.min(255, Number(m[1])));
    else log('no ping reply from', host);
  });
}

// ---------- UDP ----------
function sendUDP(src, sport, dst, dport, data) {
  const u = Buffer.alloc(8 + data.length);
  u.writeUInt16BE(sport, 0); u.writeUInt16BE(dport, 2); u.writeUInt16BE(u.length, 4); data.copy(u, 8);
  const c = fin16(csum(u, 0, u.length, pseudo(src, dst, 17, u.length)));
  u.writeUInt16BE(c === 0 ? 0xffff : c, 6);
  sendIP(17, src, dst, u);
}
const udpSocks = new Map();   // guest port -> { sock, timer }
function onUDP(src, dst, p) {
  if (p.length < 8) return;
  const sport = p.readUInt16BE(0), dport = p.readUInt16BE(2);
  const data = p.subarray(8, p.readUInt16BE(4));
  if (dst === DNS_IP && dport === 53) return onDNS(sport, data);
  if (blocked(dst)) return;
  let e = udpSocks.get(sport);
  if (!e) {
    const sock = dgram.createSocket('udp4');
    e = { sock, timer: null };
    sock.on('message', (msg, rinfo) => { if (net.isIPv4(rinfo.address)) sendUDP(parseIP(rinfo.address), rinfo.port, GUEST, sport, msg); });
    sock.on('error', () => { sock.close(); udpSocks.delete(sport); });
    udpSocks.set(sport, e);
  }
  clearTimeout(e.timer);
  e.timer = setTimeout(() => { try { e.sock.close(); } catch {} udpSocks.delete(sport); }, 60000);
  e.sock.send(data, dport, dotted(dst));
}

// DNS: A queries are answered with this computer's resolver; AAAA gets an empty answer (the guest has no IPv6 route)
function onDNS(sport, q) {
  if (q.length < 12 || (q[2] & 0x80)) return;
  let o = 12; const labels = [];
  while (o < q.length && q[o] !== 0) { if (q[o] >= 64) return; labels.push(q.subarray(o + 1, o + 1 + q[o]).toString('latin1')); o += 1 + q[o]; }
  if (o + 5 > q.length) return;
  const qtype = q.readUInt16BE(o + 1), qend = o + 5;
  const name = labels.join('.');
  const answer = (rcode, addrs = []) => {
    const head = Buffer.alloc(12);
    q.copy(head, 0, 0, 2); head.writeUInt16BE(0x8180 | rcode, 2);
    head.writeUInt16BE(1, 4); head.writeUInt16BE(addrs.length, 6);
    const ans = addrs.map((a) => { const r = Buffer.alloc(16); r.writeUInt16BE(0xc00c, 0); r.writeUInt16BE(1, 2); r.writeUInt16BE(1, 4); r.writeUInt32BE(60, 6); r.writeUInt16BE(4, 10); r.writeUInt32BE(parseIP(a), 12); return r; });
    sendUDP(DNS_IP, 53, GUEST, sport, Buffer.concat([head, q.subarray(12, qend), ...ans]));
  };
  if (qtype !== 1) return answer(0);
  dns.lookup(name, { all: true, family: 4 }, (err, list) => {
    if (err) { log('dns', name, err.code); return answer(err.code === 'ENOTFOUND' ? 3 : 2); }
    log('dns', name, list.map((x) => x.address).join(' '));
    answer(0, [...new Set(list.map((x) => x.address))].slice(0, 8));
  });
}

// ---------- TCP ----------
const SYN = 2, FIN = 1, RST = 4, PSH = 8, ACK = 16;
const conns = new Map();
const seqd = (a, b) => ((a - b) | 0);                        // signed distance between sequence numbers

function sendTCP(c, flags, seq, data = Buffer.alloc(0), opts = null) {
  const hl = 20 + (opts ? opts.length : 0);
  const t = Buffer.alloc(hl + data.length);
  t.writeUInt16BE(c.rport, 0); t.writeUInt16BE(c.gport, 2);
  t.writeUInt32BE(seq >>> 0, 4); t.writeUInt32BE(flags & ACK ? c.rcvNxt >>> 0 : 0, 8);
  t[12] = (hl / 4) << 4; t[13] = flags;
  const wnd = c.sock ? Math.max(0, 65535 - c.sock.writableLength) : 65535;
  t.writeUInt16BE(Math.min(65535, wnd), 14);
  if (opts) opts.copy(t, 20);
  data.copy(t, hl);
  t.writeUInt16BE(fin16(csum(t, 0, t.length, pseudo(c.raddr, GUEST, 6, t.length))), 16);
  sendIP(6, c.raddr, GUEST, t);
}
function rstFor(src, dst, sport, dport, seq, ack, len, flags) {
  if (flags & RST) return;
  const c = { raddr: dst, rport: dport, gport: sport, rcvNxt: (seq + len + (flags & SYN ? 1 : 0) + (flags & FIN ? 1 : 0)) >>> 0, sock: null };
  if (flags & ACK) sendTCP(c, RST, ack); else sendTCP(c, RST | ACK, 0);
}

function closeConn(c, reason) {
  if (c.closed) return;
  c.closed = true;
  clearTimeout(c.rtx);
  conns.delete(c.key);
  if (c.sock) c.sock.destroy();
  log('tcp close', dotted(c.raddr) + ':' + c.rport, reason);
}

function trySend(c) {
  if (c.state !== 'est' || c.closed || c.finAcked) return;
  let sent = seqd(c.sndNxt, c.bufSeq);
  if (c.finSent) sent -= 1;
  while (sent < c.pending.length && sent < c.gwnd) {
    const n = Math.min(c.mss, c.pending.length - sent, c.gwnd - sent);
    sendTCP(c, ACK | PSH, c.bufSeq + sent, c.pending.subarray(sent, sent + n));
    sent += n; c.sndNxt = (c.bufSeq + sent) >>> 0;
  }
  if (c.hostEnded && !c.finSent && sent === c.pending.length) {
    c.finSeq = c.sndNxt; sendTCP(c, FIN | ACK, c.sndNxt); c.sndNxt = (c.sndNxt + 1) >>> 0; c.finSent = true;
  }
  if (c.sock && c.paused && c.pending.length < 65536) { c.paused = false; c.sock.resume(); }
  armTimer(c);
}
function armTimer(c) {
  clearTimeout(c.rtx);
  const unacked = c.sndNxt !== c.bufSeq;
  const stuck = c.pending.length > 0 && c.gwnd === 0;
  if (!unacked && !stuck) return;
  c.rtx = setTimeout(() => {
    if (c.closed) return;
    if (++c.retries > 12) return closeConn(c, 'no answer from the guest'), sendTCP(c, RST | ACK, c.sndNxt);
    if (stuck && !unacked) { sendTCP(c, ACK, c.bufSeq, c.pending.subarray(0, 1)); return armTimer(c); }   // window probe
    c.sndNxt = c.bufSeq; c.finSent = false;                  // go back and send again from the first unacknowledged byte
    trySend(c);
  }, Math.min(2000 * 2 ** Math.min(c.retries, 4), 30000));
}

function onTCP(src, dst, p) {
  if (p.length < 20) return;
  const sport = p.readUInt16BE(0), dport = p.readUInt16BE(2);
  const seq = p.readUInt32BE(4), ack = p.readUInt32BE(8);
  const hl = (p[12] >> 4) * 4, flags = p[13], wnd = p.readUInt16BE(14);
  const data = p.subarray(hl);
  const key = `${dst}:${dport}:${sport}`;
  let c = conns.get(key);

  if (!c) {
    if ((flags & (SYN | ACK)) !== SYN) return rstFor(src, dst, sport, dport, seq, ack, data.length, flags);
    if (blocked(dst) || dport === 0) return rstFor(src, dst, sport, dport, seq, ack, 0, flags);
    let mss = 536;
    for (let o = 20; o < hl;) { const k = p[o]; if (k === 0) break; if (k === 1) { o++; continue; } if (k === 2) mss = p.readUInt16BE(o + 2); o += p[o + 1] || 1; }
    c = { key, raddr: dst, rport: dport, gport: sport, state: 'connecting', rcvNxt: (seq + 1) >>> 0,
      sndIsn: (Math.random() * 2 ** 32) >>> 0, mss: Math.min(mss, MSS), gwnd: wnd, pending: Buffer.alloc(0),
      hostEnded: false, finSent: false, guestFin: false, retries: 0, paused: false, closed: false, sock: null };
    c.bufSeq = c.sndNxt = (c.sndIsn + 1) >>> 0;
    conns.set(key, c);
    log('tcp connect', dotted(dst) + ':' + dport);
    const sock = net.connect({ host: dotted(dst), port: dport });
    sock.setNoDelay(true);
    sock.on('connect', () => { c.sock = sock; c.state = 'synrcvd'; sendSynAck(c); });
    sock.on('data', (d) => {
      c.pending = c.pending.length ? Buffer.concat([c.pending, d]) : d;
      if (c.pending.length > 262144 && !c.paused) { c.paused = true; sock.pause(); }
      trySend(c);
    });
    sock.on('end', () => { c.hostEnded = true; trySend(c); });
    sock.on('error', (e) => {
      if (c.state === 'connecting') { sendTCP(c, RST | ACK, 0); closeConn(c, e.code); }
      else if (!c.closed) { sendTCP(c, RST | ACK, c.sndNxt); closeConn(c, e.code); }
    });
    sock.on('close', () => { if (c.state === 'connecting' && !c.closed) { sendTCP(c, RST | ACK, 0); closeConn(c, 'closed'); } });
    return;
  }

  if (flags & RST) return closeConn(c, 'reset by guest');
  if (flags & SYN) { if (c.state === 'synrcvd') sendSynAck(c); return; }   // the guest sent its SYN again
  if (c.state === 'connecting') return;
  c.gwnd = wnd;

  if (flags & ACK) {
    if (c.state === 'synrcvd' && ack === c.bufSeq) c.state = 'est';
    const acked = seqd(ack, c.bufSeq);
    const inFlight = seqd(c.sndNxt, c.bufSeq);
    if (acked > 0 && acked <= inFlight) {
      const dataAcked = Math.min(acked, c.pending.length);
      c.pending = c.pending.subarray(dataAcked);
      c.bufSeq = (c.bufSeq + dataAcked) >>> 0;
      if (c.finSent && ack === ((c.finSeq + 1) >>> 0)) { c.finAcked = true; c.bufSeq = ack; }
      c.retries = 0;
    }
  }
  if (c.state !== 'est') return;

  let needAck = false;
  if (data.length || (flags & FIN)) {
    if (seq === c.rcvNxt) {
      if (data.length) { c.sock.write(data); c.rcvNxt = (c.rcvNxt + data.length) >>> 0; }
      if (flags & FIN && !c.guestFin) { c.guestFin = true; c.rcvNxt = (c.rcvNxt + 1) >>> 0; c.sock.end(); }
    }
    needAck = true;                                          // in order or not, say where we are
  }
  if (needAck) sendTCP(c, ACK, c.sndNxt);
  trySend(c);
  if (c.guestFin && c.finAcked) closeConn(c, 'done');
}
function sendSynAck(c) {
  const opt = Buffer.from([2, 4, MSS >> 8, MSS & 255]);
  sendTCP(c, SYN | ACK, c.sndIsn, Buffer.alloc(0), opt);
}

console.error('node network ready (guest 10.0.2.15, gateway 10.0.2.2, DNS 10.0.2.3)');
