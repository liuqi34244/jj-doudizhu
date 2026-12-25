// server/gameEngine.js
// 单局斗地主纯状态机引擎（与网络/房间层解耦）：多模式发牌、1/2/3分叫地主、加倍、出牌校验、托管与积分结算

import {
  dealCardsByMode,
  sortCardsDesc,
  analyzeHand,
  canHandBeat,
  sortPlayedCardsForDisplay,
  findHintHands,
  HAND_TYPES,
  BID_SCORES,
  DEFAULT_MODE_ID,
  DEFAULT_ROOM_CONFIG,
} from '../shared/doudizhu.js';

/**
 * 初始化新的一局牌面与状态
 */
export function createGameRound(modeId = DEFAULT_MODE_ID, roomConfig = {}) {
  const { hands, bottomCards } = dealCardsByMode(modeId);
  const firstBidder = Math.floor(Math.random() * 3);
  const bidMode = roomConfig.bidMode === 'rob' ? 'rob' : DEFAULT_ROOM_CONFIG.bidMode;
  const maxScore = Math.max(0, Number(roomConfig.maxScore) || 0);

  return {
    modeId,
    bidMode,             // 'score' (1/2/3分) | 'rob' (叫/抢地主)
    maxScore,            // 0 不封顶，否则单农民最高输赢封顶分
    hands, // [[17张], [17张], [17张]]
    bottomCards, // [3张底牌]
    bottomCardIds: bottomCards.map((c) => c.id),
    bottomRevealed: false,
    landlordSeat: null,

    // 叫分 / 叫抢共用与专属状态
    firstBidder,
    currentTurn: firstBidder,
    highestBid: 0,       // 叫分模式：当前最高叫分 (0|1|2|3)
    highestBidder: null, // 当前最高叫分者 / 最新抢地主者座位号
    bidScore: 0,         // 最终基础底分（叫分模式=1/2/3，叫抢模式=1）
    bidsAskedCount: 0,   // 叫分模式：已表态人数 (0..3)
    seatBids: [null, null, null],

    // 叫抢模式专属状态
    callerSeat: null,
    gaveUpBid: [false, false, false],
    robQueue: [(firstBidder + 1) % 3, (firstBidder + 2) % 3],
    robCount: 0,
    finalCallerRobPending: false,

    // 倍数统计：最终单农民得分 = bidScore × eventMultiplier × doubleFactors[地主] × doubleFactors[农民] (受 maxScore 封顶)
    eventMultiplier: 1,  // 公共事件倍数（抢地主×2、炸弹×2、春天/反春×2）
    bombCount: 0,
    doubleFactors: [1, 1, 1], // 1: 不加倍, 2: 加倍, 4: 超级加倍
    doubleDecided: [false, false, false],

    // 牌桌出牌状态
    seatActions: [null, null, null],
    lastPlay: null, // { seat, cards, handInfo }
    playCounts: [0, 0, 0],
    winnerSeat: null,
    settlement: null,
  };
}

/**
 * 处理 1 / 2 / 3 分叫地主操作
 * @param {object} game
 * @param {number} seat 操作座位 (0|1|2)
 * @param {number} score 0=不叫, 1=1分, 2=2分, 3=3分
 */
