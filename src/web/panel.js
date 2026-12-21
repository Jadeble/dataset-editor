// 数据集修改器：右侧编辑页（只编辑点中的那一个机器人）/ 滚轮 0.1° / 手动平滑 / 复位 / 撤销 / 修改记录 / 交叉面板 / 保存
'use strict';
const UI = (() => {
  const RAD = 180/Math.PI, EPS = EC.EPS;
  const PART = { hip: '髋', knee: '膝', ankle: '踝', waist: '腰', head: '头', shoulder: '肩', elbow: '肘', wrist: '腕', torso: '躯干', neck: '颈' };
  let rowEls = [], tab = 'mod', wheelAcc = 0, wheelLast = null;

  const edRR = () => (S.edit && S.R[S.edit]) || null;
  const edDS = () => { const RR = edRR(); return RR ? RR.ds : null; };
  const swatch = n => `<i class="sw" style="background:${hex(n)}"></i>`;
  const robotTag = rid => { const RR = S.R[rid]; return RR ? `<span class="rt">${swatch(RR.col.m)}${esc(robotLabel(RR))}</span>` : `<span class="rt">${esc(rid)}</span>`; };
  const fo = (ds, f) => Math.min(f, ds.olen - 1);
  const winTag = e => (e.pre || e.post) ? `<span class="smt">平滑 −${e.pre}/+${e.post}</span>` : '<span class="nsm">未平滑</span>';

  // ---------------------------------------------------------------- 关节行
  function jointInfo(name) {
    const side = name.startsWith('left_') ? '左' : name.startsWith('right_') ? '右' : '';
    const [part, ...rest] = name.replace(/^(left|right)_/, '').replace(/_joint$/, '').split('_');
    const axis = rest.join('_'), p = PART[part] || part;
    const grp = ['hip', 'knee', 'ankle'].includes(part) ? side + '腿' : ['shoulder', 'elbow', 'wrist'].includes(part) ? side + '臂' : side + p;
    return { grp, short: p + (axis ? ' ' + axis : ''), full: side + p + (axis ? ' ' + axis : '') };
  }
  function makeRows(md) {
    if (md.rows) return md.rows;
    const rows = [];
    ['x', 'y', 'z'].forEach((a, k) => rows.push({ grp: '根位置（cm）', kind: 'pos', key: k, label: a, full: '根 ' + a }));
    ['绕 X', '绕 Y', '绕 Z'].forEach((a, c) => rows.push({ grp: '根旋转（°，绕世界轴，相对原始）', kind: 'rot', key: 'rot', comp: c, label: a, full: '根旋转 ' + a }));
    md.M.revolute.slice().sort((a, b) => a.col - b.col).forEach(j => {
      const ji = jointInfo(j.name);
      rows.push({ grp: ji.grp, kind: 'joint', key: j.col, label: ji.short, full: ji.full, joint: j.name,
        lim: j.limit ? [j.limit[0]*RAD, j.limit[1]*RAD] : [-180, 180] });
    });
    md.keyNames = { rot: '根旋转' }; rows.forEach(r => { if (r.kind !== 'rot') md.keyNames[r.key] = r.full; });
    md.rows = rows;
    return rows;
  }
  const keyName = (ds, k) => modelOf(S.R[ds.rid]).keyNames?.[k] ?? `第 ${k} 列`;

  // ---------------------------------------------------------------- 取值 / 设值
  const rvOf = (ds, arr, f) => EC.qlog(EC.qmul(EC.getQ(arr, f, ds.nc), EC.qconj(EC.getQ(ds.orig, fo(ds, f), ds.nc))));
  function val(ds, row, arr, f) {
    if (row.kind === 'rot') return rvOf(ds, arr, f)[row.comp]*RAD;
    return arr[f*ds.nc + row.key]*(row.kind === 'pos' ? 100 : RAD);
  }
  const origVal = (ds, row, f) => row.kind === 'rot' ? 0 : val(ds, row, ds.orig, fo(ds, f));
  const origTarget = (ds, k, f) => k === 'rot' ? EC.getQ(ds.orig, fo(ds, f), ds.nc) : ds.orig[fo(ds, f)*ds.nc + k];
  const isOrigTarget = (ds, k, f, t) => k === 'rot' ? EC.qdist(t, origTarget(ds, k, f)) < EPS : Math.abs(t - origTarget(ds, k, f)) < EPS;
  // 改值：已有关键帧保留它的平滑窗口；新关键帧按「自动套用」开关决定是否套用当前窗口
  function setTarget(ds, f, key, t) {
    let m = ds.edits.get(f); if (!m) { m = new Map(); ds.edits.set(f, m); }
    const old = m.get(key), [pre,post] = old ? [old.pre,old.post] : $('auto-smooth').checked ? smoothWin() : [0,0];
    m.set(key, { t, pre, post });
  }
  function setVal(row, v) {
    const ds = edDS(), f = S.cur;
    if (row.kind === 'rot') { const rv = rvOf(ds, ds.work, f); rv[row.comp] = v/RAD; setTarget(ds, f, 'rot', EC.qnorm(EC.qmul(EC.qexp(rv), origTarget(ds, 'rot', f)))); }
    else setTarget(ds, f, row.key, v/(row.kind === 'pos' ? 100 : RAD));
    commit(ds);
  }
  function commit(ds) { EC.cleanupEdits(EditStack.base(ds), ds.len, ds.nc, ds.edits); recomputeWork(ds); refresh(); }
  // 不能编辑的原因（空串 = 可以编辑）
  function editable() {
    const RR = edRR(); if (!RR) return '没有打开编辑页';
    if (!running()) return '场景还没有运行：机器人停在零位，只能管理数据集。点顶栏「▶ 运行」后才能播放和编辑。';
    if (!RR.ds) return `当前动作组「${S.group ?? '—'}」里 ${RR.id} 没有数据集。可在上面的下拉框选它的其它数据集（会切换动作组）。`;
    if (S.cur >= RR.ds.len) return `这条数据集只有 ${RR.ds.len} 帧，第 ${S.cur} 帧已结束，不能编辑。`;
    return '';
  }

  // ---------------------------------------------------------------- 撤销（全局栈，每步记住所属数据集）
  function pushUndo(input) {
    const step = EditStack.snapshot(Array.isArray(input)?input:[input]);
    S.undo.push(step);
    EditStack.trim(S.undo);
    S.redo = [];
  }
  function swapStep(from, to, verb) {
    if (S.busy || S.saving) return;
    if (Studio.previewing()) { Studio.discardPreview(); toast('已取消预览'); return; }
    const step = from.pop(); if (!step) return;
    stop(); wheelLast = null; S.dragRow = null;
    to.push(EditStack.applyStep(step));
    const list=step.map(s=>s.ds);
    recomputeWork(list); refresh();
    if (list.length>1 || edDS()!==list[0]) toast(verb+' '+(list.length>2?list.length+' 条数据集':list.map(ds=>ds.rid+' / '+ds.name).join('、')));
  }
  function applyTools(changes) {
    const list=changes.map(c=>c.ds);
    pushUndo(list); wheelLast=null; S.dragRow=null;
    for (const {ds,stage,edits} of changes) { ds.stage=stage; ds.edits=edits; }
    recomputeWork(list); refresh();
  }
  const undo = () => swapStep(S.undo, S.redo, '已撤销');
  const redo = () => swapStep(S.redo, S.undo, '已重做');

  // ---------------------------------------------------------------- 复位（目标 = 原始值，窗口 0/0）
  function resetRow(row) {
    if (editable()) return;
    const ds = edDS(), f = S.cur; pushUndo(ds);
    if (row.kind === 'rot') { const rv = rvOf(ds, ds.work, f); rv[row.comp] = 0; setTarget(ds, f, 'rot', EC.qnorm(EC.qmul(EC.qexp(rv), origTarget(ds, 'rot', f)))); }
    else setTarget(ds, f, row.key, origTarget(ds, row.key, f));
    commit(ds);
  }
  function resetFrame() {
    if (editable()) return;
    const ds = edDS(), f = S.cur, keys = new Set(EC.diffKeys(ds.work, ds.orig, f, ds.nc, fo(ds, f)));
    (ds.edits.get(f) || new Map()).forEach((_, k) => keys.add(k));
    if (!keys.size) return toast(`${ds.rid} 第 ${f} 帧已经是原始姿态`);
    pushUndo(ds); keys.forEach(k => setTarget(ds, f, k, origTarget(ds, k, f))); commit(ds);
  }
  function resetSegment(ds, a, b) {
    const keys = new Set();
    for (let f = a; f <= b; f++) EC.diffKeys(ds.work, ds.orig, f, ds.nc, fo(ds, f)).forEach(k => keys.add(k));
    if (!keys.size) return;
    pushUndo(ds);
    for (let f = a; f <= b; f++) keys.forEach(k => setTarget(ds, f, k, origTarget(ds, k, f)));
    commit(ds); toast(`${ds.rid} f${a}–${b} 已复位到原始（保存后生效）`);
  }
  function dropKeyframe(ds, f) { pushUndo(ds); ds.edits.delete(f); commit(ds); }

  // ---------------------------------------------------------------- 手动平滑
  function smoothWin() {
    const g = id => { const el = $(id), v = Math.max(0, Math.min(500, parseInt(el.value, 10) || 0)); el.value = v; return v; };
    return [g('sm-pre'), g('sm-post')];
  }
  // 一次应用多个窗口，只记一步撤销。未改动的窗口不写回。
  function applyWindows(ds, windows) { // [[编辑项, 前帧数, 后帧数]]
    const changes = windows.filter(([e, pre, post]) => e.pre !== pre || e.post !== post);
    if (!changes.length) return 0;
    pushUndo(ds); wheelLast = null;
    for (const [e, pre, post] of changes) { e.pre = pre; e.post = post; }
    commit(ds);
    return changes.length;
  }
  function smoothItems(ds, f, edits) {
    const [defPre, defPost] = smoothWin();
    const body = document.createElement('div');
    body.innerHTML = `<div class="small">前、后各填 0–500 的整数。两边都填 0 可取消该项平滑。</div>
      <table class="sm-items"><thead><tr><th>本帧修改项</th><th>前（帧）</th><th>后（帧）</th><th>窗口范围</th><th>快捷设置</th></tr></thead><tbody></tbody></table>`;
    const tbody = body.querySelector('tbody');
    // 直接关联编辑项，根位置 x/y/z 各一行，根旋转的四元数只列一次。
    const rows = [...edits].map(([k, e]) => {
      const name = esc(keyName(ds, k)), tr = tbody.insertRow();
      const detail = isZeroKf(ds, k, f, e.t) ? '插值锚点' : `${fmtSaved(ds, k, f)} → ${fmtTarget(ds, k, f, e.t)}`;
      const field = (label, v) => `<input aria-label="${name} ${label}帧数" type="number" required min="0" max="500" step="1" value="${v}">`;
      tr.innerHTML = `<td class="sm-name">${name}${k === 'rot' ? '（三轴共用）' : ''}<div class="small">${detail}</div></td>
        <td>${field('前', e.pre)}</td><td>${field('后', e.post)}</td><td class="sm-range"></td>
        <td class="sm-actions"><button>套用 ${defPre}/${defPost}</button> <button>清零</button></td>`;
      const [pre, post] = tr.querySelectorAll('input'), range = tr.querySelector('.sm-range');
      const preview = () => {
        const a = pre.valueAsNumber, b = post.valueAsNumber;
        range.textContent = !pre.validity.valid || !post.validity.valid ? '—' :
          a || b ? `${Math.max(0, f - a)}–${Math.min(ds.len - 1, f + b)}` : '未平滑';
        range.classList.toggle('smt', !!(a || b));
      };
      const [fill, clear] = tr.querySelectorAll('button');
      fill.onclick = () => { pre.value = defPre; post.value = defPost; preview(); };
      clear.onclick = () => { pre.value = post.value = 0; preview(); };
      tr.oninput = preview; preview();
      return { e, pre, post };
    });
    return SceneUI.modal({ title: `逐项平滑 · ${ds.rid} · 第 ${f} 帧`, hint: 'windows', body,
      buttons: [{ label: '取消' }, { label: '应用', primary: true, before: () => {
        for (const { pre, post } of rows) if (!pre.reportValidity() || !post.reportValidity()) return false;
        const n = applyWindows(ds, rows.map(({ e, pre, post }) => [e, pre.valueAsNumber, post.valueAsNumber]));
        if (n) toast(`第 ${f} 帧已更新 ${n} 项平滑窗口`);
      } }] });
  }
  function smoothFrame(mode) {
    const why = editable(); if (why) return toast(why, 3500, true);
    const ds = edDS(), f = S.cur, m = ds.edits.get(f);
    if (!m || !m.size) return toast(`第 ${f} 帧没有编辑。先改值，再点平滑`);
    stop();
    if (mode === 'items') return smoothItems(ds, f, m);
    const [pre, post] = mode === 'clear' ? [0, 0] : smoothWin();
    applyWindows(ds, [...m.values()].map(e => [e, pre, post]));
    toast(pre || post ? `第 ${f} 帧 ${m.size} 项：平滑 前 ${pre} 帧 / 后 ${post} 帧` : `第 ${f} 帧已取消平滑`);
  }
  function smoothAll() {
    const why = editable(); if (why) return toast(why, 3500, true);
    const ds = edDS(), list = EC.abruptKeys(EditStack.base(ds), ds.nc, ds.edits);
    if (!list.length) return toast('当前数据集没有未平滑的编辑');
    const [pre, post] = smoothWin();
    applyWindows(ds, list.map(([f, k]) => [ds.edits.get(f).get(k), pre, post]));
    toast(`已给 ${list.length} 处未平滑编辑套用 前 ${pre} / 后 ${post} 帧`);
  }
  function smoothFromScene() {
    const sm = (S.scene && S.scene.smooth) || { pre: 10, post: 10 };
    $('sm-pre').value = sm.pre; $('sm-post').value = sm.post;
  }

  // ---------------------------------------------------------------- 编辑页
  function open(rid) {
    const RR = S.R[rid]; if (!RR) return;
    if (document.activeElement?.matches('.jr input[type=number]')) document.activeElement.blur();
    Studio.cancel(false); wheelLast=null; S.dragRow=null;
    S.edit = rid; $('main').classList.add('editing');
    build(RR); sync(); Studio.sync(); apply(S.cur, { force: true }); records(); status(); SceneUI.updateBar();
  }
  function close() {
    if (!S.edit) return;
    if (document.activeElement?.matches('.jr input[type=number]')) document.activeElement.blur();
    Studio.cancel(false); S.edit = null; Studio.sync(); S.dragRow = null; wheelLast = null;
    $('main').classList.remove('editing'); $('rows').replaceChildren(); rowEls = [];
    $('ed-close').classList.remove('flash');
    if (S.order.every(r => S.R[r])) { apply(S.cur, { force: true }); records(); status(); legend(); SceneUI.updateBar(); }
  }
  function robotClicked(rid, li) {
    if (!S.R[rid]) return;
    if (Studio.previewing()) return toast('请先应用或取消当前预览');
    if (S.edit !== rid) open(rid);
    if (li !== undefined && !Studio.selectLink(li)) focusLink(li);
  }
  function build(RR) {
    const md = modelOf(RR), rows = makeRows(md), host = $('rows');
    Channel.setRow(rows[0]);
    rowEls = []; host.replaceChildren(); host.scrollTop = 0;
    const h2 = document.createElement('h2');
    h2.innerHTML = `<span>关节 / 根位置 / 根旋转</span><span class="grow"></span><button title="把这个机器人本帧所有值复位到原始">本帧全部复位</button>`;
    h2.querySelector('button').onclick = resetFrame; host.appendChild(h2);
    Hints.add(h2.firstElementChild,'joint');
    let grp = null, heading;
    rows.forEach(row => {
      if (row.grp !== grp) { grp = row.grp; heading = document.createElement('div'); heading.className = 'grp'; heading.textContent = grp; host.appendChild(heading); }
      const el = document.createElement('div'); el.className = 'jr';
      const title = row.kind === 'joint' ? `${row.full}\n${row.joint}（CSV 第 ${row.key} 列）\n限位 ${row.lim[0].toFixed(1)}° ~ ${row.lim[1].toFixed(1)}°` : row.full;
      el.innerHTML = `<span class="jn" title="${esc(title)}">${esc(row.label)}</span><input type="range" step="0.1"><input type="number" step="0.1"><span class="jd"></span><button title="复位到原始（本帧）">↺</button>`;
      const [rng, num] = el.querySelectorAll('input');
      el.addEventListener('pointerdown', () => Channel.setRow(row));
      el.addEventListener('focusin', () => Channel.setRow(row));
      if (row.kind === 'joint') { rng.min = row.lim[0]; rng.max = row.lim[1]; }
      if (row.kind === 'rot') { rng.min = -180; rng.max = 180; }
      rng.addEventListener('input', () => {
        if (editable()) return updateValues();
        if (S.dragRow !== el) { pushUndo(edDS()); S.dragRow = el; }
        stop(); setVal(row, parseFloat(rng.value));
      });
      rng.addEventListener('change', () => { S.dragRow = null; invalidateWork([]); });
      num.addEventListener('change', () => {
        const v = parseFloat(num.value); if (!isFinite(v) || editable()) return updateValues();
        pushUndo(edDS()); stop(); setVal(row, v);
      });
      num.addEventListener('keydown', e => { if (e.key === 'Enter') num.blur(); });
      el.querySelector('button').onclick = () => resetRow(row);
      host.appendChild(el); rowEls.push({ el, rng, num, heading, dl: el.querySelector('.jd'), row });
    });
    $('ed-sw').style.background = hex(RR.col.m);
    $('ed-title').textContent = RR.id;
    $('ed-model').textContent = `模型 ${RR.model}`;
  }
  // 当前帧的值。未运行 / 本组无数据 → 显示零位。
  function updateValues() {
    const RR = edRR(); if (!RR || !rowEls.length) return;
    const why = editable(), ds = RR.ds, f = S.cur;
    $('rows').classList.toggle('off', !!why);
    if ($('ed-info').textContent !== why) $('ed-info').textContent = why;
    $('ed-frame').textContent = !running() ? '未运行（零位）' : ds ? `第 ${f} 帧 / ${ds.len - 1}` : `第 ${f} 帧`;
    const live = running() && ds, fr = live ? Math.min(f, ds.len - 1) : 0, km = live ? ds.edits.get(fr) : null;
    const query=$('joint-search').value.trim().toLowerCase(), onlyChanged=$('joint-changed').checked;
    let group;
    for (const o of rowEls) {
      let v, ov;
      if (live) { v = val(ds, o.row, viewWork(ds), fr); ov = origVal(ds, o.row, fr); }
      else { v = o.row.kind === 'pos' ? RR.zero[o.row.key]*100 : 0; ov = v; }
      const d = v - ov, chg = Math.abs(d) > 1e-4, key = km && km.get(o.row.key);
      if (o.row.kind === 'pos' && S.dragRow !== o.el) {
        o.rng.min = Math.min(ov - 50,v - 10).toFixed(1); o.rng.max = Math.max(ov + 50,v + 10).toFixed(1);
      }
      if (S.dragRow !== o.el) o.rng.value = v;
      if (document.activeElement !== o.num) o.num.value = v.toFixed(2);
      o.dl.textContent = chg ? (d > 0 ? '+' : '') + d.toFixed(2) : '·';
      o.el.classList.toggle('chg', chg);
      o.el.hidden = (onlyChanged && !chg && !key) || !(o.row.full+' '+o.row.grp+' '+(o.row.joint||'')).toLowerCase().includes(query);
      if (group!==o.heading) { group=o.heading; group.hidden=true; }
      if (!o.el.hidden) group.hidden=false;
      o.el.classList.toggle('key', !!key);
      o.el.classList.toggle('sm', !!key && !!(key.pre || key.post));
      o.el.classList.toggle('lim', o.row.kind === 'joint' && (v < o.row.lim[0] - 0.01 || v > o.row.lim[1] + 0.01));
      const t1 = chg ? `原始 ${ov.toFixed(2)}，现在 ${v.toFixed(2)}` : '';
      const t2 = key ? `关键帧：${(key.pre || key.post) ? `平滑 −${key.pre}/+${key.post}` : '未平滑（只改本帧）'}` : '';
      o.el.title = [t1, t2].filter(Boolean).join('\n');
    }
    Channel.draw();
  }
  function focusLink(li) {
    const RR = edRR(); if (!RR) return;
    const M = modelOf(RR).M;
    let l = li, key = 0;
    while (l !== M.rootIdx && l >= 0) { const j = M.jointOf[l]; if (j && j.col !== undefined) { key = j.col; break; } l = M.parentOf[l]; }
    const o = rowEls.find(o => o.row.key === key); if (!o) return;
    Channel.setRow(o.row);
    if (o.el.hidden) { $('joint-search').value=''; $('joint-changed').checked=false; updateValues(); }
    o.el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    o.el.classList.remove('flash'); void o.el.offsetWidth; o.el.classList.add('flash');
  }
  // 滚轮：鼠标在滑块或数值框上才改值；每格 0.1°（根位置 0.1 cm），Shift 每格 1。触控板小 delta 累积到 50 算一格。
  function onWheel(e) {
    const inp = e.target.closest && e.target.closest('.jr input'); if (!inp) return;
    e.preventDefault();
    const o = rowEls.find(o => o.rng === inp || o.num === inp); if (!o || editable()) return;
    Channel.setRow(o.row);
    const d = e.deltaY || e.deltaX; if (!d) return;
    let steps;
    if (e.deltaMode !== 0 || Math.abs(d) >= 50) { steps = -Math.sign(d); wheelAcc = 0; }
    else { wheelAcc += d; if (Math.abs(wheelAcc) < 50) return; steps = -Math.sign(wheelAcc); wheelAcc = 0; }
    const ds = edDS(), now = performance.now(), f = S.cur;
    if (!(wheelLast && wheelLast.el === o.el && wheelLast.ds === ds && wheelLast.f === f && now - wheelLast.t < 800)) pushUndo(ds);
    wheelLast = { el: o.el, ds, f, t: now };
    stop();
    if (document.activeElement === o.num) o.num.blur();
    setVal(o.row, val(ds, o.row, ds.work, f) + steps*(e.shiftKey ? 1 : 0.1));
  }

  // ---------------------------------------------------------------- 数据集下拉 / 头部 / 图例
  function sync() {
    const RR = edRR(); if (!RR) return;
    $('ed-alias').textContent = aliasFor(RR) ? `· ${aliasFor(RR)}` : '· （无别名）';
    const sel = $('ed-ds'), cur = running() ? (RR.ds ? RR.ds.id : '') : RR.pub.active;
    const by = new Map();
    for (const d of RR.pub.datasets) { if (!by.has(d.group)) by.set(d.group, []); by.get(d.group).push(d); }
    let h = cur ? '' : `<option value="" selected>（当前动作组没有数据集）</option>`;
    for (const g of [...by.keys()].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }))) {
      h += `<optgroup label="动作组 ${esc(g)}">` + by.get(g).map(d => {
        const ds = RR.data[d.id], mark = (ds && EditStack.dirty(ds) ? ' ●' : '') + (d.modified ? ' ✎' : '');
        return `<option value="${esc(d.id)}"${d.id === cur ? ' selected' : ''}>${esc(d.name)}${mark} · ${d.frames} 帧</option>`;
      }).join('') + '</optgroup>';
    }
    if (!RR.pub.datasets.length) h = '<option value="" selected>（没有数据集，点「＋ 导入」）</option>';
    sel.innerHTML = h;
    $('ed-ds-del').disabled = !cur;
  }
  async function pickDS(did) {
    const RR = edRR(); if (!RR || !did) return sync();
    const d = RR.pub.datasets.find(x => x.id === did); if (!d) return sync();
    try {
      const st = await api('/api/robot/update', { robot: RR.id, active: did });
      if (running()) S.group = d.group;
      await syncScene(st.scene);
      if (running() && d.group !== S.group) toast(`已切换到动作组 ${d.group}`);
    } catch (e) { toastBad('切换数据集失败：' + e.message); sync(); }
  }
  function legend() {
    const el = $('legend');
    if (!S.order.length) { el.innerHTML = '<span class="none">还没有机器人</span>'; $('warns').innerHTML = ''; return; }
    el.innerHTML = '<b>机器人</b><b>原始</b><b>修改</b><b>数据集</b>' + S.order.map(rid => {
      const RR = S.R[rid], dsn = !running() ? '未运行（零位）' : RR.ds ? RR.ds.name : '本组无数据';
      return `<span class="rt link" data-rid="${esc(rid)}" title="单击打开编辑页">${swatch(RR.col.m)}${esc(robotLabel(RR))}</span>`
        + `<span>${swatch(RR.col.o)}</span><span>${swatch(RR.col.m)}</span><span class="dsn" title="${esc(dsn)}">${esc(dsn)}</span>`;
    }).join('');
    const w = []; for (const RR of shown()) for (const x of RR.ds.warns) w.push(`${RR.id} / ${RR.ds.name}：${x}`);
    $('warns').innerHTML = w.slice(0, 6).map(x => `<div class="warn">⚠ ${esc(x)}</div>`).join('');
  }

  // ---------------------------------------------------------------- 面板
  function crossPanel(cs) {
    const el = $('cross-list'), run = running(); $('cross').classList.toggle('ok', !cs.length);
    $('cross-count').textContent = !run ? '' : cs.length ? `：${cs.length} 处` : '：无';
    el.innerHTML = !run ? '<span class="none">未运行</span>' : cs.length
      ? cs.slice(0, 40).map(c => `<div class="row">${robotTag(c.a)} ${esc(bodyLabel(c.a, c.i).split(':')[1])} ↔ ${robotTag(c.b)} ${esc(bodyLabel(c.b, c.j).split(':')[1])} <span class="dep">穿入 ${(c.pen*100).toFixed(1)} cm</span></div>`).join('')
      : '<span class="none">修改层本帧无肢体交叉</span>';
  }
  const fmtNum = x => (Math.abs(x) < 0.005 ? 0 : x).toFixed(2);
  function fmtTarget(ds, k, f, t) {
    if (k === 'rot') { const rv = EC.qlog(EC.qmul(t, EC.qconj(origTarget(ds, 'rot', f)))).map(x => x*RAD); return `(${rv.map(fmtNum).join(', ')})°`; }
    return k < 3 ? fmtNum(t*100) + ' cm' : fmtNum(t*RAD) + '°';
  }
  const fmtSaved = (ds, k, f) => fmtTarget(ds, k, f, k === 'rot' ? EC.getQ(EditStack.base(ds), f, ds.nc) : EditStack.base(ds)[f*ds.nc + k]);
  const isZeroKf = (ds, k, f, t) => k === 'rot' ? EC.qdist(t, EC.getQ(EditStack.base(ds), f, ds.nc)) < EPS : Math.abs(t - EditStack.base(ds)[f*ds.nc + k]) < EPS;
  function segInfo(ds, a, b) {
    const mx = new Map();
    for (let f = a; f <= b; f++) for (const k of EC.diffKeys(ds.work, ds.orig, f, ds.nc, fo(ds, f))) {
      const d = k === 'rot' ? Math.hypot(...rvOf(ds, ds.work, f))*RAD : (ds.work[f*ds.nc + k] - ds.orig[fo(ds, f)*ds.nc + k])*(k < 3 ? 100 : RAD);
      if (!mx.has(k) || Math.abs(d) > Math.abs(mx.get(k))) mx.set(k, d);
    }
    return [...mx].sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]));
  }
  // 编辑页开着 → 只列这个机器人；关着 → 列当前动作组里所有在播放的机器人
  const scope = () => S.edit ? [edRR()].filter(RR => RR && RR.ds) : shown();
  function operationRow(op,rid) {
    return `<div class="seg">${robotTag(rid)}<span class="link" data-go="${Number(op.at)}">f${Number(op.at)}</span><span class="what">${esc(op.label)} <span class="small">f${Number(op.a)}–${Number(op.b)} · ${Number(op.count)} 帧</span></span></div>`;
  }
  function records() {
    if (!running()) {
      for (const t of ['mod', 'pend', 'hist']) $('rec-' + t).innerHTML = '<span class="none">场景运行后显示</span>';
      return;
    }
    const list = scope(), mine = RR => RR.id === S.edit;
    // 修改帧（与原始不同，含已保存和未保存）
    let h = '', cnt = [];
    for (const RR of list) {
      const ds = RR.ds, fr = []; for (let f = 0; f < ds.len; f++) if (ds.mf[f]) fr.push(f);
      cnt.push(`${RR.id} ${fr.length} 帧`);
      EC.clusters(fr).slice(0, 300).forEach(([a, b]) => {
        const info = segInfo(ds, a, b), what = info.slice(0, 4).map(([k, d]) => `${esc(keyName(ds, k))} <span class="dl">${d > 0 ? '+' : ''}${d.toFixed(1)}${k !== 'rot' && k < 3 ? 'cm' : '°'}</span>`).join('，') + (info.length > 4 ? ` 等 ${info.length} 项` : '');
        h += `<div class="seg">${robotTag(RR.id)}<span class="link" data-go="${a}">f${a}${b > a ? '–' + b : ''}</span><span class="what">${what}</span>`
          + (mine(RR) ? `<button class="jm" data-reset="${a},${b}" title="这段全部复位到原始（保存后写入）">复位此段</button>` : '') + '</div>';
      });
    }
    $('rec-mod').innerHTML = list.length ? `<div class="small">与原始不同的帧（含已保存、未保存和平滑过渡帧）：${cnt.join('，')}</div>` + (h || '<span class="none">与原始完全相同</span>')
      : '<span class="none">当前动作组没有数据</span>';
    // 未保存的区间操作与手动关键帧
    h = '';
    for (const RR of list) {
      const ds = RR.ds;
      for (const op of ds.stage?.ops || []) h+=operationRow(op,RR.id);
      [...ds.edits.keys()].sort((x, y) => x - y).forEach(f => {
        const items = [...ds.edits.get(f)].map(([k, e]) => (isZeroKf(ds, k, f, e.t) ? `${esc(keyName(ds, k))} 保持（插值锚点）` : `${esc(keyName(ds, k))} ${fmtSaved(ds, k, f)} → <span class="dl">${fmtTarget(ds, k, f, e.t)}</span>`) + ' ' + winTag(e));
        h += `<div class="seg">${robotTag(RR.id)}<span class="link" data-go="${f}">f${f}</span><span class="what">${items.join('；')}</span>`
          + (mine(RR) ? `<button data-drop="${f}" title="删掉这一帧的编辑">×</button>` : '') + '</div>';
      });
    }
    const others = allDS().filter(ds => EditStack.dirty(ds) && !list.some(RR => RR.ds === ds));
    const more = others.length ? `<div class="small warn">另有未保存的编辑：${others.map(ds => `${esc(ds.rid)} / ${esc(ds.name)}（${ds.pf.reduce((a,b)=>a+b,0)} 帧）`).join('，')}。「全部保存」会一起保存。</div>` : '';
    $('rec-pend').innerHTML = (h ? '<div class="small">区间操作与手动关键帧。点击帧号回看。</div>' + h : '<span class="none">没有未保存的编辑</span>') + more;
    // 保存记录
    h = '';
    for (const RR of list) for (const e of RR.ds.log.slice().reverse()) for (const it of e.items || []) {
      const ops = (it.operations || []).map(op=>operationRow(op,RR.id)).join('');
      const kf = (it.keyframes || []).map(k => `<div class="cn">· <span class="link" data-go="${Number(k.f)}">f${Number(k.f)}</span>（${(k.pre || k.post) ? `平滑 −${Number(k.pre)}/+${Number(k.post)}` : '未平滑'}）：${(k.cols || []).map(c => `${esc(c.name)} ${esc(c.from)} → ${esc(c.to)}`).join('；')}</div>`).join('');
      const ch = (it.changed || []).map(([a, b]) => `<span class="link" data-go="${Number(a)}">f${Number(a)}${b > a ? '–' + Number(b) : ''}</span>`).join('、');
      h += `<div class="row">${robotTag(RR.id)} <b>${esc(e.time)}</b>${e.note ? ` · ${esc(e.note)}` : ''}<div>实际改动帧 ${ch || '—'}</div>${ops}${kf}</div>`;
    }
    $('rec-hist').innerHTML = h || '<span class="none">还没有通过本工具保存过</span>';
  }
  function status() {
    const dirty = allDS().filter(EditStack.dirty), why = S.edit ? editable() : 'x';
    $('dirty').textContent = dirty.length ? `未保存 ${dirty.length} 条数据集` : running() && S.order.length ? '已全部保存' : '';
    if (Studio.previewing() && !dirty.length) $('dirty').textContent='预览未应用';
    $('dirty').classList.toggle('clean', !dirty.length && !Studio.previewing());
    $('btn-save').disabled = $('btn-save2').disabled = Studio.previewing() || !dirty.length || S.saving;
    const ds = edDS(), st = $('ed-status');
    if (ds && EditStack.dirty(ds)) {
      const count = [...ds.edits.values()].reduce((s, m) => s + m.size, 0); let pend = 0; for (let f = 0; f < ds.len; f++) pend += ds.pf[f];
      st.textContent = `${ds.stage?.ops.length || 0} 次操作 · ${count} 个关键点 · ${pend} 帧待存`;
    } else st.textContent = ds ? '本数据集无未保存编辑' : '';
    if (ds?.preview) st.textContent='正在预览，应用后可撤销';
    st.classList.toggle('clean', !(ds && (ds.preview || EditStack.dirty(ds))));
    $('btn-discard').disabled = !(ds && EditStack.dirty(ds));
    $('btn-undo').disabled = !S.undo.length; $('btn-redo').disabled = !S.redo.length;
    for (const id of ['sm-items', 'sm-frame', 'sm-unframe', 'sm-all']) $(id).disabled = !!why;
  }
  function jumps() {
    const host = $('jumps'); host.innerHTML = '';
    if (!running()) { $('cross-total').textContent = '0'; return; }
    const { frames, clusters } = crossClusters(); $('cross-total').textContent = frames.length;
    clusters.slice(0, 80).forEach(([a, b]) => {
      let mx = 0; for (let f = a; f <= b; f++) if (S.cross[f] && S.cross[f][0]) mx = Math.max(mx, S.cross[f][0].pen);
      const btn = document.createElement('button'); btn.textContent = `交叉 f${a}${b > a ? '–' + b : ''} · ${(mx*100).toFixed(1)}cm`;
      btn.onclick = () => go(a); host.appendChild(btn);
    });
    if (clusters.length > 80) host.insertAdjacentHTML('beforeend', `<span class="small">…共 ${clusters.length} 段</span>`);
  }
  function refresh() {
    apply(S.cur, { force: true }); sync(); records(); status(); legend();
    if (S.crossDone) jumps();
    SceneUI.updateBar();
  }
  function groupChanged() { sync(); records(); status(); legend(); if (S.crossDone) jumps(); }

  // ---------------------------------------------------------------- 保存（一次保存所有有编辑的数据集）
  async function save() {
    if (S.busy || S.saving) return false;
    if (Studio.previewing() && !(await Studio.resolvePreview())) return false;
    if (!running()) { toast('场景还没有运行'); return false; }
    if (document.activeElement?.matches('.jr input[type=number]')) document.activeElement.blur();
    const dirty = allDS().filter(EditStack.dirty);
    if (!dirty.length) { toast('没有未保存的编辑'); return true; }
    stop();
    // 未平滑的单帧突变（复位到原始值的不算）
    const abrupt = [];
    for (const ds of dirty) for (const [f, k] of EC.abruptKeys(EditStack.base(ds), ds.nc, ds.edits))
      if (!isOrigTarget(ds, k, f, ds.edits.get(f).get(k).t)) abrupt.push(`${ds.rid} / ${ds.name} f${f} ${keyName(ds, k)}`);
    if (abrupt.length && !(await SceneUI.confirmM({ title: '有未平滑的单帧突变',
      body: `<p>${abrupt.length} 处编辑没有平滑（前后窗口都是 0），保存后这些帧会和相邻帧跳变：</p><div class="files">${abrupt.slice(0, 30).map(x => `<div class="file">${esc(x)}</div>`).join('')}${abrupt.length > 30 ? `<div class="small">…共 ${abrupt.length} 处</div>` : ''}</div><p class="small">可以先在编辑页点「平滑全部未平滑」。</p>`,
      ok: '仍然保存', cancel: '返回修改' }))) return false;
    S.saving = true; lockControls(); status();
    clearTimeout(S.draftT); S.draftT=null;
    const msg = $('save-msg'); msg.className = ''; msg.textContent = '保存中…';
    try {
      await S.writingDraft?.catch(()=>{});
      const items = [], logItems = [], fin = new Map();
      for (const ds of dirty) {
        const nc = ds.nc, w = ds.work.slice();
        for (let f=0;f<ds.len;f++) {
          const q=EC.getQ(w,f,nc);
          // 保持未修改的有效四元数逐值不变，修正新算出的旋转及原文件中明显失准的旋转。
          const drift=Math.abs(Math.hypot(...q)-1);
          if (drift>.00999 || drift>1e-6 && q.some((x,k)=>x!==ds.saved[f*nc+3+k]))
            w.set(EC.qnorm(q),f*nc+3);
        }
        for (let i = 0; i < w.length; i++) w[i] = Math.round(w[i]*1e6)/1e6;
        const fr = [];
        for (let f = 0; f < ds.len; f++) for (let c = 0; c < nc; c++) if (Math.abs(w[f*nc + c] - ds.saved[f*nc + c]) > 5e-7) { fr.push(f); break; }
        fin.set(ds, w);
        if (!fr.length) continue;
        items.push({ robot: ds.rid, dataset: ds.id, mtime: ds.mtime, rows: Array.from({ length: ds.len }, (_, f) => Array.from(w.subarray(f*nc, (f + 1)*nc))) });
        const keyframes = [];
        [...ds.edits.keys()].sort((x, y) => x - y).forEach(f => {
          const byWin = new Map();
          for (const [k, e] of ds.edits.get(f)) {
            if (isZeroKf(ds, k, f, e.t)) continue;
            const wk = `${e.pre}/${e.post}`; if (!byWin.has(wk)) byWin.set(wk, { f, pre: e.pre, post: e.post, cols: [] });
            byWin.get(wk).cols.push({ name: keyName(ds, k), from: fmtSaved(ds, k, f), to: fmtTarget(ds, k, f, e.t) });
          }
          keyframes.push(...byWin.values());
        });
        logItems.push({ robot: ds.rid, alias: aliasFor(S.R[ds.rid],ds), dataset: ds.id, name: ds.name, keyframes, operations: ds.stage?.ops || [], changed: EC.clusters(fr) });
      }
      if (!items.length) {
        for (const ds of dirty) EditStack.clear(ds);
        recomputeWork(dirty); EditStack.forget(S,new Set(dirty));
        msg.textContent = '编辑后的数据与文件相同，没有需要写入的内容'; refresh(); return true;
      }
      const body = { items, log: { note: $('note').value.trim(), items: logItems }, draft: null };
      let res = await api('/api/save', body, { allow: [409] });
      if (res.__status === 409) {
        const ok = await SceneUI.confirmM({ title: '文件已被外部修改', body: `<p>${esc(res.error)}</p><p>仍然用当前编辑覆盖吗？旧文件会先备份到场景的 _备份/ 文件夹。</p>`, ok: '覆盖保存', danger: true });
        if (!ok) { msg.className = 'err'; msg.textContent = '已取消保存'; return false; }
        res = await api('/api/save', { ...body, force: true });
      }
      clearTimeout(S.draftT); S.draftT = null;
      for (const ds of dirty) {
        const wr = res.written[`${ds.rid}/${ds.id}`];
        if (wr) { ds.saved = fin.get(ds); ds.mtime = wr.mtime; ds.log.push({ ...res.entry, items: (res.entry.items || []).filter(it => it.robot === ds.rid && it.dataset === ds.id) }); }
        EditStack.clear(ds); ds.work = ds.saved; dsFlags(ds);
      }
      EditStack.forget(S,new Set(dirty)); Studio.dataChanged();
      combineFlags(); ticksDirty = true; $('note').value = '';
      updatePub(res.scene);
      Toolbox.forgetVersion();
      refresh();
      const files = Object.values(res.written).map(w => w.file).join('、');
      msg.className = 'ok'; msg.textContent = `已保存 ${files}（改动 ${logItems.map(it => `${it.robot} ${it.changed.reduce((n, [a, b]) => n + b - a + 1, 0)} 帧`).join('，')}；旧文件已备份）`;
      toast(`已保存 ${items.length} 条数据集到场景的 修改/ 文件夹`);
      return true;
    } catch (e) { msg.className = 'err'; msg.textContent = '保存失败：' + e.message; toastBad('保存失败：' + e.message, 6000); return false; }
    finally { S.saving = false; lockControls(); status(); if (isDirty()) markDraft(); }
  }

  function bind() {
    Channel.bind({
      val, origVal, setVal, pushUndo, editable, edDS, applyWindows, drop(ds,f,key) {
        const m=ds.edits.get(f);
        if (!m?.has(key)) return;
        pushUndo(ds); m.delete(key); if (!m.size) ds.edits.delete(f);
        commit(ds);
      }
    });
    $('joint-search').oninput = updateValues; $('joint-changed').onchange = updateValues;
    $('btn-undo').onclick = undo; $('btn-redo').onclick = redo;
    $('btn-save').onclick = () => save(); $('btn-save2').onclick = () => save();
    $('btn-discard').onclick = async () => {
      const ds = edDS(); if (!ds || !EditStack.dirty(ds)) return;
      if (!(await SceneUI.confirmM({ title: '放弃未保存的编辑', body: `丢弃 ${esc(ds.rid)} / ${esc(ds.name)} 的所有未保存编辑？（可撤销）`, ok: '放弃', danger: true }))) return;
      pushUndo(ds); EditStack.clear(ds); recomputeWork(ds); refresh();
    };
    $('sm-items').onclick = () => smoothFrame('items');
    $('sm-frame').onclick = () => smoothFrame('apply');
    $('sm-unframe').onclick = () => smoothFrame('clear');
    $('sm-all').onclick = smoothAll;
    for (const id of ['sm-pre', 'sm-post']) $(id).addEventListener('change', () => {
      const [pre, post] = smoothWin(); if (S.scene) S.scene.smooth = { pre, post };
      api('/api/scene/meta', { smooth: { pre, post } }).catch(() => {});
    });
    document.querySelectorAll('#records .tabs button[data-t]').forEach(b => b.onclick = () => {
      tab = b.dataset.t; document.querySelectorAll('#records .tabs button[data-t]').forEach(x => x.classList.toggle('on', x === b));
      for (const t of ['mod', 'pend', 'hist']) $('rec-' + t).hidden = t !== tab;
    });
    $('records').addEventListener('click', e => {
      const t = e.target.closest('[data-go],[data-reset],[data-drop]'); if (!t) return;
      if (t.dataset.go !== undefined) go(Number(t.dataset.go));
      else if (t.dataset.reset && edDS()) { const [a, b] = t.dataset.reset.split(',').map(Number); resetSegment(edDS(), a, b); }
      else if (t.dataset.drop && edDS()) dropKeyframe(edDS(), Number(t.dataset.drop));
    });
    $('legend').addEventListener('click', e => { const t = e.target.closest('[data-rid]'); if (t) robotClicked(t.dataset.rid); });
    $('ed-close').onclick = async () => { if (!Studio.previewing() || await Studio.resolvePreview()) close(); };
    $('ed-alias').onclick = async () => {
      const RR = edRR(); if (!RR) return;
      const v = await SceneUI.promptM({ title: `${RR.id} 的别名`, label: '别名（显示在名字后面，例如 AS、HQ；可留空）', value: RR.pub.alias });
      if (v === null) return;
      try { const st = await api('/api/robot/update', { robot: RR.id, alias: v.trim() }); await syncScene(st.scene); }
      catch (e) { toastBad('修改别名失败：' + e.message); }
    };
    $('ed-ds').onchange = e => pickDS(e.target.value);
    $('ed-ds-add').onclick = () => { if (S.edit) SceneUI.addDatasets(S.edit); };
    $('ed-ds-del').onclick = () => { const RR = edRR(), id = $('ed-ds').value; if (RR && id) SceneUI.deleteDataset(RR.id, id); };
    $('rows').addEventListener('wheel', onWheel, { passive: false });
  }
  return { bind, open, close, robotClicked, updateValues, crossPanel, refresh, groupChanged, jumps, legend, sync, status,
    save, undo, redo, smoothFromScene, editable, applyTools, focusLink, makeRows };
})();
