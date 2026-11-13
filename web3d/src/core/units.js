/**
 * core/units.js —— 全项目**唯一**的单位换算入口。
 *
 * 服务端口径（server/explore.js）：
 *   1px = 5m（PX_PER_METER = 5）；地图 150×93 tile，tile 16px ⇒ 世界 2400×1488px ≈ 12000m × 7440m
 *
 * 两套尺度（见 web3d/README.md §三）：
 *   World 尺度：1 世界单位 = 1px（宏观：地形带、洞位、兽群、赶路）
 *   Site 尺度 ：1 世界单位 = 1m（微观：洞内、火塘、器物、身位）
 *
 * ⛔ 别处出现 `* 5` / `/ 5` 做 px↔m 换算，一律算缺陷——只许在这里换算。
 */

export const PX_PER_METER = 5;
export const TILE_PX = 16;
export const WORLD_PX = Object.freeze({ width: 2400, height: 1488 }); // 与 server/map.json 的 pixelwidth/pixelheight 一致
export const PERSON_HEIGHT_M = 1.7; // 人形基准身高（Site 尺度）：尺度自洽的唯一标尺

/** px → 米 */
export function pxToMeters(px) {
  return px * PX_PER_METER;
}

/** 米 → px */
export function metersToPx(m) {
  return m / PX_PER_METER;
}

/**
 * 服务端 px 坐标 → World 尺度坐标（1 单位 = 1px）。
 * 服务端 y 轴朝南（y 增大 = 往南），Three.js 里南方落在 +Z，故 z = y。
 */
export function worldFromPx(x, y) {
  return { x, z: y };
}

/** World 尺度坐标 → 服务端 px */
export function pxFromWorld(wx, wz) {
  return { x: wx, y: wz };
}

/**
 * 服务端 px 坐标 → Site 尺度坐标（1 单位 = 1m），以 anchor（洞窟锚点，px）为原点。
 * 8px 的位移 ⇒ 40 个世界单位（= 40m）。这是「进洞」时唯一允许的坐标变换。
 */
export function siteFromPx(x, y, anchor) {
  if (!anchor) throw new Error('siteFromPx 需要 anchor（洞窟锚点 px 坐标）');
  return {
    x: (x - anchor.x) * PX_PER_METER,
    z: (y - anchor.y) * PX_PER_METER,
  };
}

/** Site 尺度坐标 → 服务端 px */
export function pxFromSite(sx, sz, anchor) {
  if (!anchor) throw new Error('pxFromSite 需要 anchor（洞窟锚点 px 坐标）');
  return {
    x: sx / PX_PER_METER + anchor.x,
    y: sz / PX_PER_METER + anchor.y,
  };
}

// ---------- 八方位 ----------
// 服务端只有八方位词（server/explore.js 的 DIRECTIONS），方向向量取「东=+X，南=+Z」（y 朝南）。
const COMPASS_VECTORS = Object.freeze({
  东: [1, 0],
  东南: [1, 1],
  南: [0, 1],
  西南: [-1, 1],
  西: [-1, 0],
  西北: [-1, -1],
  北: [0, -1],
  东北: [1, -1],
});

export const COMPASS_NAMES = Object.freeze(Object.keys(COMPASS_VECTORS));

/**
 * 八方位 → Three.js 绕 Y 轴的偏航角（弧度）。
 * 约定：yaw = 0 时物体朝北（-Z，与 Three.js 相机默认朝向一致）。
 *   北 → 0 · 东 → -π/2 · 南 → π · 西 → +π/2
 */
export function compassToYaw(name) {
  const v = COMPASS_VECTORS[name];
  if (!v) throw new Error(`未知方位：${name}（只接受 ${COMPASS_NAMES.join('/')}）`);
  return Math.atan2(-v[0], -v[1]);
}

/** 偏航角 → 最近的八方位词（用于把三维朝向还原成文字指令里的方位） */
export function yawToCompass(yaw) {
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  let best = null;
  for (const [name, v] of Object.entries(COMPASS_VECTORS)) {
    // ⚠️ 必须按长度归一化再比：对角向量长度是 √2，不归一会和正方向打平（北/西北、南/西南各差一半）
    const len = Math.hypot(v[0], v[1]);
    const dot = (fx * v[0] + fz * v[1]) / len;
    if (!best || dot > best.dot) best = { name, dot };
  }
  return best.name;
}

/** 方位单位向量（东=+X，南=+Z） */
export function compassVector(name) {
  const v = COMPASS_VECTORS[name];
  if (!v) throw new Error(`未知方位：${name}`);
  const len = Math.hypot(v[0], v[1]);
  return { x: v[0] / len, z: v[1] / len };
}

/** 世界 px 两点距离（px 与 米两种口径都给，方便文案按处境词取舍） */
export function distancePx(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function distanceMeters(a, b) {
  return pxToMeters(distancePx(a, b));
}