export function applyBidScore(game, seat, score) {
  if (seat !== game.currentTurn) {
    return { error: '还没轮到你叫分' };
  }

  const numScore = Number(score);
  if (numScore !== 0 && !BID_SCORES.includes(numScore)) {
    return { error: '叫分只能选择 不叫 或 1分、2分、3分' };
  }
  if (numScore > 0 && numScore <= game.highestBid) {
    return { error: `叫分必须高于当前最高分（${game.highestBid}分）` };
  }

  const label = numScore === 0 ? '不叫' : `${numScore}分`;
  game.seatBids[seat] = numScore;
  game.bidsAskedCount += 1;

  if (numScore > 0) {
    game.highestBid = numScore;
    game.highestBidder = seat;
  }

  game.seatActions[seat] = {
    kind: 'bid',
    score: numScore,
    label,
  };

  // 1. 叫出最高 3 分：直接成为地主，无需再询问后续玩家
  if (numScore === 3) {
    return {
      ok: true,
      outcome: 'LANDLORD_DECIDED',
      landlordSeat: seat,
      bidScore: 3,
      label,
    };
  }

  // 2. 尚未问满 3 人：顺时针轮到下一位
  if (game.bidsAskedCount < 3) {
    game.currentTurn = (seat + 1) % 3;
    return {
      ok: true,
      outcome: 'NEXT_BIDDER',
      nextSeat: game.currentTurn,
      label,
    };
  }

  // 3. 3 人均已表态：最高分者成为地主；若全选“不叫”则流局重发
  if (game.highestBid > 0 && game.highestBidder !== null) {
    return {
      ok: true,
      outcome: 'LANDLORD_DECIDED',
      landlordSeat: game.highestBidder,
      bidScore: game.highestBid,
      label,
    };
  }

  return {
    ok: true,
    outcome: 'ALL_PASSED',
    label,
  };
}

/**
 * 处理 叫地主 / 抢地主 操作
 * @param {object} game
 * @param {number} seat 操作座位 (0|1|2)
 * @param {boolean} want true=叫地主/抢地主, false=不叫/不抢
 */
export function applyRobBid(game, seat, want) {
  if (seat !== game.currentTurn) {
    return { error: '还没轮到你操作' };
  }

  const isCallingPhase = game.callerSeat === null;
  let label = '';

  if (isCallingPhase) {
    if (want) {
      game.callerSeat = seat;
      game.highestBidder = seat;
      label = '叫地主';
      const remaining = [];
      for (let offset = 1; offset <= 2; offset++) {
        const s = (seat + offset) % 3;
        if (!game.gaveUpBid[s]) remaining.push(s);
      }
      game.robQueue = remaining;
      game.finalCallerRobPending = false;
    } else {
      game.gaveUpBid[seat] = true;
      label = '不叫';
    }
  } else {
    if (want) {
      game.robCount += 1;
      game.eventMultiplier *= 2;
      game.highestBidder = seat;
      label = '抢地主';
    } else {
      game.gaveUpBid[seat] = true;
      label = '不抢';
    }
  }

  game.seatActions[seat] = {
    kind: 'bid',
    want: Boolean(want),
    isCallingPhase,
    label,
  };

  if (game.callerSeat === null) {
    if (game.robQueue.length > 0) {
      game.currentTurn = game.robQueue.shift();
      return { ok: true, outcome: 'NEXT_BIDDER', nextSeat: game.currentTurn, label, isCallingPhase };
    }
    return { ok: true, outcome: 'ALL_PASSED', label, isCallingPhase };
  }

  if (game.robQueue.length > 0) {
    game.currentTurn = game.robQueue.shift();
    return { ok: true, outcome: 'NEXT_BIDDER', nextSeat: game.currentTurn, label, isCallingPhase };
  }

  // 若最高抢地主者不是最初叫地主者，则最初叫地主者拥有最后一次反抢机会
  if (game.highestBidder !== game.callerSeat && !game.finalCallerRobPending && seat !== game.callerSeat) {
    game.finalCallerRobPending = true;
    game.currentTurn = game.callerSeat;
    return { ok: true, outcome: 'NEXT_BIDDER', nextSeat: game.currentTurn, label, isCallingPhase };
  }

  return {
    ok: true,
    outcome: 'LANDLORD_DECIDED',
    landlordSeat: game.highestBidder,
    bidScore: 1,
    label,
    isCallingPhase,
  };
}

/**
 * 确认地主座位并发放 3 张底牌
 */
export function assignLandlord(game, landlordSeat, bidScore) {
  game.landlordSeat = landlordSeat;
  game.bidScore = bidScore;
  game.highestBid = bidScore;
  game.bottomRevealed = true;
  game.hands[landlordSeat] = sortCardsDesc([...game.hands[landlordSeat], ...game.bottomCards]);
  game.currentTurn = null;
  game.seatActions = [null, null, null];
}

