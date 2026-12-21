// 数据集修改器：3D 场景 / 多模型多机器人 / 数据集与动作组 / 逐帧显示 / 时间轴 / 交叉缓存 / 草稿
// 编辑页在 panel.js（UI），菜单和对话框在 scene_ui.js（SceneUI）。
'use strict';
const $ = id => document.getElementById(id);
const BOOT = window.BOOT || { token: '', mode: 'browser', version: '' };
const FPS = 50;
// 按机器人名字的序号取色（A=0, B=1 …），删除别的机器人不会让颜色变。超过 8 个循环，靠名字标签区分。
const PALETTE = [
  { o: 0x4a90d9, m: 0xf2f2f2 }, { o: 0xd9824a, m: 0x2fd158 }, { o: 0x9077c4, m: 0x318dba }, { o: 0xb28632, m: 0xca578b },
  { o: 0x8fa82a, m: 0xcbef39 }, { o: 0x7b5fd6, m: 0x6f39ef }, { o: 0x1fa3b3, m: 0x13d6ec }, { o: 0xa45cb8, m: 0xd55ff2 },
];
const hex = n => '#' + n.toString(16).padStart(6, '0');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const enc = encodeURIComponent;
const robotIndex = id => { let n = 0; for (const ch of id) n = n*26 + (ch.charCodeAt(0) - 64); return n - 1; };
const sleep0 = () => new Promise(r => setTimeout(r, 0));

const S = {
  scene: null, models: {}, R: {}, order: [], groups: [], group: null,
  n: 0, cur: 0, fcur: 0, playing: false, speed: 1, loop: true, thr: 0.01,
  edit: null, undo: [], redo: [], dragRow: null,
  cross: [], crossGen: 0, showGen: 0, crossDone: true, modF: new Uint8Array(0), pendF: new Uint8Array(0),
  busy: 0, saving: false, follow: null, followPref: null, idlePref:null, idleX: 0, draftT: null, scenesDir: '',
};
let renderer, scene3, camera, controls, wrapper;
let marksDirty = true, ticksDirty = true;

// ---------------------------------------------------------------- 工具
async function api(path, body, { allow = [], signal } = {}) {
  const opt = { headers: { 'X-Token': BOOT.token }, signal };
  if (body !== undefined) { opt.method = 'POST'; opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const r = await fetch(path, opt);
  const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
  if (!r.ok && !allow.includes(r.status)) { const e = new Error(j.error || `HTTP ${r.status}`); e.status = r.status; e.body = j; throw e; }
  j.__status = r.status; return j;
}
function toast(msg, ms = 2600, bad = false) {
  const t = $('toast'); t.textContent = msg; t.classList.toggle('bad', bad); t.style.display = 'block';
  clearTimeout(t._h); t._h = setTimeout(() => t.style.display = 'none', ms);
}
const toastBad = (msg, ms = 4000) => toast(msg, ms, true);
async function withBusy(msg, fn) {
  S.busy++; lockControls(); const ov = $('loading'); ov.textContent = msg; ov.classList.remove('hide');
  try { return await fn(t => { ov.textContent = t; }); }
  finally { if (--S.busy === 0) ov.classList.add('hide'); lockControls(); }
}
function lockControls() {
  const hold = S.busy > 0 || S.saving;
  $('main').inert = hold; $('bar').inert = hold;
  $('tl').inert = hold || !S.n;
}
const running = () => !!(S.scene && S.scene.running);
const allDS = () => S.order.flatMap(rid => Object.values(S.R[rid].data));
const isDirty = () => allDS().some(EditStack.dirty);
const viewWork = ds => ds.preview || ds.work;
const shown = () => S.order.map(rid => S.R[rid]).filter(RR => RR?.ds);
const aliasFor = (RR,ds=RR.ds) => (RR.pub.auto_alias && ds?.meta?.role) || RR.pub.alias;
const robotLabel = RR => aliasFor(RR) ? `${RR.id} · ${aliasFor(RR)}` : RR.id;
const modelOf = RR => S.models[RR.model];

// ---------------------------------------------------------------- 三维场景
function setupScene() {
  const view = $('view');
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(devicePixelRatio || 1);
  view.appendChild(renderer.domElement);
  scene3 = new THREE.Scene(); scene3.background = new THREE.Color(0x0d1013);
  wrapper = new THREE.Group(); wrapper.rotation.x = -Math.PI/2; scene3.add(wrapper); // CSV Z-up → three Y-up
  const grid = new THREE.GridHelper(64, 128, 0x3a4650, 0x222a32); grid.rotation.x = Math.PI/2; wrapper.add(grid);
  scene3.add(new THREE.HemisphereLight(0xdfeaff, 0x20242a, 0.9));
  const k = new THREE.DirectionalLight(0xffffff, 1.1); k.position.set(3, 6, 4); scene3.add(k);
  scene3.add(new THREE.AmbientLight(0xffffff, 0.3));
  camera = new THREE.PerspectiveCamera(45, 1, 0.05, 300); camera.position.set(6, 2, 0);
  controls = new THREE.OrbitControls(camera, renderer.domElement); controls.target.set(0, 0.9, 0);
  controls.addEventListener('change', () => { marksDirty = true; });
  renderer.domElement.addEventListener('webglcontextrestored', () => { marksDirty = true; });
  controls.addEventListener('end', () => {
    if (!running()) return;
    clearTimeout(S.viewT);
    S.viewT = setTimeout(() => {
      const view = { pos: camera.position.toArray().map(v => +v.toFixed(4)), target: controls.target.toArray().map(v => +v.toFixed(4)) };
      S.scene.view = view; api('/api/scene/meta', { view }).catch(() => {});
    }, 1500);
  });
  const resize = () => { const w = view.clientWidth, h = view.clientHeight; if (!w || !h) return;
    renderer.setSize(w, h); camera.aspect = w/h; camera.updateProjectionMatrix(); marksDirty = true; drawTicks(); };
  new ResizeObserver(resize).observe(view); resize();
  // 单击（移动 < 5 px、按下 < 400 ms、左键）机器人 → 编辑页规则见 UI.robotClicked；拖动视角不算点击。
  let down = null;
  renderer.domElement.addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY, t: performance.now(), b: e.button }; });
  renderer.domElement.addEventListener('pointerup', e => {
    const d = down; down = null;
    if (!d || e.button !== 0 || d.b !== 0 || Math.hypot(e.clientX - d.x, e.clientY - d.y) >= 5 || performance.now() - d.t > 400) return;
    const rect = renderer.domElement.getBoundingClientRect(), ray = new THREE.Raycaster();
    ray.setFromCamera({ x: (e.clientX - rect.left)/rect.width*2 - 1, y: -(e.clientY - rect.top)/rect.height*2 + 1 }, camera);
    const objs = [], target=Studio.pickTarget();
    for (const rid of S.order) {
      if (target && target!==rid) continue;
      const {layers}=S.R[rid];
      for (const L of target ? [layers.m] : Object.values(layers)) if (L.root.visible)
        L.root.traverse(o => { if (o.isMesh && o.userData.rid !== undefined) objs.push(o); });
    }
    const hit = ray.intersectObjects(objs, false)[0];
    if (!hit && target) toast('请在目标 '+target+' 的实心模型上点选');
    if (hit && !Studio.pick(hit)) UI.robotClicked(hit.object.userData.rid, hit.object.userData.li);
  });
}

