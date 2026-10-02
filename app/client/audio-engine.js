/**
 * audio-engine.js — Web Audio API 程序化动物发声合成
 *
 * ═══════════════════════════════════════════════════════════════
 * 【核心设计：客户端本地合成，省 100% 流量】
 * ═══════════════════════════════════════════════════════════════
 *  服务端只发：{ herdKind, dir, distPx, soundRangePx }（<100 字节）
 *  客户端：AudioContext 程序化合成 → 零音频文件下载 → 零额外流量
 *  2.4GHz 手机 CPU 合成开销 ≈ 1-2ms（几个振荡器+滤波器+包络）
 *
 *  每种动物声音 = 预设 { 振荡器波形 + 频率 + 滤波器 + 包络 + 时长 }
 *  方位立体声 = StereoPannerNode（虎啸从左传来 → 声音偏左）
 *  距离衰减   = GainNode.gain 按 distPx/soundRangePx 线性衰减（越远越轻但不到零）
 * ═══════════════════════════════════════════════════════════════
 */
(function () {
  'use strict';

  let ctx = null;      // AudioContext（懒初始化，用户首次交互时创建——浏览器策略要求）
  let masterGain = null;
  let enabled = true;   // 用户开关

  // ========== 9 种动物声音预设 ==========
  // 每种 2-4 个振荡器 + 1 个滤波器 + 包络，总时长 0.8-2.5 秒
  const PRESETS = {
    // —— 剑齿虎啸：低频锯齿 + 白噪声 + 低通滤波 + 慢衰包络 —— 深沉、震感
    tiger: {
      duration: 1.8,
      layers: [
        { type: 'sawtooth', freq: [70, 55], filter: 'lowpass', fCut: 400, gain: 0.45 },
        { type: 'sawtooth', freq: [140, 110], filter: 'lowpass', fCut: 600, gain: 0.3 },
        { type: 'noise',    freq: 0,       filter: 'lowpass', fCut: 300, gain: 0.25 },
      ],
      envelope: { attack: 0.1, decay: 0.3, sustain: 0.4, release: 1.0 }
    },

    // —— 狼嚎：频率扫频 + 颤音 —— 悠长、空灵
    wolf: {
      duration: 2.2,
      layers: [
        { type: 'sawtooth', freq: [380, 520, 300], filter: 'lowpass', fCut: 1200, gain: 0.25, vibrato: { rate: 5, depth: 25 } },
        { type: 'triangle', freq: [190, 260, 150], filter: 'lowpass', fCut: 900,  gain: 0.2 },
      ],
      envelope: { attack: 0.25, decay: 0.4, sustain: 0.5, release: 1.2 }
    },

    // —— 洞熊啸：超低频正弦 + 谐波 —— 粗重、闷响
    cave_bear: {
      duration: 1.6,
      layers: [
        { type: 'sine',     freq: [65, 50], filter: 'lowpass', fCut: 350, gain: 0.5 },
        { type: 'sawtooth', freq: [130, 100], filter: 'lowpass', fCut: 500, gain: 0.2 },
        { type: 'noise',    freq: 0,        filter: 'lowpass', fCut: 250, gain: 0.18 },
      ],
      envelope: { attack: 0.15, decay: 0.25, sustain: 0.35, release: 0.9 }
    },

    // —— 猛犸象鸣：低频 + 谐波 + 长包络 —— 深远、有共鸣
    mammoth: {
      duration: 2.5,
      layers: [
        { type: 'sine',     freq: [55, 45, 60], filter: 'lowpass', fCut: 280, gain: 0.4, vibrato: { rate: 3, depth: 8 } },
        { type: 'sawtooth', freq: [110, 90, 120], filter: 'lowpass', fCut: 450, gain: 0.2 },
        { type: 'triangle', freq: [220, 180, 240], filter: 'lowpass', fCut: 700, gain: 0.12 },
      ],
      envelope: { attack: 0.3, decay: 0.5, sustain: 0.6, release: 1.3 }
    },

    // —— 野马嘶：高频扫频 + 鼻音感 —— 尖锐、透亮
    wild_horse: {
      duration: 1.0,
      layers: [
        { type: 'sawtooth',   freq: [800, 1200, 600], filter: 'bandpass', fCut: 1000, gain: 0.28 },
        { type: 'square',      freq: [400, 600, 300], filter: 'bandpass', fCut: 500,  gain: 0.12 },
      ],
      envelope: { attack: 0.05, decay: 0.2, sustain: 0.3, release: 0.55 }
    },

    // —— 披毛犀哼：低频短声 —— 粗重、短促
    rhino: {
      duration: 0.7,
      layers: [
        { type: 'sine',     freq: [90, 70], filter: 'lowpass', fCut: 400, gain: 0.35 },
        { type: 'noise',    freq: 0,       filter: 'lowpass', fCut: 300, gain: 0.15 },
      ],
      envelope: { attack: 0.03, decay: 0.1, sustain: 0.25, release: 0.35 }
    },

    // —— 野驴叫：中频短促 —— 刺耳、连续
    wild_ass: {
      duration: 0.6,
      layers: [
        { type: 'sawtooth', freq: [650, 500], filter: 'bandpass', fCut: 550, gain: 0.22 },
        { type: 'square',   freq: [325, 250], filter: 'bandpass', fCut: 280, gain: 0.1 },
      ],
      envelope: { attack: 0.02, decay: 0.1, sustain: 0.2, release: 0.28 }
    },

    // —— 鹿鸣：高频清脆 —— 短、尖、细
    deer: {
      duration: 0.5,
      layers: [
        { type: 'triangle', freq: [1100, 900], filter: 'bandpass', fCut: 1000, gain: 0.18 },
        { type: 'sine',     freq: [2200, 1800], filter: 'highpass', fCut: 1500, gain: 0.1 },
      ],
      envelope: { attack: 0.02, decay: 0.08, sustain: 0.15, release: 0.25 }
    },

    // —— 羚鸣：高频极小 —— 极短、细
    antelope: {
      duration: 0.35,
      layers: [
        { type: 'triangle', freq: [1400, 1200], filter: 'bandpass', fCut: 1300, gain: 0.15 },
      ],
      envelope: { attack: 0.01, decay: 0.05, sustain: 0.1, release: 0.19 }
    },
  };

  // ========== 初始化 ==========
  function ensureCtx() {
    if (ctx) return true;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      ctx = new AC();
      masterGain = ctx.createGain();
      masterGain.gain.value = enabled ? 0.6 : 0;  // 总开关默认开但先静音
      masterGain.connect(ctx.destination);
      // 浏览器策略：必须在用户交互后 resume
      const resumeOnInteraction = () => { if (ctx && ctx.state === 'suspended') ctx.resume(); window.removeEventListener('click', resumeOnInteraction); window.removeEventListener('keydown', resumeOnInteraction); };
      window.addEventListener('click', resumeOnInteraction);
      window.addEventListener('keydown', resumeOnInteraction);
      return true;
    } catch (e) { return false; }
  }

  // ========== 方位角（从 dir 字符串算立体声 pan 值）==========
  // 8 扇区：东北=0.7, 东=1, 东南=0.7, 南=0.3, 西南=-0.3, 西=-1, 西北=-0.7, 北=-0.7
  // 但 StereoPannerNode 是左负右正：玩家面朝哪个方向，声音从那个方向传来
  const DIR_TO_PAN = {
    '东': 1.0,      '东南': 0.8,
    '南': 0.3,      '西南': -0.3,
    '西': -1.0,     '西北': -0.8,
    '北': -0.5,     '东北': 0.5,
  };

  // ========== 主入口 ==========
  // herdKind: 'tiger' / 'wolf' / 'mammoth' ...
  // dir: '东' / '西南' / ...
  // distPx: 距离兽群的像素
  // rangePx: 声响范围
  function play(herdKind, dir, distPx, rangePx) {
    if (!enabled) return;
    if (!ensureCtx()) return;
    const preset = PRESETS[herdKind];
    if (!preset) return;

    // 距离衰减：clamp(1 - dist/range, 0.05, 1)——最远也能隐约听到
    const distFactor = Math.max(0.05, Math.min(1, 1 - distPx / Math.max(1, rangePx || 300)));

    // 方位 panner
    const pan = DIR_TO_PAN[dir] != null ? DIR_TO_PAN[dir] : 0;

    const now = ctx.currentTime;
    const dur = preset.duration;
    const masterGainNode = ctx.createGain();
    masterGainNode.gain.value = 0;
    masterGainNode.connect(masterGain);

    // 包络（ADSR 变体：attack→decay→sustain→release）
    const env = preset.envelope;
    masterGainNode.gain.setValueAtTime(0, now);
    masterGainNode.gain.linearRampToValueAtTime(1 * distFactor, now + env.attack);
    masterGainNode.gain.exponentialRampToValueAtTime(env.sustain * distFactor, now + env.attack + env.decay);
    masterGainNode.gain.exponentialRampToValueAtTime(0.001, now + dur);

    const panner = ctx.createStereoPanner();
    panner.pan.value = pan;
    panner.connect(masterGainNode);

    for (const layer of preset.layers) {
      buildLayer(ctx, layer, now, dur, panner);
    }

    // 用完清理
    setTimeout(() => { try { masterGainNode.disconnect(); } catch(e) {} }, dur * 1000 + 500);
  }

  function buildLayer(ctx, layer, now, dur, dest) {
    let source;
    if (layer.type === 'noise') {
      // 白噪声：1 秒 BufferSource + loop
      const bufSize = ctx.sampleRate;
      const buffer = ctx.createBuffer(1, bufSize, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < bufSize; i++) data[i] = Math.random() * 2 - 1;
      source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
    } else {
      // 振荡器
      source = ctx.createOscillator();
      source.type = layer.type;  // 'sine' | 'sawtooth' | 'square' | 'triangle'
      // 频率数组 → 随时间扫频
      if (Array.isArray(layer.freq)) {
        if (layer.freq.length === 1) {
          source.frequency.value = layer.freq[0];
        } else if (layer.freq.length === 2) {
          source.frequency.setValueAtTime(layer.freq[0], now);
          source.frequency.linearRampToValueAtTime(layer.freq[1], now + dur);
        } else {
          // 3 个以上节点 → 分段扫频
          source.frequency.setValueAtTime(layer.freq[0], now);
          const segDur = dur / (layer.freq.length - 1);
          for (let i = 1; i < layer.freq.length; i++) {
            source.frequency.linearRampToValueAtTime(layer.freq[i], now + segDur * i);
          }
        }
      } else {
        source.frequency.value = layer.freq;
      }
      // 颤音（可选）
      if (layer.vibrato) {
        const vibOsc = ctx.createOscillator();
        vibOsc.frequency.value = layer.vibrato.rate;
        const vibGain = ctx.createGain();
        vibGain.gain.value = layer.vibrato.depth;
        vibOsc.connect(vibGain);
        vibGain.connect(source.frequency);
        vibOsc.start(now);
        vibOsc.stop(now + dur);
      }
    }

    // 滤波器
    if (layer.filter && layer.fCut) {
      const filter = ctx.createBiquadFilter();
      filter.type = layer.filter;  // 'lowpass' | 'bandpass' | 'highpass'
      filter.frequency.value = layer.fCut;
      filter.Q.value = 1.2;
      // 增益
      const gain = ctx.createGain();
      gain.gain.value = layer.gain;
      source.connect(filter);
      filter.connect(gain);
      gain.connect(dest);
    } else {
      const gain = ctx.createGain();
      gain.gain.value = layer.gain;
      source.connect(gain);
      gain.connect(dest);
    }

    source.start(now);
    source.stop(now + dur);
  }

  // ========== 开关 ==========
  function setEnabled(v) {
    enabled = !!v;
    if (masterGain) masterGain.gain.value = enabled ? 0.6 : 0;
  }
  function isEnabled() { return enabled; }
  function toggle() { setEnabled(!enabled); return enabled; }

  window.AudioEngine = { play, setEnabled, isEnabled, toggle };
})();
