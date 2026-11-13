/**
 * preview/scene.js —— 「原始人的家」M0 骨架（离线、不接服务端）。
 *
 * 目的只有一个：**验尺度、验光、验气质**。
 * 洞厅按 Site 尺度重建（1 世界单位 = 1 米），洞在世界上是哪一处、多大，全交给 units.js，
 * 这里只负责「一间能住人的屋子长什么样」。
 *
 * ⛔ 本文件不产生任何玩法判定；不读存档；不连 socket。
 */
import * as THREE from '../vendor/three/three.module.min.js';
import { PERSON_HEIGHT_M } from '../src/core/units.js';

// ---------- 洞厅尺寸（米）----------
const CAVE = {
  id: 'home-01',        // 将来由 shelter.id 决定（差异化视觉都从这里派生）
  floorW: 16,           // 东西向
  floorD: 19,           // 南北向
  radius: 9.5,          // 岩壁圆弧半径（圆心即洞厅中心）
  wallH: 9,
  mouthHalfAngle: 0.22, // 南侧开口半角（≈4 米宽的门；原始人洞口本就窄）
  hearthZ: 2.0,         // 火塘在中心偏南
};
const SHADOWS = false;  // 阴影是可选档：低端设备一键关（README §九 性能预算）

// ---------- 确定性随机（同一个洞 id 每次看到同一间屋子）----------
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function seedFrom(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
const rnd = mulberry32(seedFrom(CAVE.id));

// ---------- 渲染器 ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = SHADOWS;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0f0d0b);

// ---------- 相机：固定专属机位（低机位仰角，能同时看到火塘、睡铺与北壁岩画）----------
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.05, 200);
camera.position.set(-5.2, 2.35, CAVE.hearthZ + 5.0);
camera.lookAt(0, 0.9, CAVE.hearthZ - 1.4);

// ---------- 材质 ----------
const M = {
  soil: new THREE.MeshStandardMaterial({ color: 0x342c24, roughness: 0.98, metalness: 0 }),
  rock: new THREE.MeshStandardMaterial({ color: 0x4a4238, roughness: 0.95, metalness: 0, flatShading: true }),
  rockDark: new THREE.MeshStandardMaterial({ color: 0x35302a, roughness: 1, metalness: 0, flatShading: true }),
  straw: new THREE.MeshStandardMaterial({ color: 0x6d5b39, roughness: 1, metalness: 0 }),
  hide: new THREE.MeshStandardMaterial({ color: 0x5b4a38, roughness: 1, metalness: 0 }),
  ash: new THREE.MeshBasicMaterial({ color: 0x2b2621 }),
  ember: new THREE.MeshBasicMaterial({ color: 0xff4a12, transparent: true, opacity: 0.45, depthWrite: false }),
  flame: new THREE.MeshBasicMaterial({ color: 0xffa04a, transparent: true, opacity: 0.62, blending: THREE.AdditiveBlending, depthWrite: false }),
  skin: new THREE.MeshStandardMaterial({ color: 0x8a6a4e, roughness: 0.9 }),
  smoke: new THREE.MeshBasicMaterial({ color: 0xa89f92, transparent: true, opacity: 0.05, depthWrite: false }),
};

// ---------- 地面（圆形，正好铺满圆弧岩壁内圈；带轻微起伏，免得像一块平板）----------
const floorGeo = new THREE.CircleGeometry(CAVE.radius - 0.1, 56);
{
  const pos = floorGeo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i);
    const r = Math.hypot(x, y);
    // 边缘压平，免得起伏顶穿岩壁
    const fade = Math.max(0, 1 - r / (CAVE.radius - 0.1));
    pos.setZ(i, ((rnd() - 0.5) * 0.09 + Math.cos(x / 5) * Math.sin(y / 6) * 0.04) * fade);
  }
  floorGeo.computeVertexNormals();
}
const floor = new THREE.Mesh(floorGeo, M.soil);
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = SHADOWS;
scene.add(floor);

// ---------- 岩壁（半圆环，南侧开口当洞口）----------
const wall = new THREE.Mesh(
  new THREE.CylinderGeometry(CAVE.radius * 0.94, CAVE.radius, CAVE.wallH, 56, 3, true,
    CAVE.mouthHalfAngle, Math.PI * 2 - CAVE.mouthHalfAngle * 2),
  new THREE.MeshStandardMaterial({ color: 0x554b3e, roughness: 0.97, metalness: 0, flatShading: true, side: THREE.BackSide })
);
wall.position.set(0, CAVE.wallH / 2, 0);
wall.receiveShadow = SHADOWS;
scene.add(wall);

// 洞口两侧的两块立石（把门口收窄成一人多宽）
[-1, 1].forEach((sx) => {
  const stone = new THREE.Mesh(new THREE.IcosahedronGeometry(1.35, 0), M.rockDark);
  stone.position.set(sx * 2.35, 0.75, CAVE.floorD / 2 - 0.7);
  stone.rotation.set(rnd() * 0.4, rnd() * Math.PI, rnd() * 0.3);
  stone.scale.set(1, 1.5, 0.8);
  stone.castShadow = SHADOWS;
  scene.add(stone);
});