// ---------------------------------------------------------------- 模型
async function loadModel(mid, info, progress) {
  const raw = await api('/api/model/' + enc(mid));
  const M = EC.buildModel(raw);
  const files = [...new Set(Object.values(raw.links).flatMap(l => l.visuals.map(v => v.mesh)))];
  const loader = new THREE.STLLoader(), geos = {}; let done = 0;
  await Promise.all(files.map(async f => {
    const r = await fetch('/api/mesh/' + enc(mid) + '/' + f.split('/').map(enc).join('/'), { headers: { 'X-Token': BOOT.token } });
    if (!r.ok) throw new Error(`网格 ${f} 读取失败（HTTP ${r.status}）`);
    const g = loader.parse(await r.arrayBuffer()); g.computeVertexNormals(); geos[f] = g;
    progress && progress(`加载模型 ${mid} 网格 ${++done}/${files.length}…`);
  }));
  // 连杆系顶点（含 visual origin 与 scale，去重）：拟合碰撞胶囊、计算零位离地高度
  const verts = {};
  for (const [name, l] of Object.entries(raw.links)) {
    const out = [];
    for (const v of l.visuals) {
      const seen = new Set();
      const pos = geos[v.mesh].attributes.position.array, q = EC.qrpy(v.rpy), s = v.scale || [1, 1, 1];
      for (let i = 0; i < pos.length; i += 3) {
        const key = pos[i] + ',' + pos[i+1] + ',' + pos[i+2]; if (seen.has(key)) continue; seen.add(key);
        const w = EC.qrot(q, [pos[i]*s[0], pos[i+1]*s[1], pos[i+2]*s[2]]); out.push([w[0] + v.xyz[0], w[1] + v.xyz[1], w[2] + v.xyz[2]]);
      }
    }
    verts[name] = out;
  }
  const B = EC.buildBodies(M, verts), bodyOfLink = {};
  B.bodies.forEach((b, i) => bodyOfLink[b.li] = i);
  // 零位（关节全 0、根在原点）时最低点的高度 → 抬高到贴地；头顶标签挂在 head_yaw_link，没有就挂最高的连杆
  const nc = M.nc, zero = new Float64Array(nc); zero[6] = 1;
  const P = new Float64Array(M.nL*3), Q = new Float64Array(M.nL*4);
  EC.fk(M, zero, 0, P, Q);
  let minZ = Infinity, topLi = M.rootIdx;
  M.linkNames.forEach((name, li) => {
    if (P[li*3+2] > P[topLi*3+2]) topLi = li;
    const q = [Q[li*4], Q[li*4+1], Q[li*4+2], Q[li*4+3]];
    for (const v of verts[name]) { const w = EC.qrot(q, v); minZ = Math.min(minZ, w[2] + P[li*3+2]); }
  });
  const head = M.li.head_yaw_link;
  return { mid, sha: info.sha, raw, M, B, geos, rig: Rig.build(M, verts), bodyOfLink, lift: isFinite(minZ) ? -minZ : 0,
    headLi: head ?? topLi, headOff: head !== undefined ? .24 : .15,
    sP: new Float64Array(M.nL*3), sQ: new Float64Array(M.nL*4), rows: null, keyNames: null };
}
function disposeModel(mid) {
  const md = S.models[mid]; if (!md) return;
  Object.values(md.geos).forEach(g => g.dispose());
  delete S.models[mid];
}

