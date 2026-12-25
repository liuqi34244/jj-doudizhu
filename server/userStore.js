// server/userStore.js
// 唯一账号体系与历史战绩持久化存储模块（初始0分制、密码哈希加密、每场最终分数与对局明细落盘）

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STORE_PATH = path.resolve(__dirname, '..', 'data', 'store.json');
const MAX_MATCH_RECORDS = 500;

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 32).toString('hex');
}

function formatTimeText(ts) {
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export class UserStore {
  /**
   * @param {{ filePath?: string | null }} options
   * filePath 传 null 时使用纯内存模式（供自动化测试隔离使用）
   */
  constructor({ filePath = DEFAULT_STORE_PATH } = {}) {
    this.filePath = filePath;
    this.data = {
      users: {},    // userId -> UserRecord
      sessions: {}, // authToken -> userId
      matches: [],  // MatchRecord[] (最新在前)
    };
    this.load();
  }

  load() {
    if (!this.filePath) return;
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw);
        this.data.users = parsed.users || {};
        this.data.sessions = parsed.sessions || {};
        this.data.matches = Array.isArray(parsed.matches) ? parsed.matches : [];
      }
    } catch (err) {
      console.error('⚠️ 读取账号战绩数据失败，已使用空存储初始化:', err.message);
    }
  }

  save() {
    if (!this.filePath) return;
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tmpPath = `${this.filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.filePath);
    } catch (err) {
      console.error('⚠️ 保存账号战绩数据失败:', err.message);
    }
  }

  toPublicUser(user) {
    if (!user) return null;
    const winRate =
      user.gamesPlayed > 0 ? Math.round((user.winCount / user.gamesPlayed) * 100) : 0;
    return {
      userId: user.userId,
      username: user.username,
      nickname: user.nickname,
      avatar: user.avatar,
      score: user.score, // 初始严格为 0 分，按每局实际输赢累计
      gamesPlayed: user.gamesPlayed,
      winCount: user.winCount,
      loseCount: user.loseCount,
      winRate,
    };
  }

  findUserByUsername(username) {
    const lower = String(username || '').trim().toLowerCase();
    if (!lower) return null;
    return Object.values(this.data.users).find((u) => u.usernameLower === lower) || null;
  }

  register({ username, password, nickname, avatar } = {}) {
    const cleanUsername = String(username || '').trim();
    if (!/^[\w\u4e00-\u9fa5]{2,16}$/.test(cleanUsername)) {
      return { error: '账号需为 2~16 位字母、数字、下划线或中文' };
    }

    const rawPassword = String(password || '');
    if (rawPassword.length < 3 || rawPassword.length > 32) {
      return { error: '密码长度需在 3~32 位之间' };
    }

    if (this.findUserByUsername(cleanUsername)) {
      return { error: '该账号已被注册，请直接登录或换一个账号' };
    }

    const userId = `u_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = hashPassword(rawPassword, salt);
    const cleanNickname = String(nickname || cleanUsername).trim().slice(0, 14) || cleanUsername;

    const user = {
      userId,
      username: cleanUsername,
      usernameLower: cleanUsername.toLowerCase(),
      passwordSalt: salt,
      passwordHash,
      nickname: cleanNickname,
      avatar: String(avatar || '😎').slice(0, 8),
      score: 0, // 每个人初始都是 0 分
      gamesPlayed: 0,
      winCount: 0,
      loseCount: 0,
      createdAt: Date.now(),
    };

    this.data.users[userId] = user;
    const authToken = this.issueSession(userId);
    this.save();

    return {
      ok: true,
      authToken,
      user: this.toPublicUser(user),
    };
  }

  login({ username, password } = {}) {
    const cleanUsername = String(username || '').trim();
    const rawPassword = String(password || '');
    if (!cleanUsername || !rawPassword) {
      return { error: '请输入账号和密码' };
    }

    const user = this.findUserByUsername(cleanUsername);
    if (!user) {
      return { error: '账号不存在，请检查账号或先注册' };
    }

    const candidateHash = hashPassword(rawPassword, user.passwordSalt);
    const valid = crypto.timingSafeEqual(
      Buffer.from(candidateHash, 'hex'),
      Buffer.from(user.passwordHash, 'hex')
    );
    if (!valid) {
      return { error: '密码错误，请重试' };
    }

    const authToken = this.issueSession(user.userId);
    this.save();

    return {
      ok: true,
      authToken,
      user: this.toPublicUser(user),
    };
  }

  issueSession(userId) {
    const authToken = `st_${crypto.randomBytes(24).toString('hex')}`;
    this.data.sessions[authToken] = userId;
    return authToken;
  }

  logout(authToken) {
    if (authToken && this.data.sessions[authToken]) {
      delete this.data.sessions[authToken];
      this.save();
    }
    return { ok: true };
  }

  getUserByToken(authToken) {
    if (!authToken) return null;
    const userId = this.data.sessions[authToken];
    if (!userId) return null;
    return this.toPublicUser(this.data.users[userId]);
  }

  getUserById(userId) {
    return this.toPublicUser(this.data.users[userId]);
  }

  updateProfile(userId, { nickname, avatar } = {}) {
    const user = this.data.users[userId];
    if (!user) return { error: '账号不存在' };

    if (nickname !== undefined) {
      const clean = String(nickname).trim().slice(0, 14);
      if (clean) user.nickname = clean;
    }
    if (avatar !== undefined && avatar) {
      user.avatar = String(avatar).slice(0, 8);
    }
    this.save();
    return { ok: true, user: this.toPublicUser(user) };
  }

  /**
   * 记录一局结束的战绩并实时更新三位玩家的总积分
   */
  recordMatch({
    roomId,
    roundNumber,
    modeId,
    modeName,
    bidScore,
    eventMultiplier,
    bombCount,
    isSpring,
    isAntiSpring,
    landlordSeat,
    landlordWon,
    seatResults, // [{ userId, seat, isLandlord, isWinner, doubleFactor, effectiveMultiplier, delta }]
  }) {
    const now = Date.now();
    const playersRecord = seatResults.map((sr) => {
      const user = this.data.users[sr.userId];
      const scoreBefore = user ? user.score : 0;
      const scoreAfter = scoreBefore + sr.delta;

      if (user) {
        user.score = scoreAfter;
        user.gamesPlayed += 1;
        if (sr.isWinner) user.winCount += 1;
        else user.loseCount += 1;
      }

      return {
        userId: sr.userId,
        username: user ? user.username : sr.userId,
        nickname: user ? user.nickname : sr.nickname || '玩家',
        avatar: user ? user.avatar : sr.avatar || '😎',
        seat: sr.seat,
        isLandlord: sr.isLandlord,
        isWinner: sr.isWinner,
        doubleFactor: sr.doubleFactor,
        effectiveMultiplier: sr.effectiveMultiplier,
        delta: sr.delta,
        scoreBefore,
        scoreAfter, // 本场结束后的最终累计分数
      };
    });

    const matchRecord = {
      matchId: `m_${now.toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
      roomId,
      roundNumber,
      modeId,
      modeName,
      playedAt: now,
      timeText: formatTimeText(now),
      bidScore,
      eventMultiplier,
      bombCount,
      isSpring,
      isAntiSpring,
      landlordSeat,
      landlordWon,
      players: playersRecord,
    };

    this.data.matches.unshift(matchRecord);
    if (this.data.matches.length > MAX_MATCH_RECORDS) {
      this.data.matches.length = MAX_MATCH_RECORDS;
    }
    this.save();

    return { matchRecord, playersRecord };
  }

  /**
   * 查询指定注册账号的个人战绩统计与历史对局明细
   */
  getUserHistory(userId, limit = 50) {
    const user = this.toPublicUser(this.data.users[userId]);
    if (!user) return { error: '账号不存在' };

    const history = [];
    for (const m of this.data.matches) {
      const meInMatch = m.players.find((p) => p.userId === userId);
      if (meInMatch) {
        history.push({
          matchId: m.matchId,
          roomId: m.roomId,
          roundNumber: m.roundNumber,
          modeId: m.modeId,
          modeName: m.modeName,
          playedAt: m.playedAt,
          timeText: m.timeText,
          bidScore: m.bidScore,
          eventMultiplier: m.eventMultiplier,
          bombCount: m.bombCount,
          isSpring: m.isSpring,
          isAntiSpring: m.isAntiSpring,
          landlordWon: m.landlordWon,
          myResult: meInMatch,
          players: m.players,
        });
        if (history.length >= limit) break;
      }
    }

    return {
      ok: true,
      user,
      history,
    };
  }
}
