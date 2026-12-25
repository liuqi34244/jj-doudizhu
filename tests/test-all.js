// tests/test-all.js
// 全链路自动化测试套件：
// 1. 14 种斗地主牌型识别、多义牌型自适应压牌与智能提示引擎
// 2. 唯一账号注册/登录（初始0分）、1/2/3分叫地主规则校验、断线换新连接重回原座位、对局结算与每场最终分数战绩查询

import assert from 'node:assert/strict';
import { io as createClient } from 'socket.io-client';
import {
  createDeck,
  analyzeHand,
  canHandBeat,
  findHintHands,
  HAND_TYPES,
} from '../shared/doudizhu.js';
import { createDoudizhuApp } from '../server/index.js';
import {
  createGameRound,
  applyBidScore,
  applyRobBid,
  assignLandlord,
  computeRoundScores,
} from '../server/gameEngine.js';
import {
  decideBotBidScore,
  decideBotDouble,
  decideBotPlay,
} from '../server/botPlayer.js';

const deck = createDeck();

function pickCards(ranksSpec) {
  const used = new Set();
  return ranksSpec.map((rk) => {
    const card = deck.find((c) => c.rank === rk && !used.has(c.id));
    assert.ok(card, `找不到牌 ${rk}`);
    used.add(card.id);
    return card;
  });
}

function testRuleEngine() {
  console.log('🧪 [1/3] 测试斗地主 14 种牌型与智能提示核心引擎...');

  const single3 = analyzeHand(pickCards(['3']));
  const single2 = analyzeHand(pickCards(['2']));
  assert.equal(single3.type, HAND_TYPES.SINGLE);
  assert.ok(canHandBeat(single2, single3));

  const pairA = analyzeHand(pickCards(['A', 'A']));
  const rocket = analyzeHand(pickCards(['SJ', 'BJ']));
  assert.equal(pairA.type, HAND_TYPES.PAIR);
  assert.equal(rocket.type, HAND_TYPES.ROCKET);
  assert.ok(canHandBeat(rocket, pairA));

  const triple8 = analyzeHand(pickCards(['8', '8', '8']));
  assert.equal(triple8.type, HAND_TYPES.TRIPLE);

  const tripleSingle = analyzeHand(pickCards(['9', '9', '9', '4']));
  assert.equal(tripleSingle.type, HAND_TYPES.TRIPLE_SINGLE);

  const triplePair = analyzeHand(pickCards(['J', 'J', 'J', '5', '5']));
  assert.equal(triplePair.type, HAND_TYPES.TRIPLE_PAIR);

  const bomb7 = analyzeHand(pickCards(['7', '7', '7', '7']));
  assert.equal(bomb7.type, HAND_TYPES.BOMB);
  assert.ok(canHandBeat(bomb7, triplePair));
  assert.ok(canHandBeat(rocket, bomb7));

  assert.equal(analyzeHand(pickCards(['10', 'J', 'Q', 'K', 'A'])).type, HAND_TYPES.STRAIGHT);
  assert.equal(analyzeHand(pickCards(['J', 'Q', 'K', 'A', '2'])), null);

  assert.equal(
    analyzeHand(pickCards(['6', '6', '7', '7', '8', '8'])).type,
    HAND_TYPES.CONSECUTIVE_PAIRS
  );
  assert.equal(analyzeHand(pickCards(['7', '7', '7', '8', '8', '8'])).type, HAND_TYPES.AIRPLANE);
  assert.equal(
    analyzeHand(pickCards(['7', '7', '7', '8', '8', '8', '5', '5'])).type,
    HAND_TYPES.AIRPLANE_SINGLE
  );
  assert.equal(
    analyzeHand(pickCards(['9', '9', '9', '10', '10', '10', '3', '3', 'K', 'K'])).type,
    HAND_TYPES.AIRPLANE_PAIR
  );
  assert.equal(
    analyzeHand(pickCards(['Q', 'Q', 'Q', 'Q', '4', '4'])).type,
    HAND_TYPES.FOUR_TWO_SINGLES
  );
  assert.equal(
    analyzeHand(pickCards(['K', 'K', 'K', 'K', '4', '4', '9', '9'])).type,
    HAND_TYPES.FOUR_TWO_PAIRS
  );

  // 多义牌型自适应压牌
  const lowerPlaneSingle = analyzeHand(pickCards(['4', '4', '4', '5', '5', '5', '3', '8']));
  const adapted = analyzeHand(pickCards(['6', '6', '6', '6', '7', '7', '7', '7']), lowerPlaneSingle);
  assert.equal(adapted.type, HAND_TYPES.AIRPLANE_SINGLE);

  // 智能提示不优先拆炸弹
  const hints = findHintHands(
    pickCards(['5', '8', '8', '8', '8', 'K']),
    analyzeHand(pickCards(['6']))
  );
  assert.equal(hints[0][0].rank, 'K');
  assert.equal(hints[1].length, 4);

  console.log('✅ 牌型与智能提示引擎断言全部通过！');
}