// ---------------------------------------------------------------- 机器人
function buildRobot(pub) {
  const md = S.models[pub.model], M = md.M, idx = robotIndex(pub.id), col = PALETTE[idx % PALETTE.length];
  const RR = { id: pub.id, model: pub.model, pub, idx, col, layers: {}, P: {}, Q: {}, data: {}, ds: null, caps: [],
    zero: new Float64Array(M.nc), marker: null, state: 'zero', look: null };
  RR.zero[6] = 1;
  for (const lay of ['o', 'm']) {
    const ghost = lay === 'o', root = new THREE.Group(), groups = [], mats = [];
    root.visible = false;
    const shared = ghost ? new THREE.MeshStandardMaterial({ color: col.o, metalness: .2, roughness: .6, side: THREE.DoubleSide, transparent: true, opacity: .28, depthWrite: false }) : null;
    M.linkNames.forEach((name, li) => {
      const g = new THREE.Group(), vis = M.raw.links[name].visuals;
      const mat = shared || new THREE.MeshStandardMaterial({ color: col.m, metalness: .2, roughness: .6, side: THREE.DoubleSide });
      for (const v of vis) {
        const m = new THREE.Mesh(md.geos[v.mesh], mat), q = EC.qrpy(v.rpy);
        m.position.set(...v.xyz); m.quaternion.set(q[0], q[1], q[2], q[3]);
        if (v.scale) m.scale.set(...v.scale);
        m.userData = { rid: pub.id, li };
        if (ghost) m.renderOrder = 1;
        g.add(m);
      }
      root.add(g); groups.push(g); mats.push(mat);
    });
    wrapper.add(root);
    RR.layers[lay] = { root, groups, mats, shared };
    RR.P[lay] = new Float64Array(M.nL*3); RR.Q[lay] = new Float64Array(M.nL*4);
  }
  // 碰撞胶囊（挂在修改层连杆上）
  md.B.bodies.forEach((b, bi) => {
    const mat = new THREE.MeshBasicMaterial({ color: 0x46c8ff, transparent: true, opacity: .22, depthWrite: false }), g = new THREE.Group(), geos = [];
    for (const c of b.caps) {
      const a = new THREE.Vector3(...c.p), z = new THREE.Vector3(...c.q), len = a.distanceTo(z);
      const cg = new THREE.CylinderGeometry(c.r, c.r, Math.max(len, 1e-4), 16, 1, true); geos.push(cg);
      const cyl = new THREE.Mesh(cg, mat);
      cyl.position.copy(a.clone().add(z).multiplyScalar(.5));
      if (len > 1e-6) cyl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), z.clone().sub(a).normalize());
      g.add(cyl);
      for (const e of [a, z]) { const sg = new THREE.SphereGeometry(c.r, 14, 10); geos.push(sg); const s = new THREE.Mesh(sg, mat); s.position.copy(e); g.add(s); }
    }
    g.visible = false; RR.layers.m.groups[b.li].add(g);
    RR.caps.push({ bi, g, mat, geos });
  });
  const el = document.createElement('span'); el.className = 'robot-marker'; el.hidden = true;
  el.style.borderColor = hex(col.m); $('markers').appendChild(el); RR.marker = el;
  S.R[pub.id] = RR;
  return RR;
}
function disposeRobot(rid) {
  const RR = S.R[rid]; if (!RR) return;
  for (const L of Object.values(RR.layers)) { wrapper.remove(L.root); new Set(L.mats).forEach(m => m.dispose()); }
  RR.caps.forEach(c => { c.mat.dispose(); c.geos.forEach(g => g.dispose()); });
  RR.marker.remove();
  const gone = new Set(Object.values(RR.data));
  EditStack.forget(S, gone);
  delete S.R[rid];
  if (S.edit === rid) UI.close();
}
// 零位：关节全 0；所有机器人沿世界 Y 等距排开（A 在画面左边），整体抬高到最低点贴地。运行后无动作的机器人站到 x = idleX。
function layoutZero() {
  const k = S.order.length;
  S.order.forEach((rid, i) => {
    const RR = S.R[rid], z = RR.zero; z.fill(0); z[6] = 1;
    z[0] = S.idleX; z[1] = (i - (k - 1)/2)*1.2; z[2] = modelOf(RR).lift;
  });
}

