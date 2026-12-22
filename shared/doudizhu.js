// shared/doudizhu.js
// 前后端同构的斗地主核心规则引擎：牌组生成、洗牌发牌、14种牌型识别、比大小、智能提示选牌

export const SUITS = [
  { key: 'spade', symbol: '♠', color: 'black', order: 4 },
  { key: 'heart', symbol: '♥', color: 'red', order: 3 },
  { key: 'club', symbol: '♣', color: 'black', order: 2 },
  { key: 'diamond', symbol: '♦', color: 'red', order: 1 },
];

export const RANKS = [
  { rank: '3', value: 3, display: '3' },
  { rank: '4', value: 4, display: '4' },
  { rank: '5', value: 5, display: '5' },
  { rank: '6', value: 6, display: '6' },
  { rank: '7', value: 7, display: '7' },
  { rank: '8', value: 8, display: '8' },
  { rank: '9', value: 9, display: '9' },
  { rank: '10', value: 10, display: '10' },
  { rank: 'J', value: 11, display: 'J' },
  { rank: 'Q', value: 12, display: 'Q' },
  { rank: 'K', value: 13, display: 'K' },
  { rank: 'A', value: 14, display: 'A' },
  { rank: '2', value: 15, display: '2' },
];

export const HAND_TYPES = {
  ROCKET: 'ROCKET',                     // 王炸
  BOMB: 'BOMB',                         // 炸弹
  SINGLE: 'SINGLE',                     // 单张
  PAIR: 'PAIR',                         // 对子
  TRIPLE: 'TRIPLE',                     // 三不带
  TRIPLE_SINGLE: 'TRIPLE_SINGLE',       // 三带一
  TRIPLE_PAIR: 'TRIPLE_PAIR',           // 三带一对
  STRAIGHT: 'STRAIGHT',                 // 顺子 (>=5)
  CONSECUTIVE_PAIRS: 'CONSECUTIVE_PAIRS', // 连对 (>=3对)
  AIRPLANE: 'AIRPLANE',                 // 飞机不带 (>=2连三)
  AIRPLANE_SINGLE: 'AIRPLANE_SINGLE',   // 飞机带单
  AIRPLANE_PAIR: 'AIRPLANE_PAIR',       // 飞机带对
  FOUR_TWO_SINGLES: 'FOUR_TWO_SINGLES', // 四带二单
  FOUR_TWO_PAIRS: 'FOUR_TWO_PAIRS',     // 四带两对
};

export const HAND_LABELS = {
  ROCKET: '王炸',
  BOMB: '炸弹',
  SINGLE: '单张',
  PAIR: '对子',
  TRIPLE: '三张',
  TRIPLE_SINGLE: '三带一',
  TRIPLE_PAIR: '三带一对',
  STRAIGHT: '顺子',
  CONSECUTIVE_PAIRS: '连对',
  AIRPLANE: '飞机',
  AIRPLANE_SINGLE: '飞机带翅膀',
  AIRPLANE_PAIR: '飞机带翅膀',
  FOUR_TWO_SINGLES: '四带二',
  FOUR_TWO_PAIRS: '四带两对',
};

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
 * Fisher-Yates 洗牌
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
 * 发牌：返回 3 位玩家的 17 张手牌和 3 张底牌
 */