function testBidding123Rules() {
  console.log('🧪 [2/3] 测试 1/2/3 分叫地主状态机边界规则...');

  // 场景 A：叫 1 分 -> 下家不能叫 1 分 -> 叫 2 分 -> 第三家不叫 -> 第二家 2 分成为地主
  const g1 = createGameRound('classic');
  const s0 = g1.firstBidder;
  const s1 = (s0 + 1) % 3;
  const s2 = (s0 + 2) % 3;

  const r1 = applyBidScore(g1, s0, 1);
  assert.equal(r1.outcome, 'NEXT_BIDDER');

  const illegalSame = applyBidScore(g1, s1, 1);
  assert.ok(illegalSame.error, '后叫者不能叫相同或更低分数');

  const r2 = applyBidScore(g1, s1, 2);
  assert.equal(r2.outcome, 'NEXT_BIDDER');

  const r3 = applyBidScore(g1, s2, 0);
  assert.equal(r3.outcome, 'LANDLORD_DECIDED');
  assert.equal(r3.landlordSeat, s1);
  assert.equal(r3.bidScore, 2);

  // 场景 B：首叫直接叫 3 分 -> 立即成为地主，无需继续询问
  const g2 = createGameRound('classic');
  const direct3 = applyBidScore(g2, g2.firstBidder, 3);
  assert.equal(direct3.outcome, 'LANDLORD_DECIDED');
  assert.equal(direct3.landlordSeat, g2.firstBidder);
  assert.equal(direct3.bidScore, 3);

  console.log('✅ 1/2/3 分叫地主状态机断言全部通过！');
}