/**
 * 处理加倍阶段选择 (1=不加倍, 2=加倍, 4=超级加倍)
 */
export function applyDoubleChoice(game, seat, factor) {
  if (game.doubleDecided[seat]) {
    return { error: '你已做出加倍选择' };
  }
  const validFactor = factor === 4 ? 4 : factor === 2 ? 2 : 1;
  const label = validFactor === 4 ? '超级加倍' : validFactor === 2 ? '加倍' : '不加倍';

  game.doubleDecided[seat] = true;
  game.doubleFactors[seat] = validFactor;
  game.seatActions[seat] = { kind: 'double', factor: validFactor, label };

  return {
    ok: true,
    validFactor,
    label,
    allDecided: game.doubleDecided.every(Boolean),
  };
}

/**
 * 处理玩家出牌
 */
export function applyPlayCards(game, seat, cardIds) {
  if (seat !== game.currentTurn) return { error: '还没轮到你出牌' };
  if (!Array.isArray(cardIds) || cardIds.length === 0) return { error: '请先选择要出的牌' };

  const uniqueIds = [...new Set(cardIds.map(Number))];
  if (uniqueIds.length !== cardIds.length) return { error: '选牌数据异常' };

  const hand = game.hands[seat];
  const handMap = new Map(hand.map((c) => [c.id, c]));
  const selectedCards = [];
  for (const id of uniqueIds) {
    const card = handMap.get(id);
    if (!card) return { error: '所选扑克不在你的手牌中' };
    selectedCards.push(card);
  }

  const mustLead = !game.lastPlay || game.lastPlay.seat === seat;
  const targetHand = mustLead ? null : game.lastPlay.handInfo;

  const handInfo = analyzeHand(selectedCards, targetHand);
  if (!handInfo) return { error: '所选牌不符合斗地主牌型规则' };
  if (targetHand && !canHandBeat(handInfo, targetHand)) {
    return { error: '所选的牌管不住上家的牌' };
  }

  if (mustLead) {
    game.seatActions = [null, null, null];
  }

  const removeSet = new Set(uniqueIds);
  game.hands[seat] = hand.filter((c) => !removeSet.has(c.id));
  game.playCounts[seat] += 1;

  const orderedDisplayCards = sortPlayedCardsForDisplay(selectedCards, handInfo);
  game.lastPlay = {
    seat,
    cards: orderedDisplayCards,
    handInfo,
  };
  game.seatActions[seat] = {
    kind: 'play',
    cards: orderedDisplayCards,
    handInfo,
  };

  if (handInfo.type === HAND_TYPES.BOMB || handInfo.type === HAND_TYPES.ROCKET) {
    game.bombCount += 1;
    game.eventMultiplier *= 2;
  }

  const remainingCount = game.hands[seat].length;
  if (remainingCount > 0) {
    game.currentTurn = (seat + 1) % 3;
    game.seatActions[game.currentTurn] = null;
  }

  return {
    ok: true,
    orderedDisplayCards,
    handInfo,
    remainingCount,
    isWin: remainingCount === 0,
  };
}

/**
 * 处理玩家“不出 / 要不起”
 */
export function applyPassTurn(game, seat) {
  if (seat !== game.currentTurn) return { error: '还没轮到你操作' };

  const mustLead = !game.lastPlay || game.lastPlay.seat === seat;
  if (mustLead) return { error: '当前由你首先出牌，不能选择“不出”' };

  game.seatActions[seat] = { kind: 'pass', label: '不出' };
  game.currentTurn = (seat + 1) % 3;

  if (game.lastPlay && game.currentTurn === game.lastPlay.seat) {
    game.lastPlay = null;
    game.seatActions = [null, null, null];
  } else {
    game.seatActions[game.currentTurn] = null;
  }

  return { ok: true };
}

/**
 * 为托管或超时玩家决策出牌或过牌
 */
