// public/js/app.js
// 前端大厅房间管理与牌桌实时对局交互主模块（1/2/3分叫地主、滑动选牌、实时聊天与结算展示）

import {
  analyzeHand,
  canHandBeat,
  findHintHands,
  BID_SCORES,
  QUICK_VOICES,
  DEFAULT_MODE_ID,
} from '/shared/doudizhu.js';
import { sound } from './audio.js';
import { vfx } from './vfx.js';
import {
  initAuthAndRecordsUI,
  renderUserProfileCard,
  escapeHtml,
  formatScoreSigned,
} from './authAndRecords.js';

const EMOJIS = ['😂', '😎', '😡', '😭', '🥳', '🤔', '😱', '🙏', '💪', '👻', '🤡', '🔥'];

const state = {
  authToken: localStorage.getItem('ddz_auth_token') || '',
  user: null,
  modes: [{ id: 'classic', name: '经典叫分', description: '随机洗牌 · 1/2/3分叫地主' }],
  selectedModeId: DEFAULT_MODE_ID,
  roomConfig: {
    bidMode: 'score',
    maxRounds: 6,
    maxScore: 32,
  },
  pendingInviteRoom: new URLSearchParams(window.location.search).get('room') || '',
  roomState: null,
  selectedCardIds: new Set(),
  hintList: [],
  hintCursor: 0,
  clockInterval: null,
  serverClockOffset: 0,
  lastMultiplier: 1,
  chatOpen: false,
  unreadChatCount: 0,
  peekingTable: false,
  propTargetSeat: null,
  lanIp: '',
  bubbleTimers: {},
  emojiTimers: {},
};

const socket = window.io();

function $(id) {
  return document.getElementById(id);
}

function showToast(text) {
  const container = $('toast-container');
  if (!container) return;
  const el = document.createElement('div');
  el.className = 'toast-msg';
  el.textContent = text;
  container.appendChild(el);
  setTimeout(() => el.remove(), 2800);
}

async function copyTextSafe(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 回退至 textarea 方案
    }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

function getInviteUrl(roomId) {
  const url = new URL(window.location.href);
  if ((url.hostname === 'localhost' || url.hostname === '127.0.0.1') && state.lanIp) {
    url.hostname = state.lanIp;
  }
  url.search = `?room=${roomId}`;
  return url.toString();
}

function syncUrlRoomParam(roomId) {
  const url = new URL(window.location.href);
  if (roomId) {
    url.searchParams.set('room', roomId);
  } else {
    url.searchParams.delete('room');
  }
  window.history.replaceState({}, '', url.toString());
}

function switchView(viewName) {
  $('lobby-view').classList.toggle('active', viewName === 'lobby');
  $('game-view').classList.toggle('active', viewName === 'game');
}

function getRelativePos(seat) {
  const mySeat = state.roomState?.mySeat ?? 0;
  if (seat === mySeat) return 'bottom';
  if (seat === (mySeat + 1) % 3) return 'right';
  return 'left';
}

function getSeatContainerEl(seat) {
  const pos = getRelativePos(seat);
  if (pos === 'bottom') return $('seat-bottom');
  if (pos === 'right') return $('seat-right');
  return $('seat-left');
}

/* ==================== 扑克牌 DOM 渲染 ==================== */

function createPokerCardEl(card, { isTableCard = false, isLandlordCard = false, isBottomNew = false } = {}) {
  const el = document.createElement('div');
  el.className = `poker-card ${card.color}${isTableCard ? ' table-card' : ''}${isBottomNew ? ' bottom-new' : ''}`;
  el.dataset.id = String(card.id);

  if (card.suit === 'joker') {
    const isBig = card.value === 17;
    el.innerHTML = `
      <div class="joker-vertical">
        <span>J</span><span>O</span><span>K</span><span>E</span><span>R</span>
      </div>
      <div class="joker-emblem">${isBig ? '👑' : '🃏'}</div>
      ${isLandlordCard ? '<div class="landlord-ribbon">地主</div>' : ''}
    `;
  } else {
    el.innerHTML = `
      <div class="card-corner">
        <span class="card-rank">${card.display}</span>
        <span class="card-suit-small">${card.symbol}</span>
      </div>
      <div class="card-center-watermark">${card.symbol}</div>
      ${isLandlordCard ? '<div class="landlord-ribbon">地主</div>' : ''}
    `;
  }
  return el;
}

/* ==================== 大厅模式选择与房间列表 ==================== */

function renderModeSelector() {
  const listEl = $('mode-selector-list');
  if (!listEl) return;
  listEl.innerHTML = '';

  state.modes.forEach((m) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `mode-option-card${m.id === state.selectedModeId ? ' selected' : ''}`;
    btn.innerHTML = `
      <div class="mode-opt-name">🃏 ${escapeHtml(m.name)}</div>
      <div class="mode-opt-desc">${escapeHtml(m.description || '')}</div>
    `;
    btn.addEventListener('click', () => {
      sound.playSelectTick();
      state.selectedModeId = m.id;
      renderModeSelector();
    });
    listEl.appendChild(btn);
  });
}

function initLobbyUI() {
  if (state.pendingInviteRoom) {
    $('invite-banner').classList.remove('hidden');
    $('invite-room-code').textContent = state.pendingInviteRoom;
    $('join-code-input').value = state.pendingInviteRoom;
  }

  renderModeSelector();

  // 建房规则选择事件
  document.querySelectorAll('#cfg-bid-mode .config-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      sound.playSelectTick();
      document.querySelectorAll('#cfg-bid-mode .config-chip').forEach((b) => b.classList.remove('selected'));
      btn.classList.add('selected');
      state.roomConfig.bidMode = btn.dataset.val === 'rob' ? 'rob' : 'score';
    });
  });

  $('cfg-max-rounds')?.addEventListener('change', (e) => {
    state.roomConfig.maxRounds = Number(e.target.value) || 0;
  });

  $('cfg-max-score')?.addEventListener('change', (e) => {
    state.roomConfig.maxScore = Number(e.target.value) || 0;
  });

  $('btn-accept-invite').addEventListener('click', () => {
    sound.unlock();
    if (state.pendingInviteRoom) joinRoomById(state.pendingInviteRoom);
  });

  $('btn-create-room').addEventListener('click', () => {
    sound.unlock();
    if (!state.authToken) {
      showToast('请先登录或注册你的唯一账号');
      return;
    }
    socket.emit(
      'create_room',
      {
        authToken: state.authToken,
        modeId: state.selectedModeId,
        roomConfig: {
          bidMode: state.roomConfig.bidMode,
          maxRounds: Number($('cfg-max-rounds')?.value ?? state.roomConfig.maxRounds),
          maxScore: Number($('cfg-max-score')?.value ?? state.roomConfig.maxScore),
        },
      },
      (res) => {
        if (res?.reconnectRoomId) {
          joinRoomById(res.reconnectRoomId);
          return;
        }
        if (res?.error) {
          showToast(res.error);
          return;
        }
        if (res?.roomId) {
          state.pendingInviteRoom = '';
          $('invite-banner').classList.add('hidden');
          syncUrlRoomParam(res.roomId);
          switchView('game');
          showToast(`房间 ${res.roomId} 创建成功，复制链接发给好友吧！`);
        }
      }
    );
  });

  $('btn-join-code').addEventListener('click', () => {
    sound.unlock();
    const code = $('join-code-input').value.trim();
    if (!code) {
      showToast('请输入 6 位房间号');
      return;
    }
    joinRoomById(code);
  });

  $('join-code-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('btn-join-code').click();
  });

  $('btn-refresh-rooms').addEventListener('click', () => {
    socket.emit('get_lobby_rooms', {}, (res) => {
      if (res?.rooms) renderLobbyRooms(res.rooms);
    });
  });
}

