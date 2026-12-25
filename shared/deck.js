// shared/deck.js
// 牌组构建、排序与多模式发牌策略管理（支持后续无缝扩展“不洗牌模式”等自定义发牌算法）

import { SUITS, RANKS, DEFAULT_MODE_ID } from './constants.js';

/**
 * 创建标准 54 张扑克牌
 */
export function createDeck() {
  const deck = [];
  let id = 0;
  for (const r of RANKS) {
    for (const s of SUITS) {
      deck.push({
        id: id++,
        rank: r.rank,
        display: r.display,
        value: r.value,
        suit: s.key,
        symbol: s.symbol,
        color: s.color,
        suitOrder: s.order,
      });
    }
  }
  deck.push({
    id: id++,
    rank: 'SJ',
    display: '小王',
    value: 16,
    suit: 'joker',
    symbol: '🃏',
    color: 'black',
    suitOrder: 1,
  });
  deck.push({
    id: id++,
    rank: 'BJ',
    display: '大王',
    value: 17,
    suit: 'joker',
    symbol: '🃏',
    color: 'red',
    suitOrder: 2,
  });
  return deck;
}

/**
 * 标准 Fisher-Yates 随机洗牌
 */
export function shuffleDeck(deck) {
  const arr = [...deck];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * 手牌排序（从大到小，同点数按黑红梅方排序）
 */
export function sortCardsDesc(cards) {
  return [...cards].sort((a, b) => {
    if (b.value !== a.value) return b.value - a.value;
    return (b.suitOrder || 0) - (a.suitOrder || 0);
  });
}

/**
 * 经典模式发牌：完全随机打散后按 17 + 17 + 17 + 3 切片
 */
export function dealClassicCards() {
  const deck = shuffleDeck(createDeck());
  return {
    hands: [
      sortCardsDesc(deck.slice(0, 17)),
      sortCardsDesc(deck.slice(17, 34)),
      sortCardsDesc(deck.slice(34, 51)),
    ],
    bottomCards: sortCardsDesc(deck.slice(51, 54)),
  };
}

/**
 * 模式发牌策略表：
 * 后续新增 `no_shuffle`（不洗牌模式）时，只需在此处添加：
 *   no_shuffle: dealNoShuffleCards
 * 即可在不改动房间和状态机代码的情况下支持新发牌玩法。
 */
export const DEAL_STRATEGIES = {
  classic: dealClassicCards,
};

/**
 * 根据房间模式 ID 发牌
 */
export function dealCardsByMode(modeId = DEFAULT_MODE_ID) {
  const strategy = DEAL_STRATEGIES[modeId] || DEAL_STRATEGIES[DEFAULT_MODE_ID];
  return strategy();
}

// 兼容别名
export const dealCards = dealClassicCards;