// ---------------------------------------------------------------- 场景同步
// pub = 后端 scene.public()。模型/机器人按需建立或释放，然后重新计算动作组并显示。
async function syncScene(pub, { recenter = false, keepFrame = true } = {}) {
  S.scene = pub;
  const used = new Set(pub.robots.map(r => r.model));
  const stale = mid => !pub.models[mid] || S.models[mid].sha !== pub.models[mid].sha;
  for (const rid of Object.keys(S.R)) {
    const p = pub.robots.find(r => r.id === rid);
    if (!p || p.model !== S.R[rid].model || stale(S.R[rid].model)) disposeRobot(rid);
  }
  for (const mid of Object.keys(S.models)) if (stale(mid) || !used.has(mid)) disposeModel(mid);
  const need = [...used].filter(mid => !S.models[mid]);
  if (need.length) await withBusy('加载模型…', async set => {
    for (const mid of need) S.models[mid] = await loadModel(mid, pub.models[mid], set);
  });
  for (const p of pub.robots) if (!S.R[p.id]) buildRobot(p);
  updatePub(pub);
  computeGroups();
  await showGroup(S.group, { keepFrame, recenter });
}
// 只更新后端状态（别名、选中数据集、已修改标记、删掉的数据集），不重建模型
function updatePub(pub) {
  S.scene = pub;
  S.order = pub.robots.map(r => r.id);
  for (const p of pub.robots) {
    const RR = S.R[p.id]; if (!RR) continue;
    RR.pub = p;
    const ids = new Set(p.datasets.map(d => d.id));
    for (const did of Object.keys(RR.data)) if (!ids.has(did)) {
      const ds = RR.data[did]; delete RR.data[did];
      if (RR.ds === ds) RR.ds = null;
      EditStack.forget(S, new Set([ds]));
    }
    for (const d of p.datasets) if (RR.data[d.id]) { RR.data[d.id].meta = d; RR.data[d.id].name = d.name; }
  }
}
function computeGroups() {
  const set = new Set();
  for (const p of S.scene.robots) for (const d of p.datasets) set.add(d.group);
  S.groups = [...set].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
  if (!S.groups.includes(S.group)) S.group = S.groups.includes(S.scene.group) ? S.scene.group : (S.groups[0] ?? null);
}
// 机器人在动作组 g 中显示的数据集：选中的（active）属于该组就用它，否则用该组第一条；没有则空闲。
function dsFor(RR, g) {
  const ds = RR.pub.datasets, act = ds.find(d => d.id === RR.pub.active);
  return act && act.group === g ? act : (ds.find(d => d.group === g) || null);
}
async function loadDS(rid, did) {
  const RR = S.R[rid];
  if (RR.data[did]) return RR.data[did];
  const meta = RR.pub.datasets.find(d => d.id === did);
  const j = await api(`/api/dataset?robot=${enc(rid)}&id=${enc(did)}`);
  const orig = Float64Array.from(j.orig), saved = j.mod ? Float64Array.from(j.mod) : orig;
  const ds = { rid, id: did, name: meta.name, group: meta.group, meta, nc: j.nc, olen: j.frames, len: j.mod ? j.mod_frames : j.frames,
    orig, saved, work: saved, stage: null, preview: null, edits: new Map(), mtime: j.mtime, log: j.log || [], warns: j.warns || [], mf: null, pf: null };
  dsFlags(ds);
  RR.data[did] = ds;
  return ds;
}
async function showGroup(g, { keepFrame = true, recenter = false } = {}) {
  Studio.cancel(false);
  const gen = ++S.showGen;
  S.group = g;
  if (running()) {
    const need = S.order.map(rid => [rid, dsFor(S.R[rid], g)]).filter(([rid, d]) => d && !S.R[rid].data[d.id]);
    if (need.length) {
      try {
        await withBusy(`加载动作组 ${g}…`, async set => {
          let k = 0;
          await Promise.all(need.map(async ([rid, d]) => { await loadDS(rid, d.id); set(`加载动作组 ${g}… ${++k}/${need.length}`); }));
        });
      } catch (e) { toastBad('加载数据集失败：' + e.message, 6000); }
      if (gen !== S.showGen) return;
    }
    for (const rid of S.order) { const RR = S.R[rid], d = dsFor(RR, g); RR.ds = d ? RR.data[d.id] || null : null; }
  } else for (const rid of S.order) S.R[rid].ds = null;
  const vis = shown();
  S.n = vis.length ? Math.max(...vis.map(RR => RR.ds.len)) : 0;
  S.idleX = vis.length ? Math.min(...vis.map(RR => RR.ds.work[0])) - 2.5 : 0;
  layoutZero();
  stop();
  S.cur = keepFrame ? Math.max(0, Math.min(S.cur, S.n - 1)) : 0; S.fcur = S.cur;
  S.follow = null;
  $('slider').max = String(Math.max(1, S.n - 1));
  if (S.followPref === null) $('follow').checked = vis.length > 2;
  // 同场景导入单双人、多人混合动作时，空闲机器人不参与取景。
  $('idle-control').hidden = !running() || !vis.length || vis.length === S.order.length;
  if (S.idlePref === null) $('show-idle').checked = !S.scene.robots.some(r=>r.datasets.some(d=>d.role!=null));
  combineFlags();
  S.cross = new Array(S.n); ticksDirty = true;
  Timeline.groupChanged();
  lockControls();
  apply(S.cur, { force: true });
  if (recenter) placeCamera();
  UI.groupChanged(); Studio.sync();
  SceneUI.updateBar();
  if (running() && g !== S.scene.group && g !== null) { S.scene.group = g; api('/api/scene/meta', { group: g }).catch(() => {}); }
  recomputeCross();
}
function placeCamera() {
  const v = S.scene && S.scene.view;
  if (running() && v && v.pos && v.target) {
    camera.position.fromArray(v.pos); controls.target.fromArray(v.target); controls.update(); S.follow = null; marksDirty = true;
  } else centerCamera(running() ? new THREE.Vector3(2.6, 1.35, 3.2) : new THREE.Vector3(1, .35, .12));
}
// 换动作组 / 换数据集后分批算交叉（每批 ~15 ms，界面不卡）；被新的一轮取代时停止。
async function recomputeCross() {
  const gen = ++S.crossGen, n = S.n;
  S.crossDone = false;
  for (let f = 0; f < n;) {
    const until = performance.now() + 15;
    do { if (!S.cross[f]) S.cross[f] = crossAt(f); f++; } while (f < n && performance.now() < until);
    $('cross-total').textContent = `计算中 ${Math.round(f/n*100)}%`;
    ticksDirty = true;
    await sleep0();
    if (gen !== S.crossGen) return;
  }
  S.crossDone = true; ticksDirty = true;
  UI.jumps(); drawTicks();
}
function crossAt(f) {
  const Bs = {}, worlds = {};
  for (const RR of shown()) {
    const md = modelOf(RR), ds = RR.ds;
    EC.fk(md.M, viewWork(ds), Math.min(f, ds.len - 1), md.sP, md.sQ);
    Bs[RR.id] = md.B; worlds[RR.id] = EC.worldCaps(md.B, md.sP, md.sQ);
  }
  return EC.crossingsForRoles(Bs, worlds);
}
const crossNow = f => { if (f >= S.n) return []; S.cross[f] ||= crossAt(f); return S.cross[f].filter(c => c.pen > S.thr); };
const bodyLabel = (rid, i) => { const RR = S.R[rid]; return `${RR.id}:${modelOf(RR).B.bodies[i].name}`; };

