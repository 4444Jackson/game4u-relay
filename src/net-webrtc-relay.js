// net-webrtc-relay.js — 路线②浏览器端：relay 仍当权威，仅把浏览器↔relay 的
// 数据面从「纯 WebSocket」升级为「WebRTC DataChannel 优先 + WebSocket 兜底」。
//
// 设计要点（与路线①完全相反的角色分工）：
//   路线①：房主浏览器自己跑权威(host.js)，relay 退化为纯信令。
//   路线②（本文件）：relay 在 Node 继续跑权威(sim-core)，浏览器一律是客户端；
//                     只是浏览器和 relay 之间多了一条 P2P 的 DataChannel 直连，
//                     绕开 WebSocket 的服务器中转，降低远程延迟。
//
// 复用：直接继承 ClientNet，全部游戏消息处理逻辑(welcome/state/static/roomList/
// error/nudgeHost/hostChanged/pong/重连)原样继承，只覆盖 connect/_bindWs/send/_handleMessage
// 叠加 WebRTC，并把 DC 收到的消息喂给同一套分发。WS 全程保留作信令 + 兜底。

import { ClientNet, RELAY_PORT } from './net.js';

// 免费 STUN：帮浏览器/relay 两端发现各自的公网反射地址，完成 NAT 打洞。
// 同 WiFi/同机(localhost)时靠 host 候选即可直连，无需 STUN；远程才需要。
const RTC_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.miwifi.com:3478' },
    { urls: 'stun:stun.chat.bilibili.com:3478' },
  ],
};

export class WebRtcRelayNet extends ClientNet {
  constructor() {
    super();
    this._pc = null;        // RTCPeerConnection（浏览器侧）
    this._dc = null;        // 与 relay 之间的 DataChannel
    this._dcOpen = false;   // DC 是否已开张（开了游戏流量才走 P2P）
    this._dcWarned = false; // 降级提示一次性标记：DC 未开时首次走 WS 兜底才提示，开张后重置
    this._dcTimer = null;   // DC 建立超时检测（预连/建房后 10s 未开张 → 明确提示降级）
  }

  async connect(ip, port = RELAY_PORT) {
    // 建立 WS + 1s ping 保活 + _bindWs（_bindWs 内会自动 _initRtc 升级到 DataChannel）
    await super.connect(ip, port);
    return;
  }

  // 覆盖：每次（重）绑定 WS 时都尝试把数据面升级到 DataChannel。
  // 既覆盖初始 connect，也覆盖断线自动重连（_scheduleReconnect 内部也会调 _bindWs），
  // 因此重连后 P2P 数据面会随 WS 一起重建，不会卡在旧的死连接上。
  _bindWs() {
    super._bindWs();
    this._initRtc();
  }

  _initRtc() {
    if (typeof RTCPeerConnection === 'undefined' || typeof RTCDataChannel === 'undefined') {
      console.warn('[webrtc-relay] 浏览器无 WebRTC，仅用 WebSocket');
      return;
    }
    // 旧的 PC/DC 若还在（重连场景），先关掉再建新的，避免泄漏/串台
    if (this._pc) { try { this._pc.close(); } catch (_) {} }
    this._dc = null;
    this._dcOpen = false;
    const pc = new RTCPeerConnection(RTC_CONFIG);
    this._pc = pc;
    // 浏览器作为 offerer，主动建 DataChannel；relay 侧经 onDataChannel 收到它
    const dc = pc.createDataChannel('game');
    dc.onopen = () => {
      this._dcOpen = true;
      this._dcWarned = false;   // P2P 恢复：降级提示标记重置（下次再走 WS 兜底可再次警告）
      this._clearDcTimer();
      console.log('[webrtc-relay] DataChannel 已开，游戏流量改走 P2P（延迟更低）');
    };
    dc.onclose = () => {
      this._dcOpen = false;
      this._dcWarned = false;
      console.log('[webrtc-relay] DataChannel 关闭，回退 WebSocket');
    };
    dc.onmessage = (e) => { try { this._dispatch(JSON.parse(e.data)); } catch (_) {} };
    // ICE 候选：经 WS 发给 relay（信令走 WS，数据走 DC）
    pc.onicecandidate = (ev) => {
      if (ev && ev.candidate) this.send({ type: 'rtc-ice', candidate: ev.candidate });
    };
    pc.onconnectionstatechange = () => {
      const s = pc.connectionState;
      if (s === 'failed' || s === 'closed' || s === 'disconnected') this._dcOpen = false;
    };
    this._dc = dc;
    // 发起 offer → 经 WS 发给 relay
    pc.createOffer()
      .then((offer) => pc.setLocalDescription(offer))
      .then(() => {
        this.send({ type: 'rtc-offer', sdp: { type: 'offer', value: pc.localDescription.sdp } });
      })
      .catch((e) => console.error('[webrtc-relay] 创建 offer 失败', e));
    // DC 建立超时检测：offer 发出后 10s 未开张 → 明确提示降级（预连/建房时打洞慢或失败，
    // 用户不知情地一直走 WS 中继，体验差且难排查）
    this._startDcTimer();
  }

