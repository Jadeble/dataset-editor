// 批量导入。来源、分组、分配和最终提交分开，预览及取消都不会在场景中创建文件。
'use strict';
window.BatchImport=(()=>{
  const P=ImportPlan;
  let current=null;
  const option=(v,label,selected=false)=>'<option value="'+esc(v)+'"'+(selected?' selected':'')+'>'+esc(label)+'</option>';
  const icon=(path,size=18)=>'<svg aria-hidden="true" width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">'+path+'</svg>';
  const folder=icon('<path d="M3 6a2 2 0 012-2h5l2 3h7a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2z"/><path d="M3 10h18"/>');
  const file=icon('<path d="M6 3h8l5 5v13H5V3zM13 3v6h6M8 13h8M8 17h6"/>');
  const upload=icon('<path d="M3 15v4a2 2 0 002 2h14a2 2 0 002-2v-4M12 16V3M6.5 8.5L12 3l5.5 5.5"/>',29);
  const findIcon=icon('<circle cx="10" cy="10" r="6.8"/><path d="M15 15l6 6"/>',16);
  const marker=rid=>'<i style="--color:'+hex(PALETTE[P.index(rid)%PALETTE.length].m)+'">'+esc(rid)+'</i>';
  const emptyScan=()=>({files:[],markers:[],problems:[],models:[],roots:[],dirs:[]});
  const inputRules=[['auto','自动识别'],['_','动作_角色'],['first','角色_动作'],['-','动作-角色'],[' ','动作 角色'],['.','动作.角色'],
    ['parent','角色目录 / 动作.csv'],['folder','动作目录 / 角色.csv'],['solo','每个文件名单独成组']];
  function fragment() {
    return '<div class="bi-source"><div class="bi-drop">'+upload+
      '<strong>'+(BOOT.mode==='qt'?'把文件夹或多个 CSV 拖到这里':'添加一个或多个数据来源')+'</strong>'+
      '<span>自动识别动作组和角色，同一模型可供多台机器人共用</span></div>'+
      '<div class="bi-actions"><button id="bi-dir" class="primary">'+folder+'添加文件夹</button>'+
      '<button id="bi-csv">'+file+'多选 CSV</button><button id="bi-paste">粘贴路径</button>'+
      '<label><input type="checkbox" id="bi-recursive" checked> 包含子文件夹</label><button id="bi-related" class="on" hidden></button>'+
      '<span class="grow"></span><select aria-label="最近目录" id="bi-recent" hidden></select>'+
      '<button id="bi-reload" title="重新读取所有来源" hidden>重新扫描</button><button id="bi-clear" hidden>清空</button></div>'+
      '<div id="bi-paths" hidden></div></div>'+
      '<div id="bi-models"></div><div id="bi-issues" hidden></div><div id="bi-library"></div>'+
      '<div id="bi-preview" hidden><div class="bi-options">'+
      '<label>分组 <select id="bi-rule">'+inputRules.map(([k,v])=>option(k,v)).join('')+'</select></label>'+
      '<label>分配 <select id="bi-mode">'+option('compact','每组复用 A、B、C…')+option('fixed','同一角色固定机器人')+'</select></label>'+
      '<label title="不同文件夹下的同名动作会加上目录名"><input type="checkbox" id="bi-separate"> 按目录分开</label>'+
      (S.order.length?'<label title="取消后优先复用列数相同的已有机器人"><input type="checkbox" id="bi-fresh"> 全部新建</label>':'')+
      '<span class="grow"></span><button id="bi-reset" title="恢复自动分配和文件名识别结果">重置分配</button></div>'+
      '<div class="bi-tools"><label class="bi-search">'+findIcon+'<input type="text" id="bi-search" placeholder="搜索动作或角色，空格分隔多项" autocomplete="off"></label>'+
      '<select id="bi-fold" aria-label="来源目录"></select><select id="bi-size" aria-label="人数"></select>'+
      '<select id="bi-status" aria-label="筛选状态">'+option('','全部状态')+option('add','可导入')+
      option('ok','仅完整组')+option('warn','只看提示')+'</select><button id="bi-filterreset" hidden>清除筛选</button>'+
      '<span class="grow"></span><button id="bi-toggle">全不选</button></div>'+
      '<div id="bi-grid" tabindex="0" role="region" aria-label="动作组预览"></div>'+
      '<div id="bi-note"></div></div><div id="bi-wait" hidden role="status"></div>';
  }
  function library(st) {
    const v=st.view, list=st.recent;
    v('recent').hidden=!st.loaded || !list.length;
    v('recent').innerHTML=option('','最近目录…')+list.map((p,i)=>option(i,p.path)).join('');
    v('library').hidden=st.loaded || !list.length;
    if (v('library').hidden) return;
    v('library').innerHTML='<div class="bi-heading"><strong>最近的数据目录</strong><span>点一下即可扫描</span></div>'+
      '<div class="bi-dirs">'+list.map((p,i)=>'<button data-dir="'+i+'" title="'+esc(p.path)+'">'+folder+
      '<b>'+esc(P.last(p.path))+'</b>'+(p.combined?'<em>合并子目录</em>':'')+
      '<span>'+esc(p.path)+'</span><span class="bi-arrow">›</span></button>').join('')+'</div>';
  }
  function showSources(st) {
    const v=st.view, scan=st.scan;
    st.loaded=scan.files.length>0;
    st.ctx.el.classList.toggle('has-data',st.loaded);
    v('preview').hidden=!st.loaded;
    const has=st.roots.length>0;
    for (const k of ['paths','clear','reload']) v(k).hidden=!has;
    const dirs=new Set(scan.dirs);
    const files=st.roots.filter(p=>!dirs.has(p));
    const btn=(p,i)=>'<button class="bi-pill" data-remove="'+i+'" title="移除此来源 · '+esc(p)+'">'+esc(p)+'<b>×</b></button>';
    v('paths').innerHTML=st.roots.map((p,i)=>dirs.has(p)||files.length<=2?btn(p,i):'').join('')+
      (files.length>2?'<button id="bi-listfiles">'+files.length+' 个单独文件 · 管理</button>':'')+
      (st.loaded?'<span class="grow"></span><small>'+scan.files.length+' 条有效 CSV</small>':'');
    v('issues').hidden=!scan.problems.length && (st.loaded || !has || scan.models.length);
    v('issues').innerHTML=(st.loaded?'':'没有找到可用的 CSV，请检查目录或开启「包含子文件夹」。')+
      (scan.problems.length?'<button id="bi-errors">'+scan.problems.length+' 项未载入 · 查看原因</button>':'');
    library(st);
  }
  function listModels(st) {
    const all=[...Object.entries(S.scene.models).map(([model,m])=>({...m,model,label:'当前场景'})),
      ...st.chosen,...st.scan.models,...st.catalog];
    const distinct=new Map();
    for (const m of all) {
      const key=m.sha.slice(0,16);
      if (!distinct.has(key)) distinct.set(key,{...m,key});
    }
    return [...distinct.values()];
  }
  function modelFor(st,slot) {
    const key=st.custom.get(slot.key) || st.defaultModel.get(slot.cols);
    const candidates=st.models.filter(m=>m.nc===slot.cols);
    return candidates.find(m=>m.key===key) || candidates[0];
  }
  function modelSelect(st,slot,byRobot=false) {
    const models=st.models.filter(m=>m.nc===slot.cols), match=modelFor(st,slot);
    const attrs=byRobot?'data-robot="'+esc(slot.key)+'"':'data-cols="'+slot.cols+'"';
    return '<select '+attrs+' aria-label="'+slot.cols+' 列数据的模型" title="'+esc(match?.urdf||match?.source)+'"'+(!models.length?' disabled':'')+'>'+
      (models.length?models.map(m=>option(m.key,m.robot+' · '+(m.nc-7)+' 关节 · '+m.label+(m.model?' '+m.model:' / '+P.last(m.urdf))+
        (models.length>1?' · '+m.key.slice(0,6):''),match===m)).join('')
        :option('','需要 '+(slot.cols-7)+' 个关节的 URDF'))+'</select>';
  }
  function showModels(st) {
    st.models=listModels(st);
    const p=st.plan, slots=p.used.filter(s=>!s.old);
    const ncs=[...new Set((slots.length?slots:st.scan.files).map(s=>s.cols))].sort((a,b)=>a-b);
    if (!ncs.length && st.models.length) ncs.push(st.models[0].nc);
    const fixed=st.loaded && p.used.length>0 && !slots.length;
    const missing=slots.filter(s=>!modelFor(st,s));
    st.unmatched=p.selected.filter(g=>g.add.some(f=>missing.includes(f.slot)));
    const warnings=[...new Set(slots.flatMap(s=>modelFor(st,s)?.warnings||[]))];
    const rows=ncs.map(cols=>{
      const match=modelFor(st,{cols});
      return '<div class="bi-model"><span class="'+(!match?'warn':'')+'">'+(st.loaded?cols+' 列':'默认模型')+'</span>'+
        modelSelect(st,{cols})+'</div>';
    }).join('');
    const multiple=slots.some(s=>st.models.filter(m=>m.nc===s.cols).length>1);
    const extra=multiple && slots.length>1;
    const warn=warnings.length?'<span class="warn" title="'+esc(warnings.join('\n'))+'">'+warnings.length+' 项模型提示</span>':'';
    st.view('models').innerHTML='<div class="bi-mrows">'+
      (fixed?'<span class="ok">使用已有机器人的模型</span>':rows||'<span>可先选数据，稍后指定 URDF</span>')+'</div>'+
      (fixed?'<span class="small">需要其他模型时可勾选「全部新建」</span>':'<button id="bi-urdf" title="选择其他模型，可与数据一起拖入">选择 URDF…</button>')+
      (extra?'<button id="bi-custom">'+(st.custom.size?'已单独指定':'按机器人指定')+'</button>':'')+warn+
      (!st.loaded?'':fixed?'':missing.length ? '<span class="warn">请补选模型</span>'+
        (st.unmatched.length<p.selected.length?'<button id="bi-skip-model">跳过未匹配的 '+st.unmatched.length+' 组</button>':''):
      multiple?'<span class="warn">多个模型列数相同，请核对关节顺序</span>':'<span class="bi-fit">✓ 列数匹配</span>');
    return missing.length;
  }
  async function customModels(st) {
    const slots=st.plan.used.filter(s=>!s.old);
    const result=await SceneUI.modal({title:'分别选择机器人模型',hint:'model',body:'<p>同样列数的 URDF 可能采用不同关节顺序，请按数据来源确认。</p>'+
      slots.map(s=>'<div class="line bi-model">'+marker(s.rid)+modelSelect(st,s,true)+'</div>').join(''),
      buttons:[{label:'取消',value:null},{label:'全部跟随默认模型',value:new Map()},
        {label:'确定',primary:true,before:ctx=>new Map([...ctx.body.querySelectorAll('[data-robot]')].map(el=>[el.dataset.robot,el.value]))}]});
    if (result) {st.custom=result;render(st);}
  }
  async function chooseUrdf(st,paths) {
    const r=await api('/api/import/scan',{paths,recursive:false});
    if (!r.models.length) throw new Error(r.problems[0]?.error||'没有找到可用模型');
    for (const m of r.models) {
      m.label='已选择';
      st.chosen=st.chosen.filter(x=>x.sha!==m.sha);
      st.chosen.unshift(m);
      st.defaultModel.set(m.nc,m.sha.slice(0,16));
    }
    st.custom.clear();
    render(st);
  }
  function chip(st,g,f,j) {
    const s=f.slot, who=f.role || '单人';
    if (f.error || !s) return '<span class="bi-clash">'+esc(who)+'</span>';
    const banned=new Set(g.old.map(x=>x.rid));
    const choices=st.plan.slots.filter(x=>x.cols===f.cols && !banned.has(x.rid) && !(x.old && st.opt.fresh) && !x.unused)
      .sort((a,b)=>P.index(a.rid)-P.index(b.rid));
    const title=f.name+' · '+f.frames+' 帧\n点击可更换机器人，选中已占用的位置可交换双方';
    // 通过原生选择框支持键盘和鼠标，无需在 3D 里另开编辑面板。
    return '<label class="bi-chip" title="'+esc(title)+'">'+marker(s.rid)+'<b>'+esc(who)+'</b>'+
      (g.on?'<span>⌄</span><select data-move="'+j+'" aria-label="分配 '+esc(who)+' 的机器人">'+
        choices.map(x=>option(x.key,x.rid+(x.old?' · '+x.alias:'')+
          (g.add.find(a=>a.slot===x && a!==f)?' · 交换':''),s===x)).join('')+
        option('new','单独新建机器人')+'</select>':'')+'</label>';
  }
  function details(g,st) {
    const files=g.items.map((f,j)=>{
      const note=f.skip||f.error||(f.omit?'已排除':f.slot?.rid+' · '+(f.role||'单人'));
      return '<div class="bi-file"><input type="checkbox" aria-label="包含 '+esc(f.name)+'" data-include="'+j+'" '+
        (!f.omit&&!f.skip?'checked ':'')+(f.skip?.startsWith('已有')?'disabled':'')+'>'+
        '<div title="'+esc(f.path)+'"><b>'+esc(f.name)+'</b><small>'+esc(f.folder)+'</small></div>'+
        '<span>'+f.frames+' 帧 · '+f.cols+' 列</span><span class="'+(f.error?'err':'')+'">'+esc(note)+'</span>'+
        '<button data-edit="'+j+'">改分组</button></div>';
    });
    return '<div class="bi-detail" data-group="'+g.idx+'">'+files.join('')+
      '<div class="bi-detail-foot">改分组只影响导入后的动作组名与角色，保留原文件名。'+
      (g.on && g.add.length>1 && st.opt.mode==='compact'?'<button data-copy="'+g.idx+'">分配同步到相同阵容</button>':'')+'</div></div>';
  }
  function groupRow(st,g) {
    const opened=st.opened.has(g.group) || (st.plan.visible.length===1 && st.collapsed!==g.group);
    const old=g.old.map(d=>'<span class="bi-chip old" title="场景已有 · '+esc(d.name)+'">'+marker(d.rid)+esc(d.role||'单人')+' ✓</span>');
    const actors=g.add.map(f=>chip(st,g,f,g.items.indexOf(f)));
    const notes=[];
    const needs=g.add.find(f=>!f.slot.old && !modelFor(st,f.slot));
    if (needs && !g.conflict) notes.push('待选模型 · '+needs.cols+' 列');
    if (g.conflict) notes.push('同名冲突');
    if (g.partial) notes.push((g.missing.length?'缺 '+g.missing.join('、'):'人数不足')+' · '+g.count+'/'+g.expected);
    if (g.mismatch) notes.push('帧数不同');
    if (!g.add.length) notes.push(g.items.every(f=>f.skip)?'已导入':'已排除');
    const repeats=g.items.filter(f=>f.skip==='重复副本').length;
    if (repeats) notes.push('去重 '+repeats+' 条');
    if (g.old.length && g.add.length && !g.conflict) notes.push('补入 '+g.add.length+' 条');
    return '<div data-group="'+g.idx+'" class="bi-row'+(g.on?'':' off')+(opened?' open':'')+'">'+
      '<label title="按住 Shift 连选多组"><input type="checkbox" data-check="'+g.idx+'" aria-label="导入 '+esc(g.group)+'" '+
        (g.on?'checked ':'')+(!g.eligible?'disabled':'')+'></label>'+
      '<button class="bi-title" data-expand="'+g.idx+'" aria-expanded="'+opened+'" title="'+esc(g.group)+' · 点击查看文件">'+
        '<span>'+(opened?'▾':'▸')+'</span><b>'+esc(g.group)+'</b></button>'+
      '<span class="bi-folder" title="'+esc(g.folders.join('\n'))+'">'+esc(g.folderLabel)+'</span>'+
      '<span class="bi-frames">'+g.frames+'</span><div class="bi-actors">'+old.join('')+actors.join('')+'</div>'+
      '<button data-expand="'+g.idx+'" class="bi-state '+(g.conflict?'err':g.warning||needs?'warn':notes.length?'neutral':'complete')+'">'+
        (notes.length?esc(notes.join(' · ')):g.expected?'✓ 齐全':'✓ 可用')+'</button></div>'+(opened?details(g,st):'');
  }
  function render(st,resetScroll=false) {
    const v=st.view,opt=st.opt,p=st.plan=P.plan(st.scan,S.scene,opt);
    p.groups.forEach((g,i)=>g.idx=i);
    const missing=showModels(st);
    const related=v('related');
    st.related=P.companions(st.scan,opt.rule);
    related.hidden=!st.related.length;
    related.textContent='补选同组 '+st.related.length+' 条';
    related.title='同时选入同一目录中属于这些动作组的 CSV\n'+st.related.slice(0,12).map(f=>f.name).join('\n');
    const fold=v('fold'),size=v('size');
    fold.innerHTML=option('','全部目录')+[...p.labels].map(([k,x])=>option(k,x,k===opt.folder)).join('');
    fold.hidden=p.labels.size<=1;
    const sizes=[...new Set(p.groups.map(g=>Math.max(g.expected,g.count)).filter(Boolean))].sort((a,b)=>a-b);
    size.innerHTML=option('','全部人数')+sizes.map(n=>option(n,n+' 人组',n===+opt.size)).join('');
    const filtered=!!(opt.search||opt.folder||opt.size||opt.status);
    v('filterreset').hidden=!filtered;
    const groups=p.visible, selectable=groups.filter(g=>g.eligible);
    if (resetScroll) st.anchor=null;
    const all=!!selectable.length && p.selected.length===selectable.length;
    v('toggle').textContent=all?'全不选':'全选';
    v('toggle').disabled=!selectable.length;
    const grid=v('grid');
    const scroll=grid.scrollTop;
    grid.innerHTML='<div class="bi-head"><label><input type="checkbox" id="bi-all" aria-label="全选当前筛选结果"'+
      (all?' checked':'')+(!selectable.length?' disabled':'')+'></label><span>动作组 · '+groups.length+
      '</span><span>目录</span><span class="bi-frames">帧数</span><span>机器人与角色<span class="bi-tip"> · 点击可调换</span></span><span>状态</span></div>'+
      (groups.map(g=>groupRow(st,g)).join('')||'<div class="bi-none">没有匹配的动作组，请更换筛选条件</div>');
    v('all').indeterminate=!all && !!p.selected.length;
    grid.scrollTop=resetScroll ? 0 : scroll;
    const issues=p.groups.filter(g=>g.warning), skipped=p.groups.flatMap(g=>g.items).filter(f=>f.skip).length;
    const summary=[];
    if (issues.length) summary.push('<button id="bi-warnings">'+issues.length+' 组有提示'+
      (issues.length===1?' · '+esc(issues[0].conflict?'角色重名':issues[0].missing.length?'缺 '+issues[0].missing.join('、'):issues[0].partial?'人数不足':'帧数不同'):'')+' ›</button>');
    if (skipped) summary.push('已跳过 '+skipped+' 条已有或重复数据');
    if (groups.some(g=>g.on && g.partial)) summary.push('缺员组只导入现有角色');
    const modeText=opt.mode==='fixed'?'同一角色跨组使用同一机器人':'角色按名称排序，不同动作组可以共用机器人';
    v('note').innerHTML=summary.join('<span> · </span>')+'<span class="grow"></span><span>'+
      (filtered?'只导入筛选后勾选的动作组':modeText)+'</span>';
    const used=p.used.length, count=p.rows.length, selected=p.selected.length;
    const existing=used-p.newCount;
    st.summary.innerHTML=st.loaded ? '<b>'+selected+'</b> / '+p.groups.length+' 组　<b>'+count+'</b> 条 CSV　'+
      (existing?'复用 <b>'+existing+'</b> 台　':'')+(p.newCount?'新建 <b>'+p.newCount+'</b> 台':'')+
      (filtered?'<em>已筛选</em>':'') : '选择数据后可预览分组和角色';
    for (const b of st.submit) {
      b.disabled=st.loading || missing>0 || !count;
      b.title=missing?'请先为新增机器人选择匹配的模型':!count?'请勾选动作组':'';
    }
  }
  function clearFilter(st) {
    Object.assign(st.opt,{folder:'',size:'',status:'',search:''});
    for (const k of ['search','size','fold','status']) st.view(k).value='';
  }
  function resetMoves(st) {
    st.opt.manual.clear();st.custom.clear();
  }
  async function busy(st,label,fn) {
    if (st.loading) return;
    st.loading=true;
    const el=st.view('wait');
    el.textContent=label;el.hidden=false;
    st.ctx.error('');
    st.body.classList.add('processing');
    st.body.setAttribute('aria-busy','true');
    for (const btn of st.submit) btn.disabled=true;
    try {await fn();}
    catch(e) {st.ctx.error(e.message||String(e));}
    finally {
      st.loading=false;el.hidden=true;
      st.body.classList.remove('processing');st.body.removeAttribute('aria-busy');
      if (st.body.isConnected) render(st);
    }
  }
  async function scan(st,paths=[]) {
    const roots=[...new Set([...st.roots,...paths])];
    const result=roots.length ? await api('/api/import/scan',{paths:roots,added:paths,recursive:st.view('recursive').checked}) : emptyScan();
    if (!st.body.isConnected) return;
    st.roots=result.roots;
    st.scan=result;
    if (!st.roots.length) {
      st.opt=P.create();st.opened.clear();st.custom.clear();
      st.view('mode').value=st.opt.mode;st.view('rule').value=st.opt.rule;
      for (const k of ['fresh','separate']) if(st.view(k)) st.view(k).checked=false;
      clearFilter(st);
    } else if (st.opt.folder && !result.files.some(f=>f.folder===st.opt.folder)) {
      st.opt.folder='';
    }
    showSources(st);
    render(st,true);
  }
  function add(st,paths) {
    if (!paths.length || st.loading) return;
    if (paths.every(p=>/\.(urdf|xml)$/i.test(p))) return busy(st,'检查机器人模型…',()=>chooseUrdf(st,paths));
    return busy(st,'扫描文件并检查每一帧…',()=>scan(st,paths));
  }
  async function edit(st,f) {
    const result=await SceneUI.modal({title:'调整分组',hint:'regroup',body:'<p class="path">'+esc(f.path)+'</p>'+
      '<label>动作组名<input type="text" name="group" value="'+esc(f.group)+'"></label>'+
      '<label>角色<input type="text" name="role" value="'+esc(f.role)+'" placeholder="单人动作可留空"></label>',
      buttons:[{label:'取消',value:null},{label:'恢复识别结果',value:'auto'},{label:'确定',primary:true,before:ctx=>{
        const group=ctx.body.querySelector('[name=group]').value.trim();
        if (!group) throw Error('动作组名不能为空');
        return {group,role:ctx.body.querySelector('[name=role]').value.trim()};
      }}]});
    if (!result) return;
    if (result==='auto') st.opt.edits.delete(f.path); else st.opt.edits.set(f.path,result);
    st.opt.manual.delete(f.path);
    if (result.group) st.opened.add(result.group);
    render(st);
  }
  async function manageFiles(st) {
    const files=st.roots.filter(x=>!st.scan.dirs.includes(x));
    const r=await SceneUI.modal({title:'已添加的文件',wide:true,body:files.map((f,i)=>'<label class="line"><input type="checkbox" value="'+i+'" checked><span class="path">'+esc(f)+'</span></label>').join(''),
      buttons:[{label:'取消',value:null},{label:'只保留勾选的文件',primary:true,before:ctx=>
        [...ctx.body.querySelectorAll('input:not(:checked)')].map(x=>files[+x.value])}]});
    if (r?.length) {
      st.roots=st.roots.filter(p=>!r.includes(p));
      await busy(st,'更新文件列表…',()=>scan(st));
    }
  }
  function toggle(st,checked) {
    for (const g of st.plan.visible) if (g.eligible) {
      if (checked) st.opt.off.delete(g.group);
      else st.opt.off.add(g.group);
    }
    render(st);
  }
  function copyLineup(st,source) {
    const roles=new Map(source.add.map(f=>[JSON.stringify([f.role,f.cols]),f.slot.key]));
    let changed=0;
    for (const g of st.plan.groups) if (g!==source && g.eligible && g.add.length===roles.size) {
      const edits=g.add.map(f=>[f.path,roles.get(JSON.stringify([f.role,f.cols]))]);
      if (edits.some(([,key])=>!key || g.old.some(d=>'old/'+d.rid===key))) continue;
      for (const [path,key] of edits) st.opt.manual.set(path,key);
      changed++;
    }
    render(st);
    st.view('note').textContent=changed?'已同步到另外 '+changed+' 组，含筛选外的同阵容动作':'没有其他角色和列数完全相同的动作组';
  }
  function pastePaths(value) {
    return value.split(/\r?\n/).map(x=>x.trim()).filter(s=>s && !['copy','cut'].includes(s));
  }
  async function clicked(st,btn) {
    const d=btn.dataset,v=st.view;
    if (d.dir!=null) return add(st,[st.recent[+d.dir].path]);
    if (d.remove!=null) {
      st.roots.splice(+d.remove,1);
      return busy(st,'更新来源…',()=>scan(st));
    }
    if (d.expand!=null) {
      const key=st.plan.groups[+d.expand].group;
      if (btn.closest('.bi-row').classList.contains('open')) {
        st.opened.delete(key);st.collapsed=key;
      } else {
        st.opened.add(key);st.collapsed=null;
      }
      return render(st);
    }
    if (d.edit!=null) return edit(st,st.plan.groups[+btn.closest('[data-group]').dataset.group].items[+d.edit]);
    if (d.copy!=null) return copyLineup(st,st.plan.groups[+d.copy]);
    switch (btn.id) {
      case 'bi-dir': return add(st,await SceneUI.pickPaths('dir','选择动作文件夹，可包含多个子目录'));
      case 'bi-csv': return add(st,await SceneUI.pickPaths('csv','选择多台机器人的 CSV，可一次多选'));
      case 'bi-related':return add(st,st.related.map(f=>f.path));
      case 'bi-urdf': return add(st,await SceneUI.pickPaths('urdf','选择共享的机器人模型'));
      case 'bi-paste': {
        const p=await SceneUI.promptM({title:'粘贴数据来源',label:'可混合文件夹、CSV 和 URDF，每行一个路径。',multiline:true,placeholder:'/home/…/动作数据'});
        if (p) return add(st,pastePaths(p));
        return;
      }
      case 'bi-custom':return customModels(st);
      case 'bi-skip-model':
        for(const g of st.unmatched) st.opt.off.add(g.group);
        return render(st);
      case 'bi-listfiles':return manageFiles(st);
      case 'bi-errors':return SceneUI.alertM('以下项目未载入',st.scan.problems.map(x=>
        '<p class="path">'+esc(x.path)+'</p><p class="err">'+esc(x.error)+'</p>').join(''));
      case 'bi-clear':st.roots=[];return busy(st,'清空来源…',()=>scan(st));
      case 'bi-reload':return busy(st,'重新检查文件…',()=>scan(st));
      case 'bi-filterreset':clearFilter(st);return render(st,true);
      case 'bi-toggle':return toggle(st,!v('all').checked);
      case 'bi-warnings': {
        const warnings=st.plan.visible.filter(g=>g.warning);
        if (!warnings.length) return SceneUI.alertM('其他组的提示','当前筛选结果没有异常。清除筛选或选择「只看提示」可核对其他组。');
        const next=warnings.find(g=>g.idx>st.lastWarning)||warnings[0];
        st.lastWarning=next.idx;
        st.opened.add(next.group);
        render(st);
        v('grid').querySelector('.bi-row[data-group="'+next.idx+'"]').scrollIntoView({block:'center'});
        return;
      }
      case 'bi-reset':resetMoves(st);st.opt.edits.clear();st.opt.omit.clear();return render(st);
    }
  }
  function changed(st,el) {
    const d=el.dataset,opt=st.opt;
    if (d.check!=null) {
      const i=+d.check, start=st.withShift && st.anchor!=null ? st.anchor : i;
      for (const g of st.plan.visible) if (g.eligible && g.idx>=Math.min(i,start) && g.idx<=Math.max(i,start)) {
        if (el.checked) opt.off.delete(g.group);else opt.off.add(g.group);
      }
      st.anchor=i;st.withShift=false;
    } else if (d.cols!=null) {
      st.defaultModel.set(+d.cols,el.value);
      for (const s of st.plan.slots) if (s.cols===+d.cols) st.custom.delete(s.key);
    } else if (d.move!=null || d.include!=null) {
      const g=st.plan.groups[+el.closest('[data-group]').dataset.group];
      const f=g.items[+(d.move??d.include)];
      if (d.move!=null) P.assign(opt,st.plan,f,el.value==='new'?'user/'+(++st.serial):el.value);
      else if (el.checked) opt.omit.delete(f.path);
      else opt.omit.add(f.path);
    } else switch(el.id) {
      case 'bi-all':return toggle(st,el.checked);
      case 'bi-recursive':return busy(st,'更新子目录…',()=>scan(st));
      case 'bi-recent':if (el.value!=='') {const dir=st.recent[+el.value];el.value='';return add(st,[dir.path]);}return;
      case 'bi-rule':opt.rule=el.value;opt.edits.clear();opt.off.clear();resetMoves(st);clearFilter(st);break;
      case 'bi-mode':opt.mode=el.value;resetMoves(st);break;
      case 'bi-fresh':opt.fresh=el.checked;resetMoves(st);break;
      case 'bi-separate':opt.separate=el.checked;opt.off.clear();opt.edits.clear();resetMoves(st);break;
      case 'bi-size':opt.size=el.value;return render(st,true);
      case 'bi-fold':opt.folder=el.value;return render(st,true);
      case 'bi-status':opt.status=el.value;return render(st,true);
      default:return;
    }
    render(st);
  }
  async function apply(st,run) {
    if (st.loading) return false;
    const req=P.payload(S.scene,st.plan,slot=>modelFor(st,slot),run);
    st.loading=true;S.busy++;lockControls();
    const wait=st.view('wait');
    wait.textContent='正在核对并导入 '+req.rows.length+' 条数据…';wait.hidden=false;
    st.body.classList.add('processing');
    try {return await api('/api/import/apply',req);}
    finally {st.loading=false;S.busy--;lockControls();wait.hidden=true;st.body.classList.remove('processing');}
  }
  function setup(st,ctx,paths) {
    st.ctx=ctx;
    ctx.el.classList.add('importer');
    Hints.importer(st.body);
    ctx.el.querySelector('h3').insertAdjacentHTML('beforeend','<span>'+
      (running()?'追加到场景 '+esc(S.scene.id):S.order.length?'追加到未运行场景':'新场景')+'</span>');
    const footer=ctx.el.querySelector('.mf');
    st.summary=document.createElement('div');
    st.summary.className='bi-summary';st.summary.setAttribute('aria-live','polite');
    footer.prepend(st.summary);
    st.submit=[...footer.querySelectorAll('[id^="bi-submit"]')];
    st.body.addEventListener('click',e=>{
      if (e.target.dataset.check!=null) st.withShift=e.shiftKey;
      const btn=e.target.closest('button');
      if (!btn || st.loading) return;
      ctx.error('');
      clicked(st,btn).catch(e=>ctx.error(e.message));
    });
    st.body.addEventListener('change',e=>{
      if(st.loading) return;
      ctx.error('');
      try {changed(st,e.target);}
      catch(err){render(st);ctx.error(err.message);}
    });
    st.view('search').oninput=e=>{st.opt.search=e.target.value;render(st,true);};
    busy(st,'读取最近来源…',async()=>{
      try {
        const recent=await api('/api/import/sources');
        st.recent=recent.dirs;st.catalog=recent.models;
      } catch(e) {ctx.error('无法读取最近来源，仍可手动添加。'+e.message);}
      if (!st.body.isConnected) return;
      if (paths.length) await scan(st,paths);
      else showSources(st);
    });
  }
  async function open(paths=[]) {
    if (current || SceneUI.modalOpen()) return;
    stop();
    const body=document.createElement('div');
    body.className='bi';body.innerHTML=fragment();
    const st=current={view:key=>body.querySelector('#bi-'+key),opt:P.create(),body,scan:emptyScan(),roots:[],
      serial:0,opened:new Set(),custom:new Map(),defaultModel:new Map(),chosen:[],recent:[],catalog:[]};
    const before=running();
    let result;
    try {
      result=await SceneUI.modal({title:'批量导入动作',hint:before?'append':'batch',body,wide:true,onOpen:ctx=>setup(st,ctx,paths),
        buttons:[{label:'取消',value:null},...(!before?[{id:'bi-submit-only',label:'只导入',before:()=>apply(st,false)}]:[]),
          {id:'bi-submit',label:before?'追加到当前场景':'导入并运行',primary:true,before:()=>apply(st,!before)}]});
    } finally {current=null;}
    if (!result) return;
    const run=result.scene.running;
    if (run && !before) S.group=null;
    await syncScene(result.scene,{recenter:!before,keepFrame:before});
    toast('已导入 '+result.groups+' 组、'+result.added+' 条动作'+(result.created.length?'，新增机器人 '+result.created.join('、'):'')+
      (!run?'。点「运行」创建场景':!before?'。场景 '+result.scene.id+' 已创建':''),5500);
  }
  function canDrop() {
    if (!window.__ready?.ok || S.busy || S.saving || current?.loading) return false;
    return current ? current.ctx.el.parentElement===[...document.querySelectorAll('.modal-bg')].at(-1) : !SceneUI.modalOpen();
  }
  function drag(on) {
    document.getElementById('bi-drag')?.remove();
    if (!on || !canDrop()) return;
    const el=document.createElement('div');
    el.id='bi-drag';el.innerHTML=upload+'松开以预览动作分组';
    document.body.append(el);
  }
  function drop(paths) {
    drag(false);
    if (!paths?.length) return;
    if (!canDrop()) return toast('请先完成当前操作，再拖入文件');
    if (current) return add(current,paths);
    return SceneUI.command('batch',paths);
  }
  window.addEventListener('paste',e=>{
    if (e.target.closest?.('input,select,textarea,[contenteditable]') || !canDrop()) return;
    const paths=pastePaths(e.clipboardData?.getData('text/uri-list')||e.clipboardData?.getData('text/plain')||'');
    if (paths.length && paths.every(p=>/^["']?(?:file:\/\/|\/|~\/)/.test(p))) {
      e.preventDefault();drop(paths);
    }
  });
  return {open,drag,drop};
})();