async function testAccountsReconnectAndMatchRecords() {
  console.log('🧪 [3/3] 测试唯一账号(初始0分)、断线重连回原座与每场最终分数战绩...');

  // 使用纯内存存储隔离测试数据
  const { httpServer, io } = createDoudizhuApp({ storeFilePath: null });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const port = httpServer.address().port;
  const url = `http://127.0.0.1:${port}`;

  const states = [null, null, null];
  const clients = [0, 1, 2].map(() => createClient(url, { transports: ['websocket'] }));

  const emitAsync = (client, ev, payload) =>
    new Promise((resolve) => client.emit(ev, payload, resolve));

  clients.forEach((c, idx) => {
    c.on('room_state', (rs) => {
      states[idx] = rs;
    });
  });

  // 1. 注册 3 个唯一账号，验证初始分数全部严格为 0 分，且禁止重复账号名
  const accounts = [
    { username: 'alice', password: '123', nickname: '爱丽丝', avatar: '🦊' },
    { username: 'bob', password: '123', nickname: '鲍勃', avatar: '🐼' },
    { username: 'charlie', password: '123', nickname: '查理', avatar: '🐯' },
  ];

  const authTokens = [];
  for (let i = 0; i < 3; i++) {
    const regRes = await emitAsync(clients[i], 'auth_register', accounts[i]);
    assert.equal(regRes.ok, true);
    assert.equal(regRes.user.score, 0, '新注册账号初始分数必须为 0');
    assert.equal(regRes.user.gamesPlayed, 0);
    authTokens.push(regRes.authToken);
  }

  const dupRes = await emitAsync(clients[0], 'auth_register', accounts[0]);
  assert.ok(dupRes.error, '同名唯一账号不应允许重复注册');

  // 2. 创建房间与入座
  const createRes = await emitAsync(clients[0], 'create_room', {
    authToken: authTokens[0],
    modeId: 'classic',
  });
  assert.equal(createRes.ok, true);
  const roomId = createRes.roomId;

  for (let i = 1; i <= 2; i++) {
    const joinRes = await emitAsync(clients[i], 'join_room', {
      authToken: authTokens[i],
      roomId,
    });
    assert.equal(joinRes.ok, true);
    assert.equal(joinRes.seat, i);
  }

  // 3. 3人全部准备 -> 进入 1/2/3 叫分阶段
  for (let i = 0; i < 3; i++) {
    await emitAsync(clients[i], 'toggle_ready', { authToken: authTokens[i] });
  }
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(states[0].phase, 'BIDDING');

  // 首叫者叫 2 分，第二位不叫，第三位叫 3 分直接定地主！
  const firstSeat = states[0].game.currentTurn;
  const secondSeat = (firstSeat + 1) % 3;
  const thirdSeat = (firstSeat + 2) % 3;

  await emitAsync(clients[firstSeat], 'bid_score', { authToken: authTokens[firstSeat], score: 2 });
  await emitAsync(clients[secondSeat], 'bid_score', { authToken: authTokens[secondSeat], score: 0 });
  await emitAsync(clients[thirdSeat], 'bid_score', { authToken: authTokens[thirdSeat], score: 3 });

  await new Promise((r) => setTimeout(r, 60));
  assert.equal(states[0].phase, 'DOUBLING');
  assert.equal(states[0].game.landlordSeat, thirdSeat);
  assert.equal(states[0].game.bidScore, 3);

  // 4. 加倍阶段：地主加倍(×2)，其余不加倍(×1)
  for (let i = 0; i < 3; i++) {
    const factor = i === thirdSeat ? 2 : 1;
    await emitAsync(clients[i], 'double_action', { authToken: authTokens[i], factor });
  }
  await new Promise((r) => setTimeout(r, 550));
  assert.equal(states[0].phase, 'PLAYING');

  // 5. 模拟玩家 Bob 断线关闭浏览器，随后在一个全新客户端重新用账号密码登录 -> 必须无缝重回原座位 1！
  const bobOldCardsCount = states[1].game.myCards.length;
  clients[1].disconnect();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(states[0].seats[1].online, false);

  const bobNewClient = createClient(url, { transports: ['websocket'] });
  bobNewClient.on('room_state', (rs) => {
    states[1] = rs;
  });
  clients[1] = bobNewClient;

  const loginReconnect = await emitAsync(bobNewClient, 'auth_login', {
    username: 'bob',
    password: '123',
  });
  assert.equal(loginReconnect.ok, true);
  assert.equal(loginReconnect.inRoom, true, '重新登录唯一账号应自动识别并重回原房间');
  assert.equal(loginReconnect.roomId, roomId);
  authTokens[1] = loginReconnect.authToken;

  await new Promise((r) => setTimeout(r, 60));
  assert.equal(states[1].mySeat, 1, '必须回到原来的 1 号座位而非新角色');
  assert.equal(states[1].game.myCards.length, bobOldCardsCount, '手牌必须完整恢复');
  assert.equal(states[0].seats[1].online, true);

  // 6. 自动循环出牌直至决出胜负并进入结算
  let guard = 0;
  while (states[0].phase === 'PLAYING' && guard < 300) {
    guard++;
    const turn = states[0].game.currentTurn;
    const curState = states[turn];
    const g = curState.game;
    const target = g.mustLead ? null : g.lastPlay?.handInfo || null;
    const hints = findHintHands(g.myCards, target);

    if (hints.length > 0) {
      const playRes = await emitAsync(clients[turn], 'play_cards', {
        authToken: authTokens[turn],
        cardIds: hints[0].map((c) => c.id),
      });
      assert.equal(playRes.ok, true);
    } else {
      const passRes = await emitAsync(clients[turn], 'pass_turn', {
        authToken: authTokens[turn],
      });
      assert.equal(passRes.ok, true);
    }
    await new Promise((r) => setTimeout(r, 15));
  }

  assert.equal(states[0].phase, 'SETTLEMENT', '对局应当正常结束进入结算');
  const settlement = states[0].game.settlement;
  assert.equal(settlement.bidScore, 3);

  // 校验零和积分（3人初始均为0，打完一场后三人最终分数之和必须严格为 0）
  const sumScoreAfter = settlement.details.reduce((acc, d) => acc + d.scoreAfter, 0);
  assert.equal(sumScoreAfter, 0, '三人总分必须严格零和');
  assert.ok(
    settlement.details.every((d) => d.scoreBefore === 0 && d.scoreAfter === d.delta),
    '首局结束最终分应严格等于 0 + 本局得分'
  );

  // 7. 查询个人战绩接口验证
  const historyRes = await emitAsync(clients[0], 'get_match_history', {
    authToken: authTokens[0],
  });
  assert.equal(historyRes.ok, true);
  assert.equal(historyRes.user.gamesPlayed, 1);
  assert.equal(historyRes.history.length, 1);
  assert.equal(historyRes.history[0].myResult.scoreAfter, historyRes.user.score);

  console.log(
    `✅ 唯一账号重连与战绩结算全链路通过！本局叫分: ${settlement.bidScore}分, 三人最终分: [${settlement.details
      .map((d) => `${d.nickname}:${d.scoreAfter}`)
      .join(', ')}]`
  );

  clients.forEach((c) => c.disconnect());
  io.close();
  await new Promise((resolve) => httpServer.close(resolve));
}