// ---------------------------------------------------------------- 编辑结果
function dsFlags(ds) {
  const { len, nc } = ds; ds.mf = new Uint8Array(len); ds.pf = new Uint8Array(len);
  for (let f = 0; f < len; f++) {
    if (EC.rowDiffers(ds.work, ds.orig, f, nc, Math.min(f, ds.olen - 1))) ds.mf[f] = 1;
    if (ds.work !== ds.saved && EC.rowDiffers(ds.work, ds.saved, f, nc)) ds.pf[f] = 1;
  }
}
function combineFlags() {
  S.modF = new Uint8Array(S.n); S.pendF = new Uint8Array(S.n);
  for (const RR of shown()) { const ds = RR.ds; for (let f = 0; f < ds.len; f++) { S.modF[f] |= ds.mf[f]; S.pendF[f] |= ds.pf[f]; } }
}
// 同一笔操作中的角色一起换层。长区间按帧分批更新交叉，不阻塞实时拖动。
function invalidateWork(changes, live = false) {
  let changed = false;
  for (const [ds,old] of changes) {
    if (S.R[ds.rid]?.ds !== ds) continue;
    const nw = viewWork(ds);
    if (old === nw) continue;
    for (let f=0; f<ds.len; f++) if (EC.rowDiffers(old,nw,f,ds.nc)) {
      changed = true;
      S.cross[f] = undefined;
      if (f===ds.len-1) S.cross.fill(undefined,ds.len);
    }
  }
  ticksDirty = true;
  if (changed || (S.liveCross && !live)) {
    ++S.crossGen; S.crossDone=false; S.liveCross=live;
    if (!live) recomputeCross();
  }
}
function recomputeWork(input) {
  const list = Array.isArray(input) ? input : [input];
  const changes = list.map(ds => [ds,viewWork(ds)]);
  for (const ds of list) { ds.work=EditStack.compute(ds); dsFlags(ds); }
  combineFlags();
  invalidateWork(changes,!!S.dragRow);
  Studio.dataChanged(); markDraft();
}

