// public/js/authAndRecords.js
// 前端账号登录/注册、个人形象修改与「📊 我的战绩」明细弹窗模块

export const AVATARS = ['😎', '🤠', '🦊', '🐼', '🐯', '🦁', '🐸', '🐵', '👑', '🥷', '🧙', '🐱'];

function $(id) {
  return document.getElementById(id);
}

export function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

export function formatScoreSigned(num) {
  const n = Number(num || 0);
  return n > 0 ? `+${n}` : `${n}`;
}

export function initAuthAndRecordsUI({ socket, state, sound, showToast, onAuthenticated, onLoggedOut }) {
  let regSelectedAvatar = AVATARS[0];
  let editSelectedAvatar = AVATARS[0];

  // 渲染头像选择器工具
  const buildAvatarPicker = (containerId, getSelected, onSelect) => {
    const grid = $(containerId);
    if (!grid) return;
    grid.innerHTML = '';
    AVATARS.forEach((av) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `avatar-choice${av === getSelected() ? ' selected' : ''}`;
      btn.textContent = av;
      btn.addEventListener('click', () => {
        sound.unlock();
        sound.playSelectTick();
        onSelect(av);
        grid.querySelectorAll('.avatar-choice').forEach((n) => n.classList.remove('selected'));
        btn.classList.add('selected');
      });
      grid.appendChild(btn);
    });
  };

  buildAvatarPicker(
    'reg-avatar-grid',
    () => regSelectedAvatar,
    (av) => {
      regSelectedAvatar = av;
    }
  );

  // 登录 / 注册 Tab 切换
  document.querySelectorAll('.auth-tab-btn').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      document.querySelectorAll('.auth-tab-btn').forEach((b) => b.classList.remove('active'));
      tabBtn.classList.add('active');
      const isLogin = tabBtn.dataset.authTab === 'login';
      $('login-form').classList.toggle('hidden', !isLogin);
      $('register-form').classList.toggle('hidden', isLogin);
    });
  });

  // 提交登录
  $('login-form').addEventListener('submit', (e) => {
    e.preventDefault();
    sound.unlock();
    const username = $('login-username').value.trim();
    const password = $('login-password').value;
    if (!username || !password) {
      showToast('请输入账号和密码');
      return;
    }
    socket.emit('auth_login', { username, password }, (res) => {
      if (res?.error) {
        showToast(res.error);
        return;
      }
      if (res?.ok) {
        localStorage.setItem('ddz_auth_token', res.authToken);
        state.authToken = res.authToken;
        state.user = res.user;
        $('login-password').value = '';
        showToast(`欢迎回来，${res.user.nickname}！`);
        onAuthenticated(res);
      }
    });
  });

  // 提交注册
  $('register-form').addEventListener('submit', (e) => {
    e.preventDefault();
    sound.unlock();
    const username = $('reg-username').value.trim();
    const password = $('reg-password').value;
    const nickname = $('reg-nickname').value.trim();
    socket.emit(
      'auth_register',
      { username, password, nickname, avatar: regSelectedAvatar },
      (res) => {
        if (res?.error) {
          showToast(res.error);
          return;
        }
        if (res?.ok) {
          localStorage.setItem('ddz_auth_token', res.authToken);
          state.authToken = res.authToken;
          state.user = res.user;
          $('reg-password').value = '';
          showToast(`🎉 账号 @${res.user.username} 注册成功（初始 0 分）！`);
          onAuthenticated(res);
        }
      }
    );
  });

  // 退出登录
  $('btn-logout').addEventListener('click', () => {
    socket.emit('auth_logout', { authToken: state.authToken }, () => {
      localStorage.removeItem('ddz_auth_token');
      state.authToken = '';
      state.user = null;
      showToast('已退出当前账号');
      onLoggedOut();
    });
  });

  // 修改个人形象展开 / 保存
  $('btn-toggle-edit-profile').addEventListener('click', () => {
    if (!state.user) return;
    const box = $('edit-profile-box');
    const willOpen = box.classList.contains('hidden');
    if (willOpen) {
      $('nickname-input').value = state.user.nickname;
      editSelectedAvatar = state.user.avatar;
      buildAvatarPicker(
        'avatar-grid',
        () => editSelectedAvatar,
        (av) => {
          editSelectedAvatar = av;
        }
      );
    }
    box.classList.toggle('hidden');
  });

  $('btn-cancel-profile').addEventListener('click', () => {
    $('edit-profile-box').classList.add('hidden');
  });

  $('btn-save-profile').addEventListener('click', () => {
    const nickname = $('nickname-input').value.trim();
    socket.emit(
      'update_profile',
      { authToken: state.authToken, nickname, avatar: editSelectedAvatar },
      (res) => {
        if (res?.error) {
          showToast(res.error);
          return;
        }
        if (res?.user) {
          state.user = res.user;
          renderUserProfileCard(state.user);
          $('edit-profile-box').classList.add('hidden');
          showToast('✅ 个人形象已更新');
        }
      }
    );
  });

  // 打开与关闭个人历史战绩弹窗
  const openRecordsModal = () => {
    sound.unlock();
    if (!state.authToken) {
      showToast('请先登录账号后查看战绩');
      return;
    }
    socket.emit('get_match_history', { authToken: state.authToken }, (res) => {
      if (res?.error) {
        showToast(res.error);
        return;
      }
      if (res?.ok) {
        state.user = res.user;
        renderUserProfileCard(res.user);
        renderRecordsModalContent(res.user, res.history || []);
        $('records-modal').classList.remove('hidden');
      }
    });
  };

  $('btn-open-records-lobby').addEventListener('click', openRecordsModal);
  $('btn-open-records-table').addEventListener('click', openRecordsModal);
  $('btn-close-records').addEventListener('click', () => {
    $('records-modal').classList.add('hidden');
  });
  $('records-modal').addEventListener('click', (e) => {
    if (e.target === $('records-modal')) {
      $('records-modal').classList.add('hidden');
    }
  });
}

