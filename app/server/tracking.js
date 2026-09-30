// tracking.js - 长期跟踪象群（1:1 真实时间）
// 复用现有侦查理念：普通玩家给结论，追踪者(scout)给原始观测，结论自行判断。
// 不引入背包：用 life.hunger（越高越饱）代表"是否带足了干粮"。
// 短侦查（观察兽迹/瞭望）不受饥饿限制；只有长期跟踪才持续耗饱腹、耗疲劳。

const HUNGER_STARVE = 10;   // 饱腹低于此 → 强制中断
const HUNGER_REFUSE = 20;   // 低于此拒绝启动长跟踪（该带食物了）
const FATIGUE_LIMIT = 85;

// 阶段时间线（真实小时）。终点≈4.1h，象群偶发停留可拉长到 ~7.8h。
const STAGES = [
  {
    atH: 0,
    plain: '太阳高悬，影子缩在脚下。河谷水边，猛犸象群正在饮水。你伏低身子，开始远远跟着。',
    scout: [
      '【跟踪开始｜正午】',
      '光照：日头正中，影子极短',
      '目标：水边厚皮兽群，约5头，含1头较小个体', // digit-ok: scout 双档原始观测（铁律 3：头数读数）
      '距离：约260m，河谷无遮挡', // digit-ok: scout 双档原始观测（铁律 3：目测距离）
      '风向：南风，气息向北——你在北侧，暂未暴露',
      '> 持续潜行跟踪，定期复查兽迹与风向'
    ]
  },
  {
    atH: 1,
    plain: '太阳西偏，影子向东拉长。象群饮完水，开始缓缓向西北移动。你远远缀着。',
    scout: [
      '【跟踪进行｜午后】',
      '光照：太阳西斜，影子向东延伸',
      '蹄迹方向：西北；行进：低速漫游，边走边采食',
      '群体：成年在外围，亚成在群内',
      '距离：约190m；粪便新鲜，痕迹连续', // digit-ok: scout 双档原始观测（铁律 3：目测距离）
      '> 风向若变，立刻停步——顺风即暴露'
    ]
  },
  {
    atH: 3,
    plain: '太阳已偏西很久。象群在一片灌丛停下啃食，暂时不走了。',
    scout: [
      '【跟踪进行｜傍晚前】',
      '光照：夕阳，影子很长',
      '象群：停止移动，原地采食',
      '地形：西侧有乱石堆，可作隐蔽观察点',
      '兽迹：新旧重叠，这里是临时采食点，不是夜栖地',
      '> 停留时长无法断定，继续等'
    ]
  },
  {
    atH: 4.2,
    plain: '太阳贴近地平线，影子拉得极长。象群走进西北背风坡林地，聚在一起停下——这里是它们夜间栖息的地方。',
    scout: [
      '【跟踪完成｜日落】',
      '光照：落日，长阴影',
      '地形：背风缓坡林地，灌木密集',
      '兽迹：大量重叠旧蹄印、粪便堆积',
      '群体：聚拢休息，成年外围警戒',
      '> 据全程观测：此处为象群夜栖领地，自行在地图上标记'
    ],
    done: true
  }
];

function startTrack(player) {
  const L = player.life;
  if (L.fatigue > FATIGUE_LIMIT) {
    return { ok: false, error: '你已经疲惫不堪，没法跟这么久，先歇一晚。' };
  }
  if (L.hunger < HUNGER_REFUSE) {
    if (player.role === 'scout') {
      return { ok: false, scoutErr: true, text:
        `【生理状态观测】\n饱腹度偏低（${Math.round(L.hunger)}），距空腹极限尚有约${Math.round(L.hunger / 100 * 24)}小时。\n连续数小时潜行跟踪会迅速透支，建议先进食/带足肉再动身。\n（短侦查如"观察兽迹""瞭望"仍可使用）` };
    }
    return { ok: false, text: '你腹中空空，撑不起几小时的长途跟踪。先吃点东西再来。（单次观察、瞭望不受影响）' };
  }
  player.tracking = { startedAt: Date.now(), nextStage: 0, done: false };
  return {
    ok: true,
    message: player.role === 'scout'
      ? '你伏低身形，远远缀上象群——开始持续跟踪，定期复查踪迹与风向。'
      : '你压着脚步，远远跟着水边那群象，慢慢往西北去了。'
  };
}

function stopTrack(player, reason) {
  player.tracking = null;
  return reason || '你停下脚步，结束了跟踪。';
}

/**
 * 主循环每 5s 调用；返回要推给该玩家的事件数组。
 * @returns {Array<{player, text, cls}>}
 */
function tickTracking(players) {
  const out = [];
  for (const p of players) {
    const t = p.tracking;
    if (!t || t.done) continue;
    const L = p.life;
    const hours = (Date.now() - t.startedAt) / 3600000;

    // 持续耗疲劳；饱腹由 life.tick 随真实时间自然下降，这里只在过低时预警/中断
    L.fatigue = Math.min(100, L.fatigue + 0.08);
    if (L.hunger < HUNGER_STARVE || L.fatigue >= 100) {
      p.tracking = null;
      out.push({
        player: p,
        text: p.role === 'scout'
          ? `【跟踪中断｜生理预警】\n饱腹度${Math.round(L.hunger)}，已临近空腹极限。\n你体能枯竭，潜行难以为继——象群远去，蹄印渐淡。`
          : '长时间水米未进，你眼前一黑，再也跟不住，象群消失在林地间。',
        cls: 'notice'
      });
      continue;
    }

    // 到达下一阶段？
    const stage = STAGES[t.nextStage];
    if (stage && hours >= stage.atH) {
      const isScout = p.role === 'scout';
      let mark = null;
      // 跟踪完成：夜栖地写入该角色私有地图
      if (stage.done) {
        mark = {
          id: `roost_${p.id}_${Date.now()}`,
          type: 'landmark',
          x: Math.max(0, Math.min(800, p.x - 70)),
          y: Math.max(0, Math.min(496, p.y - 45)),
          name: '象群夜栖地'
        };
      }
      const lines = isScout ? stage.scout.slice() : [stage.plain];
      if (stage.done) {
        lines.push('—— 夜栖地已刻入你的经验地图（仅你可见）——');
        lines.push('重要：这些观测和地图标记只属于你，别人看不到；建议截图保存。');
      }
      out.push({ player: p, text: lines.join('\n'), cls: 'scout', mark });
      p.tracking.nextStage += 1;
      if (stage.done) p.tracking.done = true;
    }
  }
  return out;
}

module.exports = { startTrack, stopTrack, tickTracking, HUNGER_REFUSE };
