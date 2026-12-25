// server/roomManager.js
// 房间与唯一账号会话编排层：管理房间进出、跨连接/断线重连、回合计时器、聊天互动及战绩入库

import {
  GAME_MODES,
  DEFAULT_MODE_ID,
  DEFAULT_ROOM_CONFIG,
  ROUND_OPTIONS,
  MAX_SCORE_OPTIONS,
  QUICK_VOICES,
} from '../shared/doudizhu.js';
import {
  createGameRound,
  applyBidScore,
  applyRobBid,
  assignLandlord,
  applyDoubleChoice,
  applyPlayCards,
  applyPassTurn,
  decideAutoPlay,
  getPersonalMultiplier,
  computeRoundScores,
} from './gameEngine.js';

import {
  createBotSeat,
  decideBotBidScore,
  decideBotRob,
  decideBotDouble,
  decideBotPlay,
} from './botPlayer.js';

const BID_TIMEOUT_SEC = 20;
const DOUBLE_TIMEOUT_SEC = 12;
const PLAY_TIMEOUT_SEC = 30;
const HOSTED_DELAY_MS = 1100;
const BOT_ACTION_DELAY_MS = 850;

export { QUICK_VOICES };

export class RoomManager {
  constructor(io, userStore) {
    this.io = io;
    this.userStore = userStore;
    this.rooms = new Map();            // roomId -> Room
    this.userIdToRoom = new Map();     // userId -> roomId
    this.userIdToSocketId = new Map(); // userId -> active socket.id
    this.socketToUserId = new Map();   // socket.id -> userId
  }

  generateRoomId() {
    let code = '';
    do {
      code = String(Math.floor(100000 + Math.random() * 900000));
    } while (this.rooms.has(code));
    return code;
  }

  getEnabledModesList() {
    return Object.values(GAME_MODES).filter((m) => m.enabled);
  }

  /**
   * 绑定唯一账号与当前 Socket 连接（若该账号在旧页面有残留连接，自动平滑接管）
   */
  bindUserSocket(user, socket) {
    const prevSocketId = this.userIdToSocketId.get(user.userId);
    if (prevSocketId && prevSocketId !== socket.id) {
      this.socketToUserId.delete(prevSocketId);
      const oldSock = this.io.sockets.sockets.get(prevSocketId);
      if (oldSock) {
        oldSock.emit('session_replaced', {
          text: '你的账号已在新的页面或设备登录，当前连接已切换',
        });
      }
    }
    this.userIdToSocketId.set(user.userId, socket.id);
    this.socketToUserId.set(socket.id, user.userId);
  }

  /**
   * 尝试恢复该唯一账号未完成的房间座位（断线重连 / 重新点链接进来均回到原座位）
   */
  tryResumeUserRoom(user, socket) {
    this.bindUserSocket(user, socket);
    const activeRoomId = this.userIdToRoom.get(user.userId);
    if (activeRoomId && this.rooms.has(activeRoomId)) {
      const res = this.joinRoom({ roomId: activeRoomId, user, socket });
      if (res.ok) {
        return { inRoom: true, roomId: activeRoomId, seat: res.seat };
      }
    }
    return { inRoom: false, roomId: null };
  }

  /**
   * 当玩家在大厅或房间修改昵称/头像后同步座位展示
   */
  syncUserProfileInRoom(user) {
    const roomId = this.userIdToRoom.get(user.userId);
    if (!roomId) return;
    const room = this.rooms.get(roomId);
    if (!room) return;
    const seatPlayer = room.seats.find((s) => s && s.userId === user.userId);
    if (seatPlayer) {
      seatPlayer.nickname = user.nickname;
      seatPlayer.avatar = user.avatar;
      seatPlayer.score = user.score;
      this.broadcastRoomState(room);
      this.broadcastLobbyRooms();
    }
  }

  normalizeRoomConfig(raw = {}) {
    const bidMode = raw.bidMode === 'rob' ? 'rob' : DEFAULT_ROOM_CONFIG.bidMode;
    const allowedRounds = new Set(ROUND_OPTIONS.map((o) => o.value));
    const allowedMaxScore = new Set(MAX_SCORE_OPTIONS.map((o) => o.value));
    const rVal = Number(raw.maxRounds);
    const mVal = Number(raw.maxScore);
    return {
      bidMode,
      maxRounds: allowedRounds.has(rVal) ? rVal : DEFAULT_ROOM_CONFIG.maxRounds,
      maxScore: allowedMaxScore.has(mVal) ? mVal : DEFAULT_ROOM_CONFIG.maxScore,
    };
  }

  getPublicRoomsList() {
    const list = [];
    for (const room of this.rooms.values()) {
      const players = room.seats.filter(Boolean).map((p) => ({
        userId: p.userId,
        nickname: p.nickname,
        avatar: p.avatar,
      }));
      if (players.length > 0) {
        const modeMeta = GAME_MODES[room.modeId] || GAME_MODES[DEFAULT_MODE_ID];
        list.push({
          roomId: room.roomId,
          roomName: room.roomName,
          modeId: room.modeId,
          modeName: modeMeta.name,
          roomConfig: room.roomConfig,
          roundNumber: room.roundNumber,
          phase: room.phase,
          playerCount: players.length,
          players,
        });
      }
    }
    return list;
  }

