// server/roomManager.js
import {
  dealCards,
  sortCardsDesc,
  analyzeHand,
  canHandBeat,
  sortPlayedCardsForDisplay,
  findHintHands,
  HAND_TYPES,
} from '../shared/doudizhu.js';

const BASE_SCORE = 100;
const INITIAL_COINS = 10000;
const RELIEF_THRESHOLD = 1000;
const RELIEF_AMOUNT = 5000;

const BID_TIMEOUT_SEC = 20;
const DOUBLE_TIMEOUT_SEC = 12;
const PLAY_TIMEOUT_SEC = 30;
const HOSTED_DELAY_MS = 1100;

export const QUICK_VOICES = [
  { id: 'v1', text: '快点啊，我等得花儿都谢了！' },
  { id: 'v2', text: '你的牌打得也太好了！' },
  { id: 'v3', text: '合作愉快！' },
  { id: 'v4', text: '不要走，决战到天亮！' },
  { id: 'v5', text: '你是MM还是GG啊？' },
  { id: 'v6', text: '不好意思，刚才卡了一下！' },
  { id: 'v7', text: '这把牌太顺了，稳赢！' },
  { id: 'v8', text: '手下留情，给条活路吧！' },
];

export class RoomManager {
  constructor(io) {
    this.io = io;
    this.rooms = new Map(); // roomId -> Room
    this.tokenToRoom = new Map(); // playerToken -> roomId
    this.socketToToken = new Map(); // socket.id -> playerToken
  }

  generateRoomId() {
    let code = '';
    do {
      code = String(Math.floor(100000 + Math.random() * 900000));
    } while (this.rooms.has(code));
    return code;
  }

  getPublicRoomsList() {
    const list = [];
    for (const room of this.rooms.values()) {
      const players = room.seats.filter(Boolean).map((p) => ({
        nickname: p.nickname,
        avatar: p.avatar,
      }));
      if (players.length > 0) {
        list.push({
          roomId: room.roomId,
          roomName: room.roomName,
          phase: room.phase,
          playerCount: players.length,
          players,
          baseScore: room.baseScore,
        });
      }
    }
    return list;
  }

  broadcastLobbyRooms() {
    this.io.to('lobby').emit('lobby_rooms', this.getPublicRoomsList());
  }

  createRoom({ token, nickname, avatar, socket, roomName }) {
    // 若玩家已在旧房间，先尝试离开旧等待房间或重回正在进行的房间
    const existingRoomId = this.tokenToRoom.get(token);
    if (existingRoomId) {
      const existingRoom = this.rooms.get(existingRoomId);
      if (existingRoom && existingRoom.phase !== 'WAITING' && existingRoom.phase !== 'SETTLEMENT') {
        return { error: `你有一局正在进行的对局（房间 ${existingRoomId}），正在为你重连`, reconnectRoomId: existingRoomId };
      }
      this.leaveRoom(token);
    }

    const roomId = this.generateRoomId();
    const room = {
      roomId,
      roomName: (roomName || `${nickname}的牌桌`).slice(0, 20),
      ownerToken: token,
      baseScore: BASE_SCORE,
      phase: 'WAITING', // WAITING | BIDDING | DOUBLING | PLAYING | SETTLEMENT
      seats: [null, null, null],
      chatHistory: [],
      game: null,
      timer: null,
      deadline: null,
      redealCount: 0,
      roundNumber: 0,
      cleanupTimer: null,
    };

    this.rooms.set(roomId, room);
    return this.joinRoom({ roomId, token, nickname, avatar, socket });
  }

