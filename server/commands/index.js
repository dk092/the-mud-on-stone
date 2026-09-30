// server/commands/index.js
// 指令模块汇总入口：每组导出 dispatch(raw, playerId, worldRef) → result|null
// world.js command() 按数组顺序依次调用，不匹配返回 null 则继续走自身硬编码分支
'use strict';

const smoke = require('./smoke');
const transport = require('./transport');
const hunt = require('./hunt');
const scavenge = require('./scavenge'); // H6 捡食：就地生啃自然死尸（docs/03 §四）
const haul = require('./haul');
const craft = require('./craft');
const learn = require('./learn');
const elderCmd = require('./elder');   // 「请教 …」——族中长者的教学入口（与 learn 同族：都是"学艺"）
const scout = require('./scout');
const larder = require('./larder');
const hosting = require('./hosting');
const state = require('./state');
const trap = require('./trap');
const conflict = require('./conflict');
const medical = require('./medical');
const repair = require('./repair');
const defense = require('./defense');
const enhance = require('./enhance');   // F6 增强材料：拾贝/割草/取土/磨粉/和泥（玩家自己琢磨）
const detail = require('./detail');     // F1 状态机详情卡：查看详情 <火堆/施工/象群/…>（docs/06）
const landmark = require('./landmark'); // F10 地标坐标：查看地标（docs/10/04）
const research = require('./research'); // F7 私有技能：研究 <做法> / 教 <技能名>（docs/07）
const exp = require('./export'); // F5 编年史视频化：导出视频 [编号]（docs/11 F5）
const plaster = require('./plaster'); // G1 plaster 增强施工：抹墙/砌面/筑火塘壁（docs/12）

// 顺序：高频常用 → 低频运维 → 医疗/维修 → 营地防御 → 冲突（最后匹配，避免覆盖）
//   learn 紧跟在 craft 后：`教 / 观摩 / 试做 / 停止教学` 与打制同族，且不与其他组抢字头
//   elderCmd 紧跟 learn：`请教 …` 是"向 NPC 学"，与"向族人学"同一族语义，同样不抢别人的字头
module.exports = [smoke, transport, hunt, scavenge, haul, craft, learn, elderCmd, scout, larder, hosting, state, trap, medical, repair, defense, conflict, enhance, detail, landmark, research, exp, plaster];