// ---------------------------------------------------------------- 显示
function pose(RR, lay, arr, f) {
  const M = modelOf(RR).M, L = RR.layers[lay], P = RR.P[lay], Q = RR.Q[lay];
  EC.fk(M, arr, f, P, Q);
  for (let i = 0; i < M.nL; i++) { const g = L.groups[i]; g.position.set(P[i*3], P[i*3+1], P[i*3+2]); g.quaternion.set(Q[i*4], Q[i*4+1], Q[i*4+2], Q[i*4+3]); }
}
function setLook(RR, op) {
  if (RR.look === op) return; RR.look = op;
  for (const m of RR.layers.m.mats) { m.transparent = op < 1; m.opacity = op; m.depthWrite = op >= 1; m.needsUpdate = true; }
}
function apply(f, opts = {}) {
  const run = running();
  f = S.n ? Math.max(0, Math.min(S.n - 1, Math.round(f))) : 0;
  S.cur = f; if (!S.playing) S.fcur = f;
  const showO = $('show-orig').checked, showM = $('show-mod').checked, showC = $('show-caps').checked;
  const showIdle = $('show-idle').checked || !S.n;
  const cs = run ? crossNow(f) : [], hot = {};
  cs.forEach(c => { (hot[c.a] ||= new Set()).add(c.i); (hot[c.b] ||= new Set()).add(c.j); });
  for (const rid of S.order) {
    const RR = S.R[rid], ds = RR.ds, Lo = RR.layers.o, Lm = RR.layers.m, md = modelOf(RR);
    RR.state = !run ? 'zero' : !ds ? 'idle' : f >= ds.len ? 'ended' : 'play';
    if (RR.state === 'zero' || RR.state === 'idle') {
      Lo.root.visible = false; Lm.root.visible = RR.state === 'zero' || (showIdle && (showM || showO));
      pose(RR, 'm', RR.zero, 0);
    } else {
      Lo.root.visible = showO; Lm.root.visible = showM;
      if (showO) pose(RR, 'o', ds.orig, Math.min(f, ds.olen - 1));
      if (showM) pose(RR, 'm', viewWork(ds), Math.min(f, ds.len - 1));
    }
    setLook(RR, RR.state === 'idle' ? .3 : RR.state === 'ended' ? .55 : 1);
    const h = hot[rid], editing = S.edit === rid;
    Lm.mats.forEach((m, li) => {
      const bi = md.bodyOfLink[li], isHot = h && bi !== undefined && h.has(bi);
      m.emissive.setHex(isHot ? 0xff2020 : editing ? 0x3a5a7a : 0); m.emissiveIntensity = isHot ? .6 : editing ? .35 : 0;
    });
    const capsOn = showC && Lm.root.visible && (RR.state === 'play' || RR.state === 'ended');
    RR.caps.forEach(c => { c.g.visible = capsOn; if (capsOn) c.mat.color.setHex(h && h.has(c.bi) ? 0xff3030 : 0x46c8ff); });
  }
  if (run && $('follow').checked && (showM || showO) && shown().length) followCamera(f, showM);
  else S.follow = null;
  marksDirty = true;
  $('slider').value = String(f);
  Timeline.time(f); Studio.updateFrame(f);
  UI.crossPanel(cs);
  if (!S.playing || opts.force || performance.now() - (S._lastPanel || 0) > 120) { S._lastPanel = performance.now(); UI.updateValues(); }
  drawTicks();
}
// 当前可见连杆的包围球（CSV Z-up → three Y-up）
function groupBounds() {
  const box = new THREE.Box3(), point = new THREE.Vector3();
  for (const rid of S.order) for (const lay of ['o', 'm']) {
    const RR = S.R[rid]; if (!RR.layers[lay].root.visible) continue;
    const p = RR.P[lay]; for (let i = 0; i < p.length; i += 3) box.expandByPoint(point.set(p[i], p[i+2], -p[i+1]));
  }
  if (box.isEmpty()) box.set(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 1.8, 1));
  return { center: box.getCenter(new THREE.Vector3()), radius: box.getSize(point).length()/2 + .25 };
}
function centerCamera(dir) {
  const { center, radius } = groupBounds(), tan = Math.tan(camera.fov*Math.PI/360)*Math.min(1, camera.aspect);
  const dist = Math.max(2.8, 1.13*radius/Math.sin(Math.atan(tan)));
  S.follow = null; controls.target.copy(center);
  camera.position.copy(center).addScaledVector(dir.clone().normalize(), dist); controls.update(); marksDirty = true;
}
// 镜头跟随：只跟各机器人根位置的中心（拖关节滑块不改变跟踪点）；只在换帧时平移，保留用户的旋转/缩放/平移偏移。
function followState(f, showM) {
  const pts = shown().map(RR => { const ds = RR.ds, a = showM ? viewWork(ds) : ds.orig, i = Math.min(f, (showM ? ds.len : ds.olen) - 1)*ds.nc;
    return new THREE.Vector3(a[i], a[i+2], -a[i+1]); });
  const center = pts.reduce((s, p) => s.add(p), new THREE.Vector3()).multiplyScalar(1/pts.length);
  return { f, center, radius: Math.max(...pts.map(p => p.distanceTo(center))) + 1.25 };
}
function followCamera(f, showM) {
  const now = followState(f, showM), prev = S.follow;
  if (!prev) { camera.position.add(now.center.clone().sub(controls.target)); controls.target.copy(now.center); }
  else if (prev.f !== f) {
    const d = now.center.clone().sub(prev.center); camera.position.add(d); controls.target.add(d);
    if (shown().length > 2) camera.position.sub(controls.target).multiplyScalar(now.radius/prev.radius).add(controls.target);
  }
  S.follow = now;
}
function updateMarkers() {
  if (!marksDirty) return; marksDirty = false;
  const w = renderer.domElement.clientWidth, h = renderer.domElement.clientHeight, placed = [], point = new THREE.Vector3();
  for (const rid of S.order) {
    const RR = S.R[rid], md = modelOf(RR), el = RR.marker;
    const lay = RR.layers.m.root.visible ? 'm' : 'o', p = RR.P[lay], li = md.headLi;
    point.set(p[li*3], p[li*3+2] + md.headOff, -p[li*3+1]).project(camera);
    el.hidden = !RR.layers[lay].root.visible || Math.abs(point.z) > 1 || Math.abs(point.x) > 1 || Math.abs(point.y) > 1;
    if (el.hidden) continue;
    const tag = S.edit === rid ? ' · 编辑中' : RR.state === 'idle' ? ' · 无此动作' : RR.state === 'ended' ? ' · 已结束' : '';
    const text = robotLabel(RR) + tag; if (el.textContent !== text) el.textContent = text;
    el.classList.toggle('dim', RR.state === 'idle' || RR.state === 'ended'); el.classList.toggle('ed', S.edit === rid);
    const x = Math.round((point.x + 1)*w/2), hw = el.offsetWidth/2;
    let y = Math.round((1 - point.y)*h/2);
    while (placed.some(m => Math.abs(x - m.x) < hw + m.hw + 2 && Math.abs(y - m.y) < 21)) y -= 21;
    placed.push({ x, y, hw }); el.style.left = x + 'px'; el.style.top = y + 'px';
  }
}

// ---------------------------------------------------------------- 时间轴
function drawTicks() { Timeline.draw(); }
function crossClusters() {
  const fr = []; for (let f = 0; f < S.n; f++) if (S.cross[f] && S.cross[f].length && S.cross[f][0].pen > S.thr) fr.push(f);
  return { frames: fr, clusters: EC.clusters(fr, 2) };
}