function joinRoomById(roomId) {
  if (!state.authToken) {
    showToast('请先在左侧登录或注册唯一账号后再进入牌桌');
    return;
  }
  socket.emit('join_room', { authToken: state.authToken, roomId }, (res) => {
    if (res?.reconnectRoomId) {
      joinRoomById(res.reconnectRoomId);
      return;
    }
    if (res?.error) {
      showToast(res.error);
      return;
    }
    if (res?.ok) {
      state.pendingInviteRoom = '';
      $('invite-banner').classList.add('hidden');
      syncUrlRoomParam(res.roomId);
      switchView('game');
      if (res.reconnected) {
        showToast('✅ 已通过唯一账号重回你的原座位！');
      }
    }
  });
}

function renderLobbyRooms(rooms) {
  const container = $('lobby-rooms-list');
  if (!container) return;
  if (!rooms || rooms.length === 0) {
    container.innerHTML = `<div class="empty-rooms">暂无公开牌桌，登录账号后点击左侧「创建新牌桌」开第一局吧！</div>`;
    return;
  }

  container.innerHTML = '';
  const formatRoomCfgShort = (cfg) => {
    if (!cfg) return '经典叫分';
    const b = cfg.bidMode === 'rob' ? '叫抢制' : '叫分制';
    const r = cfg.maxRounds > 0 ? `${cfg.maxRounds}局` : '不限局';
    const m = cfg.maxScore > 0 ? `${cfg.maxScore}分封顶` : '不封顶';
    return `${b} · ${r} · ${m}`;
  };

  rooms.forEach((r) => {
    const item = document.createElement('div');
    item.className = 'room-item';
    const avatars = r.players.map((p) => `${p.avatar}${p.nickname}`).join(' · ');
    const isMySeatedRoom = state.user && r.players.some((p) => p.userId === state.user.userId);
    const canJoin =
      isMySeatedRoom || (r.playerCount < 3 && (r.phase === 'WAITING' || r.phase === 'SETTLEMENT'));

    const btnText = isMySeatedRoom ? '回到牌桌' : canJoin ? '立即入座' : '对局中';

    item.innerHTML = `
      <div>
        <div class="room-item-title">
          #${r.roomId} · ${escapeHtml(r.roomName)} (${r.playerCount}/3)
          <span class="room-mode-chip">${escapeHtml(formatRoomCfgShort(r.roomConfig))}</span>
        </div>
        <div class="room-item-sub">${escapeHtml(avatars)}</div>
      </div>
      <button class="${canJoin ? 'btn-gold btn-sm' : 'btn-ghost-sm'}" ${canJoin ? '' : 'disabled'}>
        ${btnText}
      </button>
    `;
    const btn = item.querySelector('button');
    if (canJoin) {
      btn.addEventListener('click', () => {
        sound.unlock();
        joinRoomById(r.roomId);
      });
    }
    container.appendChild(item);
  });
}

/* ==================== 牌桌交互与滑动选牌 ==================== */

function initTableControls() {
  const syncAudioBtns = () => {
    $('btn-toggle-bgm').classList.toggle('active', sound.bgmEnabled);
    $('btn-toggle-bgm').textContent = sound.bgmEnabled ? '🎵 音乐' : '🔇 音乐关';
    $('btn-toggle-sfx').classList.toggle('active', sound.sfxEnabled);
    $('btn-toggle-sfx').textContent = sound.sfxEnabled ? '🔊 音效' : '🔈 音效关';
  };
  syncAudioBtns();

  $('btn-toggle-bgm').addEventListener('click', () => {
    sound.setBgmEnabled(!sound.bgmEnabled);
    syncAudioBtns();
  });

  $('btn-toggle-sfx').addEventListener('click', () => {
    sound.setSfxEnabled(!sound.sfxEnabled);
    syncAudioBtns();
  });

  const handleCopyInvite = async () => {
    sound.unlock();
    const roomId = state.roomState?.roomId;
    if (!roomId) return;
    const url = getInviteUrl(roomId);
    const shareText = `快来一起斗地主！房间号 ${roomId}，打开链接登录账号直接上桌：${url}`;
    const copied = await copyTextSafe(shareText);
    if (copied) {
      showToast('✅ 专属邀请链接已复制，快发给朋友吧！');
    } else {
      window.prompt('请手动复制下方邀请链接发给好友：', url);
    }
  };

  $('btn-copy-link-top').addEventListener('click', handleCopyInvite);
  $('btn-copy-invite-main').addEventListener('click', handleCopyInvite);

  $('btn-leave-room').addEventListener('click', () => {
    socket.emit('leave_room', { authToken: state.authToken }, (res) => {
      if (res?.error) {
        showToast(res.error);
        return;
      }
      state.roomState = null;
      state.selectedCardIds.clear();
      syncUrlRoomParam(null);
      $('settlement-modal').classList.add('hidden');
      refreshLobbyUserProfile();
      switchView('lobby');
    });
  });

  $('btn-ready-toggle').addEventListener('click', () => {
    sound.unlock();
    sound.playSelectTick();
    socket.emit('toggle_ready', { authToken: state.authToken }, (res) => {
      if (res?.error) showToast(res.error);
    });
  });

  // 机器人自查调试按钮
  $('btn-add-bot')?.addEventListener('click', () => {
    sound.unlock();
    sound.playSelectTick();
    socket.emit('add_bot', { authToken: state.authToken }, (res) => {
      if (res?.error) showToast(res.error);
    });
  });

  $('btn-fill-bots')?.addEventListener('click', () => {
    sound.unlock();
    sound.playSelectTick();
    socket.emit('fill_bots', { authToken: state.authToken }, (res) => {
      if (res?.error) showToast(res.error);
    });
  });

  $('btn-remove-bots')?.addEventListener('click', () => {
    sound.unlock();
    sound.playSelectTick();
    socket.emit('remove_bots', { authToken: state.authToken }, (res) => {
      if (res?.error) showToast(res.error);
    });
  });

  $('btn-toggle-hosted').addEventListener('click', () => {
    socket.emit('toggle_hosted', { authToken: state.authToken }, (res) => {
      if (res?.error) showToast(res.error);
    });
  });

  $('btn-cancel-hosted').addEventListener('click', () => {
    socket.emit('toggle_hosted', { authToken: state.authToken, hosted: false });
  });

  $('btn-peek-table').addEventListener('click', () => {
    state.peekingTable = true;
    $('settlement-modal').classList.add('hidden');
    renderActionBar();
  });

  $('btn-play-again').addEventListener('click', () => {
    sound.unlock();
    if (state.roomState?.seriesComplete) {
      $('btn-leave-room').click();
      return;
    }
    state.peekingTable = false;
    $('settlement-modal').classList.add('hidden');
    socket.emit('toggle_ready', { authToken: state.authToken }, (res) => {
      if (res?.error) showToast(res.error);
    });
  });

  initSlideCardSelection();
  initSocialControls();
}