  broadcastLobbyRooms() {
    this.io.to('lobby').emit('lobby_rooms', this.getPublicRoomsList());
  }

  createRoom({ user, socket, roomName, modeId = DEFAULT_MODE_ID, roomConfig = {} }) {
    this.bindUserSocket(user, socket);

    const existingRoomId = this.userIdToRoom.get(user.userId);
    if (existingRoomId) {
      const existingRoom = this.rooms.get(existingRoomId);
      if (existingRoom && existingRoom.phase !== 'WAITING' && existingRoom.phase !== 'SETTLEMENT') {
        return {
          error: `你有一局正在进行的对局（房间 ${existingRoomId}），已自动为你重连`,
          reconnectRoomId: existingRoomId,
        };
      }
      this.leaveRoom(user.userId);
    }

    const validMode = GAME_MODES[modeId]?.enabled ? modeId : DEFAULT_MODE_ID;
    const normalizedConfig = this.normalizeRoomConfig(roomConfig);
    const roomId = this.generateRoomId();
    const room = {
      roomId,
      roomName: (roomName || `${user.nickname}的牌桌`).slice(0, 20),
      modeId: validMode,
      roomConfig: normalizedConfig,
      ownerUserId: user.userId,
      phase: 'WAITING', // WAITING | BIDDING | DOUBLING | PLAYING | SETTLEMENT
      seats: [null, null, null],
      chatHistory: [],
      game: null,
      timer: null,
      deadline: null,
      redealCount: 0,
      roundNumber: 0,
      seriesComplete: false,
      cleanupTimer: null,
    };

    this.rooms.set(roomId, room);
    return this.joinRoom({ roomId, user, socket });
  }

  joinRoom({ roomId, user, socket }) {
    this.bindUserSocket(user, socket);

    const cleanId = String(roomId || '').trim();
    const room = this.rooms.get(cleanId);
    if (!room) {
      return { error: '房间不存在或已解散，请确认房间号' };
    }

    if (room.cleanupTimer) {
      clearTimeout(room.cleanupTimer);
      room.cleanupTimer = null;
    }

    // 1. 唯一账号已在座位上 -> 无缝断线重连 / 跨窗口重回原座位！
    const existingSeatIdx = room.seats.findIndex((s) => s && s.userId === user.userId);
    if (existingSeatIdx !== -1) {
      const player = room.seats[existingSeatIdx];
      player.socketId = socket.id;
      player.online = true;
      player.hosted = false; // 重连自动解除断线托管
      player.nickname = user.nickname;
      player.avatar = user.avatar;
      player.score = user.score;
      player.winCount = user.winCount;
      player.loseCount = user.loseCount;

      this.userIdToRoom.set(user.userId, cleanId);
      socket.leave('lobby');
      socket.join(cleanId);

      this.broadcastRoomState(room);
      this.broadcastLobbyRooms();
      return { ok: true, roomId: cleanId, seat: existingSeatIdx, reconnected: true };
    }

    // 2. 检查该账号是否还在其他进行中的房间里未打完
    const otherRoomId = this.userIdToRoom.get(user.userId);
    if (otherRoomId && otherRoomId !== cleanId) {
      const otherRoom = this.rooms.get(otherRoomId);
      if (otherRoom && otherRoom.phase !== 'WAITING' && otherRoom.phase !== 'SETTLEMENT') {
        return {
          error: `你的账号仍在房间 ${otherRoomId} 对局中，正在为你重连回原牌局`,
          reconnectRoomId: otherRoomId,
        };
      }
      this.leaveRoom(user.userId);
    }

    // 3. 新入座
    const emptySeat = room.seats.findIndex((s) => s === null);
    if (emptySeat === -1) {
      return { error: '该房间已满 3 人，请创建新房间或稍后再试' };
    }

    if (room.phase !== 'WAITING' && room.phase !== 'SETTLEMENT') {
      return { error: '该房间正在对局中，暂时无法加入' };
    }

    room.seats[emptySeat] = {
      seat: emptySeat,
      userId: user.userId,
      username: user.username,
      socketId: socket.id,
      nickname: user.nickname,
      avatar: user.avatar,
      score: user.score, // 真实账号累计总分（初始为 0）
      ready: false,
      online: true,
      hosted: false,
      winCount: user.winCount,
      loseCount: user.loseCount,
      lastVoiceAt: 0,
    };

    this.userIdToRoom.set(user.userId, cleanId);
    socket.leave('lobby');
    socket.join(cleanId);

    this.io.to(cleanId).emit('system_toast', {
      text: `${user.nickname} 加入了房间`,
    });

    this.broadcastRoomState(room);
    this.broadcastLobbyRooms();
    return { ok: true, roomId: cleanId, seat: emptySeat, reconnected: false };
  }

