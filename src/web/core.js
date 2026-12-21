// 数据集修改器：数学 / 正向运动学 / 非对称平滑 / 胶囊碰撞（与 UI 无关，挂在 window.EC 上）
// 由 editor/core.js 复制后泛化：列数 nc = 7 + 可动关节数（随模型），平滑窗口每个关键帧各自的前/后帧数。
(() => {
  'use strict';
  // ---------------------------------------------------------------- 四元数（xyzw 数组）
  const qmul = (a, b) => [
    a[3]*b[0] + a[0]*b[3] + a[1]*b[2] - a[2]*b[1],
    a[3]*b[1] - a[0]*b[2] + a[1]*b[3] + a[2]*b[0],
    a[3]*b[2] + a[0]*b[1] - a[1]*b[0] + a[2]*b[3],
    a[3]*b[3] - a[0]*b[0] - a[1]*b[1] - a[2]*b[2]];
  const qconj = q => [-q[0], -q[1], -q[2], q[3]];
  function qnorm(q) { const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1; return [q[0]/n, q[1]/n, q[2]/n, q[3]/n]; }
  function qrot(q, v) {
    const x = q[0], y = q[1], z = q[2], w = q[3];
    const tx = 2*(y*v[2] - z*v[1]), ty = 2*(z*v[0] - x*v[2]), tz = 2*(x*v[1] - y*v[0]);
    return [v[0] + w*tx + y*tz - z*ty, v[1] + w*ty + z*tx - x*tz, v[2] + w*tz + x*ty - y*tx];
  }
  function qaxis(ax, ang) { const s = Math.sin(ang/2); return [ax[0]*s, ax[1]*s, ax[2]*s, Math.cos(ang/2)]; }
  function qrpy(rpy) { // URDF: R = Rz(yaw) Ry(pitch) Rx(roll)
    return qmul(qmul(qaxis([0, 0, 1], rpy[2]), qaxis([0, 1, 0], rpy[1])), qaxis([1, 0, 0], rpy[0]));
  }
  function qlog(q) { // → 旋转向量（rad）
    let [x, y, z, w] = q; if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
    const s = Math.hypot(x, y, z); if (s < 1e-12) return [2*x, 2*y, 2*z];
    const a = 2*Math.atan2(s, w); return [x/s*a, y/s*a, z/s*a];
  }
  function qexp(v) { const a = Math.hypot(v[0], v[1], v[2]); if (a < 1e-12) return [v[0]/2, v[1]/2, v[2]/2, 1]; return qaxis([v[0]/a, v[1]/a, v[2]/a], a); }
  const getQ = (arr, f, nc) => { const o = f*nc; return [arr[o+3], arr[o+4], arr[o+5], arr[o+6]]; };
  function qdist(a, b) { // 考虑 q/-q 等价
    let d1 = 0, d2 = 0; for (let i = 0; i < 4; i++) { d1 = Math.max(d1, Math.abs(a[i]-b[i])); d2 = Math.max(d2, Math.abs(a[i]+b[i])); }
    return Math.min(d1, d2);
  }

  // ---------------------------------------------------------------- 模型 / FK
  function buildModel(m) {
    const linkNames = Object.keys(m.links), li = {}; linkNames.forEach((n, i) => li[n] = i);
    const joints = m.joints.map(j => ({
      name: j.name, type: j.type, parent: li[j.parent], child: li[j.child], col: j.col,
      p0: j.xyz, r0: qrpy(j.rpy), axis: j.axis, limit: j.limit }));
    const rootIdx = li[m.root];
    const parentOf = new Array(linkNames.length).fill(-1), jointOf = new Array(linkNames.length).fill(null);
    joints.forEach(j => { parentOf[j.child] = j.parent; jointOf[j.child] = j; });
    return { raw: m, nc: m.nc, linkNames, li, joints, rootIdx, parentOf, jointOf, nL: linkNames.length,
      revolute: joints.filter(j => j.col !== undefined) };
  }
  // arr: Float64Array n×nc；输出 P (nL×3), Q (nL×4)
  function fk(M, arr, f, P, Q) {
    const o = f*M.nc, r = M.rootIdx;
    let qx = arr[o+3], qy = arr[o+4], qz = arr[o+5], qw = arr[o+6]; const nq = Math.hypot(qx, qy, qz, qw) || 1;
    P[r*3] = arr[o]; P[r*3+1] = arr[o+1]; P[r*3+2] = arr[o+2];
    Q[r*4] = qx/nq; Q[r*4+1] = qy/nq; Q[r*4+2] = qz/nq; Q[r*4+3] = qw/nq;
    for (const j of M.joints) {
      const p = j.parent, c = j.child, qp = [Q[p*4], Q[p*4+1], Q[p*4+2], Q[p*4+3]];
      const v = qrot(qp, j.p0);
      P[c*3] = P[p*3] + v[0]; P[c*3+1] = P[p*3+1] + v[1]; P[c*3+2] = P[p*3+2] + v[2];
      let q = qmul(qp, j.r0);
      if (j.col !== undefined) q = qmul(q, qaxis(j.axis, arr[o + j.col]));
      Q[c*4] = q[0]; Q[c*4+1] = q[1]; Q[c*4+2] = q[2]; Q[c*4+3] = q[3];
    }
  }

  // ---------------------------------------------------------------- 手动平滑（增量传播）
  // edits: Map<frame, Map<key, {t, pre, post}>>，key = 列号(0-2, 7…) 或 'rot'（t 为目标四元数 xyzw）
  // 每个 key 的关键帧增量 d = 目标 − 已保存值。关键帧 i 向前淡入 pre_i 帧、向后淡出 post_i 帧；
  // 相邻关键帧 f2 − f1 ≤ post1 + pre2 时，两帧之间改为从 d1 到 d2 的余弦插值。每帧每个 key 最多写一次。
  function keyframesByKey(edits) {
    const by = new Map();
    for (const [f, m] of edits) for (const [k, e] of m) { if (!by.has(k)) by.set(k, []); by.get(k).push([f, e]); }
    for (const l of by.values()) l.sort((a, b) => a[0] - b[0]);
    return by;
  }
  const fadeW = (t, R) => 0.5*(1 + Math.cos(Math.PI*t/(R + 1)));
  const linked = (a, b) => b[0] - a[0] <= (a[3] || 0) + (b[2] || 0);
  function propagate(kfs, n, cb) { // kfs: [[f, dVec, pre, post]]，cb(f, dVec)
    const add = (f, d, w) => { if (f >= 0 && f < n && w !== 0) cb(f, d.map(x => x*w)); };
    for (let i = 0; i < kfs.length; i++) {
      const [f, d, pre, post] = kfs[i];
      add(f, d, 1);
      if (!(i > 0 && linked(kfs[i-1], kfs[i]))) for (let t = 1; t <= pre; t++) add(f - t, d, fadeW(t, pre));
      if (i < kfs.length - 1 && linked(kfs[i], kfs[i+1])) {
        const g = kfs[i+1][0] - f, d2 = kfs[i+1][1];
        for (let t = 1; t < g; t++) { const w = 0.5*(1 - Math.cos(Math.PI*t/g)); if (f + t < n) cb(f + t, d.map((x, k) => (1 - w)*x + w*d2[k])); }
      } else for (let t = 1; t <= post; t++) add(f + t, d, fadeW(t, post));
    }
  }
  function keyDeltas(saved, nc, k, list) {
    if (k === 'rot') return list.map(([f, e]) => [f, qlog(qmul(e.t, qconj(getQ(saved, f, nc)))), e.pre || 0, e.post || 0]);
    return list.map(([f, e]) => [f, [e.t - saved[f*nc + k]], e.pre || 0, e.post || 0]);
  }
  function computeWork(saved, n, nc, edits) {
    const out = new Float64Array(saved);
    if (!edits.size) return out;
    const rot = new Map();
    for (const [k, list] of keyframesByKey(edits)) {
      const kfs = keyDeltas(saved, nc, k, list);
      if (k === 'rot') propagate(kfs, n, (f, d) => rot.set(f, d));
      else propagate(kfs, n, (f, d) => { out[f*nc + k] = saved[f*nc + k] + d[0]; });
    }
    for (const [f, d] of rot) {
      const q = qnorm(qmul(qexp(d), getQ(saved, f, nc))), o = f*nc;
      out[o+3] = q[0]; out[o+4] = q[1]; out[o+5] = q[2]; out[o+6] = q[3];
    }
    return out;
  }
  // 删掉不影响结果的关键帧（增量为 0，且去掉后该 key 的结果完全不变，例如没有与邻居插值的“复位”）。
  const EPS = 2e-6;
  function cleanupEdits(saved, n, nc, edits) {
    let removed = 0;
    for (const [k, list] of keyframesByKey(edits)) {
      let kfs = keyDeltas(saved, nc, k, list);
      for (let i = kfs.length - 1; i >= 0; i--) {
        if (Math.max(...kfs[i][1].map(Math.abs)) > EPS) continue;
        const without = kfs.slice(0, i).concat(kfs.slice(i + 1));
        const a = new Map(), b = new Map();
        propagate(kfs, n, (f, d) => a.set(f, d)); propagate(without, n, (f, d) => b.set(f, d));
        let same = true;
        for (const [f, d] of a) { const e = b.get(f) || d.map(() => 0); if (d.some((x, j) => Math.abs(x - e[j]) > EPS)) { same = false; break; } }
        if (same) for (const [f, d] of b) if (!a.has(f) && d.some(x => Math.abs(x) > EPS)) { same = false; break; }
        if (!same) continue;
        const f = kfs[i][0], m = edits.get(f); m.delete(k); if (!m.size) edits.delete(f);
        kfs = without; removed++;
      }
    }
    return removed;
  }
  // 未平滑的单帧突变：增量非 0、前后窗口都是 0、也没有和相邻关键帧插值。返回 [[f, key]]。
  function abruptKeys(saved, nc, edits) {
    const out = [];
    for (const [k, list] of keyframesByKey(edits)) {
      const kfs = keyDeltas(saved, nc, k, list);
      kfs.forEach((kf, i) => {
        if (kf[2] || kf[3] || Math.max(...kf[1].map(Math.abs)) <= EPS) return;
        if ((i > 0 && linked(kfs[i-1], kf)) || (i < kfs.length - 1 && linked(kf, kfs[i+1]))) return;
        out.push([kf[0], k]);
      });
    }
    return out;
  }
  // 行 f 的 a、b 是否不同（四元数按旋转比较）；返回不同的 key 列表
  function diffKeys(a, b, f, nc, fb = f) {
    const o = f*nc, ob = fb*nc, out = [];
    for (let c = 0; c < nc; c++) { if (c >= 3 && c <= 6) continue; if (Math.abs(a[o+c] - b[ob+c]) > EPS) out.push(c); }
    if (qdist(getQ(a, f, nc), getQ(b, fb, nc)) > EPS) out.push('rot');
    return out;
  }
  function rowDiffers(a, b, f, nc, fb = f) {
    const o = f*nc, ob = fb*nc;
    for (let c = 0; c < nc; c++) { if (c >= 3 && c <= 6) continue; if (Math.abs(a[o+c] - b[ob+c]) > EPS) return true; }
    return qdist(getQ(a, f, nc), getQ(b, fb, nc)) > EPS;
  }
  function clusters(frames, gap = 0) { // 已排序帧号 → [[a,b]]
    const out = [];
    for (const f of frames) { const l = out[out.length - 1]; if (l && f - l[1] <= gap + 1) l[1] = f; else out.push([f, f]); }
    return out;
  }

  // ---------------------------------------------------------------- 碰撞胶囊
  const BODY_DEF = [['pelvis', '骨盆'], ['torso_link', '躯干'], ['head_yaw_link', '头']];
  for (const [s, S] of [['left', '左'], ['right', '右']])
    for (const [l, n] of [['hip_yaw', '大腿'], ['knee', '小腿'], ['ankle_roll', '脚'], ['shoulder_roll', '肩'],
      ['shoulder_yaw', '大臂'], ['elbow', '小臂'], ['wrist_roll', '腕'], ['wrist_yaw', '手']])
      BODY_DEF.push([`${s}_${l}_link`, S + n]);

  function jacobiEig(A) { // 3×3 对称 → {vals, vecs(列)}
    const a = A.map(r => r.slice()), v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    for (let sweep = 0; sweep < 50; sweep++) {
      const off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]); if (off < 1e-15) break;
      for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
        if (Math.abs(a[p][q]) < 1e-18) continue;
        const th = (a[q][q] - a[p][p]) / (2*a[p][q]), t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th*th + 1));
        const c = 1/Math.sqrt(t*t + 1), s = t*c;
        for (let k = 0; k < 3; k++) { const akp = a[k][p], akq = a[k][q]; a[k][p] = c*akp - s*akq; a[k][q] = s*akp + c*akq; }
        for (let k = 0; k < 3; k++) { const apk = a[p][k], aqk = a[q][k]; a[p][k] = c*apk - s*aqk; a[q][k] = s*apk + c*aqk; }
        for (let k = 0; k < 3; k++) { const vkp = v[k][p], vkq = v[k][q]; v[k][p] = c*vkp - s*vkq; v[k][q] = s*vkp + c*vkq; }
      }
    }
    return { vals: [a[0][0], a[1][1], a[2][2]], vecs: v };
  }
  function percentile(arr, p) {
    const s = Float64Array.from(arr).sort(), x = p/100*(s.length - 1), lo = Math.floor(x), hi = Math.min(lo + 1, s.length - 1);
    return s[lo] + (s[hi] - s[lo])*(x - lo);
  }
  // V: [[x,y,z]...]（连杆系、已去重）→ [{p, q, r}]
  function fitCapsules(V, pct = 70) {
    const n = V.length, c = [0, 0, 0]; V.forEach(v => { c[0] += v[0]; c[1] += v[1]; c[2] += v[2]; }); c.forEach((x, i) => c[i] = x/n);
    const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    V.forEach(v => { const d = [v[0]-c[0], v[1]-c[1], v[2]-c[2]]; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i][j] += d[i]*d[j]; });
    const { vals, vecs } = jacobiEig(C), im = vals.indexOf(Math.max(...vals)), e = [vecs[0][im], vecs[1][im], vecs[2][im]];
    const ext = [0, 1, 2].map(i => { let lo = 1e9, hi = -1e9; V.forEach(v => { lo = Math.min(lo, v[i]); hi = Math.max(hi, v[i]); }); return hi - lo; });
    const L = Math.max(...ext), W = ext.slice().sort((x, y) => x - y)[1];
    const nseg = Math.max(1, Math.min(3, Math.round(L/(2.2*Math.max(W, 1e-6)))));
    const t = V.map(v => (v[0]-c[0])*e[0] + (v[1]-c[1])*e[1] + (v[2]-c[2])*e[2]);
    const caps = [];
    let lo=Infinity, hi=-Infinity;
    for (const v of t) { lo=Math.min(lo,v); hi=Math.max(hi,v); }
    for (let s = 0; s < nseg; s++) {
      const a = lo + (hi - lo)*s/nseg, b = lo + (hi - lo)*(s + 1)/nseg;
      const idx = []; t.forEach((x, i) => { if (x >= a && x <= b) idx.push(i); });
      if (!idx.length) continue;
      const cc = [0, 0, 0]; idx.forEach(i => { cc[0] += V[i][0]; cc[1] += V[i][1]; cc[2] += V[i][2]; }); cc.forEach((x, k) => cc[k] = x/idx.length);
      const along = (cc[0]-c[0])*e[0] + (cc[1]-c[1])*e[1] + (cc[2]-c[2])*e[2];
      for (let k = 0; k < 3; k++) cc[k] -= along*e[k];
      const rad = idx.map(i => { const d = [V[i][0]-cc[0], V[i][1]-cc[1], V[i][2]-cc[2]], al = d[0]*e[0] + d[1]*e[1] + d[2]*e[2];
        return Math.hypot(d[0] - al*e[0], d[1] - al*e[1], d[2] - al*e[2]); });
      const r = percentile(rad, pct), m = Math.min(r, (b - a)/2);
      let a2 = a + m, b2 = b - m;
      if (nseg > 1) { if (a > lo) a2 = a; if (b < hi) b2 = b; }
      caps.push({ p: [cc[0] + a2*e[0], cc[1] + a2*e[1], cc[2] + a2*e[2]], q: [cc[0] + b2*e[0], cc[1] + b2*e[1], cc[2] + b2*e[2]], r });
    }
    return caps;
  }
  // linkVerts: {linkName: [[x,y,z]...]}（连杆系）→ {bodies:[{link, li, name, caps}], selfPairs:[[i,j]]}
  // H2-X 用固定的部位表；其它模型（连杆名对不上）改为每个带网格的连杆各拟合胶囊。
  function buildBodies(M, linkVerts) {
    let bodies = [];
    for (const [link, name] of BODY_DEF) {
      if (M.li[link] === undefined) continue;
      let caps;
      if (link === 'torso_link') caps = [-0.04, 0.04].map(y => ({ p: [0.008, y, 0.10], q: [0.008, y, 0.30], r: 0.095 }));
      else if (linkVerts[link] && linkVerts[link].length > 10) caps = fitCapsules(linkVerts[link]);
      else continue;
      bodies.push({ link, li: M.li[link], name, caps });
    }
    if (bodies.length < 6) bodies = M.linkNames.filter(l => linkVerts[l] && linkVerts[l].length > 10)
      .map(l => ({ link: l, li: M.li[l], name: l.replace(/_link$/, ''), caps: fitCapsules(linkVerts[l]) }));
    // 连杆树上的跳数（含固定关节）> 3 的身体对才查自碰撞（相邻连杆天然重叠）
    const adj = Array.from({ length: M.nL }, () => []);
    M.joints.forEach(j => { adj[j.parent].push(j.child); adj[j.child].push(j.parent); });
    const hop = (a, b) => { const d = new Map([[a, 0]]), qu = [a]; for (const x of qu) for (const y of adj[x]) if (!d.has(y)) { d.set(y, d.get(x) + 1); qu.push(y); } return d.get(b) ?? 1e9; };
    const selfPairs = [];
    for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) if (hop(bodies[i].li, bodies[j].li) > 3) selfPairs.push([i, j]);
    return { bodies, selfPairs };
  }
  function segDist(p1, q1, p2, q2, detail = null) {
    const d1 = [q1[0]-p1[0], q1[1]-p1[1], q1[2]-p1[2]], d2 = [q2[0]-p2[0], q2[1]-p2[1], q2[2]-p2[2]], r = [p1[0]-p2[0], p1[1]-p2[1], p1[2]-p2[2]];
    const dot = (u, v) => u[0]*v[0] + u[1]*v[1] + u[2]*v[2];
    const a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r), c = dot(d1, r), b = dot(d1, d2), den = a*e - b*b;
    const cl = x => Math.max(0, Math.min(1, x));
    let s = e <= 1e-12 ? cl(-c/Math.max(a, 1e-12)) : den > 1e-12 ? cl((b*f - c*e)/den) : 0, t = (b*s + f)/Math.max(e, 1e-12);
    if (t < 0) { t = 0; s = cl(-c/Math.max(a, 1e-12)); } else if (t > 1) { t = 1; s = cl((b - c)/Math.max(a, 1e-12)); }
    if (detail) {
      detail.a = p1.map((v,k) => v + d1[k]*s);
      detail.b = p2.map((v,k) => v + d2[k]*t);
    }
    return Math.hypot(p1[0] + d1[0]*s - p2[0] - d2[0]*t, p1[1] + d1[1]*s - p2[1] - d2[1]*t, p1[2] + d1[2]*s - p2[2] - d2[2]*t);
  }
  // 世界系胶囊：P,Q 为 fk 输出
  function worldCaps(B, P, Q) {
    return B.bodies.map(b => { const o3 = b.li*3, q = [Q[b.li*4], Q[b.li*4+1], Q[b.li*4+2], Q[b.li*4+3]];
      const tr = v => { const w = qrot(q, v); return [w[0] + P[o3], w[1] + P[o3+1], w[2] + P[o3+2]]; };
      return b.caps.map(c => ({ p: tr(c.p), q: tr(c.q), r: c.r })); });
  }
  function bodyPen(ca, cb) { let best = -1e9; for (const x of ca) for (const y of cb) best = Math.max(best, x.r + y.r - segDist(x.p, x.q, y.p, y.q)); return best; }
  const emptyBox = () => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  const overlaps = (u, v) => u[0] <= v[3] && v[0] <= u[3] && u[1] <= v[4] && v[1] <= u[4] && u[2] <= v[5] && v[2] <= u[5];
  function bounds(w) {
    const all = emptyBox();
    const parts = w.map(caps => {
      const box = emptyBox();
      for (const c of caps) for (let k = 0; k < 3; k++) {
        box[k] = Math.min(box[k], Math.min(c.p[k], c.q[k]) - c.r);
        box[3+k] = Math.max(box[3+k], Math.max(c.p[k], c.q[k]) + c.r);
      }
      for (let k = 0; k < 3; k++) { all[k] = Math.min(all[k], box[k]); all[k+3] = Math.max(all[k+3], box[k+3]); }
      return box;
    });
    return { all, parts };
  }
  // Bs: {角色: 该角色模型的 B}；worlds: {角色: worldCaps}
  function crossingsForRoles(Bs, worlds, minPen = 0) {
    const out = [], roles = Object.keys(worlds), boxes = Object.fromEntries(roles.map(r => [r, bounds(worlds[r])]));
    const test = (a, i, b, j) => {
      if (!overlaps(boxes[a].parts[i], boxes[b].parts[j])) return;
      const pen = bodyPen(worlds[a][i], worlds[b][j]);
      if (pen > minPen) out.push({ a, i, b, j, pen });
    };
    for (let k = 0; k < roles.length; k++) {
      const a = roles[k];
      for (const [i, j] of Bs[a].selfPairs) test(a, i, a, j);
      for (let l = k + 1; l < roles.length; l++) {
        const b = roles[l]; if (!overlaps(boxes[a].all, boxes[b].all)) continue;
        for (let i = 0; i < worlds[a].length; i++) for (let j = 0; j < worlds[b].length; j++) test(a, i, b, j);
      }
    }
    return out.sort((x, y) => y.pen - x.pen);
  }

  const api = { qmul, qconj, qnorm, qrot, qaxis, qrpy, qlog, qexp, getQ, qdist, buildModel, fk,
    keyframesByKey, propagate, computeWork, cleanupEdits, abruptKeys, diffKeys, rowDiffers, clusters, fitCapsules, buildBodies,
    worldCaps, crossingsForRoles, segDist, EPS };
  if (typeof window !== 'undefined') window.EC = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
