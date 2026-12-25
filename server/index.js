// server/index.js
// HTTP 与 Socket.IO 服务入口：静态资源托管、账号注册登录鉴权、战绩查询与房间实时指令分发

import express from 'express';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { UserStore } from './userStore.js';
import { RoomManager, QUICK_VOICES } from './roomManager.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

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

export function createDoudizhuApp({ storeFilePath } = {}) {
  const app = express();
  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    cors: { origin: '*' },
    pingInterval: 15000,
    pingTimeout: 20000,
  });

  const userStore = new UserStore(storeFilePath !== undefined ? { filePath: storeFilePath } : {});
  const roomManager = new RoomManager(io, userStore);

  app.use('/shared', express.static(path.join(ROOT_DIR, 'shared')));
  app.use(express.static(path.join(ROOT_DIR, 'public')));

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      rooms: roomManager.rooms.size,
      lanIps: getLocalIPv4List(),
      modes: roomManager.getEnabledModesList(),
      quickVoices: QUICK_VOICES,
    });
  });

  app.get('*', (_req, res) => {
    res.sendFile(path.join(ROOT_DIR, 'public', 'index.html'));
  });

  const requireUser = (authToken, ack) => {
    const user = userStore.getUserByToken(authToken);
    if (!user) {
      ack?.({ error: '请先登录你的唯一账号', authRequired: true });
      return null;
    }
    return user;
  };

  io.on('connection', (socket) => {
    socket.join('lobby');

    // 客户端连接握手（若携带已登录的 authToken，自动恢复账号并重连正在进行的牌局）
    socket.on('init_session', ({ authToken } = {}, ack) => {
      const baseMeta = {
        lanIps: getLocalIPv4List(),
        modes: roomManager.getEnabledModesList(),
        quickVoices: QUICK_VOICES,
        rooms: roomManager.getPublicRoomsList(),
      };

      const user = userStore.getUserByToken(authToken);
      if (!user) {
        ack?.({ ok: true, authenticated: false, ...baseMeta });
        return;
      }

      const resume = roomManager.tryResumeUserRoom(user, socket);
      ack?.({
        ok: true,
        authenticated: true,
        user,
        inRoom: resume.inRoom,
        roomId: resume.roomId,
        ...baseMeta,
      });
    });

    // 注册唯一新账号（初始 0 分）
    socket.on('auth_register', (payload = {}, ack) => {
      const res = userStore.register(payload);
      if (res.error) {
        ack?.(res);
        return;
      }
      roomManager.bindUserSocket(res.user, socket);
      ack?.({
        ok: true,
        authToken: res.authToken,
        user: res.user,
        inRoom: false,
        rooms: roomManager.getPublicRoomsList(),
      });
    });

    // 登录已有唯一账号（若该账号在某张牌桌上断线，登录后自动重回原座位！）
    socket.on('auth_login', (payload = {}, ack) => {
      const res = userStore.login(payload);
      if (res.error) {
        ack?.(res);
        return;
      }
      const resume = roomManager.tryResumeUserRoom(res.user, socket);
      ack?.({
        ok: true,
        authToken: res.authToken,
        user: res.user,
        inRoom: resume.inRoom,
        roomId: resume.roomId,
        rooms: roomManager.getPublicRoomsList(),
      });
    });

    // 退出登录
    socket.on('auth_logout', ({ authToken } = {}, ack) => {
      const user = userStore.getUserByToken(authToken);
      if (user) {
        const room = roomManager.getRoomByUserId(user.userId);
        if (room && (room.phase === 'WAITING' || room.phase === 'SETTLEMENT')) {
          roomManager.leaveRoom(user.userId);
        }
      }
      userStore.logout(authToken);
      ack?.({ ok: true });
    });

    // 修改账号昵称 / 头像
    socket.on('update_profile', ({ authToken, nickname, avatar } = {}, ack) => {
      const user = requireUser(authToken, ack);
      if (!user) return;
      const res = userStore.updateProfile(user.userId, { nickname, avatar });
      if (res.ok) {
        roomManager.syncUserProfileInRoom(res.user);
      }
      ack?.(res);
    });

    // 查看账号累计总分与历史每一场结束战绩
    socket.on('get_match_history', ({ authToken } = {}, ack) => {
      const user = requireUser(authToken, ack);
      if (!user) return;
      ack?.(userStore.getUserHistory(user.userId, 50));
    });

    socket.on('get_lobby_rooms', (_payload, ack) => {
      ack?.({ ok: true, rooms: roomManager.getPublicRoomsList() });
    });

    socket.on('create_room', ({ authToken, roomName, modeId, roomConfig } = {}, ack) => {
      const user = requireUser(authToken, ack);
      if (!user) return;
      ack?.(roomManager.createRoom({ user, socket, roomName, modeId, roomConfig }));
    });

    socket.on('join_room', ({ authToken, roomId } = {}, ack) => {
      const user = requireUser(authToken, ack);
      if (!user) return;
      ack?.(roomManager.joinRoom({ roomId, user, socket }));
    });

    socket.on('leave_room', ({ authToken } = {}, ack) => {
      const user = requireUser(authToken, ack);
      if (!user) return;
      ack?.(roomManager.leaveRoom(user.userId));
    });

    socket.on('toggle_ready', ({ authToken } = {}, ack) => {
      const user = requireUser(authToken, ack);
      if (!user) return;
      ack?.(roomManager.toggleReady(user.userId));
    });

    // 自查调试机器人接口
    socket.on('add_bot', ({ authToken } = {}, ack) => {
      const user = requireUser(authToken, ack);
      if (!user) return;
      ack?.(roomManager.addBot(user.userId));
    });

    socket.on('fill_bots', ({ authToken } = {}, ack) => {
      const user = requireUser(authToken, ack);
      if (!user) return;
      ack?.(roomManager.fillBots(user.userId));
    });

    socket.on('remove_bots', ({ authToken } = {}, ack) => {
      const user = requireUser(authToken, ack);
      if (!user) return;
      ack?.(roomManager.removeBots(user.userId));
    });

    socket.on('toggle_hosted', ({ authToken, hosted } = {}, ack) => {
      const user = requireUser(authToken, ack);
      if (!user) return;
      ack?.(roomManager.toggleHosted(user.userId, hosted ?? null));
    });

    // 1 / 2 / 3 分叫地主（score: 0 | 1 | 2 | 3）
    socket.on('bid_score', ({ authToken, score } = {}, ack) => {
      const user = requireUser(authToken, ack);
      if (!user) return;
      ack?.(roomManager.handleBidScore(user.userId, Number(score), false));
    });

    // 叫抢模式：叫地主 / 抢地主（want: boolean）
    socket.on('bid_rob', ({ authToken, want } = {}, ack) => {
      const user = requireUser(authToken, ack);
      if (!user) return;
      ack?.(roomManager.handleBidRob(user.userId, Boolean(want), false));
    });

    socket.on('double_action', ({ authToken, factor } = {}, ack) => {
      const user = requireUser(authToken, ack);
      if (!user) return;
      ack?.(roomManager.handleDouble(user.userId, Number(factor)));
    });

    socket.on('play_cards', ({ authToken, cardIds } = {}, ack) => {
      const user = requireUser(authToken, ack);
      if (!user) return;
      ack?.(roomManager.handlePlayCards(user.userId, cardIds, false));
    });

    socket.on('pass_turn', ({ authToken } = {}, ack) => {
      const user = requireUser(authToken, ack);
      if (!user) return;
      ack?.(roomManager.handlePassTurn(user.userId, false));
    });

    socket.on('quick_voice', ({ authToken, voiceId } = {}, ack) => {
      const user = requireUser(authToken, ack);
      if (!user) return;
      ack?.(roomManager.handleQuickVoice(user.userId, voiceId));
    });

    socket.on('send_emoji', ({ authToken, emoji } = {}, ack) => {
      const user = requireUser(authToken, ack);
      if (!user) return;
      ack?.(roomManager.handleEmoji(user.userId, emoji));
    });

    socket.on('throw_prop', ({ authToken, targetSeat, propId } = {}, ack) => {
      const user = requireUser(authToken, ack);
      if (!user) return;
      ack?.(roomManager.handleThrowProp(user.userId, targetSeat, propId));
    });

    socket.on('chat_message', ({ authToken, text } = {}, ack) => {
      const user = requireUser(authToken, ack);
      if (!user) return;
      ack?.(roomManager.handleChatMessage(user.userId, text));
    });

    socket.on('disconnect', () => {
      roomManager.handleDisconnect(socket);
    });
  });

  return { app, httpServer, io, userStore, roomManager };
}

// 直接作为主程序运行时监听端口
const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainModule) {
  const { httpServer } = createDoudizhuApp();
  const PORT = Number(process.env.PORT || 3000);
  const HOST = process.env.HOST || '0.0.0.0';

  httpServer.listen(PORT, HOST, () => {
    const lanIps = getLocalIPv4List();
    console.log('\n====================================================');
    console.log('🃏 欢乐竞技斗地主 (唯一账号 · 1/2/3叫分联机版) 已启动！');
    console.log(`👉 本机访问地址:   http://localhost:${PORT}`);
    for (const ip of lanIps) {
      console.log(`👉 局域网联机地址: http://${ip}:${PORT}`);
    }
    console.log('💡 同一局域网/校园网的朋友在手机或电脑打开上方局域网地址即可登录入座！');
    console.log('🛑 关闭本窗口或按 Ctrl + C 即可停止游戏服务。');
    console.log('====================================================\n');
  });
}