function refreshLobbyUserProfile() {
  if (!state.authToken) return;
  socket.emit('get_match_history', { authToken: state.authToken }, (res) => {
    if (res?.ok && res.user) {
      state.user = res.user;
      renderUserProfileCard(state.user);
    }
  });
}

function initSlideCardSelection() {
  const container = $('my-hand-cards');
  let dragging = false;
  let startIdx = -1;
  let endIdx = -1;

  const getCardEls = () => [...container.querySelectorAll('.poker-card')];

  const findIndexAtPoint = (clientX, clientY) => {
    const target = document.elementFromPoint(clientX, clientY)?.closest('#my-hand-cards .poker-card');
    if (!target) return -1;
    return getCardEls().indexOf(target);
  };

  const updateDragHighlight = () => {
    const cards = getCardEls();
    const lo = Math.min(startIdx, endIdx);
    const hi = Math.max(startIdx, endIdx);
    cards.forEach((el, idx) => {
      el.classList.toggle('drag-hover', dragging && idx >= lo && idx <= hi);
    });
  };

  container.addEventListener('pointerdown', (e) => {
    sound.unlock();
    const idx = findIndexAtPoint(e.clientX, e.clientY);
    if (idx === -1) return;
    dragging = true;
    startIdx = idx;
    endIdx = idx;
    container.setPointerCapture?.(e.pointerId);
    updateDragHighlight();
  });

  container.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const idx = findIndexAtPoint(e.clientX, e.clientY);
    if (idx !== -1 && idx !== endIdx) {
      endIdx = idx;
      sound.playSelectTick();
      updateDragHighlight();
    }
  });

  const finishDrag = () => {
    if (!dragging) return;
    dragging = false;
    const cards = getCardEls();
    const lo = Math.min(startIdx, endIdx);
    const hi = Math.max(startIdx, endIdx);

    for (let i = lo; i <= hi; i++) {
      const cardEl = cards[i];
      if (!cardEl) continue;
      cardEl.classList.remove('drag-hover');
      const cid = Number(cardEl.dataset.id);
      if (state.selectedCardIds.has(cid)) {
        state.selectedCardIds.delete(cid);
        cardEl.classList.remove('selected');
      } else {
        state.selectedCardIds.add(cid);
        cardEl.classList.add('selected');
      }
    }
    sound.playSelectTick();
    updateSelectionPreviewPill();
  };

  container.addEventListener('pointerup', finishDrag);
  container.addEventListener('pointercancel', finishDrag);
}

function updateSelectionPreviewPill() {
  const pill = $('selection-hint-pill');
  const rs = state.roomState;
  if (!rs || rs.phase !== 'PLAYING' || !rs.game || state.selectedCardIds.size === 0) {
    pill.classList.add('hidden');
    return;
  }

  const selectedCards = rs.game.myCards.filter((c) => state.selectedCardIds.has(c.id));
  if (selectedCards.length === 0) {
    pill.classList.add('hidden');
    return;
  }

  const targetHand = rs.game.mustLead ? null : rs.game.lastPlay?.handInfo || null;
  const info = analyzeHand(selectedCards, targetHand);

  pill.classList.remove('hidden');
  if (!info) {
    pill.classList.add('invalid');
    pill.textContent = `已选 ${selectedCards.length} 张 · 不符合牌型`;
  } else if (targetHand && !canHandBeat(info, targetHand)) {
    pill.classList.add('invalid');
    pill.textContent = `${info.label} · 管不住上家`;
  } else {
    pill.classList.remove('invalid');
    pill.textContent = `✨ ${info.label} (${selectedCards.length}张)`;
  }
}

/* ==================== 快捷语音、表情、扔道具与实时聊天 ==================== */

function renderQuickVoices(voices) {
  const list = $('quick-voice-list');
  list.innerHTML = '';
  (voices || QUICK_VOICES).forEach((v) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'voice-item-btn';
    btn.textContent = `🔊 ${v.text}`;
    btn.addEventListener('click', () => {
      sound.unlock();
      socket.emit('quick_voice', { authToken: state.authToken, voiceId: v.id }, (res) => {
        if (res?.error) showToast(res.error);
      });
      $('voice-drawer').classList.add('hidden');
    });
    list.appendChild(btn);
  });
}