  joinRoom({ roomId, token, nickname, avatar, socket }) {
    const cleanId = String(roomId || '').trim();
    const room = this.rooms.get(cleanId);
    if (!room) {
      return { error: '房间不存在或已解散，请确认房间号' };
    }

    if (room.cleanupTimer) {
      clearTimeout(room.cleanupTimer);
      room.cleanupTimer = null;
    }

    // 检查是否断线重连（本身就在座位上）
    const existingSeatIdx = room.seats.findIndex((s) => s && s.token === token);
    if (existingSeatIdx !== -1) {
      const player = room.seats[existingSeatIdx];
      player.socketId = socket.id;
      player.online = true;
      player.hosted = false; // 重连自动解除断线托管
      if (nickname) player.nickname = nickname.slice(0, 14);
      if (avatar) player.avatar = avatar;

      this.socketToToken.set(socket.id, token);
      this.tokenToRoom.set(token, cleanId);
      socket.leave('lobby');
      socket.join(cleanId);

      this.broadcastRoomState(room);
      this.broadcastLobbyRooms();
      return { ok: true, roomId: cleanId, seat: existingSeatIdx, reconnected: true };
    }

    // 检查该玩家是否在其他进行中的房间
    const otherRoomId = this.tokenToRoom.get(token);
    if (otherRoomId && otherRoomId !== cleanId) {
      const otherRoom = this.rooms.get(otherRoomId);
      if (otherRoom && otherRoom.phase !== 'WAITING' && otherRoom.phase !== 'SETTLEMENT') {
        return { error: `你仍在房间 ${otherRoomId} 对局中`, reconnectRoomId: otherRoomId };
      }
      this.leaveRoom(token);
    }

    // 找空座位
    const emptySeat = room.seats.findIndex((s) => s === null);
    if (emptySeat === -1) {
      return { error: '该房间已满 3 人，请让朋友创建新房间或稍后再试' };
    }

    if (room.phase !== 'WAITING' && room.phase !== 'SETTLEMENT') {
      return { error: '该房间正在对局中，暂时无法加入' };
    }

    room.seats[emptySeat] = {
      seat: emptySeat,
      token,
      socketId: socket.id,
      nickname: (nickname || `牌友${Math.floor(100 + Math.random() * 900)}`).slice(0, 14),
      avatar: avatar || '😎',
      coins: INITIAL_COINS,
      ready: false,
      online: true,
      hosted: false,
      winCount: 0,
      loseCount: 0,
      lastVoiceAt: 0,
    };

    this.socketToToken.set(socket.id, token);
    this.tokenToRoom.set(token, cleanId);
    socket.leave('lobby');
    socket.join(cleanId);

    this.io.to(cleanId).emit('system_toast', {
      text: `${room.seats[emptySeat].nickname} 加入了房间`,
    });

    this.broadcastRoomState(room);
    this.broadcastLobbyRooms();
    return { ok: true, roomId: cleanId, seat: emptySeat, reconnected: false };
  }

  leaveRoom(token) {
    const roomId = this.tokenToRoom.get(token);
    if (!roomId) return { ok: true };
    const room = this.rooms.get(roomId);
    if (!room) {
      this.tokenToRoom.delete(token);
      return { ok: true };
    }

    if (room.phase !== 'WAITING' && room.phase !== 'SETTLEMENT') {
      return { error: '对局进行中无法直接退出房间，可开启托管' };
    }

    const seatIdx = room.seats.findIndex((s) => s && s.token === token);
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
    this.tokenToRoom.delete(token);

    // 若是结算界面有人退出，重置为 WAITING
    if (room.phase === 'SETTLEMENT') {
      room.phase = 'WAITING';
      room.game = null;
    }

    // 检查房间是否空了
    const remaining = room.seats.filter(Boolean);
    if (remaining.length === 0) {
      this.clearRoomTimer(room);
      this.rooms.delete(roomId);
    } else {
      if (room.ownerToken === token) {
        room.ownerToken = remaining[0].token;
      }
      this.broadcastRoomState(room);
    }
    this.broadcastLobbyRooms();
    return { ok: true };
  }

  handleDisconnect(socket) {
    const token = this.socketToToken.get(socket.id);
    this.socketToToken.delete(socket.id);
    if (!token) return;

    const roomId = this.tokenToRoom.get(token);
    if (!roomId) return;
    const room = this.rooms.get(roomId);
    if (!room) return;

    const player = room.seats.find((s) => s && s.token === token);
    if (!player || player.socketId !== socket.id) return;

    player.online = false;

    // 如果在出牌阶段断线，开启托管保证另外两位朋友不卡死，重连回来自动恢复
    if (room.phase === 'PLAYING') {
      player.hosted = true;
      if (room.game && room.game.currentTurn === player.seat) {
        this.scheduleHostedPlay(room, player.seat);
      }
    }

    this.broadcastRoomState(room);

    // 如果所有人都离线，保留房间 10 分钟后自动清理
    if (room.seats.filter(Boolean).every((p) => !p.online)) {
      if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
      room.cleanupTimer = setTimeout(() => {
        if (room.seats.filter(Boolean).every((p) => !p.online)) {
          this.clearRoomTimer(room);
          for (const p of room.seats) {
            if (p) this.tokenToRoom.delete(p.token);
          }
          this.rooms.delete(roomId);
          this.broadcastLobbyRooms();
        }
      }, 10 * 60 * 1000);
    }
  }

