# Game4U —— 路线②：服务器当房主 + WebRTC DataChannel 优先（回退 WebSocket）

Game4U（多人联机）的**服务器权威 + WebRTC 路线**：`relay.cjs` 在 Node 进程里既跑权威模拟（Sim），
又作为 WebRTC 一端（靠 werift 纯 JS 库），与浏览器建立 DataChannel 直连，游戏消息优先走
DataChannel、未建立时回退 WebSocket。**本路线需要 werift，不是零依赖。**

相对 server 版（纯 WS、无 P2P）的改动：把去掉的 werift 中继层加回来了，并让 relay 成为
P2P 的一端，浏览器↔relay 之间多一条低延迟 DataChannel 直连。

## 这版的特点

- **WebRTC DataChannel 优先**：浏览器↔relay 优先走 DataChannel（UDP，低延迟），未连通自动回退 WebSocket。
- **需要 werift**：Node 无原生 WebRTC，靠 werift 纯 JS 库跑 PeerConnection，**必须 `npm install` 装好 werift / three / vite 才能 `node relay.cjs`**。
- **服务器仍跑权威 Sim**：权威模拟在 Node 进程里，所有浏览器是客户端（与路线③不同，路线③ 权威在浏览器）。
- **帧率可配**：`TICK_HZ` 控制模拟+广播帧率（默认 60Hz）。

## 目录结构

```
zombie-lan-rtc-relay/
├── relay.cjs                  # 主程序（权威模拟 + WebRTC + HTTP 静态 + WebSocket），需 werift
├── sim-core.js                # 权威模拟内核
├── dist/                      # 已构建前端，relay.cjs 直接托管
├── src/                       # 前端源码（WS + WebRTC 客户端）
├── package.json               # 含 werift / three / vite（运行时与构建期都需要）
├── test-rtc-integration.cjs   # 集成自测（验证 DataChannel 数据面）
├── vite.config.js
└── README.md
```

## 运行方式

```bash
cd zombie-lan-rtc-relay
npm install          # 必须：安装 werift / three / vite
npm start            # = node relay.cjs
# 环境变量：PORT=8123（默认）  TICK_HZ=60
```

- 本机：`http://127.0.0.1:8123`
- 同一 WiFi / 网段：`http://<本机局域网IP>:8123`
- 远程：WebRTC 经 STUN 打洞走 UDP；信令 / WS 回退走 TCP `PORT`。本机可用 Cloudflare Tunnel 等穿透工具让外网访问。

## 环境变量

| 变量 | 默认 | 说明 |
|------|------|------|
| `PORT` | `8123` | 监听端口（信令 + WebSocket 回退 + 静态页） |
| `TICK_HZ` | `60` | 模拟+广播帧率（1~60） |

## 自测

```bash
node test-rtc-integration.cjs     # 验证 DataChannel 数据面是否正常
```

全 PASS 即 WebRTC 链路正常。

## 重新构建前端（可选）

```bash
npm run build        # 产出 dist/，relay.cjs 会自动托管
```

## 与另两条路线的区别

- 路线① `zombie-lan-tunnel`：纯 WS 权威，零依赖，无 WebRTC。
- 路线③ `zombie-lan-rtc-host`：房主浏览器跑权威，relay 只做信令（不跑 Sim、无 werift 运行负担）。

---
*本目录为独立副本，从 server 版借鉴整理，把 werift 中继层加回并让 relay 成为 P2P 一端。*
