// 数据集修改器导出的离线对比页（只读）：一个动作组里的所有机器人，可多个模型。
// 半透明 = 原始，实心 = 修改（导出时已保存的版本）。差异由导出程序按 float64 算好放在 DATA 里。
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const PALETTE = [  // 与数据集修改器相同：o = 原始色，m = 修改色；第 9 个起循环，靠头顶名字区分
    { o: 0x4a90d9, m: 0xf2f2f2 }, { o: 0xd9824a, m: 0x2fd158 }, { o: 0x9077c4, m: 0x318dba }, { o: 0xb28632, m: 0xca578b },
    { o: 0x8fa82a, m: 0xcbef39 }, { o: 0x7b5fd6, m: 0x6f39ef }, { o: 0x1fa3b3, m: 0x13d6ec }, { o: 0xa45cb8, m: 0xd55ff2 },
  ];
  const GHOST = 0.28;
  const hex = n => '#' + n.toString(16).padStart(6, '0');
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const sgn = v => (v >= 0 ? '+' : '') + v.toFixed(1);
  const PART = { hip: '髋', knee: '膝', ankle: '踝', waist: '腰', head: '头', shoulder: '肩', elbow: '肘', wrist: '腕', torso: '躯干', neck: '颈' };
  function jointLabel(name) {
    const side = name.startsWith('left_') ? '左' : name.startsWith('right_') ? '右' : '';
    const [part, ...rest] = name.replace(/^(left|right)_/, '').replace(/_joint$/, '').split('_');
    return side + (PART[part] || part) + (rest.length ? ' ' + rest.join('_') : '');
  }
  function b64toAB(b64) { const b = atob(b64), a = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a.buffer; }
  function decode(b64, count, label) {
    if (typeof b64 !== 'string') throw new Error(`${label}：缺少数据`);
    const data = new Float32Array(b64toAB(b64));
    if (data.length !== count) throw new Error(`${label}：应有 ${count} 个数，实际 ${data.length}`);
    return data;
  }

  let renderer, scene, camera, controls, wrapper, loader;
  const models = {}, robots = [];
  let nTotal = 1, cur = 0, playing = false, speed = 1, loop = true, last = 0, playhead = 0;
  let modFrames = [], prevCenter = null;
  const show = { o: true, m: true };

  function setup() {
    loader = new THREE.STLLoader();
    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    $('app').prepend(renderer.domElement);
    scene = new THREE.Scene(); scene.background = new THREE.Color(0x0d1013);
    wrapper = new THREE.Group(); wrapper.rotation.x = -Math.PI/2; scene.add(wrapper);   // CSV (x,y,z) → three (x,z,−y)
    const grid = new THREE.GridHelper(40, 80, 0x3a4650, 0x222a32); grid.rotation.x = Math.PI/2; wrapper.add(grid);
    scene.add(new THREE.HemisphereLight(0xdfeaff, 0x20242a, 0.9));
    const key = new THREE.DirectionalLight(0xffffff, 1.1); key.position.set(3, 6, 4); scene.add(key);
    scene.add(new THREE.AmbientLight(0xffffff, 0.3));
    camera = new THREE.PerspectiveCamera(45, 1, 0.05, 200); camera.position.set(2.6, 2.3, 3.2);
    controls = new THREE.OrbitControls(camera, renderer.domElement); controls.target.set(0, 1, 0);
    const resize = () => {
      const w = Math.max(1, $('app').clientWidth), h = Math.max(1, $('app').clientHeight);
      renderer.setSize(w, h); camera.aspect = w/h; camera.updateProjectionMatrix(); drawTicks();
    };
    new ResizeObserver(resize).observe($('app')); resize();
  }

  function loadModels() {
    for (const [mid, m] of Object.entries(DATA.models)) {
      const M = EC.buildModel(m.raw), geos = {};
      for (const [rel, b64] of Object.entries(m.meshes)) {
        const g = loader.parse(b64toAB(b64));
        if (!g.attributes.position || !g.attributes.position.count) throw new Error(`模型 ${mid} 的网格为空：${rel}`);
        g.computeVertexNormals(); geos[rel] = g;
      }
      // 头顶名字挂在 head_yaw_link；没有就挂零位时最高的连杆
      const zero = new Float64Array(M.nc); zero[6] = 1;
      const P = new Float64Array(M.nL*3), Q = new Float64Array(M.nL*4);
      EC.fk(M, zero, 0, P, Q);
      let top = M.rootIdx; for (let i = 0; i < M.nL; i++) if (P[i*3+2] > P[top*3+2]) top = i;
      const head = M.li.head_yaw_link, colName = {};
      M.revolute.forEach(j => { colName[j.col] = jointLabel(j.name); });
      models[mid] = { M, geos, headLi: head ?? top, headOff: head !== undefined ? 0.24 : 0.15, colName };
    }
  }

  function buildRobot(d) {
    const md = models[d.model]; if (!md) throw new Error(`机器人 ${d.id} 的模型 ${d.model} 缺失`);
    const M = md.M, col = PALETTE[d.idx % PALETTE.length];
    const R = { d, md, col, layers: {}, P: {}, Q: {}, marker: null };
    for (const lay of ['o', 'm']) {
      const ghost = lay === 'o', root = new THREE.Group();
      const mat = new THREE.MeshStandardMaterial({ color: ghost ? col.o : col.m, metalness: 0.2, roughness: 0.6, side: THREE.DoubleSide,
        transparent: ghost, opacity: ghost ? GHOST : 1, depthWrite: !ghost, polygonOffset: ghost, polygonOffsetFactor: 2, polygonOffsetUnits: 8 });
      const groups = M.linkNames.map(name => {
        const g = new THREE.Group();
        for (const v of M.raw.links[name].visuals) {
          const mesh = new THREE.Mesh(md.geos[v.mesh], mat), q = EC.qrpy(v.rpy);
          mesh.position.set(...v.xyz); mesh.quaternion.set(q[0], q[1], q[2], q[3]);
          if (v.scale) mesh.scale.set(...v.scale);
          if (ghost) mesh.renderOrder = 1;
          g.add(mesh);
        }
        root.add(g); return g;
      });
      wrapper.add(root);
      R.layers[lay] = { root, groups, mat };
      R.P[lay] = new Float64Array(M.nL*3); R.Q[lay] = new Float64Array(M.nL*4);
    }
    R.fo = decode(d.orig, d.n*M.nc, `${d.id} 原始`);
    R.fm = d.mod ? decode(d.mod, d.n_mod*M.nc, `${d.id} 修改`) : R.fo;
    const el = document.createElement('div'); el.className = 'mk'; el.style.borderColor = hex(col.m);
    $('markers').appendChild(el); R.marker = el;
    return R;
  }

  function poseLayer(R, lay, arr, f) {
    const M = R.md.M, P = R.P[lay], Q = R.Q[lay];
    EC.fk(M, arr, f, P, Q);
    R.layers[lay].groups.forEach((g, i) => { g.position.set(P[i*3], P[i*3+1], P[i*3+2]); g.quaternion.set(Q[i*4], Q[i*4+1], Q[i*4+2], Q[i*4+3]); });
  }

  const label = R => R.d.id + (R.d.alias ? '·' + R.d.alias : '');
  const badge = R => `<span class="role"><i class="sw" style="background:${hex(R.col.m)}"></i>${esc(label(R))}</span>`;
  function colName(R, c) {
    if (c === 'pos') return '根位置 <span class="cn">列0-2</span>';
    if (c === 'rot') return '根姿态 <span class="cn">列3-6</span>';
    return `${esc(R.md.colName[c] || '关节')} <span class="cn">列${c}</span>`;
  }
  function fmtDiff(R, e) {
    if (e[0] === 'pos') return `<div class="row">${badge(R)} ${colName(R, 'pos')} Δ(${e[1].map(sgn).join(', ')}) cm</div>`;
    if (e[0] === 'rot') return `<div class="row">${badge(R)} ${colName(R, 'rot')} 转动 ${e[1].toFixed(1)}°</div>`;
    return `<div class="row">${badge(R)} ${colName(R, e[0])} ${e[1].toFixed(1)}° → ${e[2].toFixed(1)}° <span class="dl">Δ${sgn(e[2] - e[1])}°</span></div>`;
  }

  function rootCenter() {
    const pts = robots.map(R => { const lay = show.m || !show.o ? 'm' : 'o', p = R.P[lay], r = R.md.M.rootIdx;
      return new THREE.Vector3(p[r*3], p[r*3+2], -p[r*3+1]); });
    return pts.reduce((s, p) => s.add(p), new THREE.Vector3()).multiplyScalar(1/Math.max(1, pts.length));
  }
  function fitAll() {
    const box = new THREE.Box3(), pt = new THREE.Vector3();
    for (const R of robots) for (const lay of ['o', 'm']) {
      if (!R.layers[lay].root.visible) continue;
      const p = R.P[lay]; for (let i = 0; i < p.length; i += 3) box.expandByPoint(pt.set(p[i], p[i+2], -p[i+1]));
    }
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3()), radius = box.getSize(pt).length()/2 + 0.25;
    const tan = Math.tan(camera.fov*Math.PI/360)*Math.min(1, camera.aspect), dist = Math.max(2.8, 1.13*radius/Math.sin(Math.atan(tan)));
    const dir = camera.position.clone().sub(controls.target).normalize();
    controls.target.copy(center); camera.position.copy(center).addScaledVector(dir, dist); controls.update();
    prevCenter = rootCenter();
  }

  function apply(f) {
    cur = Math.max(0, Math.min(nTotal - 1, Math.round(f)));
    const rows = [];
    for (const R of robots) {
      const d = R.d, fo = Math.min(cur, d.n - 1), fm = Math.min(cur, d.n_mod - 1);
      poseLayer(R, 'o', R.fo, fo);
      poseLayer(R, 'm', R.fm, fm);
      R.layers.o.root.visible = show.o; R.layers.m.root.visible = show.m;
      R.ended = cur >= Math.max(d.n, d.n_mod);
      for (const e of d.diffs[String(cur)] || []) rows.push(fmtDiff(R, e));
    }
    if ($('follow').checked && prevCenter) {   // 跟随：只按根位置中心平移镜头，保留旋转 / 缩放
      const c = rootCenter(), dv = c.clone().sub(prevCenter);
      camera.position.add(dv); controls.target.add(dv); prevCenter = c;
    }
    $('slider').value = String(cur);
    $('time').textContent = `第 ${String(cur).padStart(4, '0')} / ${nTotal - 1} 帧   ${(cur/DATA.fps).toFixed(2)} s / ${(nTotal/DATA.fps).toFixed(2)} s`;
    $('diff-list').innerHTML = rows.length ? rows.join('') : '<span class="none">本帧没有修改</span>';
    drawTicks();
  }

  function updateMarkers() {
    const w = renderer.domElement.clientWidth, h = renderer.domElement.clientHeight, v = new THREE.Vector3();
    for (const R of robots) {
      const lay = show.m ? 'm' : 'o', p = R.P[lay], li = R.md.headLi, el = R.marker;
      v.set(p[li*3], p[li*3+2] + R.md.headOff, -p[li*3+1]).project(camera);
      el.hidden = !(show.m || show.o) || Math.abs(v.z) > 1 || Math.abs(v.x) > 1 || Math.abs(v.y) > 1;
      if (el.hidden) continue;
      const text = label(R) + (R.ended ? ' · 已结束' : '');
      if (el.textContent !== text) el.textContent = text;
      el.classList.toggle('dim', !!R.ended);
      el.style.left = Math.round((v.x + 1)*w/2) + 'px'; el.style.top = Math.round((1 - v.y)*h/2) + 'px';
    }
  }

  function drawTicks() {
    const cv = $('ticks'), w = cv.clientWidth || 800, h = 16, dpr = devicePixelRatio || 1;
    cv.width = w*dpr; cv.height = h*dpr; const ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h); const n = Math.max(1, nTotal - 1);
    ctx.fillStyle = 'rgba(255,205,60,.85)'; modFrames.forEach(f => ctx.fillRect(f/n*w - 1, 2, 2, 12));
    ctx.fillStyle = '#cfe3ff'; ctx.fillRect(cur/n*w - 1, 0, 2, h);
  }

  function buildPanels() {
    const sc = DATA.scene;
    $('title').textContent = `${DATA.group}`;
    $('sub').textContent = `场景 ${sc.name ? sc.name + '（' + sc.id + '）' : sc.id} · 导出于 ${DATA.exported} · ${robots.length} 个机器人 · ${nTotal} 帧`;
    $('legend').innerHTML = robots.map(R => `<tr><th scope="row">${esc(label(R))}<div class="ds">${esc(R.d.dataset)}</div></th>` +
      `<td><i class="sw" style="background:${hex(R.col.o)}"></i></td><td><i class="sw" style="background:${hex(R.col.m)}"></i>${R.d.mod ? '' : '<span class="cn">无修改</span>'}</td></tr>`).join('');
    let html = '';
    for (const R of robots) {
      const d = R.d, segs = EC.clusters(d.frames);
      html += `<div class="row">${badge(R)} ${d.n} 帧 · ` + (d.frames.length ? `<b>${d.frames.length}</b> 帧有修改（${segs.length} 段）` : '<span class="none">没有修改</span>') + '</div>';
      for (const s of d.summary) {
        const u = s.c === 'pos' ? 'cm' : '°';
        html += `<div class="row" style="padding-left:18px">${colName(R, s.c)} · ${s.nf} 帧 · 最大 Δ ${s.max}${u}</div>`;
      }
      for (const w of d.warns) html += `<div class="warn">${esc(label(R))}：${esc(w)}</div>`;
    }
    $('summary').innerHTML = html;
    const host = $('jumps'), segs = EC.clusters(modFrames), span = (a, b) => `f${a}${b > a ? '–' + b : ''} (${(a/DATA.fps).toFixed(2)}s)`;
    segs.slice(0, 40).forEach(([a, b]) => {
      const btn = document.createElement('button'); btn.textContent = '修改 ' + span(a, b);
      btn.onclick = () => { stop(); apply(a); }; host.appendChild(btn);
    });
    if (segs.length > 40) host.insertAdjacentHTML('beforeend', `<span class="none">…另有 ${segs.length - 40} 段（按 M 跳转）</span>`);
  }

  function play() { playing = true; playhead = cur; last = performance.now(); $('btn-play').textContent = '⏸ 暂停'; }
  function stop() { playing = false; $('btn-play').textContent = '▶ 播放'; }
  const toggle = () => (playing ? stop() : play());
  function nextMod() { const nx = modFrames.find(f => f > cur) ?? modFrames[0]; if (nx !== undefined) { stop(); apply(nx); } }

  function init() {
    setup(); loadModels();
    for (const d of DATA.robots) robots.push(buildRobot(d));
    if (!robots.length) throw new Error('没有机器人');
    nTotal = Math.max(1, ...robots.map(R => Math.max(R.d.n, R.d.n_mod)));
    modFrames = [...new Set(robots.flatMap(R => R.d.frames))].sort((a, b) => a - b);
    $('slider').max = String(nTotal - 1);
    buildPanels();
    apply(0); fitAll();
    $('fit').onclick = () => fitAll();
    $('btn-play').onclick = toggle;
    $('btn-prev').onclick = () => { stop(); apply(cur - 1); };
    $('btn-next').onclick = () => { stop(); apply(cur + 1); };
    $('btn-prev10').onclick = () => { stop(); apply(cur - 10); };
    $('btn-next10').onclick = () => { stop(); apply(cur + 10); };
    $('speed').onchange = e => { speed = parseFloat(e.target.value); };
    $('loop').onchange = e => { loop = e.target.checked; };
    $('show-orig').onchange = e => { show.o = e.target.checked; apply(cur); };
    $('show-mod').onchange = e => { show.m = e.target.checked; prevCenter = rootCenter(); apply(cur); };
    $('follow').onchange = () => { prevCenter = rootCenter(); };
    $('slider').oninput = e => { stop(); apply(parseInt(e.target.value, 10)); };
    $('ticks').onclick = e => { const r = $('ticks').getBoundingClientRect(); stop(); apply(Math.round(Math.max(0, Math.min(1, (e.clientX - r.left)/r.width))*(nTotal - 1))); };
    addEventListener('keydown', e => {
      const t = e.target;
      if ((t.tagName === 'INPUT' && t.type !== 'range' && t.type !== 'checkbox') || t.tagName === 'SELECT') return;
      const s = e.shiftKey ? 10 : 1;
      if (e.code === 'Space') { e.preventDefault(); toggle(); }
      else if (e.code === 'ArrowLeft') { e.preventDefault(); stop(); apply(cur - s); }
      else if (e.code === 'ArrowRight') { e.preventDefault(); stop(); apply(cur + s); }
      else if (e.code === 'Home') { stop(); apply(0); }
      else if (e.code === 'End') { stop(); apply(nTotal - 1); }
      else if (e.code === 'KeyM') nextMod();
      else if (e.code === 'Digit1') { const c = $('show-orig'); c.checked = !c.checked; c.onchange({ target: c }); }
      else if (e.code === 'Digit2') { const c = $('show-mod'); c.checked = !c.checked; c.onchange({ target: c }); }
    });
    requestAnimationFrame(animate);
    window.__ready = { ok: true, robots: robots.length, frames: nTotal };
  }
  function animate(now) {
    requestAnimationFrame(animate);
    const dt = Math.min(0.1, (now - last)/1000); last = now;
    if (playing) {
      playhead += dt*DATA.fps*speed;
      if (playhead >= nTotal) { if (loop) playhead %= nTotal; else { playhead = nTotal - 1; stop(); } }
      const f = Math.floor(playhead); if (f !== cur) apply(f);
    }
    controls.update(); renderer.render(scene, camera); updateMarkers();
  }
  try { init(); } catch (err) {
    console.error(err);
    $('load-error').hidden = false; $('load-error').textContent = `对比页载入失败：${err.message}`;
    window.__ready = { ok: false, error: String(err.message) };
  }
})();