/**
 * 同步大厅左侧已登录账号信息与积分面板
 */
export function renderUserProfileCard(user) {
  const isAuth = Boolean(user);
  $('auth-card').classList.toggle('hidden', isAuth);
  $('profile-card').classList.toggle('hidden', !isAuth);

  // 同步受邀横幅提示状态
  const hasInvite = !$('invite-banner').classList.contains('hidden');
  if (hasInvite) {
    $('btn-accept-invite').classList.toggle('hidden', !isAuth);
    $('invite-auth-hint').textContent = isAuth
      ? '（点击右侧按钮立即用当前账号入座）'
      : '（请先在下方登录或注册唯一账号，完成后将自动进入该牌桌）';
  }

  if (!user) return;

  $('selected-avatar-preview').textContent = user.avatar;
  $('profile-nickname-text').textContent = user.nickname;
  $('profile-username-tag').textContent = `@${user.username}`;

  const scoreEl = $('stat-total-score');
  scoreEl.textContent = formatScoreSigned(user.score);
  scoreEl.className = `stat-val ${user.score > 0 ? 'gold' : user.score < 0 ? 'neg' : ''}`;

  $('stat-games-played').textContent = String(user.gamesPlayed);
  $('stat-win-lose').textContent = `${user.winCount} / ${user.loseCount}`;
  $('stat-win-rate').textContent = `${user.winRate}%`;
}

/**
 * 渲染「📊 个人历史战绩」弹窗内容（包含每一场得分增减与每场结束后的最终总分）
 */
function renderRecordsModalContent(user, history) {
  $('records-subtitle').textContent = `${user.avatar} ${user.nickname} (@${user.username}) · 初始 0 分实盘累计`;

  const totalEl = $('rec-total-score');
  totalEl.textContent = formatScoreSigned(user.score);
  totalEl.className = user.score > 0 ? 'gold' : user.score < 0 ? 'neg' : '';

  $('rec-games').textContent = String(user.gamesPlayed);
  $('rec-win-lose').textContent = `${user.winCount} / ${user.loseCount}`;
  $('rec-win-rate').textContent = `${user.winRate}%`;

  const listEl = $('records-history-list');
  if (!history.length) {
    listEl.innerHTML = `<div class="empty-rooms">暂无历史对局记录，打完第一局后这里会详细记录每一场的得分与最终分数！</div>`;
    return;
  }

  listEl.innerHTML = '';
  history.forEach((item) => {
    const me = item.myResult;
    const row = document.createElement('div');
    row.className = `record-item ${me.isWinner ? 'win' : 'lose'}`;

    const roleTag = me.isLandlord ? '🎩 地主' : '🌾 农民';
    const resultBadge = me.isWinner ? '🏆 胜利' : '惜败';
    const deltaStr = formatScoreSigned(me.delta);
    const finalStr = formatScoreSigned(me.scoreAfter);

    const tags = [`叫 ${item.bidScore} 分`, `倍数 ×${me.effectiveMultiplier}`];
    if (item.bombCount > 0) tags.push(`💣×${item.bombCount}`);
    if (item.isSpring) tags.push('🌸春天');
    if (item.isAntiSpring) tags.push('⚡反春');

    const peersHtml = item.players
      .map((p) => {
        const pRole = p.isLandlord ? '🎩' : '🌾';
        const isMeCls = p.userId === user.userId ? 'me-peer' : '';
        return `<span class="peer-pill ${isMeCls}">${pRole}${escapeHtml(p.nickname)}: ${formatScoreSigned(p.delta)} (终:${formatScoreSigned(p.scoreAfter)})</span>`;
      })
      .join('');

    row.innerHTML = `
      <div class="record-top-line">
        <div class="record-left-meta">
          <span class="rec-badge ${me.isWinner ? 'win' : 'lose'}">${resultBadge}</span>
          <span class="rec-role">${roleTag}</span>
          <span class="rec-mode-tag">${escapeHtml(item.modeName)}</span>
          <span class="rec-sub-tags">${tags.join(' · ')}</span>
        </div>
        <div class="record-right-scores">
          <span class="rec-delta ${me.delta >= 0 ? 'delta-pos' : 'delta-neg'}">本局 ${deltaStr}</span>
          <span class="rec-final-score">本场最终分 <strong>${finalStr}</strong></span>
        </div>
      </div>
      <div class="record-bottom-line">
        <div class="record-peers">${peersHtml}</div>
        <span class="record-time">房#${escapeHtml(item.roomId)} · ${escapeHtml(item.timeText)}</span>
      </div>
    `;
    listEl.appendChild(row);
  });
}