function initSocialControls() {
  renderQuickVoices(QUICK_VOICES);

  const emojiGrid = $('emoji-grid');
  EMOJIS.forEach((em) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'emoji-item-btn';
    btn.textContent = em;
    btn.addEventListener('click', () => {
      sound.unlock();
      socket.emit('send_emoji', { authToken: state.authToken, emoji: em });
      $('voice-drawer').classList.add('hidden');
    });
    emojiGrid.appendChild(btn);
  });

  $('btn-open-voice').addEventListener('click', () => {
    $('chat-drawer').classList.add('hidden');
    state.chatOpen = false;
    $('voice-drawer').classList.toggle('hidden');
  });

  $('btn-close-voice').addEventListener('click', () => {
    $('voice-drawer').classList.add('hidden');
  });

  document.querySelectorAll('.panel-tabs .tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.panel-tabs .tab-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const tab = btn.dataset.tab;
      $('tab-voices').classList.toggle('active', tab === 'voices');
      $('tab-emojis').classList.toggle('active', tab === 'emojis');
    });
  });

  $('btn-open-chat').addEventListener('click', () => {
    $('voice-drawer').classList.add('hidden');
    const hidden = $('chat-drawer').classList.toggle('hidden');
    state.chatOpen = !hidden;
    if (state.chatOpen) {
      state.unreadChatCount = 0;
      $('chat-unread-badge').classList.add('hidden');
      $('chat-input').focus();
      const box = $('chat-messages');
      box.scrollTop = box.scrollHeight;
    }
  });

  $('btn-close-chat').addEventListener('click', () => {
    $('chat-drawer').classList.add('hidden');
    state.chatOpen = false;
  });

  $('chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('chat-input');
    const text = input.value.trim();
    if (!text) return;
    socket.emit('chat_message', { authToken: state.authToken, text }, (res) => {
      if (res?.error) showToast(res.error);
    });
    input.value = '';
  });

  ['seat-left', 'seat-right'].forEach((panelId) => {
    const avatarEl = $(panelId).querySelector('.avatar-circle');
    avatarEl.addEventListener('click', (e) => {
      e.stopPropagation();
      const rs = state.roomState;
      if (!rs) return;
      const targetSeat = panelId === 'seat-right' ? (rs.mySeat + 1) % 3 : (rs.mySeat + 2) % 3;
      const targetPlayer = rs.seats[targetSeat];
      if (!targetPlayer) return;

      state.propTargetSeat = targetSeat;
      $('prop-target-name').textContent = targetPlayer.nickname;
      const pop = $('prop-popover');
      pop.classList.remove('hidden');

      const rect = avatarEl.getBoundingClientRect();
      const left = Math.min(window.innerWidth - 260, Math.max(12, rect.left - 40));
      const top = rect.bottom + 10;
      pop.style.left = `${left}px`;
      pop.style.top = `${top}px`;
    });
  });

  document.querySelectorAll('.prop-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      sound.unlock();
      if (state.propTargetSeat === null) return;
      socket.emit('throw_prop', {
        authToken: state.authToken,
        targetSeat: state.propTargetSeat,
        propId: btn.dataset.prop,
      });
      $('prop-popover').classList.add('hidden');
    });
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('#prop-popover')) {
      $('prop-popover').classList.add('hidden');
    }
  });
}

function showSeatBubble(seat, text) {
  const seatEl = getSeatContainerEl(seat);
  if (!seatEl) return;
  const bubble = seatEl.querySelector('.speech-bubble');
  if (!bubble) return;
  bubble.textContent = text;
  bubble.classList.remove('hidden');

  clearTimeout(state.bubbleTimers[seat]);
  state.bubbleTimers[seat] = setTimeout(() => {
    bubble.classList.add('hidden');
  }, 3400);
}

function showSeatEmoji(seat, emoji) {
  const seatEl = getSeatContainerEl(seat);
  if (!seatEl) return;
  const pop = seatEl.querySelector('.big-emoji-pop');
  if (!pop) return;

  pop.classList.add('hidden');
  void pop.offsetWidth;
  pop.textContent = emoji;
  pop.classList.remove('hidden');

  clearTimeout(state.emojiTimers[seat]);
  state.emojiTimers[seat] = setTimeout(() => {
    pop.classList.add('hidden');
  }, 1650);
}

function appendChatMessage(msg, isHistory = false) {
  const box = $('chat-messages');
  if (!box) return;
  const isMine = msg.seat === state.roomState?.mySeat;

  const row = document.createElement('div');
  row.className = `chat-row${isMine ? ' mine' : ''}`;
  row.innerHTML = `
    <div class="chat-avatar">${escapeHtml(msg.avatar)}</div>
    <div class="chat-bubble-wrap">
      <div class="chat-sender">${escapeHtml(msg.nickname)} · ${escapeHtml(msg.time || '')}</div>
      <div class="chat-text">${escapeHtml(msg.text)}</div>
    </div>
  `;
  box.appendChild(row);
  box.scrollTop = box.scrollHeight;

  if (!isHistory) {
    showSeatBubble(msg.seat, msg.text);
    sound.playSelectTick();
    if (!state.chatOpen && !isMine) {
      state.unreadChatCount += 1;
      const badge = $('chat-unread-badge');
      badge.textContent = String(state.unreadChatCount);
      badge.classList.remove('hidden');
    }
  }
}

/* ==================== 房间全量状态渲染 ==================== */