// ---------------------------------------------------------------- 播放 / 键盘
function play() { if (!S.n) return; Handles.invalidate(); const [a,b] = Timeline.bounds(); if (S.cur<a || S.cur>=b) apply(a); S.playing = true; S._last = performance.now(); $('btn-play').textContent = '⏸ 暂停'; }
function stop() { if (S.playing) { S.playing = false; apply(S.cur, { force: true }); } $('btn-play').textContent = '▶ 播放'; }
function toggle() { S.playing ? stop() : play(); }
function go(f) { stop(); apply(f); }
function animate(now) {
  requestAnimationFrame(animate);
  if (S.playing && S.n) {
    const dt = Math.min(.1, (now - S._last)/1000); S._last = now;
    let f = S.fcur + dt*FPS*S.speed;
    const [a,b] = Timeline.bounds();
    if (f >= b+1) { if (S.loop) f = a+(f-a)%(b-a+1); else { f = b; S.fcur = f; stop(); } }
    if (f > b && f < b+1) { S.fcur=f; if (S.cur!==b) apply(b); } else {
    S.fcur = f; if (Math.round(f) !== S.cur) apply(f); }
  }
  controls.update(); Handles.draw();
  if (marksDirty) { renderer.render(scene3, camera); updateMarkers(); }
}
function nextOf(test, dir = 1) {
  for (let k = 1; k < S.n; k++) { const f = (S.cur + dir*k + S.n) % S.n; if (test(f) && !test((f - dir + S.n) % S.n)) return f; }
  for (let k = 1; k < S.n; k++) { const f = (S.cur + dir*k + S.n) % S.n; if (test(f)) return f; }
  return null;
}
function stepGroup(d) {
  if (!S.groups.length || !running()) return;
  const i = S.groups.indexOf(S.group);
  showGroup(S.groups[(i + d + S.groups.length) % S.groups.length]);
}
function bindKeys() {
  addEventListener('keydown', e => {
    const ctrl = e.ctrlKey || e.metaKey;
    if (SceneUI.modalOpen() || S.busy || S.saving) { if (ctrl && e.code === 'KeyS') e.preventDefault(); return; }
    const t = e.target, typing = (t.tagName === 'INPUT' && !['range', 'checkbox'].includes(t.type)) || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA';
    if (ctrl && e.code === 'KeyS') { e.preventDefault(); UI.save(); return; }
    if (ctrl && e.code === 'KeyI' && !typing) { e.preventDefault(); SceneUI.command('batch'); return; }
    if (Studio.shortcut(e,typing)) return;
    if (typing) return;
    if (ctrl && e.code === 'KeyZ') { e.preventDefault(); e.shiftKey ? UI.redo() : UI.undo(); return; }
    if (ctrl && e.code === 'KeyY') { e.preventDefault(); UI.redo(); return; }
    if (ctrl || e.altKey) return;
    if (Timeline.shortcut(e)) return;
    if (e.code === 'BracketLeft') return stepGroup(-1);
    if (e.code === 'BracketRight') return stepGroup(1);
    if (e.code === 'Digit1') return $('show-orig').click();
    if (e.code === 'Digit2') return $('show-mod').click();
    if (!S.n) return;
    const s = e.shiftKey ? 10 : 1;
    if (e.code === 'Space') { e.preventDefault(); toggle(); }
    else if (e.code === 'ArrowLeft') { e.preventDefault(); go(S.cur - s); }
    else if (e.code === 'ArrowRight') { e.preventDefault(); go(S.cur + s); }
    else if (e.code === 'Home') go(0);
    else if (e.code === 'End') go(S.n - 1);
    else if (e.code === 'KeyX') { const f = nextOf(f => crossNow(f).length > 0, e.shiftKey ? -1 : 1); if (f !== null) go(f); else toast('修改层没有交叉帧'); }
    else if (e.code === 'KeyM') { const f = nextOf(f => S.modF[f] > 0, e.shiftKey ? -1 : 1); if (f !== null) go(f); else toast('没有与原始不同的帧'); }
  });
}
function bindControls() {
  $('btn-play').onclick = toggle;
  $('btn-prev').onclick = () => go(S.cur - 1); $('btn-next').onclick = () => go(S.cur + 1);
  $('btn-prev10').onclick = () => go(S.cur - 10); $('btn-next10').onclick = () => go(S.cur + 10);
  $('slider').oninput = e => go(parseInt(e.target.value, 10));
  $('speed').onchange = e => { S.speed = parseFloat(e.target.value); };
  $('loop').onchange = e => { S.loop = e.target.checked; };
  for (const id of ['show-orig', 'show-mod', 'show-caps']) $(id).onchange = () => apply(S.cur, { force: true });
  $('follow').onchange = e => { S.followPref = e.target.checked; S.follow = null; apply(S.cur, { force: true }); };
  $('show-idle').onchange = e => { S.idlePref = e.target.checked; apply(S.cur, { force: true }); };
  $('thr').onchange = e => { S.thr = Math.max(0, parseFloat(e.target.value) || 0)/100; ticksDirty = true; UI.refresh(); };
  $('grp-select').onchange = e => showGroup(e.target.value);
  $('grp-prev').onclick = () => stepGroup(-1); $('grp-next').onclick = () => stepGroup(1);
}

