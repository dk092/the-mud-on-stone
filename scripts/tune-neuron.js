'use strict';
// ======================================================================
// scripts/tune-neuron.js · 神经元权重微调工具（v0.7）
// ----------------------------------------------------------------------
// 直接修改 server/neuron/schemes.js 里的权重/阈值/decay/频率，
// 不用改代码、不用重新部署，重启服务即可生效。
//
// 用法：
//   node scripts/tune-neuron.js --list                                    # 列出所有 kind 和当前配置
//   node scripts/tune-neuron.js --simulate --kind fire_guard              # 用预设场景模拟
//   node scripts/tune-neuron.js --simulate --kind player_warmth --signals "TEMP_ENV=10,IN_SHELTER=0,FIRE_NEAR=0,CLOTHES_WARMTH=0,FATIGUE=50,HOSTED=100"
//   node scripts/tune-neuron.js --set --kind fire_guard --key WOOD_LEFT --val -0.35    # 改权重
//   node scripts/tune-neuron.js --set --kind player_warmth --threshold 55
//   node scripts/tune-neuron.js --set --kind water_seeker --decay 0.005
//   node scripts/tune-neuron.js --set --kind player_sleep --minIntervalMs 1200000
// ======================================================================

const fs = require('fs');
const path = require('path');
const rootDir = path.join(__dirname, '..');
const schemesPath = path.join(rootDir, 'server', 'neuron', 'schemes.js');

// 动态 require 当前 schemes
const { SCHEMES } = require(path.join(rootDir, 'server', 'neuron', 'schemes'));

// ======================================================================
// 命令行解析
// ======================================================================
const argv = process.argv.slice(2);
const opt = {};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) {
    opt[a.slice(2)] = argv[i + 1] ?? true;
    if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) i++;
  }
}

// ======================================================================
// --list：打印当前配置
// ======================================================================
if (opt.list) {
  console.log('=== 神经元配置总览（schemes.js）===\n');
  for (const [kind, cfg] of Object.entries(SCHEMES)) {
    console.log(`【${kind}】`);
    console.log(`  threshold:    ${cfg.threshold}`);
    console.log(`  decay:        ${cfg.decay}/s`);
    console.log(`  cooldownMs:   ${cfg.cooldownMs} (${(cfg.cooldownMs / 60000).toFixed(1)} 分钟)`);
    console.log(`  minIntervalMs: ${cfg.minIntervalMs} (${(cfg.minIntervalMs / 60000).toFixed(1)} 分钟)`);
    console.log('  weights:');
    for (const [k, v] of Object.entries(cfg.weights)) {
      const sign = v >= 0 ? '+' : '';
      console.log(`    ${k.padEnd(22)} ${sign}${v}`);
    }
    console.log();
  }
  process.exit(0);
}

// ======================================================================
// --simulate：模拟一次 tick，算驱动 + 膜电位变化
// ======================================================================
if (opt.simulate) {
  const kind = opt.kind;
  if (!SCHEMES[kind]) { console.error(`未知 kind: ${kind}`); process.exit(1); }
  const scheme = SCHEMES[kind];

  // 解析信号（key 统一转小写，和 DENDRITES 值对齐）
  const signals = {};
  if (opt.signals) {
    for (const pair of opt.signals.split(',')) {
      const [k, v] = pair.trim().split('=');
      signals[k.trim().toLowerCase()] = parseFloat(v.trim());
    }
  } else {
    // 用预设场景（key 用 DENDRITES 值的小写）
    const PRESETS = {
      fire_guard:      { wood_left: 15, burn_urgency: 92, temp_gap: 12, fatigue: 80, hosted: 100 },
      player_warmth:   { temp_env: 10, in_shelter: 0, fire_near: 0, clothes_warmth: 0, fatigue: 50, hosted: 100 },
      player_health:   { health: 20, hunger: 80, thirst: 80, illness: 100, wounded: 0, in_shelter: 0, hosted: 100 },
      water_seeker:    { thirst: 80, spring_dist: 400, in_shelter: 0, hosted: 100 },
      food_gather:     { hunger: 70, berry_nearby: 100, herd_nearby: 0, in_shelter: 0, hosted: 100, fatigue: 30 },
      player_sleep:    { sleep: 20, night: 100, in_shelter: 100, fatigue: 90, hosted: 100 },
    };
    Object.assign(signals, PRESETS[kind] || {});
  }

  // 算驱动（每个权重 × 对应信号值）
  let drive = 0;
  console.log(`=== 模拟 ${kind} ===\n`);
  console.log('信号输入:');
  for (const [k, v] of Object.entries(signals)) {
    console.log(`  ${k.padEnd(22)} ${v}`);
  }
  console.log();
  console.log('权重贡献:');
  for (const [k, w] of Object.entries(scheme.weights)) {
    const sv = signals[k] ?? 0;
    const contrib = w * sv;
    const sign = contrib >= 0 ? '+' : '';
    console.log(`  ${k.padEnd(22)} w=${w}  s=${sv}  →  ${sign}${contrib.toFixed(2)}`);
    drive += contrib;
  }
  const decayTerm = -scheme.decay * 50;  // 假设当前膜电位 50
  const sign = drive >= 0 ? '+' : '';
  console.log(`\n总驱动: ${sign}${drive.toFixed(2)}/s  decay(-decay*E): ${decayTerm.toFixed(2)}/s`);
  console.log(`净驱动: ${(drive + decayTerm).toFixed(2)}/s  (正=膜电位上升, 负=衰减)`);
  console.log(`阈值: ${scheme.threshold}  →  ${drive + decayTerm > 0 ? '膜电位会上升' : '膜电位会衰减'}`);
  console.log();
  console.log(`minIntervalMs: ${scheme.minIntervalMs} (${(scheme.minIntervalMs / 60000).toFixed(1)} 分钟)`);
  process.exit(0);
}