function renderRoomState(rs) {
  const prevHandIds = new Set((state.roomState?.game?.myCards || []).map((c) => c.id));
  const prevChatLen = state.roomState?.chatHistory?.length || 0;
  state.roomState = rs;
  state.serverClockOffset = rs.serverNow - Date.now();

  switchView('game');
  syncUrlRoomParam(rs.roomId);

  // 顶部栏：模式、局数、封顶、叫分与个人倍数
  const cfg = rs.roomConfig || {};
  const bidModeText = cfg.bidMode === 'rob' ? '叫抢制' : '叫分制';
  const roundText = cfg.maxRounds > 0 ? `第${Math.max(1, rs.roundNumber || 1)}/${cfg.maxRounds}局` : `第${Math.max(1, rs.roundNumber || 1)}局`;
  const capText = cfg.maxScore > 0 ? `${cfg.maxScore}分封顶` : '不封顶';
  $('hud-room-id').textContent = rs.roomId;
  $('hud-mode-badge').textContent = `${bidModeText} · ${roundText}`;
  $('arena-watermark').textContent = `欢乐竞技斗地主 · ${bidModeText} · ${capText}`;

  const shownBid = rs.game?.bidScore || rs.game?.highestBid || 0;
  $('hud-bid-score').textContent = shownBid > 0 ? `${shownBid}分` : '待定';

  const displayMult = rs.game ? rs.game.myPersonalMultiplier : 1;
  const multEl = $('hud-multiplier');
  multEl.textContent = `×${displayMult}`;
  if (displayMult > state.lastMultiplier) {
    multEl.classList.remove('mult-bump');
    void multEl.offsetWidth;
    multEl.classList.add('mult-bump');
  }
  state.lastMultiplier = displayMult;

  // 顶部三张底牌
  const bottomBox = $('hud-bottom-cards');
  bottomBox.innerHTML = '';
  const bCards = rs.game?.bottomCards || [null, null, null];
  bCards.forEach((c) => {
    const mc = document.createElement('div');
    if (!c) {
      mc.className = 'mini-card back';
    } else {
      mc.className = `mini-card ${c.color}`;
      mc.innerHTML =
        c.suit === 'joker'
          ? `<span>${c.value === 17 ? '大' : '小'}</span><span>王</span>`
          : `<span>${c.display}</span><span>${c.symbol}</span>`;
    }
    bottomBox.appendChild(mc);
  });

  // 同步我的账号最新累计分
  const me = rs.seats[rs.mySeat];
  if (me && state.user) {
    state.user.score = me.score;
    state.user.winCount = me.winCount;
    state.user.loseCount = me.loseCount;
    state.user.gamesPlayed = me.winCount + me.loseCount;
  }

  $('btn-toggle-hosted').classList.toggle('hidden', rs.phase !== 'PLAYING');
  $('btn-toggle-hosted').classList.toggle('active', Boolean(me?.hosted));
  $('hosted-banner').classList.toggle('hidden', !(rs.phase === 'PLAYING' && me?.hosted));

  // 等待面板
  const seatedCount = rs.seats.filter(Boolean).length;
  const showWaiting = rs.phase === 'WAITING';
  $('waiting-panel').classList.toggle('hidden', !showWaiting);
  if (showWaiting) {
    $('waiting-count').textContent = String(seatedCount);
    $('waiting-code-text').textContent = rs.roomId;
    const readyBtn = $('btn-ready-toggle');
    readyBtn.textContent = me?.ready ? '✅ 已准备（点击取消）' : '✋ 准备开局';
    readyBtn.className = me?.ready ? 'btn-crimson btn-lg' : 'btn-gold btn-lg';

    const hasEmptySeat = rs.seats.some((s) => s === null);
    const hasBots = rs.seats.some((s) => s && s.isBot);
    $('btn-add-bot')?.classList.toggle('hidden', !hasEmptySeat);
    $('btn-fill-bots')?.classList.toggle('hidden', !hasEmptySeat);
    $('btn-remove-bots')?.classList.toggle('hidden', !hasBots);

    $('settlement-modal').classList.add('hidden');
    state.peekingTable = false;
  }

  // 渲染 3 个座位信息与桌面出牌区
  let someoneDanger = false;
  for (let s = 0; s < 3; s++) {
    const pos = getRelativePos(s);
    const player = rs.seats[s];
    renderSeatPanel(pos, player, rs);
    renderTableZone(pos, player, rs);
    if (rs.phase === 'PLAYING' && player && player.cardCount > 0 && player.cardCount <= 2) {
      someoneDanger = true;
    }
  }
  sound.setTenseMode(someoneDanger);

  renderMyHand(rs, prevHandIds);
  renderActionBar();
  startTurnCountdown(rs.deadline);

  if (prevChatLen === 0 && rs.chatHistory?.length > 0) {
    $('chat-messages').innerHTML = '';
    rs.chatHistory.forEach((m) => appendChatMessage(m, true));
  }

  if (rs.phase === 'SETTLEMENT' && rs.game?.settlement && !state.peekingTable) {
    renderSettlementModal(rs.game.settlement, rs.mySeat);
  }
}

function renderSeatPanel(pos, player, rs) {
  const container = pos === 'bottom' ? $('seat-bottom') : pos === 'right' ? $('seat-right') : $('seat-left');
  const frame = container.querySelector('.player-card-frame');
  const hat = frame.querySelector('.role-hat');
  const avatar = frame.querySelector('.avatar-circle');
  const nameEl = frame.querySelector('.player-name');
  const coinsEl = frame.querySelector('.player-coins');
  const tagsEl = frame.querySelector('.player-tags');
  const remainBox = container.querySelector('.remain-counter');

  if (!player) {
    frame.classList.remove('active-turn');
    hat.classList.add('hidden');
    avatar.textContent = '❔';
    nameEl.textContent = '等待好友...';
    coinsEl.textContent = '🏆 --';
    tagsEl.innerHTML = '';
    remainBox?.classList.add('hidden');
    return;
  }

  const isTurn =
    (rs.phase === 'BIDDING' || rs.phase === 'PLAYING') &&
    rs.game?.currentTurn === player.seat;
  frame.classList.toggle('active-turn', isTurn);

  avatar.textContent = player.avatar;
  nameEl.textContent = player.nickname;
  coinsEl.textContent = `🏆 ${formatScoreSigned(player.score)} 分`;

  if (rs.game && rs.game.landlordSeat !== null) {
    hat.classList.remove('hidden', 'landlord', 'farmer');
    if (player.isLandlord) {
      hat.classList.add('landlord');
      hat.textContent = '🎩 地主';
    } else {
      hat.classList.add('farmer');
      hat.textContent = '🌾 农民';
    }
  } else {
    hat.classList.add('hidden');
  }

  const tags = [];
  if ((rs.phase === 'WAITING' || rs.phase === 'SETTLEMENT') && player.ready) {
    tags.push(`<span class="p-tag ready">已准备</span>`);
  }
  if (player.isLandlord && rs.game?.bidScore > 0) {
    tags.push(`<span class="p-tag double">叫 ${rs.game.bidScore} 分</span>`);
  }
  if (player.doubleFactor === 2) {
    tags.push(`<span class="p-tag double">加倍 ×2</span>`);
  } else if (player.doubleFactor === 4) {
    tags.push(`<span class="p-tag super">超级加倍 ×4</span>`);
  }
  if (player.isBot) {
    tags.push(`<span class="p-tag bot">机器人</span>`);
  }
  if (!player.online) {
    tags.push(`<span class="p-tag offline">离线</span>`);
  } else if (player.hosted && rs.phase === 'PLAYING') {
    tags.push(`<span class="p-tag hosted">托管</span>`);
  }
  tagsEl.innerHTML = tags.join('');

  if (remainBox) {
    const showCount = rs.phase === 'BIDDING' || rs.phase === 'DOUBLING' || rs.phase === 'PLAYING';
    remainBox.classList.toggle('hidden', !showCount);
    if (showCount) {
      const numEl = remainBox.querySelector('.remain-num');
      const cardIcon = remainBox.querySelector('.card-back-icon');
      const siren = remainBox.querySelector('.siren-lamp');
      numEl.textContent = String(player.cardCount);
      const isDanger = rs.phase === 'PLAYING' && player.cardCount > 0 && player.cardCount <= 2;
      cardIcon.classList.toggle('danger', isDanger);
      siren.classList.toggle('hidden', !isDanger);
    }
  }
}

