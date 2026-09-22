// ai.js - AI 内容生成通道
// 1) 编年史记：OpenAI 兼容 LLM（环境变量可配置，豆包/火山方舟/DeepSeek/OpenAI 均可），
//    无 API key 时降级为基于真实复盘数据的编年体模板生成（非通用套话）。
// 2) 四格岩画漫画：调用文生图 API（默认 trae text_to_image），下载为本地文件；
//    失败时降级为 SVG 岩画占位图。
//
// 环境变量：
//   LLM_BASE_URL  OpenAI 兼容服务地址（如 https://ark.cn-beijing.volces.com/api/v3）
//   LLM_API_KEY   API 密钥
//   LLM_MODEL     模型名（如 doubao-seed-1-6 / gpt-4o-mini）
//   IMAGE_API_URL 文生图接口（默认 trae text_to_image，{prompt}/{image_size} 占位）

const fs = require('fs');
const path = require('path');

// ============ 配置 ============
const LLM_BASE_URL = process.env.LLM_BASE_URL || '';
const LLM_API_KEY = process.env.LLM_API_KEY || '';
const LLM_MODEL = process.env.LLM_MODEL || '';
const IMAGE_API_URL = process.env.IMAGE_API_URL ||
  'https://trae-api-cn.mchost.guru/api/ide/v1/text_to_image?prompt={prompt}&image_size=square_hd';
const IMAGE_TIMEOUT_MS = 60000; // 单图生成超时 60s

function llmEnabled() {
  return Boolean(LLM_BASE_URL && LLM_API_KEY && LLM_MODEL);
}

// ============ 编年史记：LLM 通道 ============
/**
 * 调用 OpenAI 兼容 chat/completions，要求严格输出 JSON
 * @returns {Promise<{zh:string, en:string}>}
 */
async function callLlmChronicle(replay, expeditionNo) {
  const memberLine = replay.members
    .map(m => `${m.name}（${m.kind === 'bot' ? 'AI' : '玩家'}·${m.roleName}）`).join('、');
  // digit-ok: 内部 LLM prompt（编年史生成用），不发给玩家
  const userPrompt = `你是旧石器时代岩画文明的编年史官。根据以下围猎对局复盘数据，撰写一篇编年体史记。
要求：
1. 克制、写实、无华丽修饰，贴合远古岩画叙事质感，不出现现代词汇；
2. 输出严格 JSON：{"zh":"中文正文","en":"英文正文"}，不要输出任何其他内容；
3. 中文正文 150-250 字，时序涵盖：侦查寻迹→陷阱筹备与伪装→惊扰对峙→分割收官；
4. 必须自然嵌入真实参与者名字与角色：${memberLine}；
5. 必须提及象群规模 ${replay.herd.size} 头、最终状态「${replay.herd.finalState === 'split' ? '被分割' : replay.herd.finalState}」；
6. 中文以固定前缀开头：【纪年：39000BP，荒原第${expeditionNo}次远征】；
7. 中文收尾必须含：小队以协作之力对抗冻土荒原绝境，于磐石之上留存新的生存痕迹，改写这片土地的远古过往。
8. 英文为对应翻译，文风庄重写实，以 "Chronicle: 39000 BP, Expedition No.${expeditionNo} of the Waste" 开头。

复盘 JSON：
${JSON.stringify({
    result: replay.result,
    durationSec: replay.durationSec,
    members: replay.members,
    herd: replay.herd,
    highlights: replay.highlights,
    tracksFound: replay.stages.scout.tracksFound,
    trapsArmed: replay.stages.prepare.trapsArmed,
    camouflage: replay.stages.prepare.camouflage,
    startleCount: replay.stages.confront.startleCount
  })}`;

  const resp = await fetch(`${LLM_BASE_URL.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${LLM_API_KEY}`
    },
    body: JSON.stringify({
      model: LLM_MODEL,
      messages: [
        { role: 'system', content: '你是史前编年史官，只输出 JSON，不要输出 markdown 代码块。' },
        { role: 'user', content: userPrompt }
      ],
      temperature: 0.7,
      response_format: { type: 'json_object' }
    }),
    signal: AbortSignal.timeout(60000)
  });
  if (!resp.ok) {
    const t = await resp.text().catch(() => '');
    throw new Error(`LLM HTTP ${resp.status}: ${t.slice(0, 200)}`);
  }
  const data = await resp.json();
  const content = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!content) throw new Error('LLM 返回内容为空');
  // 兼容模型仍可能包 ```json 代码块
  const cleaned = content.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const parsed = JSON.parse(cleaned);
  if (!parsed.zh || !parsed.en) throw new Error('LLM JSON 缺少 zh/en 字段');
  return { zh: String(parsed.zh), en: String(parsed.en) };
}

