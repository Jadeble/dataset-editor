// 动作工具和预览生命周期。预览只替换 3D / 交叉 / 足底轨道的读数据，草稿始终来自工作层。
'use strict';
const Studio=(()=>{
  const T=Toolbox;
  let page='motion',tool='move',partId='root',preview=null,dragOrigin=null,picking=false,formKey='',issueFilter='all';
  let results=null,frameStamp=-1,lastRecent='',previewRange=null;
  const editing=()=>S.R[S.edit];
  const linked=()=>editing()?.ds;
  const show=(id,visible)=>{$(id).hidden=!visible;};
  function feedback(text='',bad=false) {
    const box=$('tool-message');
    box.textContent=text;
    box.classList.toggle('err',bad);
    box.scrollTop=0;
  }
  function pickMode(on) {
    picking=on;
    if (T.el('pick')) T.el('pick').classList.toggle('on',on);
    $('view-hint').textContent=on?'在目标模型上点击接触点，Esc 取消':'';
    show('view-hint',on);
  }
  function previewUI(active) {
    show('preview-hud',active);
    show('tool-apply',active); show('tool-cancel',active);
    show('tool-reset',!active); show('tool-preview',!active);
    $('tool-body').classList.toggle('preview-mode',active);
    const summary=active && tool==='pair';
    $('studio').classList.toggle('reporting',summary);
    show('tool-report',summary);
    show('tool-body',!summary);
    show('tool-revise',summary);
    show('tool-message',!summary);
    for (const id of ['dataset-tools','undo-tools','grp','chips','ed-alias','btn-discard','records']) $(id).inert=active;
    $('tool-tabs').inert=active; $('ed-tabs').inert=active;
    $('main').classList.toggle('previewing',active);
    $('preview-label').textContent='预览中';
    UI.status();
  }
  function swapPreview(items,live=false) {
    const changes=[];
    const entries=new Map(items.map(it=>[it.ds,it.work]));
    for (const ds of new Set([...(preview?.items||[]).map(it=>it.ds),...entries.keys()])) {
      changes.push([ds,viewWork(ds)]);
      ds.preview=entries.get(ds)||null;
    }
    invalidateWork(changes,live);
    Handles.invalidate();
  }
  function endLoop() {
    if (!previewRange) return;
    const {sel,checked,loop}=previewRange;
    previewRange=null;
    if (sel) Timeline.set(...sel); else Timeline.set(null,null);
    $('range-loop').checked=checked;
    S.loop=$('loop').checked=loop;
    $('preview-loop').textContent='循环回看';
  }
  function cancel(refresh=true) {
    pickMode(false);
    if (!preview) return;
    stop(); swapPreview([]); endLoop(); preview=null;
    previewUI(false); feedback();
    if (refresh) { apply(S.cur,{force:true}); UI.status(); }
  }
  function discardPreview() {
    cancel();
    if (tool==='move') zeroMove();
  }
  function commit() {
    if (!preview || S.saving || S.busy) return false;
    try {
      const changes=preview.items.map(EditStack.prepare).filter(Boolean);
      if (!changes.length) {cancel(); toast('工作层没有变化'); return true;}
      const t=preview.at;
      cancel(false);
      UI.applyTools(changes);
      const labels=[...new Set(changes.map(c=>c.ds.rid))].join('、')+(changes.length>3?' 共 '+changes.length+' 条数据集':'');
      toast('已应用到 '+labels+'，可用 Ctrl+Z 撤销');
      if (tool==='move') zeroMove();
      if (tool==='time') T.el('from').value=T.el('to').value=t;
      if (tool==='pair' && T.el('takefrom')) T.el('takefrom').value='';
      return true;
    } catch(e) {feedback(e.message,true);toastBad(e.message);return false;}
  }
  async function resolvePreview() {
    if (!preview) return true;
    const choice=await SceneUI.modal({title:'有一项改动正在预览',hint:'preview',body:'应用后可撤销，取消预览会恢复当前工作层。',
      buttons:[{label:'返回查看'},{label:'放弃预览',value:'drop'},{label:'应用修改',value:'apply',primary:true}]});
    if (choice==='drop') {cancel(); return true;}
    return choice==='apply' && commit();
  }
  function showResult({items,notes},at,live=false) {
    const active=live?items:items.filter(it=>EditStack.extent(it.ds,it.work));
    if (!active.length) {cancel(); feedback('当前设置没有产生改动，请调整参数。'); return;}
    if (!live) for (const it of active) EditStack.validate(it.ds,it.work);
    if (!$('show-mod').checked) $('show-mod').checked=true;
    swapPreview(active,live);
    const key=tool==='time'?active[0].at:at;
    preview={items:active,at:key,live};
    if (!live) {
      const extents=active.map(it=>EditStack.extent(it.ds,it.work));
      preview.a=Math.min(...extents.map(s=>s.a)); preview.b=Math.min(S.n-1,Math.max(...extents.map(s=>s.b)));
      const caption=active.length>3 || active.some(it=>S.R[it.ds.rid].ds!==it.ds)?
        active.length+' 条数据集 · '+extents.reduce((sum,s)=>sum+s.count,0)+' 帧':
        active.map((it,i)=>it.ds.rid+' '+extents[i].count+' 帧').join(' · ');
      previewUI(true);
      $('preview-go').textContent='回到 f'+key;
      feedback([caption,...notes].join('\n'));
      if (tool==='pair') {
        const m=T.measure(editing(),key);
        const metric=(name,value)=>`<div>${name}<strong>${esc(value)}</strong></div>`;
        $('tool-report').innerHTML=`<div class="report-title">第 ${key} 帧 · ${esc(T.el('part').selectedOptions[0].text)} → ${esc(T.val('target'))} ${esc(T.el('surface').selectedOptions[0].text)}</div>
          <div class="stats">${metric('目标偏差',m.error<.01?+(m.error*1000).toFixed(2)+' mm':T.cm(m.error))}${metric(m.depth>=0?'法线穿入':'法线间距',T.cm(Math.abs(m.depth)))}</div>
          <div class="report-list">${notes.slice(1).map(t=>`<div>${esc(t)}</div>`).join('')}</div>
          <div class="report-tail">${esc(caption)} · f${preview.a}–${preview.b}</div>`;
        $('tool-report').scrollTop=0;
        Hints.stats($('tool-report'),'pair');
      }
      apply(key,{force:true});
    } else apply(at);
  }
  async function trial() {
    const RR=editing(), why=UI.editable();
    if (why) return toastBad(why);
    if (S.busy || S.saving || !RR?.ds) return;
    stop(); pickMode(false);
    const at=S.cur;
    try {
      const result=await withBusy('正在计算'+T.titles[tool]+'预览…',async set=>{
        await new Promise(r=>requestAnimationFrame(()=>setTimeout(r,0)));
        return await T.solve(tool,RR,at,false,set);
      });
      showResult(result,at);
    } catch(e) { cancel(); feedback(e.message,true); }
  }
  function compare(before) {
    if (!preview || preview.live || !!preview.before===before) return;
    preview.before=before;
    swapPreview(before?[]:preview.items);
    $('preview-label').textContent=before?'修改前':'预览中';
    apply(S.cur);
  }
  // 从同一份工作层和试算结果中取出改动区间，包含两侧接缝。只读，不会产生撤销记录或草稿。
  async function review() {
    if (!preview || preview.live || S.busy) return;
    stop(); compare(false);
    const token=preview, entries=preview.items;
    const details=await withBusy('对比修改前后的动作…',async progress=>{
      const lines=[];
      for (const [i,{ds,work}] of entries.entries()) {
        const md=modelOf(S.R[ds.rid]), range=EditStack.extent(ds,work);
        const a=Math.max(0,range.a-4), b=Math.min(ds.len-1,range.b+4);
        progress('对比检查 '+(i+1)+' / '+entries.length+' · '+ds.rid);
        await sleep0();
        const prior=Quality.inspect(ds,md.rig,[a,b]);
        const after=Quality.inspect({...ds,work},md.rig,[a,b]);
        const viewable=S.R[ds.rid].ds===ds;
        const buttons=after.issues.map(e=>{
          const part=md.rig.parts[e.part]?.name||md.keyNames?.[e.part]||'';
          const unit=e.kind==='angle'||e.kind==='limit'?'°':' cm';
          const text=Quality.labels[e.kind]+' '+part+' '+T.fmt(e.v)+unit;
          return viewable?`<button data-peak="${e.peak}">f${e.peak} · ${esc(text)}</button>`:`<span>f${e.peak} · ${esc(text)}</span>`;
        });
        const counts=Object.entries(Quality.labels).map(([kind,label])=>{
          const count=data=>data.issues.filter(e=>e.kind===kind).length;
          const n=count(prior), m=count(after);
          return `<div class="${m>n?'warn':m<n?'ok':''}">${label}<b>${n} → ${m}</b></div>`;
        });
        const drift=d=>d.drift==null?'—':T.fmt(d.drift*10);
        lines.push(`<section class="compare-section"><h4>${esc(ds.rid)} · ${esc(ds.group)} · f${a}–${b}</h4>
          <div class="check-counts">${counts.join('')}</div>
          <p class="small">近地平均滑动 ${drift(prior)} → ${drift(after)} mm/帧　最大根位移 ${T.fmt(prior.worstRoot)} → ${T.fmt(after.worstRoot)} cm/帧</p>
          ${buttons.length?`<details ${viewable?'open':''}><summary>预览中待复核的区间 · ${buttons.length} 处</summary><div class="r">${buttons.join('')}</div></details>`:'<span class="ok">预览中未发现异常候选</span>'}</section>`);
      }
      return lines.join('');
    });
    if (token!==preview) return;
    const peak=await SceneUI.modal({title:'对比检查 · 工作层 → 预览',hint:'compare',wide:true,
      body:'<p class="small">仅统计被改动的区间及两端各 4 帧。数字按疑似异常的片段计数，快速着地和转身也可能被标记。点击当前组的帧号可回看。</p>'+details,
      buttons:[{label:'返回预览',primary:true,value:null}],
      onOpen:ctx=>ctx.body.onclick=e=>{ if (e.target.dataset.peak!=null) ctx.close(+e.target.dataset.peak); }});
    if (peak!=null && token===preview) go(peak);
  }
  function audition() {
    if (!preview) return;
    if (previewRange) { stop(); endLoop(); go(preview.at); return; }
    previewRange={sel:Timeline.selected(),checked:$('range-loop').checked,loop:S.loop};
    const a=Math.max(0,Math.min(preview.at-12,preview.a-6)), b=Math.min(S.n-1,Math.max(preview.at+12,preview.b+6));
    Timeline.set(a,b,true); S.loop=$('loop').checked=true;
    $('preview-loop').textContent='结束回看';
    go(a); play();
  }
  function renderTool() {
    if (preview) return;
    pickMode(false); feedback();
    const RR=editing(), host=$('tool-body');
    host.replaceChildren(); host.scrollTop=0;
    for (const b of document.querySelectorAll('#tool-tabs [data-tool]')) b.classList.toggle('on',b.dataset.tool===tool);
    if (!RR?.ds) {show('tool-footer',false);return;}
    const md=modelOf(RR);
    if (!md.rig.parts[partId]) partId='root';
    host.innerHTML=T.layout(tool,RR,partId);
    Hints.tool(host,tool);
    T.configure(tool,RR);
    if (T.el('part')) partId=T.val('part');
    const available=!!(T.el('pre')||T.el('from'));
    show('tool-footer',page==='motion' && available);
    Handles.invalidate();
  }
  function setPage(p,force=false) {
    if (preview) return;
    page=p;
    for (const el of $('ed-tabs').children) el.classList.toggle('on',el.dataset.page===p);
    show('studio',p==='motion'); show('manual',p==='joint'); show('inspection',p==='check');
    show('tool-footer',p==='motion' && !!linked() && !!(T.el('pre')||T.el('from')));
    if (p!=='motion') pickMode(false);
    if (p==='motion' && (force || !$('tool-body').childElementCount)) renderTool();
    Channel.show(p==='joint');
    if (p==='joint') UI.updateValues();
    if (p==='check') inspect(); else Timeline.issues(null);
    ticksDirty=true; Timeline.draw(); Handles.invalidate();
  }
  function setTool(name) {
    if (preview) return;
    tool=name; setPage('motion',true);
  }
  function reset() {
    cancel(false); T.clear(); formKey=''; partId='root'; page='motion'; tool='move'; results=null;
    frameStamp=-1; lastRecent=''; dragOrigin=null; previewRange=null;
    $('tool-body').replaceChildren(); $('inspection').replaceChildren();
    $('tool-report').replaceChildren();
    $('joint-search').value=''; $('joint-changed').checked=false;
    $('records').classList.add('folded'); $('records-fold').textContent='▴';
  }
  function sync() {
    const RR=editing(), key=[S.edit,linked()?.id,S.group,...shown().map(r=>r.id+r.ds.id)].join('|');
    if (key!==formKey) {
      formKey=key; results=null; issueFilter='all'; Timeline.issues(null);
      $('tool-body').replaceChildren();
      if (RR) setPage(page,true);
    }
    document.body.classList.toggle('welcome-open',!S.order.length);
    if (!RR) Channel.show(false);
    if (!S.order.length && !running()) recent();
    for (const id of ['hud','cross','records','camera-bar']) show(id,S.order.length>0);
    ticksDirty=true; Handles.invalidate();
  }
  function dataChanged() {
    results=null;
    Timeline.issues(null);
    $('save-msg').textContent='';
    if (page==='check' && editing()) inspect();
    Handles.invalidate();
  }
  function rangeChanged() {
    Channel.draw();
    if (preview || !linked()) return;
    if (page==='motion') {
      if (T.el('scope') && (['pin','filter','avoid'].includes(tool) || tool==='move' && T.val('part')!=='root') && Timeline.selected()) T.el('scope').value='range';
      T.update(tool,editing());
    }
  }
  function updateFrame(f) {
    Handles.invalidate();
    if (!linked()) return;
    if (S.playing && performance.now()-frameStamp<100) return;
    frameStamp=performance.now();
    if (page==='motion') {
      $('tool-preview').disabled=f>=linked().len;
      T.updateFrame(tool,editing());
    }
  }
  function selectLink(li) {
    if (page==='joint') return false;
    if (!linked() || page==='check') return true;
    const rig=modelOf(editing()).rig, parts=Object.values(rig.parts);
    const part=parts.find(p=>p.li===li)||parts.find(p=>p.joints.some(j=>j.child===li));
    if (tool==='pin' && part?.kind==='foot' && T.el('foot')) T.el('foot').value=part.id;
    if (T.el('part') && (part?.kind!=='root' || tool==='move')) {
      if (part) controlPart(part);
      else if (tool==='move') controlPart(rig.parts.root);
    }
    return true;
  }
  function zeroMove() {
    for (const k of ['x','y','z','yaw']) if (T.el(k)) T.el(k).value=0;
  }
  function controlPart(part) {
    if (preview && (preview.live || tool!=='move' || part.id!==partId)) return null;
    if (!T.el('part')) return null;
    if (partId!==part.id) {
      partId=part.id; T.el('part').value=part.id;
      if (tool==='move') zeroMove();
      T.input(tool,editing(),'part');
    }
    Handles.invalidate();
    if (tool!=='move') return null;
    dragOrigin=preview?['x','y','z'].map(k=>+T.val(k)/100):[0,0,0];
    return T.val('plane');
  }
  function handleState() {
    const RR=editing();
    if (!RR?.ds || RR.ds.len<=S.cur || page!=='motion' || !T.el('part')) return null;
    const part=modelOf(RR).rig.parts[T.val('part')];
    if (!part) return null;
    const target=tool==='pair'?T.measure(RR)?.desired:null;
    const interactive=tool==='move' && (!preview || preview.live || !S.playing && preview.at===S.cur && !preview.before);
    return {RR,part,target,interactive,path:T.on('path')};
  }
  function drag(delta) {
    if (!dragOrigin || tool!=='move') return;
    ['x','y','z'].forEach((k,i)=>T.el(k).value=+((dragOrigin[i]+delta[i])*100).toFixed(2));
    try { showResult(T.solve(tool,editing(),S.cur,true),S.cur,true); }
    catch(e) { feedback(e.message,true); }
  }
  function endDrag(abort) {
    dragOrigin=null;
    if (abort) {discardPreview();return;}
    try { showResult(T.solve(tool,editing(),S.cur),S.cur); }
    catch(e) { cancel(); feedback(e.message,true); }
  }
  function pick(hit) {
    if (!picking) return false;
    const {rid,li}=hit.object.userData;
    if (rid!==T.val('target')) {toastBad('请选择目标机器人 '+T.val('target')+' 的表面');return true;}
    const RR=S.R[rid], group=RR.layers.m.groups[li];
    if (hit.object.parent!==group) {toastBad('请点击实心修改层的表面');return true;}
    const local=group.worldToLocal(hit.point.clone()).toArray();
    const normal=hit.face.normal.clone().applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(hit.object.matrix));
    const worldNormal=normal.clone().transformDirection(group.matrixWorld);
    if (worldNormal.dot(camera.position.clone().sub(hit.point))<0) normal.negate();
    T.setPicked(Rig.picked(modelOf(RR).rig,li,local,normal.toArray()));
    pickMode(false); T.update(tool,editing()); Handles.invalidate();
    toast('已设置接触点，跟随 '+rid+' 的连杆移动');
    return true;
  }
  function inspect() {
    const RR=editing(), host=$('inspection');
    if (!RR?.ds) {host.replaceChildren();return;}
    const ds=RR.ds, md=modelOf(RR), rig=md.rig;
    if (!results) results=Quality.inspect(ds,rig);
    const {issues,worstRoot,worstJoint,drift,lowest}=results;
    const filtered=issues.filter(i=>issueFilter==='all'||i.kind===issueFilter);
    const categories={all:'全部',...Quality.labels};
    const stats=[['最大根位移',T.fmt(worstRoot)+' cm/帧'],['最大关节变化',T.fmt(worstJoint)+'°/帧'],
      ['最低点',lowest==null?'—':T.fmt(lowest)+' cm'],['支撑期平均滑动',drift==null?'—':T.fmt(drift)+' cm/帧']];
    let h='<div class="stats">'+stats.map(([k,v])=>`<div>${k}<strong>${v}</strong></div>`).join('')+'</div>';
    h+='<div class="r filters">'+Object.entries(categories).map(([id,label])=>{
      const count=id==='all'?issues.length:issues.filter(e=>e.kind===id).length;
      return `<button class="${issueFilter===id?'on':''}" data-filter="${id}">${label} ${count}</button>`;
    }).join('')+'</div>';
    h+='<details><summary>筛查依据</summary><p class="tool-tip">穿地超过 1.5 cm。近地支撑点每帧移动超过 0.9 cm 且连续出现。位置和角度突变按相邻两次增量之差判断，阈值为 3 cm 和 9°。超限以 URDF 为准，容差 0.2°。快速转身、着地也可能触发，请结合回放判断。</p></details>';
    if (!filtered.length) h+='<p class="ok">当前筛选范围内未发现异常候选</p>';
    for (const [index,e] of filtered.entries()) {
      const label=rig.parts[e.part]?.name||md.keyNames?.[e.part]||'';
      const unit=e.kind==='angle'||e.kind==='limit'?'°':' cm';
      const name={floor:'贴地',slip:'锁脚',pos:'去抖',angle:'去抖',limit:'精调'}[e.kind];
      h+=`<div class="issue"><button data-jump="${index}">f${e.peak}</button><div>${Quality.labels[e.kind]} · ${esc(label)} ${T.fmt(e.v)}${unit}
        <div class="meta">f${e.a}–${e.b}</div></div><button data-fix="${index}">${name}</button></div>`;
    }
    host.innerHTML=h; Timeline.issues(filtered);
    Hints.stats(host,'check');
    host.onclick=e=>{
      const data=e.target.dataset;
      if (data.filter) {issueFilter=data.filter;inspect();return;}
      const issue=filtered[+(data.jump??data.fix)];
      if (!issue) return;
      go(issue.peak);
      if (data.fix==null) return;
      if (issue.kind==='limit') {
        setPage('joint'); UI.focusLink(rig.M.revolute.find(j=>j.col===issue.part).child);
        return;
      }
      const name={floor:'floor',slip:'pin',pos:'filter',angle:'filter'}[issue.kind];
      Timeline.set(Math.max(0,issue.a-3),Math.min(ds.len-1,issue.b+3));
      setTool(name); T.el('scope').value='range';
      if (name==='pin') T.el('foot').value=issue.part;
      if (name==='filter') T.el('keys').value=issue.kind==='pos'?'position':issue.part==='rot'?'rotation':
        'col-'+issue.part;
      T.update(name,RR);
    };
  }
  async function recent() {
    const gen=lastRecent=String(performance.now());
    $('recent').replaceChildren();
    try {
      const {scenes}=await api('/api/scenes');
      if (gen!==lastRecent || S.order.length) return;
      const latest=scenes.sort((a,b)=>String(b.updated).localeCompare(String(a.updated))).slice(0,4);
      if (!latest.length) return;
      $('recent').innerHTML='<h4>最近场景</h4>'+latest.map((s,i)=>
        `<button data-index="${i}"><b>${esc(s.id)} ${esc(s.name)}</b><span>${s.robots.length} 个角色</span><span>${s.locked?'已打开':esc(s.updated?.slice(5,16))}</span></button>`).join('');
      $('recent').onclick=e=>{
        const btn=e.target.closest('button'); if (!btn) return;
        SceneUI.openFolder(latest[+btn.dataset.index].folder).catch(e=>toastBad(e.message));
      };
    } catch(e) {console.warn(e.message);}
  }
  function shortcut(e,typing) {
    if (e.code==='F1') { e.preventDefault(); help(); return true; }
    if (e.code==='Escape' && (picking || preview || Handles.dragging())) {
      e.preventDefault(); Handles.stopDrag(true); discardPreview(); return true;
    }
    if (typing) return false;
    if (e.code==='KeyF' && !e.ctrlKey && !e.metaKey && !e.altKey) { Handles.view('focus'); return true; }
    if (preview && ['BracketLeft','BracketRight'].includes(e.code)) return true;
    if (preview && e.code==='Enter' && !preview.live) {e.preventDefault();commit();return true;}
    if (Handles.dragging()) return true;
    return false;
  }
  function help() {
    const chapter=!linked()?'home':preview?'preview':page==='motion'?tool:page;
    Guide.open(chapter);
  }
  function bind() {
    $('start-open').onclick=()=>SceneUI.command('open');
    $('start-import').onclick=()=>SceneUI.command('batch');
    if (BOOT.mode==='qt') $('welcome-text').textContent='可直接拖入文件夹或多个 CSV，自动分组并分配机器人';
    $('help').onclick=help;
    Hints.bind();
    $('legend-toggle').onclick=()=>{ $('legend').hidden=!$('legend').hidden; };
    $('cross-toggle').onclick=()=>{ $('cross-body').hidden=!$('cross-body').hidden; $('cross-arrow').textContent=$('cross-body').hidden?'▴':'▾'; };
    $('records').addEventListener('click',e=>{
      if (!e.target.closest('.tabs button')) return;
      const fold=e.target.id==='records-fold' && !$('records').classList.contains('folded');
      $('records').classList.toggle('folded',fold); $('records-fold').textContent=fold?'▴':'▾';
    });
    $('camera-bar').onclick=e=>{ if (e.target.dataset.view) Handles.view(e.target.dataset.view); };
    $('ed-tabs').onclick=e=>{if (e.target.dataset.page) setPage(e.target.dataset.page);};
    $('tool-tabs').innerHTML=Object.entries(T.titles).map(([k,t])=>
      `<div class="tool-choice"><button data-tool="${k}">${T.icon(k)}${t}</button></div>`).join('');
    for (const item of $('tool-tabs').children) Hints.add(item,'tool-'+item.firstElementChild.dataset.tool);
    $('tool-tabs').onclick=e=>{
      const t=e.target.closest('[data-tool]')?.dataset.tool;
      if (t && t!==tool) setTool(t);
    };
    const form=$('tool-body');
    form.oninput=e=>{
      if (!editing() || e.target.tagName==='SELECT' || e.target.type==='checkbox') return;
      if (preview) {const at=preview.at; cancel(); go(at);}
      feedback(); T.input(tool,editing(),e.target.id.slice(5)); Handles.invalidate();
    };
    form.onchange=e=>{
      const id=e.target.id.slice(5);
      if (!editing() || e.target.type==='number') return;
      if (id!=='path' && preview) {const at=preview.at; cancel(); go(at);}
      pickMode(false);
      if (id==='part') { partId=T.val('part'); if (tool==='move') zeroMove(); }
      T.input(tool,editing(),id); Handles.invalidate();
    };
    form.onkeydown=e=>{ if (e.key==='Enter' && e.target.type==='number') {e.preventDefault();e.target.blur();trial();} };
    form.onclick=e=>{
      const button=e.target.closest('button');
      if (!button || !editing()) return;
      const id=button.id.slice(5);
      if (preview) { const at=preview.at; cancel(); go(at); }
      if (id==='pick') {
        if (!$('show-mod').checked) $('show-mod').click();
        pickMode(!picking); return;
      }
      try { T.click(tool,editing(),id); Handles.invalidate(); }
      catch(err) {feedback(err.message,true);}
    };
    $('tool-revise').onclick=()=>{const at=preview.at;cancel();go(at);};
    $('tool-reset').onclick=renderTool;
    $('tool-preview').onclick=trial;
    $('tool-cancel').onclick=discardPreview;
    $('tool-apply').onclick=commit;
    $('preview-go').onclick=()=>{ if (preview) go(preview.at); };
    $('preview-loop').onclick=audition;
    $('preview-check').onclick=()=>review().catch(e=>toastBad(e.message));
    $('compare').onpointerdown=e=>{ e.preventDefault(); e.target.setPointerCapture(e.pointerId); compare(true); };
    $('compare').onlostpointercapture=()=>compare(false);
    $('compare').onpointerup=()=>compare(false);
    window.addEventListener('blur',()=>compare(false));
  }
  return {bind,reset,sync,pick,selectLink,handleState,controlPart,drag,endDrag,updateFrame,rangeChanged,dataChanged,shortcut,
    cancel,discardPreview,pickTarget:()=>picking?T.val('target'):null,previewing:()=>!!preview,resolvePreview};
})();
