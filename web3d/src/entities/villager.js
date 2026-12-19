/**
 * entities/villager.js —— 洞里的人（Site 尺度，1 单位 = 1 米）。
 *
 * 低多边形，但按**解剖分段**来搭：胸/腰/髋三段、肩三角肌、肘膝踝三个关节、
 * 下颌与鼻梁。洞里没有五官细节，观众认的仍是姿态与轮廓，但没有这些分段，
 * 人就是一摞圆柱。
 *
 * 人形基准身高取自 core/units.js 的 PERSON_HEIGHT_M（唯一的尺度标尺）。
 * ⛔ 本文件不产生任何玩法判定；纯造型。
 */
import * as THREE from '../../vendor/three/three.module.min.js';
import { PERSON_HEIGHT_M } from '../core/units.js';

const MAT = {
  skin: { a: 0x8a6a4e, b: 0x7e5f45, c: 0x94724f },
  cloth: { a: 0x53442f, b: 0x4a3b2a, c: 0x5d4c36 },
  hair: 0x2b2119,
  hairOld: 0xb8b0a2,
  hide: 0x6b563e,
  hideDark: 0x54422f,
  stone: 0x6d665c,
};

function mat(color, flat = true) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.96, metalness: 0, flatShading: flat });
}

/** 以顶端为轴心的锥柱，方便挂在关节上 */
function limbGeo(len, rTop, rBot, seg = 7) {
  const g = new THREE.CylinderGeometry(rTop, rBot, len, seg, 1);
  g.translate(0, -len / 2, 0);
  return g;
}
function ball(r, m, seg = 8) {
  return new THREE.Mesh(new THREE.SphereGeometry(r, seg, Math.max(4, seg - 2)), m);
}

/**
 * 造一个族人。
 * @param {object} o
 * @param {'stand'|'sit'|'squat'|'bend'} o.pose   姿态（站 / 坐 / 蹲 / 俯身）
 * @param {number} o.tone                          肤色档：0 / 1 / 2
 * @param {number} o.clothTone                     皮裙色档：0 / 1 / 2
 * @param {boolean} o.hold                         手上是否托着一块石片
 * @param {boolean} o.elder                        长者：肩背披一层兽皮、头发花白
 */