export function decideAutoPlay(game, seat, isHosted, isTimeout) {
  const mustLead = !game.lastPlay || game.lastPlay.seat === seat;
  const hand = game.hands[seat];

  if (mustLead) {
    const hints = findHintHands(hand, null);
    const chosen = hints.length > 0 ? hints[0] : [hand[hand.length - 1]];
    return { action: 'play', cardIds: chosen.map((c) => c.id) };
  }

  if (isHosted && !isTimeout) {
    const hints = findHintHands(hand, game.lastPlay.handInfo);
    const safeHint = hints.find((combo) => {
      const info = analyzeHand(combo, game.lastPlay.handInfo);
      return info && info.type !== HAND_TYPES.BOMB && info.type !== HAND_TYPES.ROCKET;
    });
    if (safeHint) {
      return { action: 'play', cardIds: safeHint.map((c) => c.id) };
    }
  }

  return { action: 'pass' };
}

/**
 * 计算实时个人倍数（本局预计输赢分 = bidScore × personalMultiplier）
 */
export function getPersonalMultiplier(game, viewerSeat) {
  if (!game || viewerSeat < 0) return 1;
  if (game.landlordSeat === null) return game.eventMultiplier;

  const lSeat = game.landlordSeat;
  const lDouble = game.doubleFactors[lSeat] || 1;

  if (viewerSeat === lSeat) {
    const fSeats = [0, 1, 2].filter((s) => s !== lSeat);
    return (
      game.eventMultiplier *
      lDouble *
      ((game.doubleFactors[fSeats[0]] || 1) + (game.doubleFactors[fSeats[1]] || 1))
    );
  }
  return game.eventMultiplier * lDouble * (game.doubleFactors[viewerSeat] || 1);
}

/**
 * 计算单局最终积分结算（零和计分：每个农民得分 = ± 叫分 × 公共事件倍数 × 地主加倍 × 农民加倍）
 */
export function computeRoundScores(game, winnerSeat) {
  game.winnerSeat = winnerSeat;
  game.currentTurn = null;

  const landlordSeat = game.landlordSeat;
  const landlordWon = winnerSeat === landlordSeat;
  const farmerSeats = [0, 1, 2].filter((s) => s !== landlordSeat);

  const isSpring = landlordWon && farmerSeats.every((s) => game.playCounts[s] === 0);
  const isAntiSpring = !landlordWon && game.playCounts[landlordSeat] === 1;

  if (isSpring || isAntiSpring) {
    game.eventMultiplier *= 2;
  }

  const deltas = [0, 0, 0];
  const effectiveMultipliers = [0, 0, 0];
  const landlordDouble = game.doubleFactors[landlordSeat] || 1;

  let landlordTotalDelta = 0;
  let capped = false;
  for (const fSeat of farmerSeats) {
    const farmerDouble = game.doubleFactors[fSeat] || 1;
    const effMult = game.eventMultiplier * landlordDouble * farmerDouble;
    effectiveMultipliers[fSeat] = effMult;
    let points = game.bidScore * effMult;
    if (game.maxScore > 0 && points > game.maxScore) {
      points = game.maxScore;
      capped = true;
    }
    const farmerDelta = landlordWon ? -points : points;
    deltas[fSeat] = farmerDelta;
    landlordTotalDelta -= farmerDelta;
  }

  deltas[landlordSeat] = landlordTotalDelta;
  effectiveMultipliers[landlordSeat] =
    effectiveMultipliers[farmerSeats[0]] + effectiveMultipliers[farmerSeats[1]];

  return {
    winnerSeat,
    landlordSeat,
    landlordWon,
    isSpring,
    isAntiSpring,
    bidMode: game.bidMode,
    bidScore: game.bidScore,
    robCount: game.robCount || 0,
    maxScore: game.maxScore || 0,
    capped,
    bombCount: game.bombCount,
    eventMultiplier: game.eventMultiplier,
    deltas,
    effectiveMultipliers,
  };
}