  toggleReady(token) {
    const room = this.getRoomByToken(token);
    if (!room) return { error: '未在房间中' };
    if (room.phase !== 'WAITING' && room.phase !== 'SETTLEMENT') {
      return { error: '当前阶段不可准备' };
    }

    const player = room.seats.find((s) => s && s.token === token);
    if (!player) return { error: '未找到座位' };

    player.ready = !player.ready;
    this.broadcastRoomState(room);

    // 满 3 人且全部准备 -> 立即发牌开局！
    const allSeated = room.seats.every((s) => s !== null);
    const allReady = allSeated && room.seats.every((s) => s.ready);
    if (allReady) {
      room.redealCount = 0;
      this.startNewDeal(room);
    }
    return { ok: true, ready: player.ready };
  }

  toggleHosted(token, forceValue = null) {
    const room = this.getRoomByToken(token);
    if (!room || room.phase !== 'PLAYING') return { error: '仅在出牌阶段可切换托管' };
    const player = room.seats.find((s) => s && s.token === token);
    if (!player) return { error: '未找到玩家' };

    player.hosted = forceValue !== null ? Boolean(forceValue) : !player.hosted;
    this.broadcastRoomState(room);

    if (player.hosted && room.game && room.game.currentTurn === player.seat) {
      this.scheduleHostedPlay(room, player.seat);
    }
    return { ok: true, hosted: player.hosted };
  }

  /* ==================== 核心对局状态机 ==================== */

  startNewDeal(room) {
    this.clearRoomTimer(room);
    const { hands, bottomCards } = dealCards();
    const firstBidder = Math.floor(Math.random() * 3);

    room.phase = 'BIDDING';
    room.roundNumber += 1;
    for (const p of room.seats) {
      if (p) {
        p.ready = false;
        p.hosted = !p.online;
      }
    }

    room.game = {
      hands, // [[17 cards], [17 cards], [17 cards]]
      bottomCards, // [3 cards]
      bottomCardIds: bottomCards.map((c) => c.id),
      bottomRevealed: false,
      landlordSeat: null,
      commonMultiplier: 1,
      robCount: 0,
      bombCount: 0,
      doubleFactors: [1, 1, 1], // 1: 不加倍, 2: 加倍, 4: 超级加倍
      doubleDecided: [false, false, false],

      // 叫/抢地主队列状态
      firstBidder,
      currentTurn: firstBidder,
      callerSeat: null,
      highestBidder: null,
      gaveUpBid: [false, false, false],
      bidQueue: [(firstBidder + 1) % 3, (firstBidder + 2) % 3],
      finalCallerRobPending: false,
      seatActions: [null, null, null], // { kind: 'bid'|'double'|'play'|'pass', label, cards?, handInfo? }

      // 出牌状态
      lastPlay: null, // { seat, cards, handInfo }
      playCounts: [0, 0, 0],
      winnerSeat: null,
      settlement: null,
    };

    this.io.to(room.roomId).emit('game_event', {
      type: 'DEAL_START',
      roundNumber: room.roundNumber,
      firstBidder,
    });

    this.setPhaseTimer(room, BID_TIMEOUT_SEC, () => {
      this.handleBid(room.seats[room.game.currentTurn]?.token, false, true);
    });

    this.broadcastRoomState(room);
    this.broadcastLobbyRooms();
  }