  leaveRoom(userId) {
    const roomId = this.userIdToRoom.get(userId);
    if (!roomId) return { ok: true };
    const room = this.rooms.get(roomId);
    if (!room) {
      this.userIdToRoom.delete(userId);
      return { ok: true };
    }

    if (room.phase !== 'WAITING' && room.phase !== 'SETTLEMENT') {
      return { error: '对局进行中无法直接退出房间，可开启托管，断线后登录原账号也可随时回来' };
    }

    const seatIdx = room.seats.findIndex((s) => s && s.userId === userId);
    if (seatIdx !== -1) {
      const leavingPlayer = room.seats[seatIdx];
      const sock = this.io.sockets.sockets.get(leavingPlayer.socketId);
      if (sock) {
        sock.leave(roomId);
        sock.join('lobby');
      }
      room.seats[seatIdx] = null;
      this.io.to(roomId).emit('system_toast', {
        text: `${leavingPlayer.nickname} 离开了房间`,
      });
    }
    this.userIdToRoom.delete(userId);

    if (room.phase === 'SETTLEMENT') {
      room.phase = 'WAITING';
      room.game = null;
    }

    const remaining = room.seats.filter(Boolean);
    const remainingHumans = remaining.filter((p) => !p.isBot);
    if (remainingHumans.length === 0) {
      this.clearRoomTimer(room);
      for (const b of remaining) {
        this.userIdToRoom.delete(b.userId);
      }
      this.rooms.delete(roomId);
    } else {
      if (room.ownerUserId === userId) {
        room.ownerUserId = remainingHumans[0].userId;
      }
      this.broadcastRoomState(room);
    }
    this.broadcastLobbyRooms();
    return { ok: true };
  }

  handleDisconnect(socket) {
    const userId = this.socketToUserId.get(socket.id);
    this.socketToUserId.delete(socket.id);
    if (!userId) return;

    // 如果该账号已被更新的 socket 接管，忽略旧 socket 的断开事件
    if (this.userIdToSocketId.get(userId) === socket.id) {
      this.userIdToSocketId.delete(userId);
    } else {
      return;
    }

    const roomId = this.userIdToRoom.get(userId);
    if (!roomId) return;
    const room = this.rooms.get(roomId);
    if (!room) return;

    const player = room.seats.find((s) => s && s.userId === userId);
    if (!player) return;

    player.online = false;

    // 出牌阶段断线自动开启临时托管，账号重连回来立即恢复手牌并解除托管
    if (room.phase === 'PLAYING') {
      player.hosted = true;
      if (room.game && room.game.currentTurn === player.seat) {
        this.scheduleHostedPlay(room, player.seat);
      }
    }

    this.broadcastRoomState(room);

    // 若全桌真人玩家均离线，保留房间 30 分钟等待大家重连回来，超时再自动回收内存
    if (room.seats.filter((p) => p && !p.isBot).every((p) => !p.online)) {
      if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
      room.cleanupTimer = setTimeout(() => {
        if (room.seats.filter((p) => p && !p.isBot).every((p) => !p.online)) {
          this.clearRoomTimer(room);
          for (const p of room.seats) {
            if (p) this.userIdToRoom.delete(p.userId);
          }
          this.rooms.delete(roomId);
          this.broadcastLobbyRooms();
        }
      }, 30 * 60 * 1000);
    }
  }

  toggleReady(userId) {
    const room = this.getRoomByUserId(userId);
    if (!room) return { error: '未在房间中' };
    if (room.phase !== 'WAITING' && room.phase !== 'SETTLEMENT') {
      return { error: '当前阶段不可准备' };
    }
    if (room.seriesComplete) {
      return { error: `本场已打满 ${room.roomConfig.maxRounds} 局结束，请退出返回大厅重新开房` };
    }

    const player = room.seats.find((s) => s && s.userId === userId);
    if (!player) return { error: '未找到座位' };

    player.ready = !player.ready;
    this.broadcastRoomState(room);

    const allSeated = room.seats.every((s) => s !== null);
    const allReady = allSeated && room.seats.every((s) => s.ready);
    if (allReady) {
      room.redealCount = 0;
      this.startNewDeal(room);
    }
    return { ok: true, ready: player.ready };
  }

  /**
   * 往当前房间的空座位添加 1 名机器人（自查调试 / 陪练用）
   */
  addBot(userId) {
    const room = this.getRoomByUserId(userId);
    if (!room) return { error: '未在房间中' };
    if (room.phase !== 'WAITING' && room.phase !== 'SETTLEMENT') {
      return { error: '仅在等待开局或结算阶段可添加机器人' };
    }

    const emptySeat = room.seats.findIndex((s) => s === null);
    if (emptySeat === -1) return { error: '房间已满 3 人' };

    const existingNames = new Set(room.seats.filter(Boolean).map((p) => p.nickname));
    const bot = createBotSeat(emptySeat, existingNames);
    room.seats[emptySeat] = bot;
    this.userIdToRoom.set(bot.userId, room.roomId);

    this.io.to(room.roomId).emit('system_toast', {
      text: `${bot.nickname} 已入座（自动准备）`,
    });

    this.broadcastRoomState(room);
    this.broadcastLobbyRooms();

    const allSeated = room.seats.every((s) => s !== null);
    const allReady = allSeated && room.seats.every((s) => s.ready);
    if (allReady) {
      room.redealCount = 0;
      this.startNewDeal(room);
    }
    return { ok: true, botSeat: emptySeat, bot };
  }