// ============ 编年史记：模板降级通道 ============
// 基于真实复盘数据生成，嵌入参与者/规模/时长/亮点，非通用套话
function templateChronicle(replay, expeditionNo) {
  const names = replay.members.map(m => m.name);
  const roleOf = (role) => replay.members.filter(m => m.role === role).map(m => m.name);
  const scouts = roleOf('scout');
  const crafters = roleOf('crafter');
  const spearers = roleOf('spearer');
  const leaders = roleOf('leader');
  const minutes = replay.durationSec != null ? Math.max(1, Math.round(replay.durationSec / 60)) : null;

  // digit-ok: 编年史归档正文（模板降级通道）——非实时玩家回话；体例本就是"纪年 / 人数 / 历时"的史记报告
  const zhParts = [];
  zhParts.push(`【纪年：39000BP，荒原第${expeditionNo}次远征】`);
  zhParts.push(`${replay.memberCount} 人小队 ${names.join('、')}，于凛冬踏入蒙古至吉林冻土荒原，寻 ${replay.herd.size} 头猛犸象群而求生。`);
  zhParts.push(`开局之刻，${scouts.length ? scouts.join('、') + ' 循冻土足印辨兽群南迁之路' : '小队循冻土足印辨兽群南迁之路'}，凡 ${replay.stages.scout.tracksFound} 探其迹，确认新鲜足迹，象群不远。`);
  zhParts.push(`继而筹备布局，${crafters.length ? crafters.join('、') + ' 率族人于兽道开挖陷阱、覆枝伪装' : '族人于兽道开挖陷阱、覆枝伪装'}，凡布陷阱 ${replay.stages.prepare.trapsArmed} 处、伪装 ${replay.stages.prepare.camouflage} 回，静候巨兽。`);
  zhParts.push(`对峙之时，小队 ${replay.stages.confront.startleCount} 度逼近惊扰，象群由平静而警觉，由警觉而慌乱，终致兽群阵脚大乱、被分割而南奔。${spearers.length ? '矛手 ' + spearers.join('、') + ' 于坑侧临阵收网' : '族人于坑侧临阵收网'}，${leaders.length ? '首领 ' + leaders.join('、') + ' 调度合围，' : ''}陷阱轰然触发。`);
  zhParts.push(`此役历时约 ${minutes} 分钟，小队得肉食与骨材以度寒冬，无一人折损。小队以协作之力对抗冻土荒原绝境，于磐石之上留存新的生存痕迹，改写这片土地的远古过往。`);
  const zh = zhParts.join('');

  const enParts = [];
  enParts.push(`Chronicle: 39000 BP, Expedition No.${expeditionNo} of the Waste.`);
  enParts.push(`A band of ${replay.memberCount} — ${names.join(', ')} — ventured into the frozen tundra between ancient Mongolia and Jilin, hunting a herd of ${replay.herd.size} mammoths for survival.`);
  enParts.push(`In the opening, ${scouts.length ? scouts.join(' and ') + ' traced the great round prints along the frost' : 'the band traced the great round prints along the frost'}, confirming ${replay.stages.scout.tracksFound} fresh tracks where the herd had lately passed.`);
  enParts.push(`Then came preparation: pit traps were dug along the game path and veiled with cut branches — ${replay.stages.prepare.trapsArmed} trap armed, ${replay.stages.prepare.camouflage} camouflage laid — and the band lay in wait.`);
  enParts.push(`At the standoff they closed in and startled the herd three times; calm turned to alert, alert to panic, until the great beasts broke and were split southward. ${spearers.length ? 'Spearers ' + spearers.join(' and ') + ' closed the net beside the pit; ' : ''}the trap was sprung.`);
  enParts.push(`The hunt took roughly ${minutes} minutes. Meat, bone and hide would carry the band through winter, and none were lost. By cooperation alone they withstood the dead cold of the waste, and upon the living stone they pressed a new mark of survival — rewriting the deep past of this land.`);
  const en = enParts.join(' ');

  return { zh, en };
}

