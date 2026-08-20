// 路线② 集成测试：起真实 relay 子进程（werift 当 answerer + 权威模拟），
// 本测试进程用 raw WebSocket 客户端（模拟浏览器）走信令 + werift 当 offerer，
// 验证游戏消息能经 DataChannel 直连收发（DC 优先、WS 兜底）。
const { spawn } = require('child_process');
const net = require('net');
const { RTCPeerConnection } = require('werift');

const PORT = 8123;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeout, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (fn()) return true;
    await sleep(100);
  }
  throw new Error('timeout: ' + label);
}

// ---------- 最小 raw WS 客户端（匹配 relay 自写的原生 WS 服务） ----------
function wsConnect(host, port) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, host, () => {
      const key = Buffer.from(Math.random().toString(36).slice(2)).toString('base64');
      sock.write(
        'GET / HTTP/1.1\r\n' +
        `Host: ${host}:${port}\r\n` +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Key: ${key}\r\n` +
        'Sec-WebSocket-Version: 13\r\n\r\n'
      );
    });
    let handshook = false;
    let buf = Buffer.alloc(0);
    const client = {
      sock,
      onMessage: null,
      send(obj) {
        const payload = Buffer.from(JSON.stringify(obj), 'utf8');
        const len = payload.length;
        let header;
        if (len < 126) { header = Buffer.alloc(2); header[1] = len; }
        else if (len < 65536) { header = Buffer.alloc(4); header[1] = 126; header.writeUInt16BE(len, 2); }
        else { header = Buffer.alloc(10); header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2); }
        header[0] = 0x81; // FIN + text
        const mask = Buffer.from([0x12, 0x34, 0x56, 0x78]); // 客户端→服务端必须掩码
        header[1] |= 0x80;
        const masked = Buffer.alloc(len);
        for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i % 4];
        sock.write(Buffer.concat([header, mask, masked]));
      },
      close() { sock.destroy(); },
    };
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!handshook) {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        if (!/101/.test(buf.slice(0, idx).toString())) { reject(new Error('WS 握手失败')); return; }
        buf = buf.slice(idx + 4);
        handshook = true;
        resolve(client);
        return;
      }
      while (buf.length >= 2) {
        const b1 = buf[1];
        let len = b1 & 0x7f;
        let offset = 2;
        if (len === 126) { if (buf.length < 4) break; len = buf.readUInt16BE(2); offset = 4; }
        else if (len === 127) { if (buf.length < 10) break; len = Number(buf.readBigUInt64BE(2)); offset = 10; }
        if (buf.length < offset + len) break;
        const payload = buf.slice(offset, offset + len).toString('utf8');
        buf = buf.slice(offset + len);
        if (client.onMessage) { try { client.onMessage(JSON.parse(payload)); } catch (_) {} }
      }
    });
    sock.on('error', reject);
    setTimeout(() => reject(new Error('WS 连接超时')), 8000);
  });
}

(async () => {
  console.log('=== 路线② 集成测试：relay 权威 + werift + DataChannel 优先 ===');
  const relay = spawn('node', ['relay.cjs'], { cwd: __dirname, stdio: ['ignore', 'pipe', 'pipe'] });
  relay.stdout.on('data', (d) => process.stdout.write('[relay] ' + d));
  relay.stderr.on('data', (d) => process.stderr.write('[relay-err] ' + d));
  await sleep(1500);

  let failed = false;
  try {
    const ws = await wsConnect('127.0.0.1', PORT);
    console.log('✓ 浏览器(raw WS) 连上 relay');

    const pc = new RTCPeerConnection({ iceServers: [] }); // 同机，host candidate 足够，不依赖 STUN
    const dc = pc.createDataChannel('game');
    let dcOpen = false;
    let pongViaDc = false;
    dc.onopen = () => { dcOpen = true; console.log('✓ DataChannel 开张 (offerer=测试端 werift)'); };
    dc.onmessage = (e) => {
      const data = (typeof e === 'string') ? e : (e && e.data) ? e.data : e;
      const str = (typeof data === 'string') ? data : data.toString('utf8');
      let msg; try { msg = JSON.parse(str); } catch (_) { return; }
      if (msg.type === 'pong') { pongViaDc = true; console.log('✓ 经 DataChannel 收到 pong（DC 数据面打通）'); }
    };
    pc.onicecandidate = (e) => { if (e && e.candidate) ws.send({ type: 'rtc-ice', candidate: e.candidate.toJSON() }); };

    let gotAnswer = false;
    ws.onMessage = (msg) => {
      if (msg.type === 'rtc-answer' && !gotAnswer) {
        gotAnswer = true;
        pc.setRemoteDescription({ type: 'answer', sdp: msg.sdp.value });
        console.log('✓ 收到 relay 的 rtc-answer（answerer=relay werift）');
      } else if (msg.type === 'rtc-ice') {
        pc.addIceCandidate(msg.candidate);
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    ws.send({ type: 'rtc-offer', sdp: { type: offer.type, value: offer.sdp } });
    console.log('✓ 发送 rtc-offer（offerer=测试端 werift）');

    await waitFor(() => gotAnswer, 8000, 'rtc-answer');
    await waitFor(() => dcOpen, 8000, 'DataChannel open');
    await sleep(300); // 等 relay 侧 wireDc 的 onopen 设 _dcReady

    dc.send(JSON.stringify({ type: 'ping', t: Date.now() }));
    console.log('→ 经 DataChannel 发送 ping');

    await waitFor(() => pongViaDc, 5000, 'pong via DC');

    console.log('');
    console.log('========== 路线② 集成测试 PASS ==========');
    console.log('relay 权威 + WebRTC DataChannel 数据面已打通，游戏消息走 P2P 直连。');
  } catch (e) {
    failed = true;
    console.error('✗ 集成测试 FAIL:', e.message);
  } finally {
    try { relay.kill('SIGKILL'); } catch (_) {}
    process.exit(failed ? 1 : 0);
  }
})();