  /**
   * 一键补满所有空座位为机器人（单人快速自查开局）
   */
  fillBots(userId) {
    const room = this.getRoomByUserId(userId);
    if (!room) return { error: '未在房间中' };
    if (room.phase !== 'WAITING' && room.phase !== 'SETTLEMENT') {
      return { error: '仅在等待开局或结算阶段可补满机器人' };
    }

    let added = 0;
    while (room.seats.some((s) => s === null)) {
      const res = this.addBot(userId);
      if (res.error) break;
      added += 1;
      if (room.phase === 'BIDDING') break;
    }

    if (added === 0) return { error: '房间已满 3 人' };
    return { ok: true, added };
  }

  /**
   * 移除房间内所有机器人（等待或结算阶段）
   */
  removeBots(userId) {
    const room = this.getRoomByUserId(userId);
    if (!room) return { error: '未在房间中' };
    if (room.phase !== 'WAITING' && room.phase !== 'SETTLEMENT') {
      return { error: '对局进行中无法移除机器人' };
    }

    let removed = 0;
    for (let i = 0; i < 3; i++) {
      const p = room.seats[i];
      if (p && p.isBot) {
        this.userIdToRoom.delete(p.userId);
        room.seats[i] = null;
        removed += 1;
      }
    }

    if (removed > 0) {
      if (room.phase === 'SETTLEMENT') {
        room.phase = 'WAITING';
        room.game = null;
      }
      this.io.to(room.roomId).emit('system_toast', {
        text: `已移除 ${removed} 名机器人`,
      });
      this.broadcastRoomState(room);
      this.broadcastLobbyRooms();
    }
    return { ok: true, removed };
  }

  toggleHosted(userId, forceValue = null) {
    const room = this.getRoomByUserId(userId);
    if (!room || room.phase !== 'PLAYING') return { error: '仅在出牌阶段可切换托管' };
    const player = room.seats.find((s) => s && s.userId === userId);
    if (!player) return { error: '未找到玩家' };

    player.hosted = forceValue !== null ? Boolean(forceValue) : !player.hosted;
    this.broadcastRoomState(room);

    if (player.hosted && room.game && room.game.currentTurn === player.seat) {
      this.scheduleHostedPlay(room, player.seat);
    }
    return { ok: true, hosted: player.hosted };
  }

  /* ==================== 核心对局流程调度 ==================== */

  startNewDeal(room) {
    this.clearRoomTimer(room);
    room.phase = 'BIDDING';
    room.roundNumber += 1;

    for (const p of room.seats) {
      if (p) {
        if (!p.isBot) {
          const freshUser = this.userStore.getUserById(p.userId);
          if (freshUser) p.score = freshUser.score;
          p.hosted = !p.online;
        } else {
          p.hosted = false;
        }
        p.ready = false;
      }
    }

    room.game = createGameRound(room.modeId, room.roomConfig);

    this.io.to(room.roomId).emit('game_event', {
      type: 'DEAL_START',
      roundNumber: room.roundNumber,
      firstBidder: room.game.firstBidder,
    });

    this.armBidTimer(room);
    this.broadcastRoomState(room);
    this.broadcastLobbyRooms();
  }

  /**
   * 玩家叫抢操作（bidMode === 'rob'）：want = true(叫地主/抢地主) | false(不叫/不抢)
   */
  handleBidRob(userId, want, isTimeout = false) {
    const room = this.getRoomByUserId(userId);
    if (!room || room.phase !== 'BIDDING' || !room.game) {
      return { error: '当前不在叫抢阶段' };
    }
    const g = room.game;
    if (g.bidMode !== 'rob') {
      return { error: '当前房间为叫分模式' };
    }

    const seat = room.seats.findIndex((s) => s && s.userId === userId);
    if (seat === -1) return { error: '未在座位上' };

    const res = applyRobBid(g, seat, Boolean(want));
    if (res.error) return res;

    this.clearRoomTimer(room);

    this.io.to(room.roomId).emit('game_event', {
      type: 'BID_ACTION',
      seat,
      want: Boolean(want),
      score: want ? 1 : 0,
      highestBid: g.highestBid,
      label: res.label,
      isTimeout,
    });

    if (res.outcome === 'NEXT_BIDDER') {
      this.armBidTimer(room);
      this.broadcastRoomState(room);
      return { ok: true };
    }

    if (res.outcome === 'LANDLORD_DECIDED') {
      this.finalizeLandlord(room, res.landlordSeat, res.bidScore);
      return { ok: true };
    }

    if (room.redealCount < 2) {
      room.redealCount += 1;
      this.io.to(room.roomId).emit('system_toast', {
        text: `三人均不叫地主，重新洗牌发牌（第 ${room.redealCount} 次）`,
      });
      this.broadcastRoomState(room);
      room.timer = setTimeout(() => this.startNewDeal(room), 1500);
      return { ok: true };
    }

    this.finalizeLandlord(room, g.firstBidder, 1);
    return { ok: true };
  }

