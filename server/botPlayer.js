// server/botPlayer.js
// 自查调试与陪练机器人模块：提供机器人身份生成、手牌强度评估、1/2/3叫分、加倍与出牌决策

import crypto from 'node:crypto';
import {
  analyzeHand,
  findHintHands,
  HAND_TYPES,
} from '../shared/doudizhu.js';

const BOT_PROFILES = [
  { nickname: '机器人·阿强', avatar: '🤖' },
  { nickname: '机器人·小智', avatar: '🦾' },
  { nickname: '机器人·旺财', avatar: '🐶' },
  { nickname: '机器人·飞天', avatar: '🚀' },
];

/**
 * 创建一个机器人座位对象（与真实玩家座位结构兼容）
 */
export function createBotSeat(seatIndex, existingNames = new Set()) {
  const available = BOT_PROFILES.filter((p) => !existingNames.has(p.nickname));
  const picked =
    available[0] ||
    {
      nickname: `机器人#${seatIndex + 1}`,
      avatar: '🤖',
    };

  const botId = `bot_${crypto.randomBytes(4).toString('hex')}`;
  return {
    seat: seatIndex,
    userId: botId,
    username: botId,
    socketId: null,
    nickname: picked.nickname,
    avatar: picked.avatar,
    score: 0,
    ready: true, // 机器人入座自动准备
    online: true,
    hosted: false,
    isBot: true,
    winCount: 0,
    loseCount: 0,
    lastVoiceAt: 0,
  };
}

/**
 * 简单评估手牌强度分值（用于叫地主与加倍决策）
 */
export function evaluateHandStrength(hand = []) {
  const counts = new Map();
  let score = 0;

  for (const c of hand) {
    counts.set(c.value, (counts.get(c.value) || 0) + 1);
    if (c.value === 17) score += 4;       // 大王
    else if (c.value === 16) score += 3;  // 小王
    else if (c.value === 15) score += 2;  // 2
    else if (c.value === 14) score += 0.6; // A
  }

  for (const [, cnt] of counts.entries()) {
    if (cnt === 4) score += 4.5; // 炸弹
    else if (cnt === 3) score += 1.2;
  }

  // 王炸额外加分
  if (counts.has(16) && counts.has(17)) score += 3;
  return score;
}

/**
 * 机器人叫分决策：返回 0 (不叫) | 1 | 2 | 3（严格高于 highestBid）
 */
export function decideBotBidScore(hand, highestBid = 0) {
  const strength = evaluateHandStrength(hand);
  let target = 0;
  if (strength >= 11.5) target = 3;
  else if (strength >= 8.5) target = 2;
  else if (strength >= 5.5) target = 1;

  if (target > highestBid) return target;
  return 0;
}

/**
 * 机器人叫抢决策：叫地主/抢地主返回 true，不叫/不抢返回 false
 */
export function decideBotRob(hand, isCallingPhase = true) {
  const strength = evaluateHandStrength(hand);
  return isCallingPhase ? strength >= 6.5 : strength >= 9.5;
}

/**
 * 机器人加倍决策：返回 1 (不加倍) | 2 (加倍) | 4 (超级加倍)
 */
export function decideBotDouble(hand, isLandlord = false) {
  const strength = evaluateHandStrength(hand);
  if (strength >= (isLandlord ? 15 : 12.5)) return 4;
  if (strength >= (isLandlord ? 11 : 9.5)) return 2;
  return 1;
}

/**
 * 机器人出牌决策：优先出最小合法牌型，谨慎使用炸弹/王炸
 */
export function decideBotPlay(game, seat) {
  const hand = game.hands[seat] || [];
  if (hand.length === 0) return { action: 'pass' };

  const mustLead = !game.lastPlay || game.lastPlay.seat === seat;

  if (mustLead) {
    const hints = findHintHands(hand, null);
    if (hints.length === 0) {
      return { action: 'play', cardIds: [hand[hand.length - 1].id] };
    }
    // 优先一把出完
    const winCombo = hints.find((combo) => combo.length === hand.length);
    if (winCombo) {
      return { action: 'play', cardIds: winCombo.map((c) => c.id) };
    }
    // 否则出第一个非炸弹最小牌型；只剩炸弹则直接出
    const nonBomb = hints.find((combo) => {
      const info = analyzeHand(combo);
      return info && info.type !== HAND_TYPES.BOMB && info.type !== HAND_TYPES.ROCKET;
    });
    const chosen = nonBomb || hints[0];
    return { action: 'play', cardIds: chosen.map((c) => c.id) };
  }

  const targetHand = game.lastPlay.handInfo;
  const hints = findHintHands(hand, targetHand);
  if (hints.length === 0) return { action: 'pass' };

  // 如果能一把压死并赢牌，立刻出
  const winCombo = hints.find((combo) => combo.length === hand.length);
  if (winCombo) {
    return { action: 'play', cardIds: winCombo.map((c) => c.id) };
  }

  // 优先找最小非炸弹牌压上
  const safeHint = hints.find((combo) => {
    const info = analyzeHand(combo, targetHand);
    return info && info.type !== HAND_TYPES.BOMB && info.type !== HAND_TYPES.ROCKET;
  });
  if (safeHint) {
    return { action: 'play', cardIds: safeHint.map((c) => c.id) };
  }

  // 仅在对手快跑完（<=3张）时才考虑动用炸弹/王炸
  const lastSeat = game.lastPlay.seat;
  const lastRemain = game.hands[lastSeat]?.length ?? 17;
  const isTeammate =
    game.landlordSeat !== null && seat !== game.landlordSeat && lastSeat !== game.landlordSeat;
  if (!isTeammate && lastRemain <= 3) {
    return { action: 'play', cardIds: hints[0].map((c) => c.id) };
  }

  return { action: 'pass' };
}