async function testBotSoloSelfCheck() {
  console.log('🧪 [4/4] 测试机器人补位、智能决策与单人自查开局流程...');

  const { httpServer, io } = createDoudizhuApp({ storeFilePath: null });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const port = httpServer.address().port;
  const url = `http://127.0.0.1:${port}`;

  const client = createClient(url, { transports: ['websocket'] });
  const emitAsync = (ev, payload) =>
    new Promise((resolve) => client.emit(ev, payload, resolve));

  let latestState = null;
  client.on('room_state', (rs) => {
    latestState = rs;
  });

  // 1. 单元测试机器人决策函数
  const strongHand = pickCards(['BJ', 'SJ', '2', '2', 'A', 'A', 'K', 'K', 'K', 'K']);
  assert.equal(decideBotBidScore(strongHand, 0), 3, '强牌机器人应叫 3 分');
  assert.equal(decideBotBidScore(strongHand, 3), 0, '已有 3 分时机器人应不叫');
  assert.ok([2, 4].includes(decideBotDouble(strongHand, true)), '强牌机器人应加倍或超级加倍');

  // 2. 单人注册 -> 创建房间 -> 补满 2 个机器人 -> 准备开局
  const reg = await emitAsync('auth_register', {
    username: 'solo_tester',
    password: '123',
    nickname: '自测玩家',
    avatar: '😎',
  });
  assert.equal(reg.ok, true);
  const authToken = reg.authToken;

  const created = await emitAsync('create_room', { authToken, modeId: 'classic' });
  assert.equal(created.ok, true);

  const filled = await emitAsync('fill_bots', { authToken });
  assert.equal(filled.ok, true);
  assert.equal(filled.added, 2);

  await new Promise((r) => setTimeout(r, 60));
  assert.equal(latestState.seats.filter(Boolean).length, 3);
  assert.equal(latestState.seats[1].isBot, true);
  assert.equal(latestState.seats[2].isBot, true);
  assert.equal(latestState.seats[1].ready, true);

  // 测试移除机器人与重新添加
  const removed = await emitAsync('remove_bots', { authToken });
  assert.equal(removed.removed, 2);
  const addOne = await emitAsync('add_bot', { authToken });
  assert.equal(addOne.ok, true);
  const fillRest = await emitAsync('fill_bots', { authToken });
  assert.equal(fillRest.added, 1);

  // 真人点准备后应立即发牌进入 BIDDING，因为 2 个机器人已自动准备
  await emitAsync('toggle_ready', { authToken });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(latestState.phase, 'BIDDING', '真人准备后机器人已就绪，应立即开始叫分');

  // 纯函数验证 decideBotPlay
  const g = createGameRound('classic');
  const botLead = decideBotPlay(g, g.firstBidder);
  assert.equal(botLead.action, 'play');
  assert.ok(botLead.cardIds.length >= 1);

  // 真人离开后机器人房间应自动清理
  client.disconnect();
  io.close();
  await new Promise((resolve) => httpServer.close(resolve));
  console.log('✅ 机器人模块全部断言通过！');
}

async function testRoomConfigRobAndCap() {
  console.log('🧪 [5/5] 测试建房配置：叫抢制、反抢、封顶上限与零和校验...');

  // 1. 叫抢制 + 首叫反抢
  const g = createGameRound('classic', { bidMode: 'rob', maxScore: 8 });
  const s0 = g.firstBidder;
  const s1 = (s0 + 1) % 3;
  const s2 = (s0 + 2) % 3;

  assert.equal(applyRobBid(g, s0, true).outcome, 'NEXT_BIDDER');
  assert.equal(applyRobBid(g, s1, true).outcome, 'NEXT_BIDDER'); // ×2
  assert.equal(applyRobBid(g, s2, false).outcome, 'NEXT_BIDDER');
  assert.equal(g.currentTurn, s0, '原叫地主者应获得最终反抢权');
  const finalRob = applyRobBid(g, s0, true); // ×4
  assert.equal(finalRob.outcome, 'LANDLORD_DECIDED');
  assert.equal(finalRob.landlordSeat, s0);
  assert.equal(g.eventMultiplier, 4);

  // 2. 分数封顶校验（单农民原始分 = 1 * 4 * 2(地主加倍) * 2(农民加倍) = 16，应被 8 分封顶！）
  assignLandlord(g, s0, 1);
  g.doubleFactors = [2, 2, 2];
  g.playCounts = [1, 1, 1];
  const scoreRes = computeRoundScores(g, s0);
  assert.equal(scoreRes.capped, true, '应当触发封顶标记');
  assert.equal(scoreRes.deltas[s1], -8, '单农民最多扣 8 分');
  assert.equal(scoreRes.deltas[s2], -8, '单农民最多扣 8 分');
  assert.equal(scoreRes.deltas[s0], 16, '地主得分仍严格零和为 +16');

  console.log('✅ 建房规则（叫抢制、反抢、封顶零和）全部断言通过！');
}

try {
  testRuleEngine();
  testBidding123Rules();
  await testAccountsReconnectAndMatchRecords();
  await testBotSoloSelfCheck();
  await testRoomConfigRobAndCap();
  console.log('\n🎉 全部自动化测试 100% 通过！');
  process.exit(0);
} catch (err) {
  console.error('\n❌ 测试失败:', err);
  process.exit(1);
}