  /**
   * 玩家叫分：score 为 0 (不叫) | 1 | 2 | 3
   */
  handleBidScore(userId, score, isTimeout = false) {
    const room = this.getRoomByUserId(userId);
    if (!room || room.phase !== 'BIDDING' || !room.game) {
      return { error: '当前不在叫分阶段' };
    }

    const g = room.game;
    const seat = room.seats.findIndex((s) => s && s.userId === userId);
    if (seat === -1) return { error: '未在座位上' };

    const res = applyBidScore(g, seat, score);
    if (res.error) return res;

    this.clearRoomTimer(room);

    this.io.to(room.roomId).emit('game_event', {
      type: 'BID_ACTION',
      seat,
      score: Number(score),
      highestBid: g.highestBid,
      label: res.label,
      isTimeout,
    });

    if (res.outcome === 'NEXT_BIDDER') {
      this.armBidTimer(room);
      this.broadcastRoomState(room);
      return { ok: true };
    }

    if (res.outcome === 'LANDLORD_DECIDED') {
      this.finalizeLandlord(room, res.landlordSeat, res.bidScore);
      return { ok: true };
    }

    // 3 人全部“不叫”
    if (room.redealCount < 2) {
      room.redealCount += 1;
      this.io.to(room.roomId).emit('system_toast', {
        text: `三人均不叫分，重新洗牌发牌（第 ${room.redealCount} 次）`,
      });
      this.broadcastRoomState(room);
      room.timer = setTimeout(() => this.startNewDeal(room), 1500);
      return { ok: true };
    }

    // 连续第 3 次无人叫分，由首叫玩家以 1 分成为地主
    this.finalizeLandlord(room, g.firstBidder, 1);
    return { ok: true };
  }

  armBidTimer(room) {
    this.setPhaseTimer(room, BID_TIMEOUT_SEC, () => {
      const currentSeat = room.game?.currentTurn;
      const uid = room.seats[currentSeat]?.userId;
      if (!uid || !room.game) return;
      if (room.game.bidMode === 'rob') {
        this.handleBidRob(uid, false, true);
      } else {
        this.handleBidScore(uid, 0, true);
      }
    });

    const curSeat = room.game?.currentTurn;
    const player = room.seats[curSeat];
    if (player && player.isBot) {
      setTimeout(() => {
        if (
          room.phase === 'BIDDING' &&
          room.game &&
          room.game.currentTurn === curSeat &&
          room.seats[curSeat]?.isBot
        ) {
          if (room.game.bidMode === 'rob') {
            const want = decideBotRob(room.game.hands[curSeat], room.game.callerSeat === null);
            this.handleBidRob(player.userId, want, false);
          } else {
            const score = decideBotBidScore(room.game.hands[curSeat], room.game.highestBid);
            this.handleBidScore(player.userId, score, false);
          }
        }
      }, BOT_ACTION_DELAY_MS);
    }
  }

  finalizeLandlord(room, landlordSeat, bidScore) {
    const g = room.game;
    assignLandlord(g, landlordSeat, bidScore);
    room.phase = 'DOUBLING';

    this.io.to(room.roomId).emit('game_event', {
      type: 'LANDLORD_DECIDED',
      landlordSeat,
      bidScore,
      bottomCards: g.bottomCards,
    });

    this.setPhaseTimer(room, DOUBLE_TIMEOUT_SEC, () => {
      if (room.phase !== 'DOUBLING' || !room.game) return;
      for (let s = 0; s < 3; s++) {
        if (!room.game.doubleDecided[s]) {
          applyDoubleChoice(room.game, s, 1);
        }
      }
      this.enterPlayingPhase(room);
    });

    // 机器人自动选择加倍 / 不加倍
    room.seats.forEach((p, s) => {
      if (!p || !p.isBot) return;
      setTimeout(() => {
        if (room.phase === 'DOUBLING' && room.game && !room.game.doubleDecided[s]) {
          const factor = decideBotDouble(room.game.hands[s], s === room.game.landlordSeat);
          this.handleDouble(p.userId, factor);
        }
      }, 650 + s * 220);
    });

    this.broadcastRoomState(room);
  }

