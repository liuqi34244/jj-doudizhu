// server/index.js
import express from 'express';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { RoomManager, QUICK_VOICES } from './roomManager.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: { origin: '*' },
  pingInterval: 15000,
  pingTimeout: 20000,
});

const roomManager = new RoomManager(io);

// 托管前端静态资源与前后端共享规则引擎
app.use('/shared', express.static(path.join(ROOT_DIR, 'shared')));
app.use(express.static(path.join(ROOT_DIR, 'public')));

app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    rooms: roomManager.rooms.size,
    quickVoices: QUICK_VOICES,
  });
});

// SPA 兜底（兼容 ?room=xxxxxx 或子路径）
app.get('*', (_req, res) => {
  res.sendFile(path.join(ROOT_DIR, 'public', 'index.html'));
});

io.on('connection', (socket) => {
  socket.join('lobby');
  socket.emit('lobby_rooms', roomManager.getPublicRoomsList());

  // 客户端初始化握手（检查是否有断线未完的对局）
  socket.on('init_session', ({ token, nickname, avatar } = {}, ack) => {
    if (!token) {
      ack?.({ ok: false, error: '缺少会话标识' });
      return;
    }
    const activeRoomId = roomManager.tokenToRoom.get(token);
    if (activeRoomId && roomManager.rooms.has(activeRoomId)) {
      const res = roomManager.joinRoom({ roomId: activeRoomId, token, nickname, avatar, socket });
      ack?.({
        ok: true,
        inRoom: Boolean(res.ok),
        roomId: res.ok ? activeRoomId : null,
        quickVoices: QUICK_VOICES,
      });
      return;
    }
    ack?.({
      ok: true,
      inRoom: false,
      rooms: roomManager.getPublicRoomsList(),
      quickVoices: QUICK_VOICES,
    });
  });

  socket.on('get_lobby_rooms', (_payload, ack) => {
    ack?.({ ok: true, rooms: roomManager.getPublicRoomsList() });
  });

  socket.on('create_room', ({ token, nickname, avatar, roomName } = {}, ack) => {
    const res = roomManager.createRoom({ token, nickname, avatar, roomName, socket });
    ack?.(res);
  });

  socket.on('join_room', ({ roomId, token, nickname, avatar } = {}, ack) => {
    const res = roomManager.joinRoom({ roomId, token, nickname, avatar, socket });
    ack?.(res);
  });

  socket.on('leave_room', ({ token } = {}, ack) => {
    const res = roomManager.leaveRoom(token);
    ack?.(res);
  });

  socket.on('toggle_ready', ({ token } = {}, ack) => {
    const res = roomManager.toggleReady(token);
    ack?.(res);
  });

  socket.on('toggle_hosted', ({ token, hosted } = {}, ack) => {
    const res = roomManager.toggleHosted(token, hosted ?? null);
    ack?.(res);
  });

  socket.on('bid_action', ({ token, want } = {}, ack) => {
    const res = roomManager.handleBid(token, Boolean(want), false);
    ack?.(res);
  });

  socket.on('double_action', ({ token, factor } = {}, ack) => {
    const res = roomManager.handleDouble(token, Number(factor));
    ack?.(res);
  });

  socket.on('play_cards', ({ token, cardIds } = {}, ack) => {
    const res = roomManager.handlePlayCards(token, cardIds, false);
    ack?.(res);
  });

  socket.on('pass_turn', ({ token } = {}, ack) => {
    const res = roomManager.handlePassTurn(token, false);
    ack?.(res);
  });

  socket.on('quick_voice', ({ token, voiceId } = {}, ack) => {
    const res = roomManager.handleQuickVoice(token, voiceId);
    ack?.(res);
  });

  socket.on('send_emoji', ({ token, emoji } = {}, ack) => {
    const res = roomManager.handleEmoji(token, emoji);
    ack?.(res);
  });

  socket.on('throw_prop', ({ token, targetSeat, propId } = {}, ack) => {
    const res = roomManager.handleThrowProp(token, targetSeat, propId);
    ack?.(res);
  });

  socket.on('chat_message', ({ token, text } = {}, ack) => {
    const res = roomManager.handleChatMessage(token, text);
    ack?.(res);
  });

  socket.on('disconnect', () => {
    roomManager.handleDisconnect(socket);
  });
});

function getLocalIPv4List() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push(net.address);
      }
    }
  }
  return ips;
}

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

httpServer.listen(PORT, HOST, () => {
  const lanIps = getLocalIPv4List();
  console.log('\n====================================================');
  console.log('🃏 欢乐竞技斗地主 (JJ风联机版) 服务已启动！');
  console.log(`👉 本机访问地址:   http://localhost:${PORT}`);
  for (const ip of lanIps) {
    console.log(`👉 局域网联机地址: http://${ip}:${PORT}`);
  }
  console.log('💡 将云服务器 IP:端口 或内网穿透网址发给朋友即可一键入座！');
  console.log('====================================================\n');
});