function renderTableZone(pos, player, rs) {
  const zone = $(`play-zone-${pos}`);
  if (!zone) return;
  zone.innerHTML = '';
  if (!player || !rs.game) return;

  if (rs.phase === 'SETTLEMENT' && pos !== 'bottom' && player.revealedCards?.length > 0) {
    const row = document.createElement('div');
    row.className = 'played-cards-row';
    player.revealedCards.forEach((c) => {
      row.appendChild(createPokerCardEl(c, { isTableCard: true, isLandlordCard: player.isLandlord }));
    });
    zone.appendChild(row);
    return;
  }

  const act = player.action;
  if (!act) return;

  if (act.kind === 'play' && act.cards?.length > 0) {
    const row = document.createElement('div');
    row.className = 'played-cards-row';
    act.cards.forEach((c, idx) => {
      const isLast = idx === act.cards.length - 1;
      row.appendChild(
        createPokerCardEl(c, {
          isTableCard: true,
          isLandlordCard: player.isLandlord && isLast,
        })
      );
    });
    zone.appendChild(row);
  } else if (act.label) {
    const tag = document.createElement('div');
    const isMuted = act.kind === 'pass' || act.label === '不叫' || act.label === '不加倍';
    tag.className = `action-call-tag${isMuted ? ' muted' : ''}`;
    tag.textContent = act.label;
    zone.appendChild(tag);
  }
}

function renderMyHand(rs, prevHandIds) {
  const container = $('my-hand-cards');
  const myCards = rs.game?.myCards || [];

  if (myCards.length === 0 || rs.phase === 'WAITING') {
    container.innerHTML = '';
    state.selectedCardIds.clear();
    updateSelectionPreviewPill();
    return;
  }

  const currentIdSet = new Set(myCards.map((c) => c.id));
  for (const selId of [...state.selectedCardIds]) {
    if (!currentIdSet.has(selId)) state.selectedCardIds.delete(selId);
  }

  const sameCards =
    myCards.length === prevHandIds.size && myCards.every((c) => prevHandIds.has(c.id));
  const existingDomCount = container.querySelectorAll('.poker-card').length;
  if (sameCards && existingDomCount === myCards.length) {
    container.querySelectorAll('.poker-card').forEach((el) => {
      const cid = Number(el.dataset.id);
      el.classList.toggle('selected', state.selectedCardIds.has(cid));
    });
    updateSelectionPreviewPill();
    return;
  }

  container.innerHTML = '';
  const isMeLandlord = rs.game?.landlordSeat === rs.mySeat;
  const bottomIdSet = new Set(rs.game?.bottomCardIds || []);

  myCards.forEach((card, idx) => {
    const isLast = idx === myCards.length - 1;
    const el = createPokerCardEl(card, {
      isTableCard: false,
      isLandlordCard: isMeLandlord && isLast,
      isBottomNew: isMeLandlord && rs.phase === 'DOUBLING' && bottomIdSet.has(card.id),
    });
    if (state.selectedCardIds.has(card.id)) {
      el.classList.add('selected');
    }
    container.appendChild(el);
  });

  state.hintList = [];
  state.hintCursor = 0;
  updateSelectionPreviewPill();
}

