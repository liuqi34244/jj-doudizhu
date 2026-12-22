// start-public.js
// 一键启动本地斗地主服务器 + 自动开启 Pinggy 高速公网 HTTPS 穿透（不限速、不频繁换域名）

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_JSON = path.join(__dirname, 'public', 'public-url.json');
const PORT = process.env.PORT || '3000';

console.log('🚀 正在启动斗地主游戏服务...');
const serverProc = spawn(process.execPath, ['server/index.js'], {
  cwd: __dirname,
  stdio: 'inherit',
  env: { ...process.env, PORT },
});

console.log('🌐 正在为你生成外网同学手机可直接打开的高速公网 HTTPS 链接...');
const sshProc = spawn(
  'ssh',
  [
    '-p',
    '443',
    '-o',
    'StrictHostKeyChecking=no',
    '-o',
    'ServerAliveInterval=30',
    '-T',
    `-R0:127.0.0.1:${PORT}`,
    'qr@a.pinggy.io',
  ],
  { cwd: __dirname, stdio: ['ignore', 'pipe', 'pipe'] }
);

let announced = false;
function scanForUrl(chunk) {
  if (announced) return;
  const text = chunk.toString();
  const match = text.match(/https:\/\/[a-z0-9-]+\.run\.pinggy-free\.link/i) ||
                text.match(/https:\/\/[a-z0-9-]+\.free\.pinggy\.net/i);
  if (match) {
    announced = true;
    const publicOrigin = match[0];
    fs.writeFileSync(PUBLIC_JSON, JSON.stringify({ publicOrigin }, null, 2), 'utf8');
    console.log('\n============================================================');
    console.log('✅ 高速公网联机网址已就绪！（国内手机流量/Wi-Fi直连，不限速）');
    console.log(`👉 公网大厅链接: ${publicOrigin}`);
    console.log('💡 首次打开页面若出现英文提示页，点击蓝色「Enter site」按钮即可直接进牌桌！');
    console.log('⚠️ 玩的时候请保持本窗口不要关闭。');
    console.log('============================================================\n');
  }
}

sshProc.stdout.on('data', scanForUrl);
sshProc.stderr.on('data', scanForUrl);

function cleanup() {
  sshProc.kill();
  serverProc.kill();
  process.exit(0);
}

process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);
