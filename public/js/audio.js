// public/js/audio.js
// 纯前端 Web Audio API 拟真音效合成器 + 国风欢快背景音乐 + Web Speech API 中文语音播报
// 零外部音频依赖，内网/云服务器即开即响

import { HAND_TYPES } from '/shared/doudizhu.js';

class SoundEngine {
  constructor() {
    this.ctx = null;
    this.sfxEnabled = localStorage.getItem('ddz_sfx') !== '0';
    this.bgmEnabled = localStorage.getItem('ddz_bgm') !== '0';
    this.bgmTimer = null;
    this.bgmStep = 0;
    this.tenseMode = false; // 有人报单/报双时加快节奏
    this.zhVoice = null;
    this.initVoices();
  }

  initVoices() {
    if (!('speechSynthesis' in window)) return;
    const pick = () => {
      const voices = window.speechSynthesis.getVoices();
      this.zhVoice =
        voices.find((v) => v.lang === 'zh-CN' && /Xiaoxiao|Yunxi|Kangkang|Ting-Ting|Google/i.test(v.name)) ||
        voices.find((v) => v.lang.startsWith('zh')) ||
        null;
    };
    pick();
    window.speechSynthesis.onvoiceschanged = pick;
  }

  ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  unlock() {
    this.ensureContext();
    if (this.bgmEnabled && !this.bgmTimer) {
      this.startBgm();
    }
  }

  setSfxEnabled(val) {
    this.sfxEnabled = Boolean(val);
    localStorage.setItem('ddz_sfx', this.sfxEnabled ? '1' : '0');
    if (!this.sfxEnabled && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  setBgmEnabled(val) {
    this.bgmEnabled = Boolean(val);
    localStorage.setItem('ddz_bgm', this.bgmEnabled ? '1' : '0');
    if (this.bgmEnabled) this.startBgm();
    else this.stopBgm();
  }

  setTenseMode(tense) {
    if (this.tenseMode === tense) return;
    this.tenseMode = tense;
    if (this.bgmTimer) {
      this.stopBgm();
      if (this.bgmEnabled) this.startBgm();
    }
  }

  /* ==================== 欢快五声音阶国风牌桌 BGM ==================== */

  startBgm() {
    if (!this.bgmEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.stopBgm();

    // 欢快五声音阶旋律 (C5 D5 E5 G5 A5 组合，模拟欢乐斗地主轻快琵琶/木琴律动)
    const melody = [
      523.25, 587.33, 659.25, 783.99, 659.25, 783.99, 880.0, 0,
      1046.5, 880.0, 783.99, 659.25, 587.33, 659.25, 523.25, 0,
      587.33, 659.25, 783.99, 880.0, 783.99, 659.25, 587.33, 523.25,
      659.25, 783.99, 587.33, 523.25, 440.0, 523.25, 587.33, 0,
    ];
    const bass = [261.63, 0, 196.0, 0, 220.0, 0, 196.0, 0];

    const intervalMs = this.tenseMode ? 175 : 230;

    this.bgmTimer = setInterval(() => {
      if (!this.bgmEnabled || !this.ctx || this.ctx.state !== 'running') return;
      const now = this.ctx.currentTime;
      const note = melody[this.bgmStep % melody.length];
      const bassNote = bass[this.bgmStep % bass.length];
      this.bgmStep++;

      if (note > 0) {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(note, now);
        gain.gain.setValueAtTime(0.032, now);
        gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.19);
        osc.connect(gain).connect(this.ctx.destination);
        osc.start(now);
        osc.stop(now + 0.2);
      }

      if (bassNote > 0) {
        const oscB = this.ctx.createOscillator();
        const gainB = this.ctx.createGain();
        oscB.type = 'sine';
        oscB.frequency.setValueAtTime(bassNote, now);
        gainB.gain.setValueAtTime(0.028, now);
        gainB.gain.exponentialRampToValueAtTime(0.0008, now + 0.22);
        oscB.connect(gainB).connect(this.ctx.destination);
        oscB.start(now);
        oscB.stop(now + 0.23);
      }
    }, intervalMs);
  }

  stopBgm() {
    if (this.bgmTimer) {
      clearInterval(this.bgmTimer);
      this.bgmTimer = null;
    }
  }

  /* ==================== 拟真音效合成 ==================== */

  playNoiseBurst(duration = 0.08, volume = 0.15, filterFreq = 1800, filterType = 'bandpass') {
    if (!this.sfxEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const bufferSize = Math.floor(ctx.sampleRate * duration);
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufferSize * 0.45));
    }

    const noise = ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.value = filterFreq;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(volume, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);

    noise.connect(filter).connect(gain).connect(ctx.destination);
    noise.start();
  }

  playSelectTick() {
    if (!this.sfxEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(980, now);
    osc.frequency.exponentialRampToValueAtTime(520, now + 0.035);
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.045);
  }

  playDealRiffle() {
    if (!this.sfxEnabled) return;
    for (let i = 0; i < 7; i++) {
      setTimeout(() => this.playNoiseBurst(0.045, 0.09, 2400 + i * 180), i * 55);
    }
  }

  playCardSlap() {
    this.playNoiseBurst(0.09, 0.22, 1400, 'bandpass');
  }

