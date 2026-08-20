// show-qr.cjs — 把 relay 的 tunnel 公网 URL 生成二维码图片文件，并调用系统默认看图工具打开。
// 用法: node show-qr.cjs <url> [outfile]
//   默认 outfile = 与脚本同目录 qr-room.gif
// 零依赖：qrcode-vendor.js 是纯 JS 的 QR 生成库（MIT），随项目保存。
// 说明：库内置编码仅支持 GIF dataURL（黑白块扫码无差别）；若需 PNG 需额外引入图像库，违背零依赖原则。
const fs = require('fs');
const path = require('path');

const url = process.argv[2] || '';
if (!url) { console.error('usage: node show-qr.cjs <url> [outfile]'); process.exit(1); }
const outfile = process.argv[3] || path.join(__dirname, 'qr-room.gif');

// 加载 qrcode 库（UMD 兼容，包一层 Function 取内部 qrcode 工厂）
const src = fs.readFileSync(path.join(__dirname, 'qrcode-vendor.js'), 'utf8');
const qrcode = new Function(src + '; return qrcode;')();

// 容错级别：M（中等）——URL 较短时二维码小，扫码稳定
const qr = qrcode(0, 'M');
qr.addData(url);
qr.make();

// GIF dataURL → Buffer → 写文件（缩放 8x 提升清晰度）
const dataUrl = qr.createDataURL(8, 8);
const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
fs.writeFileSync(outfile, Buffer.from(b64, 'base64'));
console.log('二维码已生成: ' + outfile);
console.log('网址: ' + url);