function renderActionBar() {
  const bar = $('action-bar');
  bar.innerHTML = '';
  const rs = state.roomState;
  if (!rs || !rs.game) return;

  const g = rs.game;
  const mySeat = rs.mySeat;
  const me = rs.seats[mySeat];

  // 1. 结算查看桌面摊牌时
  if (rs.phase === 'SETTLEMENT') {
    if (state.peekingTable) {
      const btnScore = document.createElement('button');
      btnScore.className = 'btn-blue';
      btnScore.textContent = '📊 查看本局战绩';
      btnScore.onclick = () => {
        state.peekingTable = false;
        renderSettlementModal(g.settlement, mySeat);
      };

      const btnNext = document.createElement('button');
      btnNext.className = me?.ready ? 'btn-crimson' : 'btn-gold';
      btnNext.textContent = me?.ready ? '✅ 已准备下一局' : '🔥 再来一局';
      btnNext.onclick = () => socket.emit('toggle_ready', { authToken: state.authToken });

      bar.append(btnScore, btnNext);
    }
    return;
  }

  // 2. 叫地主阶段：支持 叫分制(1/2/3分) 与 叫抢制(叫地主/抢地主×2)
  if (rs.phase === 'BIDDING' && g.currentTurn === mySeat) {
    if (g.bidMode === 'rob') {
      const submitRob = (want) => {
        sound.unlock();
        socket.emit('bid_rob', { authToken: state.authToken, want }, (res) => {
          if (res?.error) showToast(res.error);
        });
      };

      const passBtn = document.createElement('button');
      passBtn.type = 'button';
      passBtn.className = 'btn-blue';
      passBtn.textContent = g.isCallingPhase ? '不叫' : '不抢';
      passBtn.onclick = () => submitRob(false);

      const callBtn = document.createElement('button');
      callBtn.type = 'button';
      callBtn.className = 'btn-gold';
      callBtn.textContent = g.isCallingPhase ? '🎩 叫地主' : '🔥 抢地主 ×2';
      callBtn.onclick = () => submitRob(true);

      bar.append(passBtn, callBtn);
      return;
    }

    const submitBid = (score) => {
      sound.unlock();
      socket.emit('bid_score', { authToken: state.authToken, score }, (res) => {
        if (res?.error) showToast(res.error);
      });
    };

    const passBtn = document.createElement('button');
    passBtn.type = 'button';
    passBtn.className = 'btn-ghost';
    passBtn.textContent = '不叫';
    passBtn.onclick = () => submitBid(0);
    bar.appendChild(passBtn);

    BID_SCORES.forEach((sc) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = sc === 3 ? 'btn-crimson' : sc === 2 ? 'btn-gold' : 'btn-blue';
      btn.textContent = `${sc} 分`;
      btn.disabled = sc <= (g.highestBid || 0);
      btn.onclick = () => submitBid(sc);
      bar.appendChild(btn);
    });
    return;
  }

  // 3. 加倍阶段
  if (rs.phase === 'DOUBLING' && !me?.doubleDecided) {
    const btnNo = document.createElement('button');
    btnNo.type = 'button';
    btnNo.className = 'btn-blue';
    btnNo.textContent = '不加倍';
    btnNo.onclick = () => {
      sound.unlock();
      socket.emit('double_action', { authToken: state.authToken, factor: 1 }, (res) => {
        if (res?.error) showToast(res.error);
      });
    };

    const btnDbl = document.createElement('button');
    btnDbl.type = 'button';
    btnDbl.className = 'btn-gold';
    btnDbl.textContent = '⚡ 加倍 ×2';
    btnDbl.onclick = () => {
      sound.unlock();
      socket.emit('double_action', { authToken: state.authToken, factor: 2 }, (res) => {
        if (res?.error) showToast(res.error);
      });
    };

    const btnSuper = document.createElement('button');
    btnSuper.type = 'button';
    btnSuper.className = 'btn-crimson';
    btnSuper.textContent = '🔥 超级加倍 ×4';
    btnSuper.onclick = () => {
      sound.unlock();
      socket.emit('double_action', { authToken: state.authToken, factor: 4 }, (res) => {
        if (res?.error) showToast(res.error);
      });
    };

    bar.append(btnNo, btnDbl, btnSuper);
    return;
  }

  // 4. 出牌阶段
  if (rs.phase === 'PLAYING' && g.currentTurn === mySeat) {
    const targetHand = g.mustLead ? null : g.lastPlay?.handInfo || null;
    const hints = findHintHands(g.myCards, targetHand);
    state.hintList = hints;

    if (!g.mustLead && hints.length === 0) {
      const tip = document.createElement('span');
      tip.className = 'no-beat-tip';
      tip.textContent = '没有大过上家的牌';

      const btnCannot = document.createElement('button');
      btnCannot.type = 'button';
      btnCannot.className = 'btn-gold';
      btnCannot.textContent = '要不起';
      btnCannot.onclick = () => {
        sound.unlock();
        sound.playSelectTick();
        btnCannot.disabled = true;
        state.selectedCardIds.clear();
        syncHandSelectionDom();
        updateSelectionPreviewPill();
        socket.emit('pass_turn', { authToken: state.authToken }, (res) => {
          if (res?.error) {
            btnCannot.disabled = false;
            showToast(res.error);
          }
        });
      };

      bar.append(tip, btnCannot);
      return;
    }

    if (!g.mustLead) {
      const btnPass = document.createElement('button');
      btnPass.className = 'btn-blue';
      btnPass.textContent = '不出';
      btnPass.onclick = () => {
        state.selectedCardIds.clear();
        syncHandSelectionDom();
        socket.emit('pass_turn', { authToken: state.authToken }, (res) => {
          if (res?.error) showToast(res.error);
        });
      };
      bar.appendChild(btnPass);
    }

    const btnReset = document.createElement('button');
    btnReset.className = 'btn-ghost';
    btnReset.textContent = '重选';
    btnReset.onclick = () => {
      sound.playSelectTick();
      state.selectedCardIds.clear();
      syncHandSelectionDom();
      updateSelectionPreviewPill();
    };

    const btnHint = document.createElement('button');
    btnHint.className = 'btn-blue';
    btnHint.textContent = '💡 提示';
    btnHint.onclick = () => {
      sound.playSelectTick();
      if (state.hintList.length === 0) return;
      const combo = state.hintList[state.hintCursor % state.hintList.length];
      state.hintCursor += 1;
      state.selectedCardIds = new Set(combo.map((c) => c.id));
      syncHandSelectionDom();
      updateSelectionPreviewPill();
    };

    const btnPlay = document.createElement('button');
    btnPlay.className = 'btn-gold';
    btnPlay.textContent = '出牌';
    btnPlay.onclick = () => {
      sound.unlock();
      if (state.selectedCardIds.size === 0) {
        showToast('请先点击或滑动选择要出的牌');
        return;
      }
      const ids = [...state.selectedCardIds];
      socket.emit('play_cards', { authToken: state.authToken, cardIds: ids }, (res) => {
        if (res?.error) {
          showToast(res.error);
        } else {
          state.selectedCardIds.clear();
          updateSelectionPreviewPill();
        }
      });
    };

    bar.append(btnReset, btnHint, btnPlay);
  }
}

function syncHandSelectionDom() {
  $('my-hand-cards')
    .querySelectorAll('.poker-card')
    .forEach((el) => {
      const cid = Number(el.dataset.id);
      el.classList.toggle('selected', state.selectedCardIds.has(cid));
    });
}

function startTurnCountdown(deadline) {
  clearInterval(state.clockInterval);
  const clockEl = $('turn-clock');
  const numEl = $('turn-clock-num');

  if (!deadline) {
    clockEl.classList.add('hidden');
    return;
  }

  clockEl.classList.remove('hidden');
  const update = () => {
    const estServerNow = Date.now() + state.serverClockOffset;
    const remainSec = Math.max(0, Math.ceil((deadline - estServerNow) / 1000));
    numEl.textContent = String(remainSec);
    clockEl.classList.toggle('urgent', remainSec <= 5);
  };
  update();
  state.clockInterval = setInterval(update, 300);
}

function renderSettlementModal(settlement, mySeat) {
  const modal = $('settlement-modal');
  const banner = $('settlement-banner');
  const titleEl = $('settlement-title');
  const tagsEl = $('settlement-tags');
  const tbody = $('settlement-tbody');

  const myDetail = settlement.details.find((d) => d.seat === mySeat);
  const iWon = Boolean(myDetail?.isWinner);

  banner.className = `settlement-banner ${iWon ? 'win' : 'lose'}`;
  const campText = settlement.landlordWon ? '地主大获全胜！' : '农民携手获胜！';
  titleEl.textContent = iWon ? `🏆 胜利 · ${campText}` : `💨 惜败 · ${campText}`;

  const chips = [
    settlement.bidMode === 'rob' ? '叫抢制' : `叫分 ${settlement.bidScore} 分`,
    `公共倍数 ×${settlement.eventMultiplier}`,
  ];
  if (settlement.maxRounds > 0) chips.push(`第 ${settlement.roundNumber}/${settlement.maxRounds} 局`);
  if (settlement.robCount > 0) chips.push(`抢地主 ×${2 ** settlement.robCount}`);
  if (settlement.bombCount > 0) chips.push(`炸弹 ×${2 ** settlement.bombCount}`);
  if (settlement.isSpring) chips.push('🌸 春天 ×2');
  if (settlement.isAntiSpring) chips.push('⚡ 反春 ×2');
  if (settlement.capped) chips.push(`🔒 已按 ${settlement.maxScore} 分封顶`);
  tagsEl.innerHTML = chips.map((c) => `<span class="settle-chip">${c}</span>`).join('');

  tbody.innerHTML = '';
  settlement.details.forEach((d) => {
    const tr = document.createElement('tr');
    if (d.seat === mySeat) tr.className = 'me-row';
    const dblLabel = d.doubleFactor === 4 ? '超级 ×4' : d.doubleFactor === 2 ? '加倍 ×2' : '不加倍';
    const deltaStr = formatScoreSigned(d.delta);
    const finalStr = formatScoreSigned(d.scoreAfter);

    tr.innerHTML = `
      <td>${escapeHtml(d.avatar)} ${escapeHtml(d.nickname)}</td>
      <td>${d.isLandlord ? '🎩 地主' : '🌾 农民'}</td>
      <td>${dblLabel}</td>
      <td>×${d.effectiveMultiplier}</td>
      <td class="${d.delta >= 0 ? 'delta-pos' : 'delta-neg'}">${deltaStr}</td>
      <td><strong>${finalStr}</strong></td>
    `;
    tbody.appendChild(tr);
  });

  const meReady = state.roomState?.seats[mySeat]?.ready;
  if (settlement.seriesComplete) {
    $('btn-play-again').textContent = `🏠 返回大厅（已打满 ${settlement.maxRounds} 局）`;
  } else {
    $('btn-play-again').textContent = meReady ? '✅ 已准备（等待牌友）' : '🔥 再来一局';
  }

  modal.classList.remove('hidden');
}