/**
 * 生成编年史记（LLM 优先，失败自动降级模板）
 * @returns {Promise<{zh:string, en:string, source:'llm'|'template'}>}
 */
async function generateChronicle(replay, expeditionNo) {
  if (llmEnabled()) {
    try {
      const r = await callLlmChronicle(replay, expeditionNo);
      console.log(`[ai] LLM 史记生成成功（expedition=${expeditionNo}）`);
      return { ...r, source: 'llm' };
    } catch (err) {
      console.warn(`[ai] LLM 生成失败，降级模板：${err.message}`);
    }
  }
  return { ...templateChronicle(replay, expeditionNo), source: 'template' };
}

// ============ 四格分镜 prompt ============
// 固定岩画美术风格前缀（英文 prompt 对文生图模型更稳定）
const STYLE_PREFIX = 'Prehistoric cave painting mural on cracked rock wall, ochre red, charcoal black and earth yellow mineral pigments, rough hand-painted petroglyph lines, silhouetted primitive humans and woolly mammoths, Upper Paleolithic tundra, muted earthy color palette, ancient rock art texture, no text, no letters, no words, no modern objects, no bright neon colors, vertical composition';

// 四格固定分镜定义（caption 用于前端图例与可访问性）
const PANELS = [
  {
    key: 'scout',
    captionZh: '第一格 · 荒原侦查·寻迹',
    captionEn: 'Panel I · Scouting the Waste',
    scene: 'a small band of five primitive humans in animal hides walking across a vast frozen snow-dusted tundra, crouching to examine enormous fresh mammoth footprints in the frost, a distant herd of woolly mammoths on the northern plateau, cold wind, low sun'
  },
  {
    key: 'prepare',
    captionZh: '第二格 · 地形改造·设伏',
    captionEn: 'Panel II · Reshaping the Land',
    scene: 'tribe members cooperating in division of labor, digging a deep pit trap along a game path with wooden digging sticks, dragging branches to camouflage the pit, crafting stone-tipped spears, a work camp on the tundra'
  },
  {
    key: 'confront',
    captionZh: '第三格 · 博弈惊扰·对峙',
    captionEn: 'Panel III · Startling the Herd',
    scene: 'tense dramatic standoff, primitive hunters waving firebrands to startle a herd of giant woolly mammoths, the mammoths alert and agitated forming a defensive circle with raised trunks, humans small against the massive beasts, oppressive confrontation'
  },
  {
    key: 'finale',
    captionZh: '第四格 · 狩猎收官·存续',
    captionEn: 'Panel IV · The Kill and the Mark',
    scene: 'successful mammoth hunt finale, the herd split and fleeing south, one woolly mammoth fallen into a camouflaged pit trap, the tribe gathering meat and supplies at dawn, an ochre handprint newly pressed onto a rock wall in the foreground'
  }
];

/**
 * 根据复盘数据构建 4 个分镜（含结合本局信息的 prompt）
 * @returns {Array<{key,captionZh,captionEn,prompt}>}
 */
function buildComicPanels(replay) {
  // 本局特有信息注入（保证内容唯一性）：参与者名字以岩壁刻痕的意象不直接入画，
  // 用象群规模、足迹数、陷阱数等真实数据微调场景描述
  const herdSize = replay.herd.size || 5;
  return PANELS.map((p, i) => {
    const detail = i === 0
      ? ` exactly ${replay.stages.scout.tracksFound || 2} footprint marks examined, herd of ${herdSize} mammoths`
      : i === 1
        ? ` ${replay.stages.prepare.trapsArmed || 1} pit trap, tundra terrain of ancient Mongolia to Jilin`
        : i === 2
          ? ` herd of ${herdSize} mammoths, the third startle, panel sequence ${i + 1} of 4`
          : ` successful split hunt, supplies gathered, the closing panel of a four-panel sequence`;
    return {
      key: p.key,
      captionZh: p.captionZh,
      captionEn: p.captionEn,
      prompt: `${STYLE_PREFIX}, ${p.scene}${detail}`
    };
  });
}

// ============ 文生图下载 ============
/**
 * 调用文生图 API 并保存到 outPath
 * 响应兼容：直接图片二进制 / JSON 含 url / JSON 含 b64_json
 * @returns {Promise<{ok:boolean, ext?:string, error?:string}>}
 */
