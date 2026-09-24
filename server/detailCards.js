// server/detailCards.js
// F1 状态机前端详情卡（docs/06）：key → 文本块注册表
// 铁律：只讲过程和材料，不弹数值、不弹概率、不弹内部状态名（对玩家换成行为描述）。
// 文本来源：docs/06/01·02·03·04（2026-09-24，基于 v0.7.22 实现）；滚石条目按 F3/F4 无归属一拉即放修订。
'use strict';

const CARDS = {
  fire: {
    key: 'fire',
    title: '火是怎么来的',
    body: [
      '生火不是一点就着：你得先把干枝拢成一堆，蹲下来一下一下刮木取火，用火星引着绒草，磨上十来分钟，守在柴堆边，火才能真正烧起来。',
      '火要一直烧，就得一直添柴——一根枯木大约够烧上一阵子；烧完这根，柴堆里还有就自动续上，全烧尽了火才熄。'
    ],
    materials: [
      { name: '枯木', source: '枯木丛 / 直木林（捡枯枝 / 砍伐长木杆，需石斧）' }
    ],
    steps: ['拢柴', '刮木取火', '引绒草', '守堆等燃', '点燃', '添柴续火 / 烧尽复燃'],
    hint: '守着别走远；走开了柴堆散、火星引不着，柴就白费了。'
  },

  'construction.overview': {
    key: 'construction.overview',
    title: '石器时代的工事是怎么盖起来的',
    body: [
      '所有工事先「勘探」定址，再沿工序一格格推进；有的工序急不来，得按真实时间等它干完，中途还会遇上坑壁塌、伪装太薄这类变数。',
      '每项工程都就地取材：枯木、平石、藤蔓、土泥，一样都不靠外头运。'
    ],
    materials: [
      { name: '枯木', source: '枯木丛 / 直木林（捡枯枝 / 砍伐，需石斧）' },
      { name: '平石', source: '岩石 / 河床卵石滩（捡鹅卵石）' },
      { name: '藤蔓', source: '灌木丛' },
      { name: '土泥', source: '挖坑自带 / 缓坡黏地（勘探可定位）' }
    ]
  },

  'construction.big_pit': {
    key: 'construction.big_pit',
    title: '猎象陷坑',
    body: [
      '上口放宽、深近一人，坑底一侧掏窄深 T 形沟——象落坑后蹄子卡进沟里拔不直，靠自重钉在沟底尖桩上；坑口堆一圈矮围土，坑面用枯枝浮土伪装到看不出是新挖的。',
      '驱赶方向宜从高处坡把象群往这片缓地赶，踩上去就落。'
    ],
    materials: [
      { name: '枯木', source: '枯木丛 / 直木林（石斧削尖硬木桩）' },
      { name: '枯枝', source: '灌木 / 藤蔓（作伪装）' },
      { name: '土', source: '挖坑自带（堆围土）' }
    ],
    steps: ['定坑址', '挖坑（表土/深壁/T形沟）', '运土堆围', '插尖桩', '伪装坑面', '验收']
  },

  'construction.boulder': {
    key: 'construction.boulder',
    title: '猎象滚石',
    body: [
      '在够陡的上位坡备一块大圆石，用粗木支台垫起、底下留空，留最关键一根木楔；坡下拉一条韧藤触发绳。驱赶时一拉绳、抽掉木楔、支台塌、巨石轰隆隆滚下坡——制造巨响惊扰象群，不是靠砸死。',
      '这工事无主——谁站到坡上都能拉；一拉即放，不锁、不等人。拉之前要先看清坡下有没有人站着，别把活人卷进落石道。'
    ],
    materials: [
      { name: '大圆石', source: '岩石资源点 / 河床卵石滩' },
      { name: '粗木', source: '枯木丛 / 直木林（石斧）' },
      { name: '韧藤', source: '灌木丛 / 藤蔓' }
    ],
    steps: ['定坡址', '搬石上坡', '搭支台', '设触发绳', '验收'],
    hint: '拉绳前先喊一声——提醒在场的人有人动了手，也提醒坡下的人别站在落石道上。'
  },

  'construction.cache_pit': {
    key: 'construction.cache_pit',
    title: '冻窖（过冬保藏）',
    body: [
      '深挖见"常霜"的窖，窖底窖壁铺衬干草隔潮，回填压实后覆土压石封口，只留一个一臂见方的取用口——风灌不进、野兽刨不开，肉靠地温加严冬冻住防腐。'
    ],
    materials: [
      { name: '土', source: '挖坑自带' },
      { name: '干草', source: '河滩草甸 / 灌木旁（衬层）' },
      { name: '石头', source: '岩石 / 河床卵石滩（压口）' }
    ],
    steps: ['定窖址', '挖窖', '铺衬（干草）', '覆土压石封口']
  },

  'construction.smoke_trench': {
    key: 'construction.smoke_trench',
    title: '熏沟（烟火防腐）',
    body: [
      '紧邻一处点着的火塘掘浅沟，沟底砌石膛（平石铺底加半尺挡墙，炭火坐石上、热气均匀、肉不贴灰烤糊），架上横杆码肉，导烟缝隙均匀。'
    ],
    materials: [
      { name: '平石', source: '岩石 / 河床卵石滩（砌石膛）' },
      { name: '枯木', source: '枯木丛 / 直木林（横杆）' },
      { name: '火塘', source: '须先有一处点着的火（前提）' }
    ],
    steps: ['定沟址', '掘沟', '砌石膛', '架横杆', '验沟（须紧邻火塘）']
  },

  'construction.smoke_hut': {
    key: 'construction.smoke_hut',
    title: '熏房（批量熏制）',
    body: [
      '立柱入土垫石、三面编墙留门与烟口、封顶泥封覆土、内架分层熏杆——批量码肉、烟路单一，四面墙加封顶把烟关在里面。'
    ],
    materials: [
      { name: '木杆', source: '枯木丛 / 直木林（立柱/熏杆）' },
      { name: '藤蔓', source: '灌木丛（编墙）' },
      { name: '土泥', source: '缓坡黏地（封顶）' }
    ],
    steps: ['定址', '立柱', '编墙', '封顶（泥封覆土）', '架熏杆']
  },

  'construction.cave': {
    key: 'construction.cave',
    title: '半成品岩洞修缮',
    body: [
      '把现成岩洞改造成可居庇护所：清碎石、扩洞膛（壁缓收分）、支顶（木杆斜撑加垫石，防落石）、封墙（洞口矮墙垒就、留口、挡风）。完工后这洞就正式算族里的庇护所，归洞、存粮、御敌都认它。'
    ],
    materials: [
      { name: '木杆', source: '枯木丛 / 直木林（支顶）' },
      { name: '石头', source: '岩石 / 河床卵石滩（垫石/垒墙）' },
      { name: '碎石', source: '洞内自带（清运）' }
    ],
    steps: ['定洞址', '清碎石', '扩洞膛', '支顶（木杆+垫石）', '封墙（垒墙留口）']
  },

  'construction.deadfall': {
    key: 'construction.deadfall',
    title: '小型落石陷阱',
    body: [
      '择一段顺直缓坡——太平砸不动、太陡易侧翻——设石台叉桩承重，三棍倒 V 肘节释放棒加一条绊线：小兽碰线即触发落石。布好后交由陷阱状态机看管。'
    ],
    materials: [
      { name: '平石', source: '岩石 / 河床卵石滩（石台/叉桩）' },
      { name: '枯木', source: '枯木丛 / 直木林（石斧削肘节）' },
      { name: '藤蔓', source: '灌木丛（绊线）' }
    ],
    steps: ['看坡设阱', '设石台/叉桩', '肘节释放棒', '布绊线', '验收']
  },

  herd: {
    key: 'herd',
    title: '象群此刻是什么状态',
    body: [
      '它对这世界是平静、警觉、反抗还是逃逸迁徙——这决定你惊扰它要多费多少劲。',
      '它对你个人是未觉、察觉、打量、警告还是真冲——人退开它就会一步步松下来；近幼崽、挡水路、上风送气味会惹它跳级。',
      '它正在吃草、惊逃、迁徙还是去救被困的同伴——这跟对你的姿态是两回事。',
      '这一群整体是兴旺还是快要绝了——这关乎你们能不能一直猎下去。'
    ]
  },

  trap: {
    key: 'trap',
    title: '陷阱是什么状态',
    body: [
      '小型落石陷阱布好后，要么压住了猎物，要么砸空一响，要么砸伤没砸死——看坑边动静就知道该收还是该修。',
      '大型猎象陷坑被象踩过后会破相（伪装塌、坑沿乱），修一修又能复用。',
      '陷阱挂在设阱人自己的经验地图上，只有自己知道坑在哪、要不要修。'
    ],
    steps: ['布设待触发', '触发（压住 / 砸空 / 砸伤）', '破损', '修复', '复用']
  },

  ecology: {
    key: 'ecology',
    title: '这片草原的兽情',
    body: [
      '整个世界的兽群共有一条情绪线：平静、警觉、反抗、逃逸迁徙——被猎得越狠，兽群越难猎，惊扰到分割要费的次数越多。',
      '情绪高了，草原还会收缩，兽群会往新草场走——跟着它们，也许能找到新的猎场。'
    ]
  },

  death: {
    key: 'death',
    title: '受伤与性命',
    body: [
      '受伤不是一下子就死：伤重了会先进入一个"撑不撑得住"的关口，伤口按真实时间恶化。',
      '要救，就回洞里烤着火、吃饱喝足睡稳；没人救、关口熬尽，人也就去了。',
      '受了外力所伤，当时看清是谁下的手，才能说清这笔账。'
    ],
    steps: ['受伤 / 衰竭', '濒死关口', '妥善救治 → 转危为安', '或 关口耗尽 → 长眠']
  },

  hosting: {
    key: 'hosting',
    title: '歇下之后，族里人怎么替你活',
    body: [
      '你歇下后，会有族人替你接着过：去找水、找食、找火，忙完回洞里歇着；先前搁下的活计也会有人收尾。',
      '照看有多上心，看族里的规矩——宽厚的会替你张罗，冷硬的只提醒你各人自求，真饿真渴也没人替。'
    ]
  },

  tracking: {
    key: 'tracking',
    title: '长追一程象群',
    body: [
      '跟象群要耗上一整天：正午出发，午后象群往西挪，傍晚前停在一个临时采食点，日落前后落进夜栖地——这一路跟着，天黑就到地方了。',
      '饿狠了、累垮了会跟丢——撑不住就提前收手，象群已经走远，别再硬追。'
    ],
    steps: ['正午出发', '午后西移', '傍晚临时采食点', '夜栖地（日落完成）']
  },

  civilization: {
    key: 'civilization',
    title: '这年月到了哪一步',
    body: [
      '族人还处在狩猎的年代——有些念头要等世道再变一变才会出现，没到那一步，再想也做不出来。'
    ]
  },

  craft: {
    key: 'craft',
    title: '手艺会不会、熟不熟',
    body: [
      '没有"熟练度条"，只有会不会：亲手做成过一回，才算会了；做成得多了，就熟了。',
      '可以当面教给族人，但教出去的是做法，不是本事——他们得自己亲手做，才长自己的手艺。'
    ]
  },

  plaster: {
    key: 'plaster',
    title: '抹墙 · 增强施工（自家琢磨的浆）',
    body: [
      '这不是长者教的工序，是你研究出来的：把和好的浆（土泥、草筋泥或钙粉泥）一捧捧抹上洞壁、火塘壁或坑壁，手压实、缝里塞满。',
      '刚抹完的浆还湿着：压平、再晾干才结实；没干透遇上雪水会被冲开，挨着明火会烤裂——白抹一场，得再和一团浆重抹。',
      '抹完的墙谁看都认得这浆，可会不会做这浆，只有你自己知道——知识不跨角色，要别人会抹，得当面教。'
    ],
    materials: [
      { name: '砂浆', source: '和泥加工（土泥/草筋泥/钙粉泥，见「材料」）' },
      { name: '可抹对象', source: '洞壁 / 火塘壁 / 坑壁（世界坐标工事，近旁）' }
    ],
    steps: ['和泥', '抹浆', '压平', '晾干（养护）', '增强生效'],
    hint: '没干透遇雪水冲开、挨明火烤裂，都得重抹；墙是全服的墙，浆是你的手艺。'
  },

  materials: {
    key: 'materials',
    title: '泥灰灰的土方活（自家琢磨的料）',
    body: [
      '有些料不是长者教的，是过日子过出来的：河滩卵石缝里摸得出贝，草甸上割得下草筋，河边软胶泥地刨得出黏土。',
      '贝砸碎磨成细粉，掺进泥里干透会凝得像石头——这就成了钙粉泥，比单用黏土结实得多；草筋揉进泥里拉结着，干后不容易裂。',
      '冬天天冷水结冰、雪盖草甸，这些料就摸不着了，等开春再说。'
    ],
    materials: [
      { name: '贝', source: '河滩 / 泉边近水的卵石缝（拾贝）' },
      { name: '草筋', source: '河滩草甸 / 灌木旁（割草筋）' },
      { name: '黏土', source: '河边软胶泥地（取土，勘探可定位）' },
      { name: '水', source: '泉水 / 河水（和泥要近水）' }
    ],
    steps: ['摸贝', '磨钙粉', '割草筋', '取黏土', '和泥（土泥）', '掺草筋（草筋泥）', '拌钙粉（钙粉泥）']
  }
};