  /**
   * 叫地主 / 抢地主处理
   * wantLandlord: boolean (true = 叫地主/抢地主, false = 不叫/不抢)
   */
  handleBid(token, wantLandlord, isTimeout = false) {
    const room = this.getRoomByToken(token);
    if (!room || room.phase !== 'BIDDING' || !room.game) return { error: '不在叫地主阶段' };

    const g = room.game;
    const seat = room.seats.findIndex((s) => s && s.token === token);
    if (seat === -1 || seat !== g.currentTurn) return { error: '还没轮到你操作' };

    this.clearRoomTimer(room);

    const isCallingPhase = g.callerSeat === null;
    let actionLabel = '';

    if (isCallingPhase) {
      if (wantLandlord) {
        g.callerSeat = seat;
        g.highestBidder = seat;
        actionLabel = '叫地主';
        // 筛选还没“不叫”过的其他玩家进入抢地主队列
        const remainingToAsk = [];
        for (let offset = 1; offset <= 2; offset++) {
          const s = (seat + offset) % 3;
          if (!g.gaveUpBid[s]) remainingToAsk.push(s);
        }
        g.bidQueue = remainingToAsk;
        g.finalCallerRobPending = false;
      } else {
        g.gaveUpBid[seat] = true;
        actionLabel = '不叫';
      }
    } else {
      // 抢地主阶段
      if (wantLandlord) {
        g.robCount += 1;
        g.commonMultiplier *= 2;
        g.highestBidder = seat;
        actionLabel = '抢地主';
      } else {
        g.gaveUpBid[seat] = true;
        actionLabel = '不抢';
      }
    }

    g.seatActions[seat] = {
      kind: 'bid',
      want: Boolean(wantLandlord),
      isCallingPhase,
      label: actionLabel,
    };

    this.io.to(room.roomId).emit('game_event', {
      type: 'BID_ACTION',
      seat,
      want: Boolean(wantLandlord),
      isCallingPhase,
      label: actionLabel,
      commonMultiplier: g.commonMultiplier,
      isTimeout,
    });

    // 推进队列判断下一步
    if (g.callerSeat === null) {
      // 至今无人叫地主
      if (g.bidQueue.length > 0) {
        g.currentTurn = g.bidQueue.shift();
        this.armBidTimer(room);
        this.broadcastRoomState(room);
        return { ok: true };
      } else {
        // 3人全都不叫！
        if (room.redealCount < 2) {
          room.redealCount += 1;
          this.io.to(room.roomId).emit('system_toast', {
            text: `无人叫地主，重新洗牌发牌（第 ${room.redealCount} 次）`,
          });
          this.broadcastRoomState(room);
          room.timer = setTimeout(() => this.startNewDeal(room), 1600);
          return { ok: true };
        } else {
          // 连续流局达到上限，直接指定首叫者为地主
          this.finalizeLandlord(room, g.firstBidder);
          return { ok: true };
        }
      }
    } else {
      // 已有人叫地主，检查抢地主队列
      if (g.bidQueue.length > 0) {
        g.currentTurn = g.bidQueue.shift();
        this.armBidTimer(room);
        this.broadcastRoomState(room);
        return { ok: true };
      }

      // 队列已空：如果最高抢地主者不是最初叫地主者，且最初叫地主者还没获得最后反抢机会
      if (g.highestBidder !== g.callerSeat && !g.finalCallerRobPending && seat !== g.callerSeat) {
        g.finalCallerRobPending = true;
        g.currentTurn = g.callerSeat;
        this.armBidTimer(room);
        this.broadcastRoomState(room);
        return { ok: true };
      }

      // 地主归属尘埃落定！
      this.finalizeLandlord(room, g.highestBidder);
      return { ok: true };
    }
  }

  armBidTimer(room) {
    this.setPhaseTimer(room, BID_TIMEOUT_SEC, () => {
      const currentSeat = room.game?.currentTurn;
      const tok = room.seats[currentSeat]?.token;
      if (tok) this.handleBid(tok, false, true);
    });
  }

  finalizeLandlord(room, landlordSeat) {
    const g = room.game;
    g.landlordSeat = landlordSeat;
    g.bottomRevealed = true;
    g.hands[landlordSeat] = sortCardsDesc([...g.hands[landlordSeat], ...g.bottomCards]);
    g.currentTurn = null;
    g.seatActions = [null, null, null];

    room.phase = 'DOUBLING';

    this.io.to(room.roomId).emit('game_event', {
      type: 'LANDLORD_DECIDED',
      landlordSeat,
      bottomCards: g.bottomCards,
      commonMultiplier: g.commonMultiplier,
    });

    this.setPhaseTimer(room, DOUBLE_TIMEOUT_SEC, () => {
      if (room.phase !== 'DOUBLING' || !room.game) return;
      for (let s = 0; s < 3; s++) {
        if (!room.game.doubleDecided[s]) {
          room.game.doubleDecided[s] = true;
          room.game.doubleFactors[s] = 1;
          room.game.seatActions[s] = { kind: 'double', factor: 1, label: '不加倍' };
        }
      }
      this.enterPlayingPhase(room);
    });

    this.broadcastRoomState(room);
  }

