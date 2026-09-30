// seed.js - 固定测试角色（种子角色）
// 从测试到正式版上线，ID 永不变。.data 清空后从本定义重生。

const SEED_PLAYER = {
  id: 'p_seed_0001',
  name: '燧',
  role: 'scout',
  startAgeYears: 28,   // 起始年龄（1:1 真实时间；不生小孩，直接是壮年探索者）
  x: 395, y: 415,  // 南境岩洞口
  // 初始已知：岩洞（家）+ 白山温泉（最近水源）
  marks: {
    confirmed: [
      { id: 'res_21', type: 'cave', x: 330, y: 340, name: '南境岩洞', foodState: null, recordedAt: Date.now() },
      { id: 'res_15', type: 'spring', x: 100, y: 380, name: '白山温泉', foodState: null, recordedAt: Date.now() }
    ],
    suspected: [],
    path: []
  }
};

module.exports = { SEED_PLAYER };