/* ==================== 账号恢复与 Socket.IO 实时事件 ==================== */

function handleAuthSuccess(res) {
  renderUserProfileCard(state.user);
  if (res.rooms) renderLobbyRooms(res.rooms);

  // 1. 如果该唯一账号本身就在某张牌桌上（断线/刷新重连），直接回牌桌
  if (res.inRoom) {
    state.pendingInviteRoom = '';
    $('invite-banner').classList.add('hidden');
    switchView('game');
    return;
  }

  // 2. 如果是从好友邀请链接 (?room=XXXXXX) 点进来的，登录/注册后自动入座该房间！
  if (state.pendingInviteRoom) {
    joinRoomById(state.pendingInviteRoom);
  }
}

socket.on('connect', () => {
  socket.emit('init_session', { authToken: state.authToken }, (res) => {
    if (res?.lanIps?.length) state.lanIp = res.lanIps[0];
    if (res?.modes?.length) {
      state.modes = res.modes;
      renderModeSelector();
    }
    if (res?.quickVoices) renderQuickVoices(res.quickVoices);

    if (res?.authenticated && res.user) {
      state.user = res.user;
      handleAuthSuccess(res);
    } else {
      state.authToken = '';
      state.user = null;
      localStorage.removeItem('ddz_auth_token');
      renderUserProfileCard(null);
      if (res?.rooms) renderLobbyRooms(res.rooms);
    }
  });
});

socket.on('session_replaced', ({ text }) => {
  showToast(text || '你的账号已在其他窗口登录连接');
  state.roomState = null;
  switchView('lobby');
});

socket.on('lobby_rooms', (rooms) => {
  renderLobbyRooms(rooms);
});

socket.on('room_state', (rs) => {
  renderRoomState(rs);
});

socket.on('system_toast', ({ text }) => {
  if (text) showToast(text);
});

socket.on('game_event', (ev) => {
  if (!ev) return;

  switch (ev.type) {
    case 'DEAL_START':
      state.selectedCardIds.clear();
      state.peekingTable = false;
      $('settlement-modal').classList.add('hidden');
      sound.playDealRiffle();
      break;

    case 'BID_ACTION':
      sound.playSelectTick();
      sound.speak(ev.label, ev.score > 0 ? 1.12 : 0.96, 1.2);
      break;

    case 'LANDLORD_DECIDED':
      sound.playStraightSfx();
      break;

    case 'DOUBLE_ACTION':
      sound.playSelectTick();
      sound.speak(ev.label, ev.factor > 1 ? 1.15 : 0.98, 1.2);
      break;

    case 'CARDS_PLAYED': {
      const wasFollow = Boolean(state.roomState?.game?.lastPlay);
      sound.announceHand(ev.handInfo, wasFollow, ev.alertCount);
      vfx.playHandVfx(ev.handInfo);
      break;
    }

    case 'PASS_TURN': {
      sound.playSelectTick();
      const passLines = ['不出', '过', '要不起'];
      sound.speak(passLines[Math.floor(Math.random() * passLines.length)], 0.95, 1.25);
      break;
    }

    case 'ROUND_SETTLEMENT': {
      const s = ev.settlement;
      const mySeat = state.roomState?.mySeat;
      const myDet = s.details.find((d) => d.seat === mySeat);
      const iWon = Boolean(myDet?.isWinner);

      if (s.isSpring) {
        vfx.playSpringVfx(false);
        sound.speak('春天！', 1.15, 1.1);
      } else if (s.isAntiSpring) {
        vfx.playSpringVfx(true);
        sound.speak('反春！', 1.15, 1.1);
      }

      if (iWon) {
        vfx.playWinConfetti();
        sound.playVictoryFanfare(true);
      } else {
        sound.playVictoryFanfare(false);
      }
      break;
    }
  }
});

socket.on('social_event', (ev) => {
  if (!ev) return;
  if (ev.type === 'QUICK_VOICE') {
    showSeatBubble(ev.seat, `🔊 ${ev.text}`);
    sound.speak(ev.text, 1.06, 1.14);
  } else if (ev.type === 'EMOJI') {
    showSeatEmoji(ev.seat, ev.emoji);
    sound.playSelectTick();
  } else if (ev.type === 'THROW_PROP') {
    const fromEl = getSeatContainerEl(ev.fromSeat)?.querySelector('.avatar-circle');
    const toEl = getSeatContainerEl(ev.toSeat)?.querySelector('.avatar-circle');
    vfx.flyProp(fromEl, toEl, ev.propId, () => {
      sound.playPropSfx(ev.propId);
    });
  }
});

socket.on('chat_message', (msg) => {
  appendChatMessage(msg, false);
});

/* ==================== 启动入口 ==================== */

window.addEventListener('DOMContentLoaded', () => {
  vfx.init();
  initLobbyUI();
  initTableControls();
  initAuthAndRecordsUI({
    socket,
    state,
    sound,
    showToast,
    onAuthenticated: handleAuthSuccess,
    onLoggedOut: () => {
      state.roomState = null;
      renderUserProfileCard(null);
      switchView('lobby');
    },
  });
});