// ---------- 北壁岩画（程序化刻痕，赭石色线条）----------
function scratchTexture() {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#3b342b'; g.fillRect(0, 0, 512, 256);
  // 粗糙底噪
  for (let i = 0; i < 2400; i++) {
    g.fillStyle = `rgba(${120 + rnd() * 40},${105 + rnd() * 30},${88 + rnd() * 20},${0.05 + rnd() * 0.08})`;
    g.fillRect(rnd() * 512, rnd() * 256, 1 + rnd() * 2, 1 + rnd() * 2);
  }
  // 刻痕：几只走兽与人的简笔（只有几根线，像刚刻上去的）
  g.strokeStyle = '#b8855a'; g.lineWidth = 2.6; g.lineCap = 'round';
  const strokes = [
    [[90, 150], [120, 128], [150, 132], [168, 150], [150, 168], [118, 166], [96, 152]],
    [[200, 120], [210, 100], [232, 104], [240, 122], [228, 140]],
    [[300, 170], [318, 148], [350, 150], [352, 176], [326, 186], [302, 178]],
    [[380, 110], [392, 92], [410, 98], [414, 118], [396, 128], [380, 116]],
    [[120, 210], [160, 204], [200, 212]],
    [[250, 70], [300, 64], [340, 74]],
  ];
  strokes.forEach((pts) => {
    g.beginPath();
    pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.stroke();
  });
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
// 贴在弧墙上的一小段（平面板在圆墙上一定会穿模，所以用圆柱切片）
const art = new THREE.Mesh(
  new THREE.CylinderGeometry(CAVE.radius - 0.22, CAVE.radius - 0.22, 2.6, 28, 1, true,
    Math.PI - 0.30, 0.60),
  new THREE.MeshStandardMaterial({
    map: scratchTexture(), roughness: 1, metalness: 0,
    side: THREE.BackSide, emissive: 0x140d07, emissiveIntensity: 0.7,
  })
);
art.position.set(0, 2.3, 0);
scene.add(art);

// ---------- 火塘（家的心脏）----------
const hearth = new THREE.Group();
hearth.position.set(0, 0, CAVE.hearthZ);
scene.add(hearth);

// 灰坑
const ash = new THREE.Mesh(new THREE.CircleGeometry(0.8, 28), M.ash);
ash.rotation.x = -Math.PI / 2; ash.position.y = 0.015;
hearth.add(ash);

// 余烬（一圈暗红）
const ember = new THREE.Mesh(new THREE.CircleGeometry(0.55, 24), M.ember);
ember.rotation.x = -Math.PI / 2; ember.position.y = 0.03;
hearth.add(ember);

// 围火塘的一圈石墩（砾石围出的火坑，泥河湾火塘遗迹的朴素还原）
const stones = new THREE.Group();
const STONE_N = 13;
for (let i = 0; i < STONE_N; i++) {
  const a = (i / STONE_N) * Math.PI * 2 + rnd() * 0.12;
  const s = new THREE.Mesh(new THREE.IcosahedronGeometry(0.16 + rnd() * 0.09, 0), M.rock);
  s.position.set(Math.cos(a) * 0.95, 0.1, Math.sin(a) * 0.95);
  s.rotation.set(rnd() * 3, rnd() * 3, rnd() * 3);
  s.castShadow = SHADOWS;
  stones.add(s);
}
hearth.add(stones);

// 火焰（三束，逐帧呼吸）
const flames = [];
for (let i = 0; i < 3; i++) {
  const f = new THREE.Mesh(new THREE.ConeGeometry(0.16 + i * 0.06, 0.5 + i * 0.22, 7), M.flame);
  f.position.set((i - 1) * 0.1, 0.42 + i * 0.1, (i - 1) * 0.04);
  hearth.add(f);
  flames.push(f);
}

// 火塘的光（洞内唯一动态光源）
const fire = new THREE.PointLight(0xff8a3d, 6.5, 22, 2);
fire.position.set(0, 1.05, 0);
fire.castShadow = SHADOWS;
hearth.add(fire);

// 烟线（一缕，慢慢往上）
const smoke = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 3.4), M.smoke);
smoke.position.set(0, 2.2, 0);
hearth.add(smoke);

// ---------- 睡铺（三张干草垫 + 兽皮，离火 2~3 米）----------
const beds = new THREE.Group();
[[4.5, 0.4], [4.6, 2.2], [4.3, 4.0]].forEach(([x, z]) => {
  const g = new THREE.Group();
  const pad = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.14, 1.9), M.straw);
  pad.position.y = 0.07; pad.castShadow = SHADOWS;
  const hide = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 1.8), M.hide);
  hide.rotation.x = -Math.PI / 2; hide.position.y = 0.16;
  g.add(pad, hide);
  g.position.set(x, 0, z);
  g.rotation.y = -0.12 + rnd() * 0.24;
  beds.add(g);
});
scene.add(beds);