// ======================================================================
// --set：修改 schemes.js
// ======================================================================
if (opt.set) {
  const kind = opt.kind;
  if (!SCHEMES[kind]) { console.error(`未知 kind: ${kind}`); process.exit(1); }

  const src = fs.readFileSync(schemesPath, 'utf-8');
  let newSrc = src;
  let changed = false;

  // 改权重（--key WOOD_LEFT --val -0.35）
  if (opt.key && opt.val !== undefined) {
    const re = new RegExp(
      `(\\[DENDRITES\\.${opt.key}\\]:\\s*)` +    // 捕获前缀
      `(-?\\d+\\.?\\d*)` +                       // 当前值
      `(,)`                                      // 后缀逗号
    );
    const match = newSrc.match(re);
    if (match) {
      const oldVal = match[2];
      newSrc = newSrc.replace(re, `$1${opt.val}$3`);
      console.log(`✅ 权重 ${kind}.${opt.key}: ${oldVal} → ${opt.val}`);
      changed = true;
    } else {
      console.error(`❌ 在 schemes.js 里没找到 DENDRITES.${opt.key} — 可能 kind 里没有这个权重`);
      process.exit(1);
    }
  }

  // 改 threshold / decay / cooldownMs / minIntervalMs
  for (const field of ['threshold', 'decay', 'cooldownMs', 'minIntervalMs']) {
    if (opt[field] !== undefined) {
      // 正则匹配：在 kind 区块内的 field: 值,
      const blockRe = new RegExp(
        `(${kind}:\\s*\\{[^}]*?\\b${field}:\\s*)` +
        `(-?\\d+\\.?\\d*)` +
        `(,)` +
        `([^}]*?})`,
        's'
      );
      const m = newSrc.match(blockRe);
      if (m) {
        const oldVal = m[2];
        newSrc = newSrc.replace(blockRe, `$1${opt[field]}$3$4`);
        console.log(`✅ ${kind}.${field}: ${oldVal} → ${opt[field]}`);
        changed = true;
      } else {
        // 简化版正则：用 kind: 定位区块开始，然后找 field 行
        // schemes.js 里每个 kind 是：
        //   player_warmth: {
        //     threshold: 60,
        const simpleRe = new RegExp(
          `(\\b${kind}:\\s*\\{[\\s\\S]*?\\b${field}:\\s*)` +
          `(-?\\d+\\.?\\d*)` +
          `(,)`
        );
        const sm = newSrc.match(simpleRe);
        if (sm) {
          const oldVal = sm[2];
          newSrc = newSrc.replace(simpleRe, `$1${opt[field]}$3`);
          console.log(`✅ ${kind}.${field}: ${oldVal} → ${opt[field]}`);
          changed = true;
        } else {
          console.error(`❌ 在 ${kind} 里没找到 ${field}`);
        }
      }
    }
  }

  if (changed) {
    fs.writeFileSync(schemesPath, newSrc, 'utf-8');
    console.log(`\n✅ schemes.js 已更新。重启服务生效。`);
  }
  process.exit(0);
}

// 默认：打印帮助
console.log(`神经元权重微调工具

用法：
  --list                                    列出所有 kind 和当前配置
  --simulate --kind <kind> [--signals "K=V,..."]
                                            模拟一次 tick，算驱动 + 膜电位变化
  --set --kind <kind> --key <DENDRITE_KEY> --val <num>
                                            修改权重（如 --key WOOD_LEFT --val -0.35）
  --set --kind <kind> --threshold <num>     修改阈值
  --set --kind <kind> --decay <num>         修改 decay（如 0.006）
  --set --kind <kind> --minIntervalMs <num> 修改最小 tick 间隔（毫秒）

所有改动直接写 server/neuron/schemes.js，重启服务生效。`);
