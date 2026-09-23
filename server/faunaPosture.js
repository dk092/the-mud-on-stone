'use strict';
// faunaPosture.js —— 象群对人的「姿态阶梯」（态度层，与 mode 行为层正交）
//   （自 fauna.js 第 2052-2166 行整段搬出；fauna.js 切分 · 第 2 刀，2026-09-24）
//
// 【为什么切得动】probeHerd / describePosture / resolveCharge 在 fauna.js 内**零内部调用者**
//   ——各只出现 2 次（定义 + 导出表）；调用方走 fauna.probeHerd 这些，导出面一个字段都没变。
//   ⚠️ 姿态阶梯的**内部机制**（windFrom / noticeRange / chargeRedlines / updateAwareness …）
//      互相咬得很紧，本刀一块都没动 —— 它们全部留在 fauna.js。
//
// 【依赖注入】本模块**不 require fauna**（会成环）。5 件全由 fauna.js 注入，都在注入点之前声明：
//   state(133 const) / save(241 fn) / POSTURE_ORDER(1872) / POSTURE_RETREAT(1873) / POSTURE_NAMES(1874)。


module.exports = function createFaunaPosture(deps) {
  const { state, save, POSTURE_ORDER, POSTURE_RETREAT, POSTURE_NAMES } = deps;
function probeHerd(herdId, opts = {}) {
  const h = state.herds.find(x => x.id === herdId);
  if (!h || h.kind !== 'mammoth' || h.status === 'gone') return { ok: false };
  const now = opts.now || Date.now();
  if (!h.posture) { h.posture = 'unaware'; h.postureAt = now; }
  const i = POSTURE_ORDER.indexOf(h.posture);
  const cap = POSTURE_ORDER.indexOf('warning');   // 封顶 warning（佯攻），不直达 charging（真冲）
  const stepped = Math.min(i + 1, cap);
  if (stepped !== i) {
    h.posture = POSTURE_ORDER[stepped];
    h.postureAt = now;
    save();
  }
  return { ok: true, posture: h.posture, advanced: stepped !== i };
}

/** 象群当前姿态的可观察信号（双档：scout 看细节，member 给直白判断） */
function describePosture(h, role = 'member') {
  // 容错：既可传兽群对象，也可直接传姿态名（如 'warning'）——传字符串时不得改动任何状态
  const p = (typeof h === 'string') ? h : ((h && h.posture) || 'unaware');
  const scout = {
    unaware:    ['象群照常采食、甩尾，偶有低沉的腹音互相招呼——没有朝你这边。'],
    noticing:   ['采食停了。几头抬起头，耳朵张开，长鼻举起朝你这边嗅。', '风把你的气味送过去了。'],
    assessing:  ['一头母象朝你踱了几步又停住，前蹄在原地前后倒腾。', '有象大声折下枯枝、扬起尘土——这是拿不定主意，还没决定打还是走。'],
    warning:    ['耳朵整个张开、站得极高，鼻子甩得啪啪响。', '它低吼一声，朝你冲了几步——到跟前猛地刹住，又退回去。', '这是佯攻：它在请你走开。注意：佯攻时它耳朵是张开的、还在叫。'],
    charging:   ['它不出声了。耳朵紧紧贴向后脑，长鼻向内卷起护住，头压得很低——直直冲着你来。', '这不是吓唬。佯攻会张耳吼叫，真攻是沉默的。'],
    retreating: ['成年象把幼象拢到中间，掉头朝反方向走开——它们选择不惹你。']
  }[p] || ['你看不出它在想什么。'];
  const member = {
    unaware:    ['象群没注意到你，自顾自地吃。'],
    noticing:   ['象群好像闻到什么了，都抬起头朝你这边看。'],
    assessing:  ['有几头象在朝你这边挪，又犹犹豫豫地停下——它们拿不定主意。这时候退开最好。'],
    warning:    ['一头大象冲你吼叫、扬起尘土，冲了两步又猛地停住——它是在赶你走。再不走就要出事了。'],
    charging:   ['它闷着头直冲过来，一声不吭，耳朵紧贴着脑袋——这次是真的。'],
    retreating: ['象群把小的护在中间，掉头走了——不打算跟你计较。']
  }[p] || ['你看不出它在想什么。'];
  return { posture: p, name: POSTURE_NAMES[p] || p, lines: role === 'scout' ? scout : member };
}

/**
 * 玩家面对 warning / charging 的应对结算（依据：转身逃跑＝屈服信号，会招来穷追；
 * 站定正对并发出巨响宣告不怕，反倒可能逼退佯攻）
 * @param {string} herdId
 * @param {'retreat'|'hold'|'flee'} choice
 */
function resolveCharge(herdId, choice, now = Date.now()) {
  const h = state.herds.find(x => x.id === herdId);
  if (!h) return { ok: false, error: '附近没有那群象了。' };
  const p = h.posture || 'unaware';
  if (p !== 'warning' && p !== 'charging') {
    return { ok: false, error: '象群并没有冲着你来——你不需要做什么。' };
  }
  const wasCharging = p === 'charging';
  let damage = 0, posture, title, lines;

  if (choice === 'flee') {
    // 转身就跑＝屈服 → 追击。最差选项。
    damage = wasCharging ? 34 : 18;
    posture = 'charging';
    title = '【转身就跑】';
    lines = [
      '你扭头就跑——身后地面震得发麻。',
      '跑是认输的意思。它追上来了，长牙一挑，你整个人被掀得飞出去，重重摔在冻土上。',
      '等你爬起来，它已经停下了——它不要你的命，只要你滚远点。'
    ];
  } else if (choice === 'hold') {
    // 站住 + 大吼：宣告不怕。可能逼退，也可能彻底激怒
    if (Math.random() < (wasCharging ? 0.35 : 0.65)) {
      posture = POSTURE_RETREAT;
      damage = 0;
      title = '【站住大吼】';
      lines = [
        '你没动。迎着它，把嗓子里的气全吼了出去——声音在荒原上炸开。',
        '它在离你几步的地方刹住，耳朵张了一下，又收回去。',
        '它掉头了。成年象把幼象拢到中间，慢慢走开——你赌赢了这一回。'
      ];
    } else {
      posture = 'charging';
      damage = wasCharging ? 26 : 14;
      title = '【站住大吼】';
      lines = [
        '你没动，扯着嗓子朝它吼。',
        '它根本没停。肩膀一沉，重重撞在你身上——你被撞飞出去，肋骨处一阵剧痛。',
        '它没再补第二下，甩了甩鼻子走开了。'
      ];
    }
  } else {
    // retreat：慢慢退开。大概率安全，但不是百分之百
    if (Math.random() < 0.85) {
      posture = 'assessing';
      damage = 0;
      title = '【慢慢退开】';
      lines = [
        '你压着步子，眼睛不离它，一步一步往后退。',
        '它盯着你看了很久，耳朵慢慢放下来，重新低头去掀冻土。',
        '你退远了。它没追。'
      ];
    } else {
      posture = 'warning';
      damage = 8;
      title = '【慢慢退开】';
      lines = [
        '你往后退，脚下一滑踩碎了枯枝——啪的一声。',
        '它猛地转过来，鼻子一甩扫在你肩上，你踉跄着跌坐在地。',
        '它没追上来，只是又冲你扬了扬耳朵。'
      ];
    }
  }

  h.posture = posture;
  h.postureAt = now;
  if (posture !== 'charging') h.chargeWhy = null;
  save();
  return { ok: true, posture, postureName: POSTURE_NAMES[posture], wasCharging, damage, title, lines };
}
  return { probeHerd, describePosture, resolveCharge };
};
