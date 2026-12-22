// tests/test-all.js
// 自动化测试套件：覆盖全部 14 种斗地主牌型边界 + 真实 3 客户端联机开房、抢地主、加倍、互动聊天、出牌至结算全链路

import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { io as createClient } from 'socket.io-client';
import {
  createDeck,
  analyzeHand,
  canHandBeat,
  findHintHands,
  HAND_TYPES,
} from '../shared/doudizhu.js';
import { RoomManager } from '../server/roomManager.js';

const deck = createDeck();

function pickCards(ranksSpec) {
  // ranksSpec 如 ['3','3','3','4']
  const used = new Set();
  return ranksSpec.map((rk) => {
    const card = deck.find((c) => c.rank === rk && !used.has(c.id));
    assert.ok(card, `找不到牌 ${rk}`);
    used.add(card.id);
    return card;
  });
}

function testRuleEngine() {
  console.log('🧪 [1/2] 测试斗地主 14 种牌型与比大小核心引擎...');

  // 单张、对子、王炸
  const single3 = analyzeHand(pickCards(['3']));
  const single2 = analyzeHand(pickCards(['2']));
  assert.equal(single3.type, HAND_TYPES.SINGLE);
  assert.ok(canHandBeat(single2, single3));

  const pairA = analyzeHand(pickCards(['A', 'A']));
  const rocket = analyzeHand(pickCards(['SJ', 'BJ']));
  assert.equal(pairA.type, HAND_TYPES.PAIR);
  assert.equal(rocket.type, HAND_TYPES.ROCKET);
  assert.ok(canHandBeat(rocket, pairA));

  // 三不带、三带一、三带一对、炸弹
  const triple8 = analyzeHand(pickCards(['8', '8', '8']));
  assert.equal(triple8.type, HAND_TYPES.TRIPLE);

  const tripleSingle = analyzeHand(pickCards(['9', '9', '9', '4']));
  assert.equal(tripleSingle.type, HAND_TYPES.TRIPLE_SINGLE);
  assert.equal(tripleSingle.mainValue, 9);

  const triplePair = analyzeHand(pickCards(['J', 'J', 'J', '5', '5']));
  assert.equal(triplePair.type, HAND_TYPES.TRIPLE_PAIR);
  assert.equal(triplePair.mainValue, 11);

  const bomb7 = analyzeHand(pickCards(['7', '7', '7', '7']));
  assert.equal(bomb7.type, HAND_TYPES.BOMB);
  assert.ok(canHandBeat(bomb7, triplePair));
  assert.ok(canHandBeat(rocket, bomb7));
  assert.ok(!canHandBeat(bomb7, rocket));

  // 顺子（不含 2）
  const validStraight = analyzeHand(pickCards(['10', 'J', 'Q', 'K', 'A']));
  assert.equal(validStraight.type, HAND_TYPES.STRAIGHT);
  const invalidStraightWith2 = analyzeHand(pickCards(['J', 'Q', 'K', 'A', '2']));
  assert.equal(invalidStraightWith2, null, '顺子不能包含 2');

  // 连对（不含 2）
  const pairsChain = analyzeHand(pickCards(['6', '6', '7', '7', '8', '8']));
  assert.equal(pairsChain.type, HAND_TYPES.CONSECUTIVE_PAIRS);
  const invalidPairsWith2 = analyzeHand(pickCards(['K', 'K', 'A', 'A', '2', '2']));
  assert.equal(invalidPairsWith2, null, '连对不能包含 2');

  // 飞机不带、飞机带单（含对子当两单）、飞机带对
  const planePure = analyzeHand(pickCards(['7', '7', '7', '8', '8', '8']));
  assert.equal(planePure.type, HAND_TYPES.AIRPLANE);

  const planeSingleWithPairWing = analyzeHand(pickCards(['7', '7', '7', '8', '8', '8', '5', '5']));
  assert.equal(planeSingleWithPairWing.type, HAND_TYPES.AIRPLANE_SINGLE);

  const planePair = analyzeHand(pickCards(['9', '9', '9', '10', '10', '10', '3', '3', 'K', 'K']));
  assert.equal(planePair.type, HAND_TYPES.AIRPLANE_PAIR);

  // 四带二单、四带两对
  const fourTwoSingles = analyzeHand(pickCards(['Q', 'Q', 'Q', 'Q', '4', '4']));
  assert.equal(fourTwoSingles.type, HAND_TYPES.FOUR_TWO_SINGLES);

  const fourTwoPairs = analyzeHand(pickCards(['K', 'K', 'K', 'K', '4', '4', '9', '9']));
  assert.equal(fourTwoPairs.type, HAND_TYPES.FOUR_TWO_PAIRS);

  // 多义牌型自适应压牌：66667777 面对 444555+3+8（飞机带单）可自动解释为飞机带单压过！
  const lowerPlaneSingle = analyzeHand(pickCards(['4', '4', '4', '5', '5', '5', '3', '8']));
  const doubleQuadsCards = pickCards(['6', '6', '6', '6', '7', '7', '7', '7']);
  const adapted = analyzeHand(doubleQuadsCards, lowerPlaneSingle);
  assert.equal(adapted.type, HAND_TYPES.AIRPLANE_SINGLE);
  assert.ok(canHandBeat(adapted, lowerPlaneSingle));

  // 智能提示不优先拆炸弹
  const myHand = pickCards(['5', '8', '8', '8', '8', 'K']);
  const targetSingle6 = analyzeHand(pickCards(['6']));
  const hints = findHintHands(myHand, targetSingle6);
  assert.equal(hints[0].length, 1);
  assert.equal(hints[0][0].rank, 'K', '应当优先提示单张 K 而不拆 8888 炸弹');
  assert.equal(hints[1].length, 4, '炸弹排在常规候选之后');

  console.log('✅ 牌型与提示引擎全部断言通过！');
}