  // DC 建立超时检测（offer 发出后 10s）：半开/挂起时 connectionstatechange 可能永不触发，
  // 这是兜底检测——明确告知"当前是 WS 中继降级状态"而不是静默。
  _startDcTimer() {
    this._clearDcTimer();
    this._dcTimer = setTimeout(() => {
      this._dcTimer = null;
      if (!this._dcOpen) {
        console.warn('[webrtc-relay] DataChannel 10s 未建立（P2P 打洞失败）→ 当前经 WS 中继，延迟较高');
        if (this._onState) this._onState({ type: 'error', msg: 'P2P 数据通道（DataChannel）10 秒内未建立，当前经服务器 WS 中继转发（延迟较高）。请检查 NAT/防火墙；对称型 NAT 建议改用 tunnel/server 路线。' });
      }
    }, 10000);
  }
  _clearDcTimer() { if (this._dcTimer) { clearTimeout(this._dcTimer); this._dcTimer = null; } }

  // 覆盖 ClientNet 的 WS 消息入口：先 JSON.parse，再统一分发（WS 与 DC 共用 _dispatch）
  _handleMessage(e) {
    let m; try { m = JSON.parse(e.data); } catch (_) { return; }
    this._dispatch(m);
  }

  // WS 与 DC 收到的消息都进这里；rtc-* 是 WebRTC 信令，其余交给 ClientNet 原逻辑
  _dispatch(m) {
    if (m.type === 'rtc-answer') {
      if (this._pc) this._pc.setRemoteDescription({ type: 'answer', sdp: m.sdp.value })
        .catch((e) => console.error('[webrtc-relay] setRemoteDescription 失败', e));
      return;
    }
    if (m.type === 'rtc-ice') {
      if (this._pc && m.candidate) this._pc.addIceCandidate(m.candidate).catch(() => {});
      return;
    }
    // welcome/state/static/roomList/error/nudgeHost/hostChanged/pong → ClientNet 原处理
    super._handleMessage({ data: JSON.stringify(m) });
  }

  // 覆盖：DC 开张后游戏消息走 P2P，否则回退 WS。
  // 回退（WS 中继）不是静默的：游戏消息首次走 WS 时明确提示降级（一次性，dc 开张后重置）。
  // rtc-* 建连信令不算降级（DC 建立过程本来就必须走 WS），不触发提示。
  send(obj) {
    const str = JSON.stringify(obj);
    if (this._dcOpen && this._dc && this._dc.readyState === 'open') {
      try { this._dc.send(str); return; } catch (_) { /* DC 写失败 → 落回 WS */ }
    }
    if (!this._dcWarned && obj && obj.type !== 'rtc-offer' && obj.type !== 'rtc-ice') {
      this._dcWarned = true;
      console.warn('[webrtc-relay] DataChannel 未开，消息经 WS 中继上行（延迟较高）:', obj.type);
      if (this._onState) this._onState({ type: 'error', msg: 'P2P 数据通道尚未建立，当前经服务器 WS 中继（延迟较高）。正在尝试 P2P 打洞…' });
    }
    if (this.ws && this.ws.readyState === 1) this.ws.send(str);
  }

  // 覆盖 close：顺手关掉 PeerConnection/DataChannel，避免资源泄漏
  close() {
    this._clearDcTimer();
    if (this._pc) { try { this._pc.close(); } catch (_) {} this._pc = null; }
    this._dc = null;
    this._dcOpen = false;
    this._dcWarned = false;
    super.close();
  }
}