async function fetchPanelImage(prompt, outPathNoExt) {
  const url = IMAGE_API_URL
    .replace('{prompt}', encodeURIComponent(prompt))
    .replace('{image_size}', 'square_hd');
  try {
    const resp = await fetch(url, { signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS) });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const contentType = resp.headers.get('content-type') || '';

    // 1) 直接返回图片
    if (contentType.startsWith('image/')) {
      const buf = Buffer.from(await resp.arrayBuffer());
      const ext = contentType.includes('png') ? 'png' : (contentType.includes('webp') ? 'webp' : 'jpg');
      fs.writeFileSync(`${outPathNoExt}.${ext}`, buf);
      return { ok: true, ext };
    }

    // 2) JSON：尝试常见字段
    const data = await resp.json().catch(() => null);
    if (data) {
      const nested = data.data || data;
      const imgUrl = nested.url || nested.image_url || nested.imageUrl || (Array.isArray(nested) && nested[0] && nested[0].url);
      if (imgUrl) {
        const r2 = await fetch(imgUrl, { signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS) });
        if (!r2.ok) throw new Error(`图片二次下载 HTTP ${r2.status}`);
        const ct2 = r2.headers.get('content-type') || 'image/png';
        const buf = Buffer.from(await r2.arrayBuffer());
        const ext = ct2.includes('webp') ? 'webp' : (ct2.includes('jpeg') || ct2.includes('jpg') ? 'jpg' : 'png');
        fs.writeFileSync(`${outPathNoExt}.${ext}`, buf);
        return { ok: true, ext };
      }
      const b64 = nested.b64_json || (Array.isArray(nested) && nested[0] && nested[0].b64_json);
      if (b64) {
        fs.writeFileSync(`${outPathNoExt}.png`, Buffer.from(b64, 'base64'));
        return { ok: true, ext: 'png' };
      }
    }
    throw new Error('无法识别的文生图响应格式');
  } catch (err) {
    // 降级：写 SVG 岩画占位图
    writePlaceholderSvg(`${outPathNoExt}.svg`, err.message);
    console.warn(`[ai] 文生图失败，使用占位图：${err.message}`);
    return { ok: false, ext: 'svg', error: err.message };
  }
}

// SVG 岩画风格占位图（龟裂岩壁底色 + 赭石手绘图形 + 分镜标题）
function writePlaceholderSvg(outPath, errorMsg) {
  const label = '荒原刻痕 · 待生成';
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800" viewBox="0 0 800 800">
  <defs>
    <linearGradient id="rock" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#2B2622"/>
      <stop offset="1" stop-color="#3A2F23"/>
    </linearGradient>
  </defs>
  <rect width="800" height="800" fill="url(#rock)"/>
  <g stroke="#6E3B2E" stroke-width="2" fill="none" opacity="0.55">
    <path d="M40 120 L260 90 L320 200 L120 240 Z"/>
    <path d="M520 80 L760 140 L700 300 L500 260 Z"/>
    <path d="M180 480 L420 440 L480 620 L200 660 Z"/>
    <path d="M560 500 L740 540 L700 700 L540 680 Z"/>
  </g>
  <g fill="#B89770" opacity="0.85">
    <circle cx="400" cy="360" r="14"/>
    <path d="M400 380 L380 470 M400 380 L424 470 M400 400 L360 430 M400 400 L444 428" stroke="#B89770" stroke-width="10" stroke-linecap="round"/>
  </g>
  <g fill="#8A3B2E" opacity="0.9">
    <ellipse cx="260" cy="560" rx="60" ry="34"/>
    <circle cx="212" cy="530" r="20"/>
    <path d="M198 514 q-14 -40 10 -56 M226 514 q14 -40 -10 -56" stroke="#8A3B2E" stroke-width="8" fill="none"/>
  </g>
  <text x="400" y="730" text-anchor="middle" font-family="serif" font-size="34" fill="#C8B89E">${label}</text>
  <text x="400" y="766" text-anchor="middle" font-family="sans-serif" font-size="16" fill="#8B8170">image api unavailable</text>
</svg>`;
  fs.writeFileSync(outPath, svg, 'utf-8');
}

module.exports = {
  llmEnabled,
  generateChronicle,
  buildComicPanels,
  fetchPanelImage,
  STYLE_PREFIX,
  PANELS
};