// ---------------------------------------------------------------- 草稿（未保存编辑自动存到场景的 草稿.json，2 秒防抖）
function draftBody() {
  const items = [];
  for (const ds of allDS()) if (EditStack.dirty(ds))
    items.push({ robot: ds.rid, dataset: ds.id, mtime: ds.mtime, stage: EditStack.pack(ds),
      edits: [...ds.edits].map(([f, m]) => [f, [...m].map(([k, e]) => [k, { t: e.t, pre: e.pre || 0, post: e.post || 0 }])]) });
  return items.length ? { items } : null;
}
function markDraft() {
  if (!running()) return;
  clearTimeout(S.draftT); S.draftT = setTimeout(flushDraft, 2000);
}
async function flushDraft() {
  clearTimeout(S.draftT); S.draftT = null;
  if (!running()) return;
  const draft = draftBody();
  try {
    // 队列保持写入顺序，避免体积较大的旧草稿覆盖刚保存的结果。
    const task = (S.writingDraft || Promise.resolve()).catch(() => {}).then(() => api('/api/draft', { draft }));
    S.writingDraft = task;
    try { await task; } finally { if (S.writingDraft === task) S.writingDraft = null; }
    return true;
  } catch (e) { toastBad('草稿保存失败，请及时保存数据集。' + e.message); return false; }
}
// 把草稿里的编辑放回对应数据集（逐条校验；数据集不存在或数值不合法的条目跳过）
async function restoreDraft(draft) {
  const notes = [], recovered = [];
  for (const it of (draft && draft.items) || []) {
    const RR = S.R[it.robot], meta = RR && RR.pub.datasets.find(d => d.id === it.dataset);
    if (!meta) { notes.push(`${it.robot}/${it.dataset}：数据集已不存在，跳过`); continue; }
    let ds;
    try { ds = await loadDS(it.robot, it.dataset); } catch (e) { notes.push(`${it.robot}/${it.dataset}：${e.message}`); continue; }
    if (it.stage && it.mtime !== ds.mtime) {
      notes.push(`${it.robot}/${it.dataset} 的修改版文件已经变过，未套用旧区间草稿`); continue;
    }
    if (it.mtime !== ds.mtime) notes.push(`${it.robot}/${it.dataset}：修改版文件在草稿之后变过，请检查`);
    const edits = new Map(); let bad = 0;
    for (const [f, list] of it.edits || []) {
      if (!Number.isInteger(f) || f < 0 || f >= ds.len) { bad++; continue; }
      for (const [k0, e] of list || []) {
        const k = k0 === 'rot' ? 'rot' : Number(k0), pre = Math.max(0, Math.min(500, e.pre | 0)), post = Math.max(0, Math.min(500, e.post | 0));
        const okT = k === 'rot' ? Array.isArray(e.t) && e.t.length === 4 && e.t.every(Number.isFinite) && Math.hypot(...e.t) > .5
          : Number.isInteger(k) && k >= 0 && k < ds.nc && (k < 3 || k > 6) && Number.isFinite(e.t);
        if (!okT) { bad++; continue; }
        if (!edits.has(f)) edits.set(f, new Map());
        edits.get(f).set(k, { t: k === 'rot' ? EC.qnorm(e.t) : +e.t, pre, post });
      }
    }
    if (bad) notes.push(`${it.robot}/${it.dataset}：${bad} 项无效，已跳过`);
    try {
      const stage = EditStack.unpack(ds,it.stage);
      if (edits.size || stage) recovered.push({ ds, edits, stage });
    } catch (e) { notes.push(`${it.robot}/${it.dataset}：${e.message}`); }
  }
  if (notes.length) {
    const {backup}=await api('/api/draft/archive',{});
    if (backup) notes.push('已保留恢复前的草稿副本 '+backup);
  }
  for (const {ds,edits,stage} of recovered) { ds.edits=edits; ds.stage=stage; }
  if (recovered.length) recomputeWork(recovered.map(r=>r.ds));
  await showGroup(S.group);
  UI.refresh();
  return { n: recovered.length, notes };
}

// ---------------------------------------------------------------- 打开 / 关闭
function resetAll() {
  clearTimeout(S.viewT);
  Studio.reset(); Timeline.reset(); ++S.crossGen;
  stop();
  clearTimeout(S.draftT); S.draftT = null;
  if (S.edit) UI.close();
  for (const rid of Object.keys(S.R)) disposeRobot(rid);
  for (const mid of Object.keys(S.models)) disposeModel(mid);
  Object.assign(S, { R: {}, order: [], groups: [], group: null, n: 0, cur: 0, fcur: 0, undo: [], redo: [], cross: [], follow: null,
    followPref: null, idlePref:null, modF: new Uint8Array(0), pendF: new Uint8Array(0) });
  $('note').value = ''; $('save-msg').textContent = '';
}
async function loadScene(pub) {
  resetAll();
  S.group = pub.group;
  await syncScene(pub, { recenter: true, keepFrame: false });
  UI.smoothFromScene();
}
window.APP = {
  // Qt 关窗时调用：返回 false = 可以直接关；true = 页面自己处理（弹窗后调用 /api/app/quit）
  requestClose() {
    if (SceneUI.closing() || S.busy || S.saving) return true;
    if (Studio.previewing()) { SceneUI.quit(); return true; }
    const unsavedScene = !running() && S.order.length > 0;
    if (!isDirty() && !unsavedScene) {
      if (!S.draftT && !S.writingDraft) return false;
      flushDraft().finally(() => api('/api/app/quit', {}).catch(() => {}));
      return true;
    }
    SceneUI.quit();
    return true;
  },
};

async function init() {
  try {
    setupScene(); bindControls(); bindKeys(); UI.bind(); SceneUI.bind(); Timeline.bind(); Studio.bind(); Handles.bind();
    const st = await api('/api/state');
    S.scenesDir = st.scenes_dir;
    await loadScene(st.scene);
    $('loading').classList.add('hide');
    requestAnimationFrame(animate);
    window.__ready = { ok: true, robots: S.order.length };
    if (st.scene.has_draft) SceneUI.offerDraft();
  } catch (e) {
    $('loading').classList.remove('hide'); $('loading').textContent = '初始化失败：' + e.message;
    window.__ready = { ok: false, error: String(e.message || e) }; console.error(e);
  }
}