// ---------- 粮堆与挂架（靠东壁，背风避烟）----------
const stores = new THREE.Group();
const bundle = new THREE.Mesh(new THREE.SphereGeometry(0.75, 9, 7), M.hide);
bundle.scale.set(1, 0.55, 0.9); bundle.position.set(-5.6, 0.4, -1.2);
stores.add(bundle);
for (const sx of [-6.4, -4.8]) {
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 2.0, 6), M.straw);
  post.position.set(sx, 1.0, -3.2);
  stores.add(post);
}
const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.7, 6), M.straw);
rail.rotation.z = Math.PI / 2; rail.position.set(-5.6, 1.95, -3.2);
stores.add(rail);
scene.add(stores);

// ---------- 石器作业区（石砧 + 石锤 + 一角石片）----------
const craft = new THREE.Group();
const anvil = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.18, 0.75), M.rock);
anvil.position.y = 0.09; anvil.rotation.y = 0.2;
const hammer = new THREE.Mesh(new THREE.IcosahedronGeometry(0.18, 0), M.rockDark);
hammer.position.set(0.42, 0.26, 0.18);
craft.add(anvil, hammer);
for (let i = 0; i < 7; i++) {
  const chip = new THREE.Mesh(new THREE.IcosahedronGeometry(0.05 + rnd() * 0.05, 0), M.rockDark);
  chip.position.set((rnd() - 0.5) * 1.2, 0.03, 0.5 + rnd() * 0.4);
  craft.add(chip);
}
craft.position.set(3.1, 0, -5.0);
scene.add(craft);

// ---------- 散落的碎石（让地面有生活痕迹）----------
const debris = new THREE.Group();
for (let i = 0; i < 42; i++) {
  const s = new THREE.Mesh(new THREE.IcosahedronGeometry(0.04 + rnd() * 0.12, 0), M.rockDark);
  const a = rnd() * Math.PI * 2, r = 1.4 + rnd() * 7.4;
  s.position.set(Math.cos(a) * r, 0.04, Math.sin(a) * r * 1.05);
  s.rotation.set(rnd() * 3, rnd() * 3, rnd() * 3);
  debris.add(s);
}
scene.add(debris);

// ---------- 人形标尺（1.7 米，站在火塘西侧）----------
const person = new THREE.Group();
const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, PERSON_HEIGHT_M - 0.5, 4, 8), M.skin);
torso.position.y = (PERSON_HEIGHT_M - 0.5) / 2 + 0.08;
person.add(torso);
const head = new THREE.Mesh(new THREE.SphereGeometry(0.15, 12, 10), M.skin);
head.position.y = PERSON_HEIGHT_M - 0.15;
person.add(head);
person.position.set(-1.9, 0, CAVE.hearthZ + 0.2);
person.rotation.y = -Math.PI / 2; // 侧身对着火塘
scene.add(person);

// ---------- 光：洞内只有火，洞口的冷光按钟点走 ----------
const ambient = new THREE.AmbientLight(0x2b333d, 0.32);
scene.add(ambient);

// 洞内散射（石壁把火反弹回来的那层极弱的光，没有它睡铺和粮架全埋在黑里）
const bounce = new THREE.PointLight(0x7d8a99, 0.55, 30, 1.5);
bounce.position.set(0, 6.5, -3.0);
scene.add(bounce);

const mouthLight = new THREE.DirectionalLight(0x93a9bd, 0.8);
mouthLight.position.set(0.6, 5, CAVE.floorD / 2 + 6);
mouthLight.target.position.set(0, 0.5, -2);
scene.add(mouthLight, mouthLight.target);

function applyHour(hour) {
  const night = hour >= 18 || hour < 6;
  mouthLight.intensity = night ? 0.22 : 0.9;
  ambient.intensity = night ? 0.28 : 0.42;
  bounce.intensity = night ? 0.5 : 0.75;
  scene.background.set(night ? 0x0b0a08 : 0x15120e);
}
const hour = new Date().getHours();
applyHour(hour);

// ---------- 循环 ----------
const clock = new THREE.Clock();
function tick() {
  const t = clock.getElapsedTime();
  // 火苗呼吸（唯一常驻动画之一）
  flames.forEach((f, i) => {
    f.scale.y = 1 + Math.sin(t * (7.5 + i * 2.3) + i) * 0.11;
    f.scale.x = 1 + Math.cos(t * (5.1 + i) + i) * 0.05;
    f.material.opacity = 0.5 + Math.sin(t * (9 + i) + i) * 0.12;
  });
  fire.intensity = 6.3 + Math.sin(t * 6.2) * 0.5 + Math.sin(t * 13.7) * 0.25;
  // 烟线：缓慢上飘并转向相机（billboard）
  smoke.position.y = 2.05 + (t * 0.35 % 3.4);
  smoke.material.opacity = 0.055 * Math.max(0, 1 - (smoke.position.y - 2.0) / 3.6);
  smoke.quaternion.copy(camera.quaternion);

  renderer.render(scene, camera);
  requestAnimationFrame(tick);
}
tick();

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
