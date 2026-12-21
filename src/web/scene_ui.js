// 数据集修改器：顶栏菜单 / 页内对话框 / 导入机器人和数据集 / 管理 / 打开·导入·新建场景 / 运行 / 草稿 / 退出
'use strict';
const SceneUI = (() => {
  const stack = [];
  let closing = false, quitting = false;
  const swatch = n => `<i class="sw" style="background:${hex(n)}"></i>`;
  const kb = n => n > 1 << 20 ? (n/(1 << 20)).toFixed(1) + ' MB' : Math.max(1, Math.round(n/1024)) + ' KB';

  // ---------------------------------------------------------------- 对话框（统一的页内模态框，Qt 与浏览器表现一致）
  // buttons: [{label, value, primary, danger, id, before(ctx)}]；before 返回 false = 不关闭，抛错 = 显示错误，其它 = 关闭并以返回值（或 value）结束
  function modal({ title, hint, body = '', buttons = [{ label: '确定', value: true, primary: true }], wide = false, onOpen, cancelValue = null }) {
    return new Promise(resolve => {
      const bg = document.createElement('div'); bg.className = 'modal-bg'; bg.style.zIndex = String(100 + stack.length*2);
      bg.innerHTML = `<div class="modal${wide ? ' wide' : ''}" role="dialog" aria-modal="true"><h3></h3><div class="mb"><div class="mbody"></div><div class="merr" hidden></div></div><div class="mf"></div></div>`;
      const m = bg.firstElementChild, mbody = m.querySelector('.mbody'), err = m.querySelector('.merr'), mf = m.querySelector('.mf');
      m.querySelector('h3').textContent = title;
      if (typeof body === 'string') mbody.innerHTML = body; else if (body) mbody.appendChild(body);
      const entry = { help: hint && Hints.add(m.querySelector('h3'), hint) };
      const done = v => {
        const i = stack.indexOf(entry);
        if (i < 0) return;
        Hints.hide();
        stack.splice(i, 1); bg.remove(); resolve(v);
      };
      const ctx = { el: m, body: mbody, close: done, error: msg => { err.textContent = msg || ''; err.hidden = !msg; }, buttons: {} };
      entry.cancel = () => { if (!entry.submitting) done(cancelValue); };
      for (const b of buttons) {
        const btn = document.createElement('button'); btn.textContent = b.label;
        if (b.primary) btn.className = 'primary'; if (b.danger) btn.className = 'danger'; if (b.id) btn.id = b.id;
        btn.onclick = async () => {
          if (!b.before) return done(b.value);
          entry.submitting = true;
          ctx.error(''); const all = [...mf.querySelectorAll('button')], was = all.map(x => x.disabled); all.forEach(x => x.disabled = true);
          try { const r = await b.before(ctx); if (r === false) return; done(r === undefined ? b.value : r); }
          catch (e) { ctx.error(e.message || String(e)); }
          finally { entry.submitting = false; all.forEach((x, i) => x.disabled = was[i]); }
        };
        mf.appendChild(btn); ctx.buttons[b.id || b.label] = btn;
      }
      document.body.appendChild(bg); stack.push(entry);
      onOpen && onOpen(ctx);
      const first = m.querySelector('.mbody input[type=text], .mbody textarea') || mf.querySelector('button.primary') || mf.querySelector('button');
      first && first.focus();
    });
  }
  const modalOpen = () => stack.length > 0;
  const alertM = (title, body) => modal({ title, body, buttons: [{ label: '知道了', value: true, primary: true }], cancelValue: true });
  const confirmM = ({ title, body, ok = '确定', cancel = '取消', danger = false }) =>
    modal({ title, body, buttons: [{ label: cancel, value: false }, { label: ok, value: true, primary: !danger, danger }], cancelValue: false });
  function promptM({ title, label = '', value = '', multiline = false, placeholder = '' }) {
    const id = 'pm' + Math.random().toString(36).slice(2);
    const field = multiline ? `<textarea id="${id}" placeholder="${esc(placeholder)}">${esc(value)}</textarea>` : `<input id="${id}" type="text" value="${esc(value)}" placeholder="${esc(placeholder)}">`;
    return modal({ title, body: `<div>${esc(label)}</div>${field}`, cancelValue: null,
      buttons: [{ label: '取消', value: null }, { label: '确定', primary: true, before: ctx => ctx.el.querySelector('#' + id).value }],
      onOpen: ctx => { const f = ctx.el.querySelector('#' + id); if (!multiline) f.addEventListener('keydown', e => { if (e.key === 'Enter') ctx.buttons['确定'].click(); }); } });
  }
  // 文件选择：Qt / 回退模式用系统对话框（/api/dialog）；开发浏览器模式没有对话框 → 输入路径
  async function pickPaths(kind, title) {
    if (BOOT.mode !== 'browser') {
      const r = await api('/api/dialog', { kind, title }, { allow: [501] });
      if (r.__status !== 501) return r.paths || [];
    }
    const hint = { urdf: 'URDF 文件的完整路径', csv: 'CSV 文件或文件夹的完整路径，每行一个（文件夹 = 其中所有 .csv）', scene_dir: '场景文件夹的完整路径（里面有 scene.json）', dir: '文件夹的完整路径' }[kind];
    const v = await promptM({ title, label: hint + '。当前是开发浏览器模式，没有文件对话框。', multiline: kind === 'csv' });
    return v === null ? [] : v.split('\n').map(s => s.trim()).filter(Boolean);
  }

  // ---------------------------------------------------------------- 顶栏
  function updateBar() {
    const sc = S.scene; if (!sc) return;
    const run = sc.running, lab = $('scene-label');
    lab.textContent = run ? `${sc.id}${sc.name ? ' · ' + sc.name : ''}` : `${sc.name || '新场景'}（未运行）`;
    lab.classList.toggle('draft', !run);
    lab.title = (run ? sc.folder : '还没有运行：场景只在内存里，点「▶ 运行」后才创建场景文件夹') + '\n点击重命名';
    document.title = `数据集修改器 · ${run ? sc.id : '未运行'}`;
    $('btn-run').hidden = run; $('btn-run').disabled = !S.order.length || S.busy > 0;
    const sel = $('grp-select');
    sel.innerHTML = S.groups.length ? S.groups.map(g => {
      const k = S.order.filter(rid => S.R[rid].pub.datasets.some(d => d.group === g)).length;
      return `<option value="${esc(g)}">${esc(g)}（${k}/${S.order.length}）</option>`;
    }).join('') : '<option value="">—</option>';
    if (S.group !== null) sel.value = S.group;
    sel.disabled = !run || !S.groups.length;
    $('grp-prev').disabled = $('grp-next').disabled = !run || S.groups.length < 2;
    $('chips').innerHTML = S.order.map(rid => {
      const RR = S.R[rid], cls = 'chip' + (S.edit === rid ? ' editing' : '') + (run && !RR.ds ? ' idle' : '');
      const tip = S.edit === rid ? '正在编辑' : '单击切换编辑对象';
      return `<button class="${cls}" data-rid="${esc(rid)}" title="${tip}">${swatch(RR.col.m)}${esc(robotLabel(RR))}</button>`;
    }).join('');
    $('empty').hidden = S.order.length > 0;
    UI.status(); UI.legend();
  }

  function closeMenus() { document.querySelectorAll('.menu.open').forEach(m => m.classList.remove('open')); }
  function prepMenus() {
    const run = running(), has = S.order.length > 0;
    const set = (cmd, on) => { const b = document.querySelector(`.menu [data-cmd="${cmd}"]`); if (b) b.disabled = !on; };
    set('add-ds', has); set('manage', has || Object.keys(S.scene.models).length > 0); set('export', run && shown().length > 0);
  }
  async function command(cmd, paths) {
    if (Studio.previewing() && !(await Studio.resolvePreview())) return;
    if (S.busy || S.saving) return;
    try {
      switch (cmd) {
        case 'new': return await newScene();
        case 'open': return await openScene();
        case 'import-scene': return await importScene();
        case 'rename': return await rename();
        case 'export': return await exportHTML();
        case 'quit': return await quit();
        case 'batch': return await BatchImport.open(paths);
        case 'add-robot': return await addRobot();
        case 'add-ds': return await addDatasets(S.edit || S.order[0]);
        case 'manage': return await manage();
      }
    } catch (e) { toastBad(e.message, 6000); console.error(e); }
  }

  // ---------------------------------------------------------------- CSV 列表（导入机器人 / 添加数据集共用）
  // st = {files:[inspect 结果]}；getModel() → {model} 或 {nc}
  function csvBlock(st, getModel, onChange) {
    const box = document.createElement('div');
    box.innerHTML = `<div class="line"><button data-a="pick">选择 CSV…</button><button data-a="clear">清空</button><span class="small" data-a="sum"></span></div><div class="files"></div>`;
    const render = () => {
      const ok = st.files.filter(f => f.ok).length;
      box.querySelector('[data-a=sum]').textContent = st.files.length ? `${ok} 个可用${st.files.length > ok ? `，${st.files.length - ok} 个有问题（不会导入）` : ''}` : '还没有选择';
      box.querySelector('.files').innerHTML = st.files.map((f, i) => `<div class="file"><span class="${f.ok ? 'ok' : 'err'}">${f.ok ? '✓' : '✗'}</span><span class="nm" title="${esc(f.path)}">${esc(f.name)}</span>`
        + `<span class="small">${f.ok ? `${f.frames} 帧 · ${f.cols} 列 · 动作组 ${esc(f.group)}` : esc(f.error || '')}</span><button data-rm="${i}" title="移除">×</button></div>`).join('');
      onChange && onChange();
    };
    st.recheck = async () => {
      if (!st.files.length) return render();
      const m = getModel(); if (!m) return render();
      const r = await api('/api/csv/inspect', { paths: st.files.map(f => f.path), ...m });
      st.files = r.files; render();
    };
    box.addEventListener('click', async e => {
      const a = e.target.dataset.a, rm = e.target.dataset.rm;
      if (rm !== undefined) { st.files.splice(Number(rm), 1); return render(); }
      if (a === 'clear') { st.files = []; return render(); }
      if (a !== 'pick') return;
      const m = getModel(); if (!m) return toastBad('先选择模型（URDF）');
      const paths = await pickPaths('csv', '选择这个机器人的数据集（CSV，可多选）'); if (!paths.length) return;
      try {
        const r = await api('/api/csv/inspect', { paths, ...m });
        const seen = new Set(st.files.map(f => f.path));
        for (const f of r.files) if (!seen.has(f.path)) { st.files.push(f); seen.add(f.path); }
        render();
      } catch (err) { toastBad(err.message, 6000); }
    });
    render();
    return box;
  }

  // ---------------------------------------------------------------- 导入机器人
  async function addRobot() {
    const models = Object.entries(S.scene.models);
    const st = { mode: models.length ? 'existing' : 'new', mid: models.length ? models[0][0] : null, urdf: null, summary: null, same: null, files: [] };
    const body = document.createElement('div');
    const robotName = S.scene.next_robot;
    body.innerHTML = `
      <div class="step"><b>① 模型（URDF）</b>
        ${models.length ? `<label class="line"><input type="radio" name="mm" value="existing" checked> 场景中已有的模型 <select data-a="mid">${models.map(([mid, m]) => `<option value="${esc(mid)}">${esc(mid)} · ${esc(m.robot)} · ${m.nc - 7} 个关节 · 已用于 ${m.users.length ? esc(m.users.join('、')) : '—'}</option>`).join('')}</select></label>` : ''}
        <label class="line"><input type="radio" name="mm" value="new"${models.length ? '' : ' checked'}> 新的 URDF <button data-a="urdf">选择 URDF…</button></label>
        <div data-a="urdf-info" class="small"></div>
      </div>
      <div class="step"><b>② 数据集（CSV，至少 1 条；列数 = 7 + 关节数）</b><div data-a="csv"></div></div>
      <div class="step"><b>③ 名字</b><div class="line">名字 <b>${esc(robotName)}</b>（按导入顺序自动命名）　别名 <input type="text" data-a="alias" style="width:140px" placeholder="默认取文件名后缀"></div></div>`;
    const modelArg = () => st.mode === 'existing' ? (st.mid ? { model: st.mid } : null) : st.summary ? (st.same ? { model: st.same } : { nc: st.summary.nc }) : null;
    let aliasTouched = false;
    const aliasEl = body.querySelector('[data-a=alias]');
    aliasEl.addEventListener('input', () => { aliasTouched = true; });
    const block = csvBlock(st, modelArg, () => { if (!aliasTouched) { const f = st.files.find(f => f.ok); aliasEl.value = f ? f.suffix || '' : ''; } });
    body.querySelector('[data-a=csv]').appendChild(block);
    const info = body.querySelector('[data-a=urdf-info]');
    const showInfo = () => {
      if (st.mode !== 'new') { info.innerHTML = ''; return; }
      if (!st.summary) { info.innerHTML = st.urdf ? '' : 'URDF 里引用的网格（STL）会一起复制进场景。'; return; }
      const s = st.summary;
      info.innerHTML = `<div class="path">${esc(st.urdf)}</div>机器人 <b>${esc(s.robot)}</b> · ${s.joints} 个可动关节（CSV 应为 ${s.nc} 列）· ${s.links} 个连杆 · ${s.meshes} 个网格`
        + (st.same ? `<div class="ok">与场景中已有的模型 ${esc(st.same)} 完全相同，将直接复用</div>` : '')
        + (s.warnings || []).map(w => `<div class="warn">⚠ ${esc(w)}</div>`).join('');
    };
    body.addEventListener('change', async e => {
      if (e.target.name === 'mm') { st.mode = e.target.value; showInfo(); await st.recheck().catch(err => toastBad(err.message)); }
      if (e.target.dataset.a === 'mid') { st.mid = e.target.value; await st.recheck().catch(err => toastBad(err.message)); }
    });
    body.querySelector('[data-a=urdf]').onclick = async () => {
      const [p] = await pickPaths('urdf', '选择机器人的 URDF 文件'); if (!p) return;
      const radio = body.querySelector('input[name=mm][value=new]'); radio.checked = true; st.mode = 'new';
      info.innerHTML = '解析中…';
      try {
        const r = await api('/api/model/inspect', { urdf: p });
        Object.assign(st, { urdf: r.urdf, summary: r.summary, same: r.same }); showInfo(); await st.recheck();
      } catch (err) { st.urdf = null; st.summary = null; st.same = null; info.innerHTML = `<div class="err">URDF 不能用：${esc(err.message)}</div>`; }
    };
    showInfo();
    const res = await modal({ title: `导入机器人 ${robotName}`, hint: 'robot', body, wide: true, buttons: [{ label: '取消', value: null }, { label: '导入', primary: true, before: async () => {
      const m = modelArg(); if (!m) throw new Error('请先选择模型（已有模型或新的 URDF）');
      const csvs = st.files.filter(f => f.ok).map(f => f.path); if (!csvs.length) throw new Error('至少要有 1 条可用的数据集（CSV）');
      const req = { csvs, alias: aliasEl.value.trim() };
      if (m.model) req.model = m.model; else req.urdf = st.urdf;
      return await api('/api/robot/add', req);
    } }] });
    if (!res) return;
    await syncScene(res.scene, { recenter: !running() });
    toast(`已导入机器人 ${res.robot}（${res.scene.robots.find(r => r.id === res.robot)?.datasets.length ?? 0} 条数据集）${running() ? '' : '。全部导入后点「▶ 运行」'}`, 4000);
  }

  // ---------------------------------------------------------------- 给已有机器人添加数据集
  async function addDatasets(rid) {
    if (!S.order.length) return toast('还没有机器人');
    const st = { rid: S.R[rid] ? rid : S.order[0], files: [] };
    const body = document.createElement('div');
    body.innerHTML = `<div class="line">机器人 <select data-a="rid">${S.order.map(r => `<option value="${esc(r)}"${r === st.rid ? ' selected' : ''}>${esc(robotLabel(S.R[r]))} · 模型 ${esc(S.R[r].model)} · ${S.R[r].pub.datasets.length} 条数据集</option>`).join('')}</select></div><div data-a="csv" style="margin-top:8px"></div>`;
    const sel = body.querySelector('[data-a=rid]');
    body.querySelector('[data-a=csv]').appendChild(csvBlock(st, () => ({ model: S.R[st.rid].model })));
    sel.onchange = async () => { st.rid = sel.value; await st.recheck().catch(e => toastBad(e.message)); };
    const res = await modal({ title: '添加数据集', hint: 'one', body, wide: true, buttons: [{ label: '取消', value: null }, { label: '添加', primary: true, before: async () => {
      const csvs = st.files.filter(f => f.ok).map(f => f.path); if (!csvs.length) throw new Error('没有可用的 CSV');
      return await api('/api/dataset/add', { robot: st.rid, csvs });
    } }] });
    if (!res) return;
    await syncScene(res.scene);
    if (res.skipped.length) await alertM('部分文件没有添加', `<p>已添加 ${res.added.length} 条。以下文件跳过：</p><div class="files">${res.skipped.map(s => `<div class="file">${esc(s)}</div>`).join('')}</div>`);
    else toast(`已给 ${st.rid} 添加 ${res.added.length} 条数据集`);
  }

  // ---------------------------------------------------------------- 删除
  const unsavedOf = (rid, did) => { const RR = S.R[rid]; return Object.values(RR ? RR.data : {}).filter(ds => EditStack.dirty(ds) && (!did || ds.id === did)); };
  async function deleteDataset(rid, did, { ask = true } = {}) {
    const RR = S.R[rid], d = RR && RR.pub.datasets.find(x => x.id === did); if (!d) return false;
    const un = unsavedOf(rid, did).length;
    if (ask && !(await confirmM({ title: '删除数据集', danger: true, ok: '删除',
      body: `<p>从 ${esc(rid)} 删除数据集 <b>${esc(d.name)}</b>？</p>`
        + (running() ? '<p class="small">它在场景里的原始复制件、修改版和备份会移到场景的 _回收站/（可在「管理」里清空）。导入前的源文件不受影响。</p>' : '<p class="small">场景还没运行，只是从列表移除；源文件不受影响。</p>')
        + (un ? '<p class="warn">这条数据集有未保存的编辑，会一起丢弃。</p>' : '') }))) return false;
    const st = await api('/api/dataset/delete', { robot: rid, dataset: did });
    await syncScene(st.scene); toast(`已删除 ${rid} / ${d.name}`);
    return true;
  }
  async function deleteRobot(rid) {
    const RR = S.R[rid]; if (!RR) return false;
    const un = unsavedOf(rid).length;
    if (!(await confirmM({ title: '删除机器人', danger: true, ok: '删除机器人',
      body: `<p>删除机器人 <b>${esc(robotLabel(RR))}</b> 和它的 ${RR.pub.datasets.length} 条数据集？名字 ${esc(rid)} 之后不会再分配给新机器人。</p>`
        + (running() ? '<p class="small">它的数据文件会移到场景的 _回收站/。</p>' : '')
        + (un ? `<p class="warn">其中 ${un} 条数据集有未保存的编辑，会一起丢弃。</p>` : '') }))) return false;
    const st = await api('/api/robot/delete', { robot: rid });
    await syncScene(st.scene); toast(`已删除机器人 ${rid}`);
    return true;
  }

  // ---------------------------------------------------------------- 管理
  async function manage() {
    const render = ctx => {
      const sc = S.scene, run = sc.running;
      const robots = sc.robots.map(r => {
        const RR = S.R[r.id];
        return `<div class="rb"><div class="head">${RR ? swatch(RR.col.m) : ''}<b>${esc(r.id)}</b><span class="link" data-act="alias" data-rid="${esc(r.id)}" title="修改别名">${esc(r.alias || '（无别名）')}</span><span class="small">模型 ${esc(r.model)}</span><span class="grow"></span>`
          + `<button data-act="add-ds" data-rid="${esc(r.id)}">＋ 数据集</button><button class="danger" data-act="del-robot" data-rid="${esc(r.id)}">删除机器人</button></div>`
          + (r.datasets.length ? r.datasets.map(d => `<div class="ds"><span class="nm" title="${esc(d.source)}">${esc(d.name)}${d.id === r.active ? ' <span class="small">（选中）</span>' : ''}${d.modified ? ' <span class="dl" title="已保存过修改">✎</span>' : ''}${unsavedOf(r.id, d.id).length ? ' <span class="warn" title="有未保存的编辑">●</span>' : ''}</span>`
            + `<span class="small">动作组 ${esc(d.group)} · ${d.frames} 帧</span><button data-act="del-ds" data-rid="${esc(r.id)}" data-did="${esc(d.id)}">删除</button></div>`).join('')
            : '<div class="ds"><span class="nm none">没有数据集（停在零位）</span></div>') + '</div>';
      }).join('') || '<p class="none">还没有机器人</p>';
      const models = Object.entries(sc.models).map(([mid, m]) => `<tr><td><b>${esc(mid)}</b></td><td>${esc(m.robot)}</td><td>${m.nc - 7}</td><td>${m.users.length ? esc(m.users.join('、')) : '<span class="none">无</span>'}</td>`
        + `<td class="path">${esc(m.source)}</td><td><button class="danger" data-act="del-model" data-mid="${esc(mid)}"${m.users.length ? ` disabled title="还有机器人在用：${esc(m.users.join('、'))}"` : ''}>删除</button></td></tr>`).join('');
      ctx.body.innerHTML = `<h4>机器人与数据集</h4>${robots}
        <h4>模型</h4>${models ? `<table><tr><th>模型</th><th>URDF 机器人名</th><th>关节</th><th>使用者</th><th>导入来源</th><th></th></tr>${models}</table>` : '<p class="none">没有模型</p>'}
        <h4>场景文件夹</h4>${run ? `<div class="path">${esc(sc.folder)}</div><div class="line">回收站 ${sc.recycle_bytes ? kb(sc.recycle_bytes) : '空'} <button data-act="empty"${sc.recycle_bytes ? '' : ' disabled'}>清空回收站</button></div>`
          : '<p class="small">还没有运行，场景只在内存里。点「▶ 运行」后在程序目录的 场景/ 下创建文件夹并复制模型和数据。</p>'}`;
    };
    await modal({ title: '管理机器人 / 数据集 / 模型', hint: 'manage', wide: true, buttons: [{ label: '关闭', value: true, primary: true }], cancelValue: true, onOpen: ctx => {
      render(ctx);
      ctx.body.addEventListener('click', async e => {
        const t = e.target.closest('[data-act]'); if (!t || t.disabled) return;
        const { act, rid, did, mid } = t.dataset;
        try {
          ctx.error('');
          if (act === 'alias') {
            const r = S.scene.robots.find(x => x.id === rid);
            const v = await promptM({ title: `${rid} 的别名`, label: '别名（可留空）', value: r.alias }); if (v === null) return;
            await syncScene((await api('/api/robot/update', { robot: rid, alias: v.trim() })).scene);
          } else if (act === 'add-ds') await addDatasets(rid);
          else if (act === 'del-ds') await deleteDataset(rid, did);
          else if (act === 'del-robot') await deleteRobot(rid);
          else if (act === 'del-model') {
            if (!(await confirmM({ title: '删除模型', danger: true, ok: '删除', body: `删除模型 <b>${esc(mid)}</b>？${running() ? '场景里复制的 URDF 和网格会移到 _回收站/。' : ''}` }))) return;
            await syncScene((await api('/api/model/delete', { model: mid })).scene);
          } else if (act === 'empty') {
            if (!(await confirmM({ title: '清空回收站', danger: true, ok: '永久删除', body: `永久删除场景 _回收站/ 里的全部文件（${kb(S.scene.recycle_bytes)}）？不能恢复。` }))) return;
            await syncScene((await api('/api/recycle/empty', {})).scene);
          }
        } catch (err) { ctx.error(err.message); }
        render(ctx);
      });
    } });
  }

  // ---------------------------------------------------------------- 场景：新建 / 打开 / 导入 / 重命名 / 运行
  // 离开当前场景前：未保存编辑 → 保存 / 不保存（草稿保留）/ 取消；未运行但有机器人 → 确认丢弃
  async function confirmLeave(what) {
    if (isDirty()) {
      const written=await flushDraft();
      const v = await modal({ title: what, body: `<p>当前场景有 ${allDS().filter(EditStack.dirty).length} 条数据集的编辑还没保存。</p><p class="small">${written?'已写入草稿，下次打开场景时可以恢复。':'草稿写入失败。可先保存数据集，或返回编辑器重试。'}</p>`,
        buttons: [{ label: '取消', value: null }, ...(written ? [{ label: '保留草稿并继续', value: 'leave' }] : []), { label: '保存后继续', value: 'save', primary: true }] });
      if (!v) return false;
      if (v === 'save') return await UI.save();
      return true;
    }
    if (!running() && S.order.length)
      return await confirmM({ title: what, danger: true, ok: '丢弃并继续', body: `<p>当前场景还没有运行，导入的 ${S.order.length} 个机器人只在内存里，离开后会丢失。</p><p class="small">要保留就先点「▶ 运行」。</p>` });
    if (S.draftT || S.writingDraft) await flushDraft();
    return true;
  }
  async function enter(st, msg) {
    await loadScene(st.scene);
    if (msg) toast(msg);
    if (st.scene.has_draft) await offerDraft();
  }
  async function newScene() {
    if (!(await confirmLeave('新建场景'))) return;
    await enter(await api('/api/scene/new', {}), '新场景：按 Ctrl+I 批量导入动作');
  }
  async function openScene() {
    const r = await api('/api/scenes');
    const cur = running() ? S.scene.folder : null;
    const list = r.scenes.slice().sort((a, b) => (b.id > a.id) - (b.id < a.id));
    const body = `<div class="small">场景目录：<span class="path">${esc(r.scenes_dir)}</span></div>`
      + (list.length ? list.map(s => `<div class="scn${s.folder === cur ? ' cur' : ''}"><div class="nm"><b>${esc(s.id)}</b>${s.name ? ' · ' + esc(s.name) : ''}<div class="small">${esc((s.robots || []).join('，') || '没有机器人')} · 更新于 ${esc(s.updated || '—')}</div></div>`
        + (s.folder === cur ? '<span class="small">当前</span>' : s.locked ? `<span class="warn" title="${esc(s.locked)}">已在别的窗口打开</span>` : '')
        + `<button data-open="${esc(s.folder)}"${s.folder === cur ? ' disabled' : ''}>打开</button></div>`).join('') : '<p class="none">还没有场景</p>');
    const folder = await modal({ title: '打开场景', hint: 'open', body, wide: true, buttons: [{ label: '取消', value: null }, { label: '其它位置的场景文件夹…', value: '__pick' }],
      onOpen: ctx => ctx.body.addEventListener('click', e => { const b = e.target.closest('[data-open]'); if (b && !b.disabled) ctx.close(b.dataset.open); }) });
    if (!folder) return;
    let target = folder;
    if (folder === '__pick') { [target] = await pickPaths('scene_dir', '选择场景文件夹（里面有 scene.json），在原位置打开'); if (!target) return; }
    await openFolder(target);
  }
  async function openFolder(target) {
    if (!(await confirmLeave('打开场景'))) return;
    const st = await withBusy('打开场景…', () => api('/api/scene/open', { folder: target }));
    await enter(st, `已打开场景 ${st.scene.id}`);
  }
  async function importScene() {
    const [p] = await pickPaths('scene_dir', '选择要导入的场景文件夹（会复制到程序的 场景/ 目录并换新编号）'); if (!p) return;
    if (!(await confirmLeave('导入场景'))) return;
    const st = await withBusy('复制场景…', () => api('/api/scene/import', { folder: p }));
    await enter(st, `已导入为场景 ${st.scene.id}`);
  }
  async function rename() {
    const v = await promptM({ title: '重命名场景', label: '显示名称（场景文件夹名不变）', value: S.scene.name || '' });
    if (v === null) return;
    await api('/api/scene/meta', { name: v });
    S.scene.name = v.trim().slice(0, 80); updateBar();
  }
  // 导出当前动作组：半透明 = 原始，实心 = 已保存的修改。未保存的编辑不进导出（导出读的是磁盘上的文件）
  async function exportHTML() {
    if (!running()) return alertM('导出离线对比 HTML', '先点「▶ 运行」创建场景文件夹。');
    const list = shown();
    if (!list.length || !S.group) return alertM('导出离线对比 HTML', '当前动作组里没有机器人。');
    const dirty = list.filter(RR => EditStack.dirty(RR.ds));
    if (dirty.length) {
      await flushDraft();
      const v = await modal({ title: '导出离线对比 HTML', hint: 'export', body: `<p>${dirty.map(RR => esc(robotLabel(RR))).join('、')} 有还没保存的编辑。</p><p class="small">导出的是已保存到场景 修改/ 里的文件。</p>`,
        buttons: [{ label: '取消', value: null }, { label: '直接导出（不含未保存的编辑）', value: 'go' }, { label: '保存后导出', value: 'save', primary: true }] });
      if (!v) return;
      if (v === 'save' && !(await UI.save())) return;
    }
    const items = shown().map(RR => ({ robot: RR.id, dataset: RR.ds.id }));
    const r = await withBusy('导出中：打包模型和数据…', () => api('/api/export', { group: S.group, items }));
    const nmod = Object.values(r.modified).filter(n => n > 0).length;
    const lines = r.robots.map(id => `<div class="file">${esc(id)}：${r.modified[id] ? `${r.modified[id]} 帧有修改` : '没有修改'}</div>`).join('');
    const v = await modal({ title: '已导出离线对比 HTML', hint: 'exported',
      body: `<p>动作组 <b>${esc(S.group)}</b>，${r.robots.length} 个机器人（${nmod} 个有修改），${kb(r.size)}。</p><div class="files">${lines}</div>`
        + `<div class="small" style="margin-top:8px">文件：<span class="path">${esc(r.path)}</span></div><p class="small">双击即可在浏览器里打开，不需要本程序；可以直接发给别人。</p>`,
      buttons: [{ label: '关闭', value: null }, { label: '打开所在文件夹', value: 'folder' }, { label: '用浏览器打开', value: 'open', primary: true }] });
    if (v) {
      await api('/api/export/open', { path: r.path, folder: v === 'folder' });
      toast(v === 'folder' ? '已打开所在文件夹' : '已在浏览器中打开');
    }
  }
  async function run() {
    if (running() || !S.order.length || S.busy) return;
    const st = await withBusy('运行：创建场景文件夹，复制模型和数据…', () => api('/api/run', {}));
    S.group = null;
    await syncScene(st.scene, { recenter: true, keepFrame: false });
    toast(`场景 ${st.scene.id} 已创建：${st.scene.folder}`, 5000);
  }

  // ---------------------------------------------------------------- 草稿 / 退出
  async function offerDraft() {
    const { draft } = await api('/api/draft');
    const items = (draft && draft.items) || []; if (!items.length) return;
    const list = items.map(it => `<div class="file">${esc(it.robot)} / ${esc(it.dataset)}：${(it.stage?.ops || []).length} 次区间操作，${(it.edits || []).length} 个手动关键帧</div>`).join('');
    const v = await modal({ title: '恢复未保存的编辑？', hint: 'draft', body: `<p>上次${draft.time ? `（${esc(draft.time)}）` : ''}有没保存的编辑：</p><div class="files">${list}</div>`,
      buttons: [{ label: '丢弃草稿', value: 'drop', danger: true }, { label: '恢复', value: 'restore', primary: true }], cancelValue: null });
    if (v === 'drop') { await api('/api/draft', { draft: null }); toast('草稿已丢弃'); }
    else if (v === 'restore') {
      const { n, notes } = await withBusy('恢复草稿…', () => restoreDraft(draft));
      if (notes.length) await alertM('草稿已恢复（有提示）', `<p>恢复了 ${n} 条数据集的编辑。</p><div class="files">${notes.map(x => `<div class="file warn">${esc(x)}</div>`).join('')}</div>`);
      else toast(`已恢复 ${n} 条数据集的编辑（还没保存）`);
    } else {
      const {backup}=await api('/api/draft/archive',{});
      if (backup) toast('未载入草稿，副本保存在 '+backup,5000);
    }
  }
  async function quit() {
    if (closing || quitting) return;
    quitting = true;
    try {
      if (Studio.previewing() && !(await Studio.resolvePreview())) return;
      if (isDirty()) {
        const written=await flushDraft();
        const v = await modal({ title: '退出', body: `<p>有 ${allDS().filter(EditStack.dirty).length} 条数据集的编辑还没保存。</p>`,
          buttons: [{ label: '取消', value: null }, { label: written ? '直接退出（草稿保留，下次可恢复）' : '草稿失败，返回修改', value: written ? 'quit' : null, danger: true }, { label: '保存并退出', value: 'save', primary: true }] });
        if (!v) return;
        if (v === 'save' && !(await UI.save())) return;
      } else if (!running() && S.order.length) {
        if (!(await confirmM({ title: '退出', danger: true, ok: '退出', body: `当前场景还没有运行，导入的 ${S.order.length} 个机器人不会保存。仍然退出？` }))) return;
      } else if (S.draftT || S.writingDraft) await flushDraft();
      closing = true;
      await api('/api/app/quit', {}).catch(() => {});
      if (BOOT.mode !== 'qt') { const ov = $('loading'); ov.textContent = '程序已退出，可以关闭这个标签页。'; ov.classList.remove('hide'); }
    } finally { quitting = false; }
  }

  // ---------------------------------------------------------------- 绑定
  function bind() {
    for (const m of document.querySelectorAll('.menu')) {
      m.firstElementChild.addEventListener('click', e => {
        e.stopPropagation(); const was = m.classList.contains('open'); closeMenus();
        if (!was && !S.busy && !S.saving) { prepMenus(); m.classList.add('open'); }
      });
      m.querySelector('.items').addEventListener('click', e => {
        const b = e.target.closest('button[data-cmd]'); if (!b || b.disabled) return;
        e.stopPropagation(); closeMenus(); command(b.dataset.cmd);
      });
    }
    document.addEventListener('click', closeMenus);
    addEventListener('keydown', e => {
      if (e.code === 'F1' && stack.length) {
        e.preventDefault(); e.stopImmediatePropagation();
        const top = stack.at(-1);
        if (!top.submitting) top.help?.click();
        return;
      }
      if (e.key !== 'Escape') return;
      if (stack.length) { e.preventDefault(); e.stopImmediatePropagation(); stack[stack.length - 1].cancel(); }
      else closeMenus();
    }, true);
    $('btn-run').onclick = () => run().catch(e => toastBad('运行失败：' + e.message, 8000));
    $('scene-label').onclick = () => command('rename');
    $('chips').addEventListener('click', e => { const t = e.target.closest('[data-rid]'); if (t) UI.robotClicked(t.dataset.rid); });
    const bn = $('banner');
    if (BOOT.mode === 'fallback') {
      bn.textContent = '当前在浏览器中运行（缺少 libxcb-cursor0）。安装：sudo apt install libxcb-cursor0 后重新打开程序即可使用独立窗口。关闭此标签页前请先用「场景 ▾ → 退出程序」。';
      bn.hidden = false;
      setInterval(() => api('/api/ping').catch(() => {}), 30000);
    } else if (BOOT.mode === 'browser') {
      bn.textContent = '开发浏览器模式：没有系统文件对话框，选择文件时直接输入路径。';
      bn.hidden = false;
    }
    if (BOOT.mode !== 'qt') {
      addEventListener('pagehide', () => {
        if (closing || !running()) return;
        const d = draftBody();
        if (d || S.draftT) fetch('/api/draft', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', 'X-Token': BOOT.token }, body: JSON.stringify({ draft: d }) });
      });
      addEventListener('beforeunload', e => { if (!closing && (isDirty() || (!running() && S.order.length))) { e.preventDefault(); e.returnValue = ''; } });
    }
  }
  return { bind, command, openFolder, modal, modalOpen, alertM, confirmM, promptM, pickPaths, updateBar, addDatasets, deleteDataset, deleteRobot, offerDraft, quit,
    closing: () => closing };
})();
init();