async function testMultiplayerEndToEnd() {
  console.log('🧪 [2/2] 测试三人实时联机开房、抢地主、加倍、快捷语音聊天与完整对局结算...');

  const app = express();
  const httpServer = createServer(app);
  const io = new Server(httpServer);
  const rm = new RoomManager(io);

  io.on('connection', (socket) => {
    socket.on('create_room', (p, ack) => ack(rm.createRoom({ ...p, socket })));
    socket.on('join_room', (p, ack) => ack(rm.joinRoom({ ...p, socket })));
    socket.on('toggle_ready', (p, ack) => ack(rm.toggleReady(p.token)));
    socket.on('bid_action', (p, ack) => ack(rm.handleBid(p.token, p.want)));
    socket.on('double_action', (p, ack) => ack(rm.handleDouble(p.token, p.factor)));
    socket.on('play_cards', (p, ack) => ack(rm.handlePlayCards(p.token, p.cardIds)));
    socket.on('pass_turn', (p, ack) => ack(rm.handlePassTurn(p.token)));
    socket.on('quick_voice', (p, ack) => ack(rm.handleQuickVoice(p.token, p.voiceId)));
    socket.on('chat_message', (p, ack) => ack(rm.handleChatMessage(p.token, p.text)));
    socket.on('disconnect', () => rm.handleDisconnect(socket));
  });

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const port = httpServer.address().port;
  const url = `http://127.0.0.1:${port}`;

  const states = [null, null, null];
  const tokens = ['tok_A', 'tok_B', 'tok_C'];
  const clients = tokens.map((_, i) => createClient(url, { transports: ['websocket'] }));

  const emitAsync = (client, ev, payload) =>
    new Promise((resolve) => client.emit(ev, payload, resolve));

  let chatReceivedCount = 0;
  let voiceReceivedCount = 0;

  clients.forEach((c, idx) => {
    c.on('room_state', (rs) => {
      states[idx] = rs;
    });
    c.on('chat_message', () => {
      chatReceivedCount++;
    });
    c.on('social_event', (ev) => {
      if (ev.type === 'QUICK_VOICE') voiceReceivedCount++;
    });
  });

  await Promise.all(clients.map((c) => new Promise((res) => c.on('connect', res))));

  const waitTick = (ms = 60) => new Promise((r) => setTimeout(r, ms));

  // 1. 玩家 A 创建房间，B 和 C 通过房间号加入
  const createRes = await emitAsync(clients[0], 'create_room', {
    token: tokens[0],
    nickname: '阿飞',
    avatar: '😎',
  });
  assert.ok(createRes.ok && createRes.roomId.length === 6);
  const roomId = createRes.roomId;

  const joinB = await emitAsync(clients[1], 'join_room', {
    roomId,
    token: tokens[1],
    nickname: '小美',
    avatar: '🦊',
  });
  const joinC = await emitAsync(clients[2], 'join_room', {
    roomId,
    token: tokens[2],
    nickname: '大壮',
    avatar: '🐼',
  });
  assert.ok(joinB.ok && joinC.ok);
  await waitTick();

  // 2. 测试快捷嘲讽语音与实时文字聊天广播
  const voiceRes = await emitAsync(clients[0], 'quick_voice', { token: tokens[0], voiceId: 'v1' });
  const chatRes = await emitAsync(clients[1], 'chat_message', { token: tokens[1], text: '快准备开局啦！' });
  assert.ok(voiceRes.ok && chatRes.ok);
  await waitTick();
  assert.equal(voiceReceivedCount, 3, '3位玩家都应收到快捷语音广播');
  assert.equal(chatReceivedCount, 3, '3位玩家都应收到聊天消息广播');

  // 3. 三人全部点击准备 -> 自动发牌进入 BIDDING
  for (let i = 0; i < 3; i++) {
    await emitAsync(clients[i], 'toggle_ready', { token: tokens[i] });
  }
  await waitTick();
  assert.equal(states[0].phase, 'BIDDING');
  assert.equal(states[0].game.myCards.length, 17);
  assert.equal(states[1].game.myCards.length, 17);
  assert.equal(states[2].game.myCards.length, 17);
  assert.deepEqual(states[0].game.bottomCards, [null, null, null], '叫地主阶段底牌必须保密');

  // 4. 叫地主 + 抢地主 + 反抢流程验证
  const firstTurn = states[0].game.currentTurn;
  const secondTurn = (firstTurn + 1) % 3;
  const thirdTurn = (firstTurn + 2) % 3;

  // 首家叫地主
  await emitAsync(clients[firstTurn], 'bid_action', { token: tokens[firstTurn], want: true });
  await waitTick();
  // 第二家抢地主 (×2)
  await emitAsync(clients[secondTurn], 'bid_action', { token: tokens[secondTurn], want: true });
  await waitTick();
  // 第三家不抢
  await emitAsync(clients[thirdTurn], 'bid_action', { token: tokens[thirdTurn], want: false });
  await waitTick();
  // 首家获得最终反抢机会并抢回地主 (×4)！
  assert.equal(states[0].game.currentTurn, firstTurn, '最初叫地主者应获得最终反抢权');
  await emitAsync(clients[firstTurn], 'bid_action', { token: tokens[firstTurn], want: true });
  await waitTick();

  assert.equal(states[0].phase, 'DOUBLING');
  assert.equal(states[0].game.landlordSeat, firstTurn);
  assert.equal(states[firstTurn].game.myCards.length, 20, '地主应获得3张底牌共20张');
  assert.equal(states[0].game.commonMultiplier, 4, '两次抢地主公共倍数应为 4');

  // 5. 加倍阶段：地主加倍(×2)，一位农民超级加倍(×4)，另一位不加倍(×1)
  await emitAsync(clients[firstTurn], 'double_action', { token: tokens[firstTurn], factor: 2 });
  await emitAsync(clients[secondTurn], 'double_action', { token: tokens[secondTurn], factor: 4 });
  await emitAsync(clients[thirdTurn], 'double_action', { token: tokens[thirdTurn], factor: 1 });
  await waitTick(550); // 等待 450ms 加倍过渡动画完成进入 PLAYING

  assert.equal(states[0].phase, 'PLAYING');
  assert.equal(states[0].game.currentTurn, firstTurn);

  // 6. 模拟完整出牌直到有人获胜（使用智能提示引擎循环出牌/不出）
  let safetySteps = 0;
  while (states[0].phase === 'PLAYING' && safetySteps < 200) {
    safetySteps++;
    const cur = states[0].game.currentTurn;
    const curState = states[cur];
    const mustLead = curState.game.mustLead;
    const target = mustLead ? null : curState.game.lastPlay?.handInfo;
    const hints = findHintHands(curState.game.myCards, target);

    if (hints.length > 0) {
      const playRes = await emitAsync(clients[cur], 'play_cards', {
        token: tokens[cur],
        cardIds: hints[0].map((c) => c.id),
      });
      assert.ok(playRes.ok, `出牌报错: ${playRes.error}`);
    } else {
      const passRes = await emitAsync(clients[cur], 'pass_turn', { token: tokens[cur] });
      assert.ok(passRes.ok, `过牌报错: ${passRes.error}`);
    }
    await waitTick(15);
  }

  assert.equal(states[0].phase, 'SETTLEMENT', '对局应当顺利完成并进入结算阶段');
  const settlement = states[0].game.settlement;
  assert.ok(settlement, '应当包含结算战绩详情');
  const totalDeltaSum = settlement.details.reduce((acc, d) => acc + d.delta, 0);
  assert.equal(totalDeltaSum, 0, '三人欢乐豆增减总和必须严格守恒为 0');

  console.log(
    `✅ 三人联机全链路通过！获胜座位: #${settlement.winnerSeat} (${
      settlement.landlordWon ? '地主胜' : '农民胜'
    }), 公共倍数: ×${settlement.commonMultiplier}`
  );

  clients.forEach((c) => c.disconnect());
  io.close();
  await new Promise((res) => httpServer.close(res));
}

(async () => {
  try {
    testRuleEngine();
    await testMultiplayerEndToEnd();
    console.log('\n🎉 全部自动化测试 100% 通过！');
    process.exit(0);
  } catch (err) {
    console.error('❌ 测试失败:', err);
    process.exit(1);
  }
})();