// 指令别名 → key（玩家口语 → 注册表）
const ALIAS = {
  '火堆': 'fire', '火': 'fire', '生火': 'fire', '点火': 'fire', '火塘': 'fire',
  '施工': 'construction.overview', '工事': 'construction.overview', '工程': 'construction.overview',
  '陷坑': 'construction.big_pit', '猎象陷坑': 'construction.big_pit', '大坑': 'construction.big_pit',
  '滚石': 'construction.boulder', '落石': 'construction.deadfall', '落石陷阱': 'construction.deadfall', '小落石': 'construction.deadfall',
  '冻窖': 'construction.cache_pit', '窖': 'construction.cache_pit', '地窖': 'construction.cache_pit',
  '熏沟': 'construction.smoke_trench', '熏房': 'construction.smoke_hut',
  '岩洞': 'construction.cave', '洞穴': 'construction.cave', '修缮': 'construction.cave',
  '象群': 'herd', '大象': 'herd', '猛犸': 'herd',
  '陷阱': 'trap', '兽夹': 'trap',
  '生态': 'ecology', '情绪': 'ecology', '兽情': 'ecology',
  '死亡': 'death', '濒死': 'death', '受伤': 'death', '性命': 'death',
  '托管': 'hosting', '歇下': 'hosting', '族人代劳': 'hosting',
  '追踪': 'tracking', '跟踪': 'tracking', '尾随': 'tracking',
  '文明': 'civilization', '时代': 'civilization', '年月': 'civilization',
  '工艺': 'craft', '手艺': 'craft', '打制': 'craft', '学习': 'craft',
  '材料': 'materials', '土方': 'materials', '泥灰': 'materials', '混凝土': 'materials', '增强料': 'materials',
  '抹墙': 'plaster', '砌面': 'plaster', '筑火塘壁': 'plaster', '抹浆': 'plaster', '增强施工': 'plaster'
};

function detailCard(name) {
  const key = (ALIAS[name] || ALIAS[name.trim && name.trim()] || name);
  const card = CARDS[key];
  if (!card) return null;
  return card;
}

function cardNames() {
  return Object.keys(CARDS).map(k => CARDS[k].title).join('、');
}

module.exports = { CARDS, ALIAS, detailCard, cardNames };