export function dealCards() {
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
 * 统计每个 value 的出现次数与对应的牌
 */
function buildCountMap(cards) {
  const counts = new Map(); // value -> count
  for (const c of cards) {
    counts.set(c.value, (counts.get(c.value) || 0) + 1);
  }
  return counts;
}

function isConsecutive(sortedValuesAsc) {
  if (sortedValuesAsc.length < 2) return false;
  for (let i = 1; i < sortedValuesAsc.length; i++) {
    if (sortedValuesAsc[i] !== sortedValuesAsc[i - 1] + 1) return false;
  }
  return true;
}

/**
 * 枚举一组牌的所有合法牌型解释（解决如 33334444、333444555666 等多义牌型）
 * 返回按默认优先级排序的解释数组：[{ type, mainValue, chainLength, count, label }]
 */
export function getAllHandInterpretations(cards) {
  if (!Array.isArray(cards) || cards.length === 0) return [];
  const n = cards.length;
  const counts = buildCountMap(cards);
  const uniqueValues = [...counts.keys()].sort((a, b) => a - b);
  const results = [];

  // 1. 单张
  if (n === 1) {
    results.push({
      type: HAND_TYPES.SINGLE,
      mainValue: cards[0].value,
      chainLength: 1,
      count: 1,
      label: cards[0].display,
    });
    return results;
  }

  // 2. 王炸 / 对子
  if (n === 2) {
    if (counts.has(16) && counts.has(17)) {
      results.push({
        type: HAND_TYPES.ROCKET,
        mainValue: 17,
        chainLength: 1,
        count: 2,
        label: HAND_LABELS.ROCKET,
      });
      return results;
    }
    if (uniqueValues.length === 1) {
      results.push({
        type: HAND_TYPES.PAIR,
        mainValue: uniqueValues[0],
        chainLength: 1,
        count: 2,
        label: `对${cards[0].display}`,
      });
    }
    return results;
  }

  // 3. 三不带
  if (n === 3) {
    if (uniqueValues.length === 1) {
      results.push({
        type: HAND_TYPES.TRIPLE,
        mainValue: uniqueValues[0],
        chainLength: 1,
        count: 3,
        label: `三个${cards[0].display}`,
      });
    }
    return results;
  }

  // 4. 炸弹 / 三带一
  if (n === 4) {
    if (uniqueValues.length === 1) {
      results.push({
        type: HAND_TYPES.BOMB,
        mainValue: uniqueValues[0],
        chainLength: 1,
        count: 4,
        label: HAND_LABELS.BOMB,
      });
      return results;
    }
    for (const [val, cnt] of counts.entries()) {
      if (cnt === 3) {
        results.push({
          type: HAND_TYPES.TRIPLE_SINGLE,
          mainValue: val,
          chainLength: 1,
          count: 4,
          label: HAND_LABELS.TRIPLE_SINGLE,
        });
        return results;
      }
    }
  }

  // 5. 三带一对 (n === 5)
  if (n === 5 && uniqueValues.length === 2) {
    let tripleVal = null;
    let pairVal = null;
    for (const [val, cnt] of counts.entries()) {
      if (cnt === 3) tripleVal = val;
      if (cnt === 2) pairVal = val;
    }
    if (tripleVal !== null && pairVal !== null) {
      results.push({
        type: HAND_TYPES.TRIPLE_PAIR,
        mainValue: tripleVal,
        chainLength: 1,
        count: 5,
        label: HAND_LABELS.TRIPLE_PAIR,
      });
    }
  }

  // 6. 顺子 (n >= 5，所有牌单张且连续，最大不超过 A=14)
  if (n >= 5 && uniqueValues.length === n && uniqueValues[uniqueValues.length - 1] <= 14) {
    if (isConsecutive(uniqueValues)) {
      results.push({
        type: HAND_TYPES.STRAIGHT,
        mainValue: uniqueValues[uniqueValues.length - 1],
        chainLength: n,
        count: n,
        label: HAND_LABELS.STRAIGHT,
      });
    }
  }

  // 7. 连对 (n >= 6 且偶数，每张牌出现2次，连续，最大不超过 A=14)
  if (n >= 6 && n % 2 === 0 && uniqueValues.length === n / 2 && uniqueValues[uniqueValues.length - 1] <= 14) {
    const allPairs = uniqueValues.every((v) => counts.get(v) === 2);
    if (allPairs && isConsecutive(uniqueValues)) {
      results.push({
        type: HAND_TYPES.CONSECUTIVE_PAIRS,
        mainValue: uniqueValues[uniqueValues.length - 1],
        chainLength: n / 2,
        count: n,
        label: HAND_LABELS.CONSECUTIVE_PAIRS,
      });
    }
  }

  // 8. 飞机不带 (n = 3*k, k >= 2，全部为 3 张且连续 <= 14)
  if (n >= 6 && n % 3 === 0) {
    const k = n / 3;
    if (
      uniqueValues.length === k &&
      uniqueValues[uniqueValues.length - 1] <= 14 &&
      uniqueValues.every((v) => counts.get(v) === 3) &&
      isConsecutive(uniqueValues)
    ) {
      results.push({
        type: HAND_TYPES.AIRPLANE,
        mainValue: uniqueValues[uniqueValues.length - 1],
        chainLength: k,
        count: n,
        label: HAND_LABELS.AIRPLANE,
      });
    }
  }

  // 9. 四带两对 (n === 8)
  if (n === 8) {
    const quads = uniqueValues.filter((v) => counts.get(v) === 4);
    const pairs = uniqueValues.filter((v) => counts.get(v) === 2);
    if (quads.length === 2) {
      // 两个四张作为“四带两对”，取较大的四张为主值
      results.push({
        type: HAND_TYPES.FOUR_TWO_PAIRS,
        mainValue: Math.max(quads[0], quads[1]),
        chainLength: 1,
        count: 8,
        label: HAND_LABELS.FOUR_TWO_PAIRS,
      });
    } else if (quads.length === 1 && pairs.length === 2) {
      results.push({
        type: HAND_TYPES.FOUR_TWO_PAIRS,
        mainValue: quads[0],
        chainLength: 1,
        count: 8,
        label: HAND_LABELS.FOUR_TWO_PAIRS,
      });
    }
  }

  // 10. 四带二单 (n === 6)
  if (n === 6) {
    const quads = uniqueValues.filter((v) => counts.get(v) === 4);
    if (quads.length === 1) {
      results.push({
        type: HAND_TYPES.FOUR_TWO_SINGLES,
        mainValue: quads[0],
        chainLength: 1,
        count: 6,
        label: HAND_LABELS.FOUR_TWO_SINGLES,
      });
    }
  }

  // 11. 飞机带对 (n = 5*k, k >= 2)
  if (n >= 10 && n % 5 === 0) {
    const k = n / 5;
    // 找出所有 count === 3 且 <= 14 的点数（因为 3+2=5>4，带对子的点数不可能与飞机主体重合）
    const tripleCandidates = uniqueValues.filter((v) => v <= 14 && counts.get(v) === 3);
    if (tripleCandidates.length >= k) {
      // 从大到小寻找长度为 k 的连续窗口
      for (let start = tripleCandidates.length - k; start >= 0; start--) {
        const windowVals = tripleCandidates.slice(start, start + k);
        if (isConsecutive(windowVals)) {
          // 检查剩余牌是否全由对子组成（剩余每个点数的牌数必须是偶数：2 或 4）
          const windowSet = new Set(windowVals);
          let validPairs = true;
          for (const [val, cnt] of counts.entries()) {
            const rem = windowSet.has(val) ? cnt - 3 : cnt;
            if (rem % 2 !== 0) {
              validPairs = false;
              break;
            }
          }
          if (validPairs) {
            results.push({
              type: HAND_TYPES.AIRPLANE_PAIR,
              mainValue: windowVals[windowVals.length - 1],
              chainLength: k,
              count: n,
              label: HAND_LABELS.AIRPLANE_PAIR,
            });
            break;
          }
        }
      }
    }
  }

  // 12. 飞机带单 (n = 4*k, k >= 2)
  if (n >= 8 && n % 4 === 0) {
    const k = n / 4;
    // count >= 3 且 <= 14 的点数都可以作为飞机主体候选
    const tripleCandidates = uniqueValues.filter((v) => v <= 14 && counts.get(v) >= 3);
    if (tripleCandidates.length >= k) {
      for (let start = tripleCandidates.length - k; start >= 0; start--) {
        const windowVals = tripleCandidates.slice(start, start + k);
        if (isConsecutive(windowVals)) {
          results.push({
            type: HAND_TYPES.AIRPLANE_SINGLE,
            mainValue: windowVals[windowVals.length - 1],
            chainLength: k,
            count: n,
            label: HAND_LABELS.AIRPLANE_SINGLE,
          });
          break;
        }
      }
    }
  }

  return results;
}

/**
 * 分析玩家出牌（若传入 targetHand，优先匹配能压过 targetHand 的牌型解释）
 */
export function analyzeHand(cards, targetHand = null) {
  const interpretations = getAllHandInterpretations(cards);
  if (interpretations.length === 0) return null;

  if (!targetHand) {
    return interpretations[0];
  }

  for (const interp of interpretations) {
    if (canHandBeat(interp, targetHand)) {
      return interp;
    }
  }
  return interpretations[0];
}

/**
 * 判断两个已解析牌型 handA 是否能管住 targetHand
 */
export function canHandBeat(handA, targetHand) {
  if (!handA) return false;
  if (!targetHand) return true;

  if (targetHand.type === HAND_TYPES.ROCKET) return false;
  if (handA.type === HAND_TYPES.ROCKET) return true;

  if (handA.type === HAND_TYPES.BOMB) {
    if (targetHand.type !== HAND_TYPES.BOMB) return true;
    return handA.mainValue > targetHand.mainValue;
  }

  if (targetHand.type === HAND_TYPES.BOMB) return false;

  // 普通牌型：必须类型一致、长度一致，且主值更大
  return (
    handA.type === targetHand.type &&
    handA.count === targetHand.count &&
    handA.chainLength === targetHand.chainLength &&
    handA.mainValue > targetHand.mainValue
  );
}

/**
 * 为牌桌展示排序打出的牌：主体牌在前，带牌在后（如三带一 777+3，飞机 888777+54）
 */
export function sortPlayedCardsForDisplay(cards, handInfo = null) {
  const info = handInfo || analyzeHand(cards);
  if (!info) return sortCardsDesc(cards);

  const counts = buildCountMap(cards);
  const type = info.type;

  if (
    type === HAND_TYPES.TRIPLE_SINGLE ||
    type === HAND_TYPES.TRIPLE_PAIR ||
    type === HAND_TYPES.FOUR_TWO_SINGLES ||
    type === HAND_TYPES.FOUR_TWO_PAIRS
  ) {
    const mainVal = info.mainValue;
    const bodyCount = type.startsWith('FOUR') ? 4 : 3;
    const body = [];
    const wings = [];
    for (const c of sortCardsDesc(cards)) {
      if (c.value === mainVal && body.length < bodyCount) {
        body.push(c);
      } else {
        wings.push(c);
      }
    }
    return [...body, ...wings];
  }

  if (type === HAND_TYPES.AIRPLANE_SINGLE || type === HAND_TYPES.AIRPLANE_PAIR) {
    const minChainVal = info.mainValue - info.chainLength + 1;
    const usedPerRank = new Map();
    const body = [];
    const wings = [];
    for (const c of sortCardsDesc(cards)) {
      const used = usedPerRank.get(c.value) || 0;
      if (c.value >= minChainVal && c.value <= info.mainValue && used < 3) {
        body.push(c);
        usedPerRank.set(c.value, used + 1);
      } else {
        wings.push(c);
      }
    }
    // 翅膀若是对子按点数排好
    wings.sort((a, b) => {
      const ca = counts.get(a.value) || 0;
      const cb = counts.get(b.value) || 0;
      if (cb !== ca) return cb - ca;
      return b.value - a.value;
    });
    return [...body, ...wings];
  }

  return sortCardsDesc(cards);
}

/**
 * 智能提示引擎：从手牌 handCards 中找出所有可以压过 targetHand 的牌组
 * 返回数组，每个元素为卡片数组 Card[]，优先不拆炸弹/双王、按点数从小到大排列
 */
export function findHintHands(handCards, targetHand = null) {
  if (!handCards || handCards.length === 0) return [];
  const sortedAsc = [...handCards].sort((a, b) => a.value - b.value || a.suitOrder - b.suitOrder);

  // 按点数分组: value -> Card[]
  const byValue = new Map();
  for (const c of sortedAsc) {
    if (!byValue.has(c.value)) byValue.set(c.value, []);
    byValue.get(c.value).push(c);
  }
  const valuesAsc = [...byValue.keys()].sort((a, b) => a - b);
  const hasRocket = byValue.has(16) && byValue.has(17);
  const bombSet = new Set(valuesAsc.filter((v) => byValue.get(v).length === 4));
  const isProtected = (v) => bombSet.has(v) || (hasRocket && (v === 16 || v === 17));

  // 自由出牌时的提示：优先最小单张/对子/三张，给出几种舒适选择
  if (!targetHand) {
    // 如果整手牌本身就是一手合法牌，直接提示一把出完！
    const allInOne = analyzeHand(handCards);
    if (allInOne) return [sortCardsDesc(handCards)];

    const freeHints = [];
    // 非炸弹的牌按组优先提示最小点数的成套牌（单张、对子、三张）
    for (const v of valuesAsc) {
      if (isProtected(v)) continue;
      const group = byValue.get(v);
      if (group.length === 3 && valuesAsc.length > 1) {
        // 找个最小单张或对子带出去
        const singleWing = valuesAsc.find((wv) => wv !== v && !isProtected(wv) && byValue.get(wv).length === 1);
        const pairWing = valuesAsc.find((wv) => wv !== v && !isProtected(wv) && byValue.get(wv).length === 2);
        if (singleWing !== undefined) {
          freeHints.push([...group, byValue.get(singleWing)[0]]);
        } else if (pairWing !== undefined) {
          freeHints.push([...group, ...byValue.get(pairWing).slice(0, 2)]);
        } else {
          freeHints.push([...group]);
        }
      } else {
        freeHints.push([...group]);
      }
    }
    for (const v of valuesAsc) {
      if (isProtected(v)) freeHints.push([...byValue.get(v)]);
    }
    if (hasRocket) {
      freeHints.push([byValue.get(16)[0], byValue.get(17)[0]]);
    }
    return freeHints.length > 0 ? freeHints : [[sortedAsc[0]]];
  }

  if (targetHand.type === HAND_TYPES.ROCKET) return [];

  const normalCandidates = [];
  const splitCandidates = []; // 拆炸弹或拆大牌的备选

  // 辅助函数：挑选 countNeeded 张散牌或 countNeeded 对牌作为翅膀（排除 excludedValues）
  const pickSingleWings = (countNeeded, excludedSet) => {
    // 优先选单张 -> 对子拆 -> 三张拆 -> 保护牌拆
    const pool = [];
    const tiers = [
      valuesAsc.filter((v) => !excludedSet.has(v) && !isProtected(v) && byValue.get(v).length === 1),
      valuesAsc.filter((v) => !excludedSet.has(v) && !isProtected(v) && byValue.get(v).length === 2),
      valuesAsc.filter((v) => !excludedSet.has(v) && !isProtected(v) && byValue.get(v).length === 3),
      valuesAsc.filter((v) => !excludedSet.has(v) && isProtected(v)),
    ];
    for (const tier of tiers) {
      for (const v of tier) {
        for (const c of byValue.get(v)) {
          pool.push(c);
          if (pool.length === countNeeded) return pool;
        }
      }
    }
    return null;
  };

  const pickPairWings = (pairsNeeded, excludedSet) => {
    const chosen = [];
    const tiers = [
      valuesAsc.filter((v) => !excludedSet.has(v) && !isProtected(v) && byValue.get(v).length === 2),
      valuesAsc.filter((v) => !excludedSet.has(v) && !isProtected(v) && byValue.get(v).length === 3),
      valuesAsc.filter((v) => !excludedSet.has(v) && bombSet.has(v)),
    ];
    for (const tier of tiers) {
      for (const v of tier) {
        const g = byValue.get(v);
        chosen.push(g[0], g[1]);
        if (chosen.length === pairsNeeded * 2) return chosen;
        if (g.length === 4 && chosen.length + 2 <= pairsNeeded * 2) {
          chosen.push(g[2], g[3]);
          if (chosen.length === pairsNeeded * 2) return chosen;
        }
      }
    }
    return null;
  };

  const t = targetHand.type;
  const mv = targetHand.mainValue;

  if (t === HAND_TYPES.SINGLE) {
    // 优先刚好单张 -> 拆2/3张 -> 拆双王单张
    const exactSingles = valuesAsc.filter((v) => v > mv && !isProtected(v) && byValue.get(v).length === 1);
    const splitNonBomb = valuesAsc.filter((v) => v > mv && !isProtected(v) && byValue.get(v).length > 1);
    const splitRocket = valuesAsc.filter((v) => v > mv && hasRocket && (v === 16 || v === 17));
    for (const v of exactSingles) normalCandidates.push([byValue.get(v)[0]]);
    for (const v of splitNonBomb) splitCandidates.push([byValue.get(v)[0]]);
    for (const v of splitRocket) splitCandidates.push([byValue.get(v)[0]]);
  } else if (t === HAND_TYPES.PAIR) {
    const exactPairs = valuesAsc.filter((v) => v > mv && !isProtected(v) && byValue.get(v).length === 2);
    const splitTriples = valuesAsc.filter((v) => v > mv && !isProtected(v) && byValue.get(v).length === 3);
    for (const v of exactPairs) normalCandidates.push(byValue.get(v).slice(0, 2));
    for (const v of splitTriples) splitCandidates.push(byValue.get(v).slice(0, 2));
  } else if (t === HAND_TYPES.TRIPLE) {
    for (const v of valuesAsc) {
      if (v > mv && !bombSet.has(v) && byValue.get(v).length === 3) {
        normalCandidates.push(byValue.get(v).slice(0, 3));
      }
    }
  } else if (t === HAND_TYPES.TRIPLE_SINGLE) {
    for (const v of valuesAsc) {
      if (v > mv && !bombSet.has(v) && byValue.get(v).length === 3) {
        const wings = pickSingleWings(1, new Set([v]));
        if (wings) normalCandidates.push([...byValue.get(v).slice(0, 3), ...wings]);
      }
    }
  } else if (t === HAND_TYPES.TRIPLE_PAIR) {
    for (const v of valuesAsc) {
      if (v > mv && !bombSet.has(v) && byValue.get(v).length === 3) {
        const wings = pickPairWings(1, new Set([v]));
        if (wings) normalCandidates.push([...byValue.get(v).slice(0, 3), ...wings]);
      }
    }
  } else if (t === HAND_TYPES.STRAIGHT) {
    const len = targetHand.chainLength;
    for (let endVal = mv + 1; endVal <= 14; endVal++) {
      const startVal = endVal - len + 1;
      let ok = true;
      let usesBomb = false;
      const combo = [];
      for (let v = startVal; v <= endVal; v++) {
        if (!byValue.has(v)) {
          ok = false;
          break;
        }
        if (bombSet.has(v)) usesBomb = true;
        combo.push(byValue.get(v)[0]);
      }
      if (ok) {
        (usesBomb ? splitCandidates : normalCandidates).push(combo);
      }
    }
  } else if (t === HAND_TYPES.CONSECUTIVE_PAIRS) {
    const len = targetHand.chainLength;
    for (let endVal = mv + 1; endVal <= 14; endVal++) {
      const startVal = endVal - len + 1;
      let ok = true;
      let usesBomb = false;
      const combo = [];
      for (let v = startVal; v <= endVal; v++) {
        if (!byValue.has(v) || byValue.get(v).length < 2) {
          ok = false;
          break;
        }
        if (bombSet.has(v)) usesBomb = true;
        combo.push(...byValue.get(v).slice(0, 2));
      }
      if (ok) {
        (usesBomb ? splitCandidates : normalCandidates).push(combo);
      }
    }
  } else if (
    t === HAND_TYPES.AIRPLANE ||
    t === HAND_TYPES.AIRPLANE_SINGLE ||
    t === HAND_TYPES.AIRPLANE_PAIR
  ) {
    const len = targetHand.chainLength;
    for (let endVal = mv + 1; endVal <= 14; endVal++) {
      const startVal = endVal - len + 1;
      let ok = true;
      let usesBomb = false;
      const body = [];
      const excl = new Set();
      for (let v = startVal; v <= endVal; v++) {
        if (!byValue.has(v) || byValue.get(v).length < 3) {
          ok = false;
          break;
        }
        if (bombSet.has(v)) usesBomb = true;
        excl.add(v);
        body.push(...byValue.get(v).slice(0, 3));
      }
      if (!ok) continue;

      if (t === HAND_TYPES.AIRPLANE) {
        (usesBomb ? splitCandidates : normalCandidates).push(body);
      } else if (t === HAND_TYPES.AIRPLANE_SINGLE) {
        const wings = pickSingleWings(len, excl);
        if (wings) (usesBomb ? splitCandidates : normalCandidates).push([...body, ...wings]);
      } else if (t === HAND_TYPES.AIRPLANE_PAIR) {
        const wings = pickPairWings(len, excl);
        if (wings) (usesBomb ? splitCandidates : normalCandidates).push([...body, ...wings]);
      }
    }
  } else if (t === HAND_TYPES.FOUR_TWO_SINGLES) {
    for (const v of valuesAsc) {
      if (v > mv && bombSet.has(v)) {
        const wings = pickSingleWings(2, new Set([v]));
        if (wings) normalCandidates.push([...byValue.get(v), ...wings]);
      }
    }
  } else if (t === HAND_TYPES.FOUR_TWO_PAIRS) {
    for (const v of valuesAsc) {
      if (v > mv && bombSet.has(v)) {
        const wings = pickPairWings(2, new Set([v]));
        if (wings) normalCandidates.push([...byValue.get(v), ...wings]);
      }
    }
  }

  // 炸弹与王炸追加在后面
  const bombCandidates = [];
  const minBombVal = t === HAND_TYPES.BOMB ? mv : 0;
  for (const v of valuesAsc) {
    if (bombSet.has(v) && v > minBombVal) {
      bombCandidates.push([...byValue.get(v)]);
    }
  }
  if (hasRocket) {
    bombCandidates.push([byValue.get(16)[0], byValue.get(17)[0]]);
  }

  return [...normalCandidates, ...splitCandidates, ...bombCandidates];
}