  handleDouble(userId, factor) {
    const room = this.getRoomByUserId(userId);
    if (!room || room.phase !== 'DOUBLING' || !room.game) return { error: '不在加倍阶段' };

    const g = room.game;
    const seat = room.seats.findIndex((s) => s && s.userId === userId);
    if (seat === -1) return { error: '无效座位' };

    const res = applyDoubleChoice(g, seat, factor);
    if (res.error) return res;

    this.io.to(room.roomId).emit('game_event', {
      type: 'DOUBLE_ACTION',
      seat,
      factor: res.validFactor,
      label: res.label,
    });

    if (res.allDecided) {
      this.clearRoomTimer(room);
      setTimeout(() => {
        if (room.phase === 'DOUBLING') this.enterPlayingPhase(room);
      }, 450);
    }

    this.broadcastRoomState(room);
    return { ok: true };
  }

  enterPlayingPhase(room) {
    if (!room.game) return;
    const g = room.game;
    room.phase = 'PLAYING';
    g.currentTurn = g.landlordSeat;
    g.seatActions = [null, null, null];

    this.io.to(room.roomId).emit('game_event', {
      type: 'PLAY_PHASE_START',
      landlordSeat: g.landlordSeat,
    });

    this.armPlayTimer(room);
    this.broadcastRoomState(room);
  }

  armPlayTimer(room) {
    if (!room.game || room.phase !== 'PLAYING') return;
    const currentSeat = room.game.currentTurn;
    const player = room.seats[currentSeat];

    this.setPhaseTimer(room, PLAY_TIMEOUT_SEC, () => {
      this.autoActForSeat(room, currentSeat, true);
    });

    if (player && player.isBot) {
      setTimeout(() => {
        if (
          room.phase === 'PLAYING' &&
          room.game &&
          room.game.currentTurn === currentSeat &&
          room.seats[currentSeat]?.isBot
        ) {
          const decision = decideBotPlay(room.game, currentSeat);
          if (decision.action === 'play') {
            this.handlePlayCards(player.userId, decision.cardIds, false);
          } else {
            this.handlePassTurn(player.userId, false);
          }
        }
      }, BOT_ACTION_DELAY_MS);
    } else if (player && player.hosted) {
      this.scheduleHostedPlay(room, currentSeat);
    }
  }

  scheduleHostedPlay(room, seat) {
    setTimeout(() => {
      if (
        room.phase === 'PLAYING' &&
        room.game &&
        room.game.currentTurn === seat &&
        room.seats[seat]?.hosted
      ) {
        this.autoActForSeat(room, seat, false);
      }
    }, HOSTED_DELAY_MS);
  }

  autoActForSeat(room, seat, isTimeout) {
    if (room.phase !== 'PLAYING' || !room.game || room.game.currentTurn !== seat) return;
    const player = room.seats[seat];
    if (!player) return;

    const decision = decideAutoPlay(room.game, seat, Boolean(player.hosted), isTimeout);
    if (decision.action === 'play') {
      this.handlePlayCards(player.userId, decision.cardIds, isTimeout);
    } else {
      this.handlePassTurn(player.userId, isTimeout);
    }
  }

  handlePlayCards(userId, cardIds, isAuto = false) {
    const room = this.getRoomByUserId(userId);
    if (!room || room.phase !== 'PLAYING' || !room.game) return { error: '当前不在出牌阶段' };

    const g = room.game;
    const seat = room.seats.findIndex((s) => s && s.userId === userId);
    if (seat === -1) return { error: '未在座位上' };

    const res = applyPlayCards(g, seat, cardIds);
    if (res.error) return res;

    this.clearRoomTimer(room);

    this.io.to(room.roomId).emit('game_event', {
      type: 'CARDS_PLAYED',
      seat,
      cards: res.orderedDisplayCards,
      handInfo: res.handInfo,
      eventMultiplier: g.eventMultiplier,
      remainingCount: res.remainingCount,
      alertCount: res.remainingCount === 1 || res.remainingCount === 2 ? res.remainingCount : 0,
      isAuto,
    });

    if (res.isWin) {
      this.finishRound(room, seat);
      return { ok: true };
    }

    this.armPlayTimer(room);
    this.broadcastRoomState(room);
    return { ok: true };
  }

  handlePassTurn(userId, isAuto = false) {
    const room = this.getRoomByUserId(userId);
    if (!room || room.phase !== 'PLAYING' || !room.game) return { error: '当前不在出牌阶段' };

    const g = room.game;
    const seat = room.seats.findIndex((s) => s && s.userId === userId);
    if (seat === -1) return { error: '未在座位上' };

    const res = applyPassTurn(g, seat);
    if (res.error) return res;

    this.clearRoomTimer(room);

    this.io.to(room.roomId).emit('game_event', {
      type: 'PASS_TURN',
      seat,
      isAuto,
    });

    this.armPlayTimer(room);
    this.broadcastRoomState(room);
    return { ok: true };
  }