  /**
   * 加倍选择 factor: 1 (不加倍) | 2 (加倍) | 4 (超级加倍)
   */
  handleDouble(token, factor) {
    const room = this.getRoomByToken(token);
    if (!room || room.phase !== 'DOUBLING' || !room.game) return { error: '不在加倍阶段' };

    const g = room.game;
    const seat = room.seats.findIndex((s) => s && s.token === token);
    if (seat === -1) return { error: '无效座位' };
    if (g.doubleDecided[seat]) return { error: '你已做出选择' };

    const validFactor = factor === 4 ? 4 : factor === 2 ? 2 : 1;
    const label = validFactor === 4 ? '超级加倍' : validFactor === 2 ? '加倍' : '不加倍';

    g.doubleDecided[seat] = true;
    g.doubleFactors[seat] = validFactor;
    g.seatActions[seat] = { kind: 'double', factor: validFactor, label };

    this.io.to(room.roomId).emit('game_event', {
      type: 'DOUBLE_ACTION',
      seat,
      factor: validFactor,
      label,
    });

    if (g.doubleDecided.every(Boolean)) {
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

    if (player && player.hosted) {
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
    const g = room.game;
    const token = room.seats[seat]?.token;
    if (!token) return;

    const mustLead = !g.lastPlay || g.lastPlay.seat === seat;
    const hand = g.hands[seat];

    if (mustLead) {
      const hints = findHintHands(hand, null);
      const chosen = hints.length > 0 ? hints[0] : [hand[hand.length - 1]];
      this.handlePlayCards(token, chosen.map((c) => c.id), isTimeout);
    } else {
      // 若是主动托管，有非炸弹顺手能管的牌就帮出，纯超时则默认“不出”避免乱拆朋友好牌
      const player = room.seats[seat];
      if (player?.hosted && !isTimeout) {
        const hints = findHintHands(hand, g.lastPlay.handInfo);
        const safeHint = hints.find((combo) => {
          const info = analyzeHand(combo, g.lastPlay.handInfo);
          return info && info.type !== HAND_TYPES.BOMB && info.type !== HAND_TYPES.ROCKET;
        });
        if (safeHint) {
          this.handlePlayCards(token, safeHint.map((c) => c.id), false);
          return;
        }
      }
      this.handlePassTurn(token, isTimeout);
    }
  }

  /**
   * 玩家出牌
   */
  handlePlayCards(token, cardIds, isAuto = false) {
    const room = this.getRoomByToken(token);
    if (!room || room.phase !== 'PLAYING' || !room.game) return { error: '当前不在出牌阶段' };

    const g = room.game;
    const seat = room.seats.findIndex((s) => s && s.token === token);
    if (seat === -1 || seat !== g.currentTurn) return { error: '还没轮到你出牌' };
    if (!Array.isArray(cardIds) || cardIds.length === 0) return { error: '请先选择要出的牌' };

    // 校验所有牌都在该玩家手牌中且不重复
    const uniqueIds = [...new Set(cardIds.map(Number))];
    if (uniqueIds.length !== cardIds.length) return { error: '选牌数据异常' };

    const hand = g.hands[seat];
    const handMap = new Map(hand.map((c) => [c.id, c]));
    const selectedCards = [];
    for (const id of uniqueIds) {
      const card = handMap.get(id);
      if (!card) return { error: '所选扑克不在你的手牌中' };
      selectedCards.push(card);
    }

    const mustLead = !g.lastPlay || g.lastPlay.seat === seat;
    const targetHand = mustLead ? null : g.lastPlay.handInfo;

    const handInfo = analyzeHand(selectedCards, targetHand);
    if (!handInfo) {
      return { error: '所选牌不符合斗地主牌型规则' };
    }

    if (targetHand && !canHandBeat(handInfo, targetHand)) {
      return { error: '所选的牌管不住上家的牌' };
    }

    // 合法出牌！
    this.clearRoomTimer(room);

    if (mustLead) {
      // 新一轮领出时清空桌面旧提示
      g.seatActions = [null, null, null];
    }

    // 从手牌扣除
    const removeSet = new Set(uniqueIds);
    g.hands[seat] = hand.filter((c) => !removeSet.has(c.id));
    g.playCounts[seat] += 1;

    const orderedDisplayCards = sortPlayedCardsForDisplay(selectedCards, handInfo);
    g.lastPlay = {
      seat,
      cards: orderedDisplayCards,
      handInfo,
    };

    g.seatActions[seat] = {
      kind: 'play',
      cards: orderedDisplayCards,
      handInfo,
    };

    // 炸弹 / 王炸翻倍
    if (handInfo.type === HAND_TYPES.BOMB || handInfo.type === HAND_TYPES.ROCKET) {
      g.bombCount += 1;
      g.commonMultiplier *= 2;
    }

    const remainingCount = g.hands[seat].length;

    this.io.to(room.roomId).emit('game_event', {
      type: 'CARDS_PLAYED',
      seat,
      cards: orderedDisplayCards,
      handInfo,
      commonMultiplier: g.commonMultiplier,
      remainingCount,
      alertCount: remainingCount === 1 || remainingCount === 2 ? remainingCount : 0,
      isAuto,
    });

    // 判断是否出完获胜！
    if (remainingCount === 0) {
      this.finishRound(room, seat);
      return { ok: true };
    }

    // 轮到下一家
    g.currentTurn = (seat + 1) % 3;
    // 下一家准备思考时清掉下一家自己上一轮残留在桌面的旧牌/不出标记
    g.seatActions[g.currentTurn] = null;

    this.armPlayTimer(room);
    this.broadcastRoomState(room);
    return { ok: true };
  }

  /**
   * 玩家选择“不出 / 要不起”
   */
  handlePassTurn(token, isAuto = false) {
    const room = this.getRoomByToken(token);
    if (!room || room.phase !== 'PLAYING' || !room.game) return { error: '当前不在出牌阶段' };

    const g = room.game;
    const seat = room.seats.findIndex((s) => s && s.token === token);
    if (seat === -1 || seat !== g.currentTurn) return { error: '还没轮到你操作' };

    const mustLead = !g.lastPlay || g.lastPlay.seat === seat;
    if (mustLead) {
      return { error: '当前由你首先出牌，不能选择“不出”' };
    }

    this.clearRoomTimer(room);

    g.seatActions[seat] = {
      kind: 'pass',
      label: '不出',
    };

    this.io.to(room.roomId).emit('game_event', {
      type: 'PASS_TURN',
      seat,
      isAuto,
    });

    g.currentTurn = (seat + 1) % 3;

    // 如果回到刚才出牌的最大玩家，开启新一轮自由出牌
    if (g.lastPlay && g.currentTurn === g.lastPlay.seat) {
      g.lastPlay = null;
      g.seatActions = [null, null, null];
    } else {
      g.seatActions[g.currentTurn] = null;
    }

    this.armPlayTimer(room);
    this.broadcastRoomState(room);
    return { ok: true };
  }

  /**
   * 对局结束与春天/反春、欢乐豆结算
   */
  finishRound(room, winnerSeat) {
    this.clearRoomTimer(room);
    const g = room.game;
    room.phase = 'SETTLEMENT';
    g.winnerSeat = winnerSeat;
    g.currentTurn = null;

    const landlordSeat = g.landlordSeat;
    const landlordWon = winnerSeat === landlordSeat;
    const farmerSeats = [0, 1, 2].filter((s) => s !== landlordSeat);

    // 春天：地主赢且两个农民均出牌0次
    const isSpring = landlordWon && farmerSeats.every((s) => g.playCounts[s] === 0);
    // 反春：农民赢且地主只出过第1手牌
    const isAntiSpring = !landlordWon && g.playCounts[landlordSeat] === 1;

    if (isSpring || isAntiSpring) {
      g.commonMultiplier *= 2;
    }

    const deltas = [0, 0, 0];
    const effectiveMultipliers = [0, 0, 0];
    const landlordDouble = g.doubleFactors[landlordSeat] || 1;

    let landlordTotalDelta = 0;
    for (const fSeat of farmerSeats) {
      const farmerDouble = g.doubleFactors[fSeat] || 1;
      const effMult = g.commonMultiplier * landlordDouble * farmerDouble;
      effectiveMultipliers[fSeat] = effMult;
      const amount = room.baseScore * effMult;
      const farmerDelta = landlordWon ? -amount : amount;
      deltas[fSeat] = farmerDelta;
      landlordTotalDelta -= farmerDelta;
    }
    deltas[landlordSeat] = landlordTotalDelta;
    effectiveMultipliers[landlordSeat] =
      effectiveMultipliers[farmerSeats[0]] + effectiveMultipliers[farmerSeats[1]];

    const reliefs = [false, false, false];
    const details = room.seats.map((p, idx) => {
      const isWinner = idx === landlordSeat ? landlordWon : !landlordWon;
      p.coins += deltas[idx];
      if (isWinner) p.winCount += 1;
      else p.loseCount += 1;
      p.hosted = false;
      p.ready = false;

      if (p.coins < RELIEF_THRESHOLD) {
        p.coins += RELIEF_AMOUNT;
        reliefs[idx] = true;
      }

      return {
        seat: idx,
        nickname: p.nickname,
        avatar: p.avatar,
        isLandlord: idx === landlordSeat,
        isWinner,
        doubleFactor: g.doubleFactors[idx],
        effectiveMultiplier: effectiveMultipliers[idx],
        delta: deltas[idx],
        coinsAfter: p.coins,
        reliefGranted: reliefs[idx],
        remainingCards: g.hands[idx],
      };
    });

    g.settlement = {
      winnerSeat,
      landlordSeat,
      landlordWon,
      isSpring,
      isAntiSpring,
      baseScore: room.baseScore,
      robCount: g.robCount,
      bombCount: g.bombCount,
      commonMultiplier: g.commonMultiplier,
      details,
    };

    this.io.to(room.roomId).emit('game_event', {
      type: 'ROUND_SETTLEMENT',
      settlement: g.settlement,
    });

    this.broadcastRoomState(room);
    this.broadcastLobbyRooms();
  }

  /* ==================== 聊天、快捷语音与互动道具 ==================== */

  handleQuickVoice(token, voiceId) {
    const room = this.getRoomByToken(token);
    if (!room) return { error: '未在房间中' };
    const player = room.seats.find((s) => s && s.token === token);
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

  handleEmoji(token, emoji) {
    const room = this.getRoomByToken(token);
    if (!room) return { error: '未在房间中' };
    const player = room.seats.find((s) => s && s.token === token);
    if (!player) return { error: '无效玩家' };

    const safeEmoji = String(emoji || '😄').slice(0, 8);
    this.io.to(room.roomId).emit('social_event', {
      type: 'EMOJI',
      seat: player.seat,
      emoji: safeEmoji,
    });
    return { ok: true };
  }

  handleThrowProp(token, targetSeat, propId) {
    const room = this.getRoomByToken(token);
    if (!room) return { error: '未在房间中' };
    const player = room.seats.find((s) => s && s.token === token);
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

  handleChatMessage(token, text) {
    const room = this.getRoomByToken(token);
    if (!room) return { error: '未在房间中' };
    const player = room.seats.find((s) => s && s.token === token);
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

  getRoomByToken(token) {
    const roomId = this.tokenToRoom.get(token);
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

    const seatsView = room.seats.map((p, idx) => {
      if (!p) return null;
      return {
        seat: idx,
        nickname: p.nickname,
        avatar: p.avatar,
        coins: p.coins,
        ready: p.ready,
        online: p.online,
        hosted: p.hosted,
        isOwner: p.token === room.ownerToken,
        winCount: p.winCount,
        loseCount: p.loseCount,
        cardCount: g ? g.hands[idx].length : 0,
        revealedCards: isSettlement && g ? g.hands[idx] : null,
        isLandlord: g ? g.landlordSeat === idx : false,
        doubleFactor: g ? g.doubleFactors[idx] : 1,
        doubleDecided: g ? g.doubleDecided[idx] : false,
        action: g ? g.seatActions[idx] : null,
      };
    });

    let myPersonalMultiplier = g ? g.commonMultiplier : 1;
    if (g && g.landlordSeat !== null && viewerSeat !== -1) {
      if (viewerSeat === g.landlordSeat) {
        const fSeats = [0, 1, 2].filter((s) => s !== g.landlordSeat);
        myPersonalMultiplier =
          g.commonMultiplier *
          g.doubleFactors[g.landlordSeat] *
          (g.doubleFactors[fSeats[0]] + g.doubleFactors[fSeats[1]]);
      } else {
        myPersonalMultiplier =
          g.commonMultiplier * g.doubleFactors[g.landlordSeat] * g.doubleFactors[viewerSeat];
      }
    }

    return {
      roomId: room.roomId,
      roomName: room.roomName,
      phase: room.phase,
      baseScore: room.baseScore,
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
            commonMultiplier: g.commonMultiplier,
            myPersonalMultiplier,
            robCount: g.robCount,
            bombCount: g.bombCount,
            currentTurn: g.currentTurn,
            isCallingPhase: g.callerSeat === null,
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