  playBombSfx() {
    if (!this.sfxEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    // 低频轰鸣冲击
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(150, now);
    osc.frequency.exponentialRampToValueAtTime(28, now + 0.65);
    gain.gain.setValueAtTime(0.38, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.7);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.72);

    this.playNoiseBurst(0.65, 0.42, 650, 'lowpass');
  }

  playRocketSfx() {
    if (!this.sfxEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    // 导弹升空呼啸 + 核爆重低音
    const whistle = ctx.createOscillator();
    const wGain = ctx.createGain();
    whistle.type = 'sine';
    whistle.frequency.setValueAtTime(380, now);
    whistle.frequency.exponentialRampToValueAtTime(1650, now + 0.35);
    wGain.gain.setValueAtTime(0.18, now);
    wGain.gain.exponentialRampToValueAtTime(0.01, now + 0.36);
    whistle.connect(wGain).connect(ctx.destination);
    whistle.start(now);
    whistle.stop(now + 0.37);

    setTimeout(() => this.playBombSfx(), 320);
  }

  playAirplaneSfx() {
    if (!this.sfxEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    this.playNoiseBurst(0.85, 0.25, 950, 'bandpass');
    const jet = ctx.createOscillator();
    const gain = ctx.createGain();
    jet.type = 'sawtooth';
    jet.frequency.setValueAtTime(220, now);
    jet.frequency.linearRampToValueAtTime(480, now + 0.38);
    jet.frequency.linearRampToValueAtTime(160, now + 0.85);
    gain.gain.setValueAtTime(0.12, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.88);
    jet.connect(gain).connect(ctx.destination);
    jet.start(now);
    jet.stop(now + 0.9);
  }

  playStraightSfx() {
    if (!this.sfxEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5];
    notes.forEach((freq, idx) => {
      const now = ctx.currentTime + idx * 0.055;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.12, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.25);
    });
  }

  playAlertSiren() {
    if (!this.sfxEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    // 经典斗地主报单警报灯“嘀嘟嘀嘟”
    [880, 660, 880, 660].forEach((freq, idx) => {
      const t = ctx.currentTime + idx * 0.13;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.09, t);
      gain.gain.exponentialRampToValueAtTime(0.002, t + 0.12);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.125);
    });
  }

  playPropSfx(propId) {
    if (!this.sfxEnabled) return;
    if (propId === 'tomato') {
      this.playNoiseBurst(0.18, 0.28, 500, 'lowpass');
    } else if (propId === 'firecracker') {
      for (let i = 0; i < 5; i++) {
        setTimeout(() => this.playNoiseBurst(0.06, 0.25, 2000), i * 80);
      }
    } else {
      this.playStraightSfx();
    }
  }

  playVictoryFanfare(isWin) {
    if (!this.sfxEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const seq = isWin
      ? [523.25, 659.25, 783.99, 1046.5]
      : [440, 392, 349.23, 293.66];
    seq.forEach((freq, idx) => {
      const t = ctx.currentTime + idx * 0.15;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = isWin ? 'triangle' : 'sawtooth';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.16, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.36);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.38);
    });
  }

  /* ==================== 中文真人语音播报 ==================== */

  speak(text, pitch = 1.05, rate = 1.15) {
    if (!this.sfxEnabled || !text || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'zh-CN';
      if (this.zhVoice) utter.voice = this.zhVoice;
      utter.pitch = pitch;
      utter.rate = rate;
      utter.volume = 0.95;
      window.speechSynthesis.speak(utter);
    } catch {
      // 忽略部分浏览器语音限制
    }
  }

  announceHand(handInfo, isFollowPlay, alertCount = 0) {
    if (!handInfo) return;
    const t = handInfo.type;

    if (t === HAND_TYPES.ROCKET) {
      this.playRocketSfx();
      this.speak('王炸！', 1.15, 1.1);
      return;
    }
    if (t === HAND_TYPES.BOMB) {
      this.playBombSfx();
      this.speak('炸弹！', 1.1, 1.15);
      return;
    }
    if (
      t === HAND_TYPES.AIRPLANE ||
      t === HAND_TYPES.AIRPLANE_SINGLE ||
      t === HAND_TYPES.AIRPLANE_PAIR
    ) {
      this.playAirplaneSfx();
      this.speak(handInfo.label, 1.1, 1.15);
      return;
    }
    if (t === HAND_TYPES.STRAIGHT || t === HAND_TYPES.CONSECUTIVE_PAIRS) {
      this.playStraightSfx();
      this.speak(handInfo.label, 1.08, 1.18);
      return;
    }

    this.playCardSlap();

    if (alertCount === 1) {
      this.playAlertSiren();
      this.speak(`${handInfo.label}！我就剩一张牌啦！`, 1.12, 1.2);
      return;
    }
    if (alertCount === 2) {
      this.playAlertSiren();
      this.speak(`${handInfo.label}！我就剩两张牌啦！`, 1.12, 1.2);
      return;
    }

    if (isFollowPlay && Math.random() < 0.35 && (t === HAND_TYPES.SINGLE || t === HAND_TYPES.PAIR)) {
      const taunts = ['管上！', '大你！', handInfo.label];
      this.speak(taunts[Math.floor(Math.random() * taunts.length)], 1.08, 1.2);
    } else {
      this.speak(handInfo.label, 1.05, 1.22);
    }
  }
}

export const sound = new SoundEngine();