  /**
   * 结算本局并将每场最终分数持久化到三位玩家的注册账号战绩中
   */
  finishRound(room, winnerSeat) {
    this.clearRoomTimer(room);
    const g = room.game;
    room.phase = 'SETTLEMENT';

    const scoreResult = computeRoundScores(g, winnerSeat);
    const modeMeta = GAME_MODES[room.modeId] || GAME_MODES[DEFAULT_MODE_ID];

    const seatResults = room.seats.map((p, idx) => {
      const isLandlord = idx === scoreResult.landlordSeat;
      const isWinner = isLandlord ? scoreResult.landlordWon : !scoreResult.landlordWon;
      return {
        userId: p.userId,
        nickname: p.nickname,
        avatar: p.avatar,
        seat: idx,
        isLandlord,
        isWinner,
        doubleFactor: g.doubleFactors[idx],
        effectiveMultiplier: scoreResult.effectiveMultipliers[idx],
        delta: scoreResult.deltas[idx],
      };
    });

    const { matchRecord, playersRecord } = this.userStore.recordMatch({
      roomId: room.roomId,
      roundNumber: room.roundNumber,
      modeId: room.modeId,
      modeName: modeMeta.name,
      bidScore: scoreResult.bidScore,
      eventMultiplier: scoreResult.eventMultiplier,
      bombCount: scoreResult.bombCount,
      isSpring: scoreResult.isSpring,
      isAntiSpring: scoreResult.isAntiSpring,
      landlordSeat: scoreResult.landlordSeat,
      landlordWon: scoreResult.landlordWon,
      seatResults,
    });

    // 同步房间内每位玩家的最新总积分与胜负场次
    const details = room.seats.map((p, idx) => {
      const rec = playersRecord[idx];
      p.score = rec.scoreAfter;
      if (rec.isWinner) p.winCount += 1;
      else p.loseCount += 1;
      p.hosted = false;
      p.ready = Boolean(p.isBot); // 机器人结算后保持自动准备，方便房主直接点“再来一局”

      return {
        seat: idx,
        userId: p.userId,
        username: p.username,
        nickname: p.nickname,
        avatar: p.avatar,
        isLandlord: rec.isLandlord,
        isWinner: rec.isWinner,
        doubleFactor: rec.doubleFactor,
        effectiveMultiplier: rec.effectiveMultiplier,
        delta: rec.delta,
        scoreBefore: rec.scoreBefore,
        scoreAfter: rec.scoreAfter, // 本场结束后的最终分数
        remainingCards: g.hands[idx],
      };
    });

    const maxRounds = room.roomConfig.maxRounds || 0;
    const seriesComplete = maxRounds > 0 && room.roundNumber >= maxRounds;
    room.seriesComplete = seriesComplete;

    g.settlement = {
      matchId: matchRecord.matchId,
      modeId: room.modeId,
      modeName: modeMeta.name,
      roundNumber: room.roundNumber,
      maxRounds,
      seriesComplete,
      bidMode: scoreResult.bidMode,
      robCount: scoreResult.robCount,
      maxScore: scoreResult.maxScore,
      capped: scoreResult.capped,
      winnerSeat,
      landlordSeat: scoreResult.landlordSeat,
      landlordWon: scoreResult.landlordWon,
      isSpring: scoreResult.isSpring,
      isAntiSpring: scoreResult.isAntiSpring,
      bidScore: scoreResult.bidScore,
      bombCount: scoreResult.bombCount,
      eventMultiplier: scoreResult.eventMultiplier,
      details,
    };

    this.io.to(room.roomId).emit('game_event', {
      type: 'ROUND_SETTLEMENT',
      settlement: g.settlement,
    });

    this.broadcastRoomState(room);
    this.broadcastLobbyRooms();
  }

  /* ==================== 牌桌聊天、快捷语音与互动道具 ==================== */

  handleQuickVoice(userId, voiceId) {
    const room = this.getRoomByUserId(userId);
    if (!room) return { error: '未在房间中' };
    const player = room.seats.find((s) => s && s.userId === userId);
    if (!player) return { error: '无效玩家' };

    const now = Date.now();
    if (now - player.lastVoiceAt < 1200) return { error: '发言太快啦，歇口气' };
    player.lastVoiceAt = now;

    const voice = QUICK_VOICES.find((v) => v.id === voiceId);
    if (!voice) return { error: '未知快捷语音' };

    this.io.to(room.roomId).emit('social_event', {
      type: 'QUICK_VOICE',
      seat: player.seat,
      nickname: player.nickname,
      voiceId: voice.id,
      text: voice.text,
    });
    return { ok: true };
  }

  handleEmoji(userId, emoji) {
    const room = this.getRoomByUserId(userId);
    if (!room) return { error: '未在房间中' };
    const player = room.seats.find((s) => s && s.userId === userId);
    if (!player) return { error: '无效玩家' };

    const safeEmoji = String(emoji || '😄').slice(0, 8);
    this.io.to(room.roomId).emit('social_event', {
      type: 'EMOJI',
      seat: player.seat,
      emoji: safeEmoji,
    });
    return { ok: true };
  }