export function makeVillager(o = {}) {
  const pose = o.pose || 'stand';
  const skin = mat([MAT.skin.a, MAT.skin.b, MAT.skin.c][o.tone || 0]);
  const cloth = mat([MAT.cloth.a, MAT.cloth.b, MAT.cloth.c][o.clothTone || 0]);

  const H = PERSON_HEIGHT_M * (o.elder ? 0.96 : 1);
  const hipY = { stand: 0.88, sit: 0.62, squat: 0.55, bend: 0.84 }[pose];
  const thighLen = 0.42, shinLen = 0.40;

  const g = new THREE.Group();

  // ---- 腿：大腿 / 膝 / 小腿 / 踝 / 脚 ----
  for (const sx of [-0.098, 0.098]) {
    const thigh = new THREE.Group();
    thigh.position.set(sx, hipY, 0);
    thigh.add(new THREE.Mesh(limbGeo(thighLen, 0.085, 0.062), skin));

    const shin = new THREE.Group();
    shin.position.set(0, -thighLen, 0);
    shin.add(ball(0.062, skin, 7)); // 膝
    shin.add(new THREE.Mesh(limbGeo(shinLen, 0.058, 0.042), skin));

    const ankle = ball(0.045, skin, 6);
    ankle.position.y = -shinLen;
    shin.add(ankle);

    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.055, 0.185), skin);
    foot.position.set(0, -shinLen - 0.02, 0.055);
    shin.add(foot);

    thigh.add(shin);

    if (pose === 'sit') { thigh.rotation.x = -1.50; shin.rotation.x = 1.50; }
    else if (pose === 'squat') { thigh.rotation.x = -1.05; shin.rotation.x = 2.10; }
    else if (pose === 'bend') { thigh.rotation.x = -0.08; shin.rotation.x = 0.10; }
    g.add(thigh);
  }

  // ---- 躯干：髋 / 腰 / 胸（局部坐标 0 = 髋）----
  const body = new THREE.Group();
  body.position.set(0, hipY, 0);
  if (pose === 'bend') body.rotation.x = -1.02;
  if (pose === 'squat') body.rotation.x = -0.20;

  const hip = ball(0.16, skin, 8);
  hip.scale.set(1.18, 0.78, 0.95);
  hip.position.y = 0.02;
  body.add(hip);

  const waist = new THREE.Mesh(new THREE.CylinderGeometry(0.145, 0.165, 0.20, 8, 1), skin);
  waist.position.y = 0.15;
  body.add(waist);

  const chest = new THREE.Mesh(new THREE.CylinderGeometry(0.185, 0.15, 0.28, 8, 1), skin);
  chest.position.y = 0.39;
  body.add(chest);

  const shoulderL = ball(0.082, skin, 7);
  shoulderL.position.set(-0.172, 0.50, 0);
  shoulderL.scale.set(1.0, 0.92, 0.95);
  const shoulderR = shoulderL.clone();
  shoulderR.position.x = 0.172;
  body.add(shoulderL, shoulderR);

  // 皮裙（开口锥筒，罩住髋）
  const skirt = new THREE.Mesh(new THREE.CylinderGeometry(0.185, 0.245, 0.30, 9, 1, true), cloth);
  skirt.position.y = -0.02;
  body.add(skirt);

  if (o.elder) {
    // 兽皮披在肩上：压扁的球，不罩住整个人
    const mantle = new THREE.Mesh(new THREE.SphereGeometry(0.205, 9, 6), mat(MAT.hideDark));
    mantle.position.y = 0.50;
    mantle.scale.set(1.28, 0.52, 1.02);
    body.add(mantle);
  } else {
    const strap = new THREE.Mesh(new THREE.TorusGeometry(0.185, 0.021, 4, 12, Math.PI), mat(MAT.hideDark));
    strap.position.y = 0.34;
    strap.rotation.set(0, 0, 0.6);
    body.add(strap);
  }

  // ---- 颈与头 ----
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.058, 0.10, 7), skin);
  neck.position.y = 0.578;
  body.add(neck);

  const headG = new THREE.Group();
  headG.position.y = 0.72;

  const skull = ball(0.103, skin, 9);
  skull.scale.set(0.96, 1.02, 1.0);
  headG.add(skull);

  const jaw = ball(0.086, skin, 8); // 下颌：把「球」压成「脸」
  jaw.scale.set(0.94, 0.66, 0.96);
  jaw.position.set(0, -0.036, 0.012);
  headG.add(jaw);

  const nose = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.038, 0.048), skin);
  nose.position.set(0, -0.012, 0.098);
  headG.add(nose);

  for (const sx of [-1, 1]) {
    const ear = ball(0.026, skin, 6);
    ear.scale.set(0.5, 1.0, 0.8);
    ear.position.set(sx * 0.098, 0.004, 0);
    headG.add(ear);
  }

  const hair = new THREE.Mesh(
    new THREE.SphereGeometry(0.108, 9, 6, 0, Math.PI * 2, 0, Math.PI * 0.58),
    mat(o.elder ? MAT.hairOld : MAT.hair)
  );
  hair.position.y = 0.006;
  headG.add(hair);

  body.add(headG);

  // ---- 手臂：上臂 / 肘 / 前臂 / 手 ----
  const arms = [];
  for (const sx of [-1, 1]) {
    const upper = new THREE.Group();
    upper.position.set(sx * 0.172, 0.50, 0);
    upper.add(new THREE.Mesh(limbGeo(0.26, 0.058, 0.046), skin));

    const lower = new THREE.Group();
    lower.position.set(0, -0.26, 0);
    lower.add(ball(0.046, skin, 6)); // 肘
    lower.add(new THREE.Mesh(limbGeo(0.24, 0.042, 0.033), skin));

    const hand = ball(0.040, skin, 6);
    hand.scale.set(0.8, 1.0, 0.55);
    hand.position.y = -0.245;
    lower.add(hand);

    upper.add(lower);

    // 默认姿态：垂下、略微外张；坐/蹲时手搭在膝上
    upper.rotation.z = sx * -0.07;
    if (pose === 'sit' || pose === 'squat') {
      upper.rotation.x = -0.62;
      lower.rotation.x = 1.02;
    }
    arms.push({ upper, lower });
    body.add(upper);
  }

  g.add(body);
  g.userData = { pose, arms, body, hipY, height: H };

  // ---- 手上的东西：长者那块磨亮的石片 ----
  if (o.hold) {
    const shard = new THREE.Mesh(new THREE.BoxGeometry(0.145, 0.022, 0.185), mat(MAT.stone));
    const { upper, lower } = arms[1];
    upper.rotation.x = -0.62;
    lower.rotation.x = 1.05;
    shard.position.set(0, -0.255, 0.015);
    shard.rotation.x = 0.30;
    lower.add(shard);
  }

  return g;
}

/** 皮囊（水袋）：扎口的一只兽皮袋 */
export function makeWaterBag(scale = 1) {
  const g = new THREE.Group();
  const bag = new THREE.Mesh(new THREE.SphereGeometry(0.17, 8, 6), mat(MAT.hide));
  bag.scale.set(0.78, 1, 0.62);
  g.add(bag);
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.05, 0.10, 6), mat(MAT.hideDark));
  neck.position.y = 0.18;
  g.add(neck);
  const tie = new THREE.Mesh(new THREE.TorusGeometry(0.038, 0.012, 4, 8), mat(MAT.hideDark));
  tie.position.y = 0.22;
  tie.rotation.x = Math.PI / 2;
  g.add(tie);
  g.scale.setScalar(scale);
  return g;
}

/** 晾架：两根立柱 + 一根横杆，可以往上挂皮囊 */
export function makeDryingRack(width = 1.6) {
  const g = new THREE.Group();
  for (const sx of [-width / 2, width / 2]) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.06, 1.25, 6), mat(MAT.cloth.a));
    post.position.set(sx, 0.62, 0);
    g.add(post);
  }
  const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, width, 6), mat(MAT.cloth.a));
  rail.rotation.z = Math.PI / 2;
  rail.position.y = 1.18;
  g.add(rail);
  return g;
}
