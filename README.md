# Game4U 电脑远程版

一个**在电脑上开房、朋友浏览器直接加入**的多人僵尸射击游戏（PC 房主 + WebRTC 低延迟版）。

- 房主：Windows/Mac/Linux 电脑跑一个 Node 服务
- 玩家：任何有浏览器的设备（手机/电脑），**无需安装任何东西**

## 怎么玩

**房主（电脑）**
1. 装好 [Node.js](https://nodejs.org)（≥ 14）
2. 启动服务：

```bash
npm install        # 安装 werift / three / vite
npm start          # 或 node relay.cjs
```

3. 终端会显示访问地址：
   - 本机：`http://127.0.0.1:8123`
   - 同一 WiFi：`http://<本机IP>:8123`
   - 远程：用 Cloudflare Tunnel 等工具把 8123 端口暴露成公网地址（仓库不内置穿透，自行选择）

**玩家（浏览器）**
- 打开房主分享的地址 → 进房间列表 → 加入，开玩

## 为什么低延迟

游戏权威模拟跑在 Node 进程（`relay.cjs`），浏览器玩家与服务器之间用 **WebRTC DataChannel（P2P）** 传游戏数据，绕开 WebSocket 的服务器中转：

- DataChannel 打通后：延迟 1-5ms 级
- 打洞未完成/失败：自动回退 WebSocket，仍可玩

## 技术构成

- 服务器：`relay.cjs`（权威模拟 + WebRTC answerer，依赖 werift）
- 浏览器端：WebRTC offerer + Three.js 渲染（`src/`）
- 多房间 / 房主移交 / 断线重连认领席位 / 60Hz 模拟（`sim-core.js`）

## 环境变量

| 变量 | 默认 | 说明 |
|------|------|------|
| `PORT` | `8123` | 监听端口 |
| `TICK_HZ` | `60` | 模拟+广播帧率（1-60），机器弱可降到 30 |

## 自测

```bash
node test-rtc-integration.cjs   # 验证 WebRTC DataChannel 数据面，全 PASS 即正常
```

## 目录结构

```
game4u-relay/
├── relay.cjs               # 主程序（权威模拟 + WebRTC + 静态页 + WebSocket）
├── sim-core.js             # 权威模拟内核
├── src/                    # 浏览器端源码
├── public/                 # 静态资源
├── package.json            # werift / three / vite
└── test-rtc-integration.cjs
```

## License

仅供学习交流。游戏素材与引擎为个人原创。