  handleThrowProp(userId, targetSeat, propId) {
    const room = this.getRoomByUserId(userId);
    if (!room) return { error: '未在房间中' };
    const player = room.seats.find((s) => s && s.userId === userId);
    if (!player) return { error: '无效玩家' };

    const tSeat = Number(targetSeat);
    if (![0, 1, 2].includes(tSeat) || !room.seats[tSeat]) return { error: '目标座位无人' };

    const allowedProps = ['tomato', 'flower', 'beer', 'firecracker'];
    if (!allowedProps.includes(propId)) return { error: '未知互动道具' };

    this.io.to(room.roomId).emit('social_event', {
      type: 'THROW_PROP',
      fromSeat: player.seat,
      toSeat: tSeat,
      propId,
    });
    return { ok: true };
  }

  handleChatMessage(userId, text) {
    const room = this.getRoomByUserId(userId);
    if (!room) return { error: '未在房间中' };
    const player = room.seats.find((s) => s && s.userId === userId);
    if (!player) return { error: '无效玩家' };

    const cleanText = String(text || '').trim().slice(0, 120);
    if (!cleanText) return { error: '消息不能为空' };

    const msg = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      seat: player.seat,
      nickname: player.nickname,
      avatar: player.avatar,
      text: cleanText,
      time: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
    };

    room.chatHistory.push(msg);
    if (room.chatHistory.length > 50) room.chatHistory.shift();

    this.io.to(room.roomId).emit('chat_message', msg);
    return { ok: true };
  }

  /* ==================== 状态序列化与计时器工具 ==================== */

  getRoomByUserId(userId) {
    const roomId = this.userIdToRoom.get(userId);
    return roomId ? this.rooms.get(roomId) : null;
  }

  setPhaseTimer(room, seconds, callback) {
    this.clearRoomTimer(room);
    room.deadline = Date.now() + seconds * 1000;
    room.timer = setTimeout(() => {
      room.timer = null;
      room.deadline = null;
      callback();
    }, seconds * 1000);
  }

  clearRoomTimer(room) {
    if (room.timer) {
      clearTimeout(room.timer);
      room.timer = null;
    }
    room.deadline = null;
  }

  /**
   * 为每位玩家单独裁剪防作弊视图（仅本人可见自己的手牌，结算阶段全部摊牌）
   */
  buildStateForSeat(room, viewerSeat) {
    const g = room.game;
    const isSettlement = room.phase === 'SETTLEMENT';
    const modeMeta = GAME_MODES[room.modeId] || GAME_MODES[DEFAULT_MODE_ID];

    const seatsView = room.seats.map((p, idx) => {
      if (!p) return null;
      return {
        seat: idx,
        userId: p.userId,
        username: p.username,
        nickname: p.nickname,
        avatar: p.avatar,
        score: p.score,
        ready: p.ready,
        online: p.online,
        hosted: p.hosted,
        isBot: Boolean(p.isBot),
        isOwner: p.userId === room.ownerUserId,
        winCount: p.winCount,
        loseCount: p.loseCount,
        cardCount: g ? g.hands[idx].length : 0,
        revealedCards: isSettlement && g ? g.hands[idx] : null,
        isLandlord: g ? g.landlordSeat === idx : false,
        bidValue: g ? g.seatBids[idx] : null,
        doubleFactor: g ? g.doubleFactors[idx] : 1,
        doubleDecided: g ? g.doubleDecided[idx] : false,
        action: g ? g.seatActions[idx] : null,
      };
    });

    const myPersonalMultiplier = g ? getPersonalMultiplier(g, viewerSeat) : 1;

    return {
      roomId: room.roomId,
      roomName: room.roomName,
      modeId: room.modeId,
      modeName: modeMeta.name,
      roomConfig: room.roomConfig,
      seriesComplete: Boolean(room.seriesComplete),
      phase: room.phase,
      roundNumber: room.roundNumber,
      mySeat: viewerSeat,
      deadline: room.deadline,
      serverNow: Date.now(),
      seats: seatsView,
      chatHistory: room.chatHistory,
      game: g
        ? {
            myCards: viewerSeat >= 0 ? g.hands[viewerSeat] : [],
            bottomCards: g.bottomRevealed ? g.bottomCards : [null, null, null],
            bottomCardIds: g.bottomRevealed ? g.bottomCardIds : [],
            bottomRevealed: g.bottomRevealed,
            landlordSeat: g.landlordSeat,
            bidMode: g.bidMode,
            isCallingPhase: g.callerSeat === null,
            robCount: g.robCount || 0,
            maxScore: g.maxScore || 0,
            highestBid: g.highestBid,
            bidScore: g.bidScore,
            eventMultiplier: g.eventMultiplier,
            myPersonalMultiplier,
            bombCount: g.bombCount,
            currentTurn: g.currentTurn,
            mustLead: !g.lastPlay || g.lastPlay.seat === g.currentTurn,
            lastPlay: g.lastPlay,
            settlement: g.settlement,
          }
        : null,
    };
  }

  broadcastRoomState(room) {
    for (let idx = 0; idx < 3; idx++) {
      const p = room.seats[idx];
      if (p && p.online && p.socketId) {
        const sock = this.io.sockets.sockets.get(p.socketId);
        if (sock) {
          sock.emit('room_state', this.buildStateForSeat(room, idx));
        }
      }
    }
  }
}
