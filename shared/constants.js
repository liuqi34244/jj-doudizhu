// shared/constants.js
// 斗地主全局常量定义：扑克牌花色与点数、14种标准牌型、玩法模式注册表与快捷语音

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
  ROCKET: 'ROCKET',                       // 王炸
  BOMB: 'BOMB',                           // 四张炸弹
  SINGLE: 'SINGLE',                       // 单张
  PAIR: 'PAIR',                           // 对子
  TRIPLE: 'TRIPLE',                       // 三不带
  TRIPLE_SINGLE: 'TRIPLE_SINGLE',         // 三带一
  TRIPLE_PAIR: 'TRIPLE_PAIR',             // 三带一对
  STRAIGHT: 'STRAIGHT',                   // 顺子 (>=5张)
  CONSECUTIVE_PAIRS: 'CONSECUTIVE_PAIRS', // 连对 (>=3对)
  AIRPLANE: 'AIRPLANE',                   // 飞机不带 (>=2连三)
  AIRPLANE_SINGLE: 'AIRPLANE_SINGLE',     // 飞机带单
  AIRPLANE_PAIR: 'AIRPLANE_PAIR',         // 飞机带对
  FOUR_TWO_SINGLES: 'FOUR_TWO_SINGLES',   // 四带二单
  FOUR_TWO_PAIRS: 'FOUR_TWO_PAIRS',       // 四带两对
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
 * 玩法模式注册表（高可扩展架构）
 * 后续新增如 `no_shuffle`（不洗牌模式）、`tiandi_laizi`（天地癞子）时：
 * 1. 在此处注册模式元信息；
 * 2. 在 shared/deck.js 的 DEAL_STRATEGIES 中实现同名发牌策略即可自动生效。
 */
export const GAME_MODES = {
  classic: {
    id: 'classic',
    name: '经典叫分',
    description: '随机洗牌 · 1/2/3分叫地主',
    enabled: true,
  },
  // 预留扩展位示例（启用时将 enabled 设为 true 并在 deck.js 补充发牌策略）：
  // no_shuffle: {
  //   id: 'no_shuffle',
  //   name: '不洗牌模式',
  //   description: '成块发牌炸弹多 · 1/2/3分叫地主',
  //   enabled: false,
  // },
};

export const DEFAULT_MODE_ID = 'classic';

export const BID_SCORES = [1, 2, 3];

export const BID_MODES = {
  score: { id: 'score', name: '叫分制 (1/2/3分)' },
  rob: { id: 'rob', name: '叫抢制 (叫/抢地主)' },
};

export const ROUND_OPTIONS = [
  { value: 0, label: '不限局' },
  { value: 3, label: '3 局' },
  { value: 6, label: '6 局' },
  { value: 9, label: '9 局' },
  { value: 12, label: '12 局' },
];

export const MAX_SCORE_OPTIONS = [
  { value: 0, label: '不封顶' },
  { value: 8, label: '8 分封顶' },
  { value: 16, label: '16 分封顶' },
  { value: 32, label: '32 分封顶' },
  { value: 64, label: '64 分封顶' },
  { value: 128, label: '128 分封顶' },
];

export const DEFAULT_ROOM_CONFIG = {
  bidMode: 'score', // 'score' | 'rob'
  maxRounds: 0,     // 0 表示不限局数
  maxScore: 0,      // 0 表示不封顶，否则为单农民最大输赢分
};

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
