// src/web/core.js 的非对称平滑回归：node tests/test_scene_smoothing.js
'use strict';
const assert = require('assert');
const path = require('path');
const EC = require(path.join(__dirname, '..', 'src', 'web', 'core.js'));

const nc = 9, n = 600, col = 7;
function blank() {
  const a = new Float64Array(n*nc);
  for (let f = 0; f < n; f++) a[f*nc + 6] = 1; // 单位四元数
  return a;
}
const E = (list) => { // [[f, key, t, pre, post]]
  const m = new Map();
  for (const [f, k, t, pre, post] of list) { if (!m.has(f)) m.set(f, new Map()); m.get(f).set(k, { t, pre, post }); }
  return m;
};
const changed = (a, b) => { const out = []; for (let f = 0; f < n; f++) if (EC.rowDiffers(a, b, f, nc)) out.push(f); return out; };
const saved = blank();

// 1. 未平滑：只改该帧
let w = EC.computeWork(saved, n, nc, E([[200, col, 0.5, 0, 0]]));
assert.deepStrictEqual(changed(w, saved), [200]);
assert.strictEqual(w[200*nc + col], 0.5);

// 2. 前 5 / 后 15：只影响 195–215，两端单调衰减
w = EC.computeWork(saved, n, nc, E([[200, col, 0.5, 5, 15]]));
const ch = changed(w, saved);
assert.strictEqual(ch[0], 195); assert.strictEqual(ch[ch.length - 1], 215); assert.strictEqual(ch.length, 21);
for (let f = 195; f < 200; f++) assert.ok(w[f*nc + col] < w[(f + 1)*nc + col]);
for (let f = 200; f < 215; f++) assert.ok(w[f*nc + col] > w[(f + 1)*nc + col]);

// 3. 两个窗口重叠 → 之间插值（不叠加），每帧值在两端之间
w = EC.computeWork(saved, n, nc, E([[100, col, 1, 10, 10], [112, col, 2, 5, 0]]));
for (let f = 100; f <= 112; f++) { const v = w[f*nc + col]; assert.ok(v >= 1 - 1e-12 && v <= 2 + 1e-12, `f${f} ${v}`); }
assert.strictEqual(w[112*nc + col], 2); assert.strictEqual(w[113*nc + col], 0, '后窗口 0 → 113 不变');
assert.ok(w[90*nc + col] > 0 && w[89*nc + col] === 0, '前窗口 10 → 90 起');

// 4. 窗口不重叠 → 各自淡入淡出，互不影响
w = EC.computeWork(saved, n, nc, E([[100, col, 1, 0, 5], [120, col, 1, 5, 0]]));
assert.deepStrictEqual(changed(w, saved), [100, 101, 102, 103, 104, 105, 115, 116, 117, 118, 119, 120]);

// 5. 根旋转同样平滑，四元数保持归一化
const qz = EC.qaxis([0, 0, 1], 0.3);
w = EC.computeWork(saved, n, nc, E([[50, 'rot', qz, 3, 3]]));
assert.deepStrictEqual(changed(w, saved), [47, 48, 49, 50, 51, 52, 53]);
for (let f = 45; f < 56; f++) assert.ok(Math.abs(Math.hypot(...EC.getQ(w, f, nc)) - 1) < 1e-9);
assert.ok(EC.qdist(EC.getQ(w, 50, nc), qz) < 1e-9);

// 6. 边界：窗口超出首尾不报错
w = EC.computeWork(saved, n, nc, E([[2, col, 1, 10, 0], [n - 2, col, 1, 0, 10]]));
assert.deepStrictEqual(changed(w, saved), [0, 1, 2, n - 2, n - 1]);

// 7. 清理：孤立的零增量关键帧删掉；作为插值锚点的保留
let ed = E([[100, col, 1, 0, 20], [110, col, 0, 0, 0], [300, col, 0, 0, 0]]);
EC.cleanupEdits(saved, n, nc, ed);
assert.ok(ed.has(110), '110 是插值锚点（100 的后窗口覆盖到它）');
assert.ok(!ed.has(300), '300 孤立且为零，删除');
ed = E([[100, col, 0, 5, 5]]);
EC.cleanupEdits(saved, n, nc, ed);
assert.strictEqual(ed.size, 0);

// 8. 未平滑突变：孤立的 0/0 非零编辑算；落在别的关键帧窗口里（插值）或自己有窗口的不算
ed = E([[50, col, 1, 0, 0], [100, col, 1, 0, 10], [105, col, 2, 0, 0], [200, col, 1, 3, 0], [300, col, 0, 0, 0]]);
assert.deepStrictEqual(EC.abruptKeys(saved, nc, ed), [[50, col]]);

// 9. 同一帧的两处关节、根位置各轴和根旋转分别设置窗口，互不覆盖。
ed = E([[470, 7, 0.5, 10, 10], [470, 8, -0.3, 100, 10], [470, 0, 0.2, 100, 10],
  [470, 1, -0.1, 0, 0], [470, 'rot', qz, 0, 5]]);
w = EC.computeWork(saved, n, nc, ed);
assert.deepStrictEqual(EC.abruptKeys(saved, nc, ed), [[470, 1]]);
for (const [k, start, end] of [[7, 460, 480], [8, 370, 480], [0, 370, 480], [1, 470, 470], ['rot', 470, 475]]) {
  for (let f = 0; f < n; f++) {
    assert.strictEqual(EC.diffKeys(w, saved, f, nc).includes(k), start <= f && f <= end, `f${f} 项 ${k}`);
  }
}
// 仅取消关节 B 的平滑，其他窗口和所有关键帧目标值保持不变。
Object.assign(ed.get(470).get(8), { pre: 0, post: 0 });
const cleared = EC.computeWork(saved, n, nc, ed);
for (let f = 0; f < n; f++) {
  assert.deepStrictEqual(EC.diffKeys(cleared, w, f, nc), f >= 370 && f <= 480 && f !== 470 ? [8] : []);
}

console.log('smoothing tests ok');
