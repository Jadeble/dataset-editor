// 纯函数。文件夹或文件 → 动作组与角色 → 可复用的机器人 → 本次实际写入清单。
(function (root, make) {
  if (typeof module !== 'undefined') module.exports = make();
  else root.ImportPlan = make();
})(globalThis, () => {
  'use strict';
  const collator = new Intl.Collator('zh-CN', { numeric:true });
  const order = (a,b) => collator.compare(a,b) || (a>b ? 1 : a<b ? -1 : 0);
  const last = p => p.split('/').pop();
  const keyOf = f => JSON.stringify([f.cols,f.role]);
  const stem = name => name.replace(/\.csv$/i,'').replace(/ \(\d+\)$/,'');
  const suffix = name => stem(name).includes('_') ? stem(name).split('_').pop() : '';
  function robotName(n) {
    let s='';
    for (++n;n;n=Math.floor((n-1)/26)) s=String.fromCharCode(65+(n-1)%26)+s;
    return s;
  }
  function index(id) {
    let n=0;
    for (const c of id) n=n*26+c.charCodeAt(0)-64;
    return n-1;
  }
  function split(file,rule='auto') {
    const name=stem(file.name), folder=last(file.folder || '');
    if (rule==='parent') return {group:name,role:folder};
    if (rule==='folder') return {group:folder,role:name};
    if (rule==='solo') return {group:name,role:''};
    const pos=rule==='first' ? name.indexOf('_') :
      rule==='auto' ? Math.max(...['_','-',' ','.'].map(sep=>name.lastIndexOf(sep))) : name.lastIndexOf(rule);
    if (pos<=0 || pos===name.length-1) return {group:name,role:''};
    const before=name.slice(0,pos).trim(), after=name.slice(pos+1).trim();
    if (rule==='auto' && /^\d+$/.test(after)) return {group:name,role:''};
    return rule==='first' ? {group:after,role:before} : {group:before,role:after};
  }
  function create() {
    return {rule:'auto', mode:'compact', separate:false, fresh:false, search:'', folder:'', size:'', status:'',
      off:new Set(), omit:new Set(), edits:new Map(), manual:new Map()};
  }
  function companions(scan,rule) {
    if (!scan.siblings?.length || ['parent','solo'].includes(rule)) return [];
    const identify=f=>JSON.stringify([f.folder,split(f,rule).group]);
    const selected=new Set(scan.files.map(identify));
    return scan.siblings.filter(f=>selected.has(identify(f)));
  }
  // 父目录重名时，保留足够区分来源的几级目录。
  function folderLabels(paths) {
    const all=[...new Set(paths)];
    const result=new Map();
    const parts=all.map(p=>p.split('/'));
    for (const [i,p] of all.entries()) {
      let k=1, label=last(p);
      while (k<parts[i].length && parts.some((other,j)=>j!==i && other.slice(-k).join('/')===label))
        label=parts[i].slice(-++k).join('/');
      result.set(p,label);
    }
    return result;
  }
  function collect(scan,scene,opt) {
    const groups=new Map(), past=new Map();
    const labels=folderLabels(scan.files.map(f=>f.folder));
    for (const r of scene.robots) for (const d of r.datasets) {
      if (!past.has(d.group)) past.set(d.group,[]);
      past.get(d.group).push({...d,rid:r.id,role:d.role??suffix(d.name)});
    }
    for (const f of scan.files) {
      const raw=split(f,opt.rule), edit=opt.edits.get(f.path);
      const prefix=opt.separate ? labels.get(f.folder)+' · ' : '';
      const group=edit?.group || prefix+raw.group, role=edit?.role??raw.role;
      if (!groups.has(group)) groups.set(group,{group,raw:raw.group,items:[],old:past.get(group)||[]});
      groups.get(group).items.push({...f,role,group,omit:opt.omit.has(f.path)});
    }
    const output=[...groups.values()].sort((a,b)=>order(a.group,b.group));
    for (const g of output) {
      g.items.sort((a,b)=>order(a.role,b.role)||order(a.path,b.path));
      const seen=new Map();
      g.conflict=false;
      for (const f of g.items) {
        const old=g.old.find(x=>x.role===f.role);
        if (old && old.sha===f.sha) {f.skip='已有 '+old.rid; continue;}
        if (f.omit) continue;
        const dup=seen.get(f.role);
        if (dup?.sha===f.sha) {f.skip='重复副本'; continue;}
        if (dup || old) {
          f.error=old ? '与已有 '+old.rid+' 同角色、内容不同' : '同一角色有多个版本';
          if (dup) dup.error=f.error;
          g.conflict=true;
        }
        seen.set(f.role,f);
      }
      g.add=g.items.filter(f=>!f.skip && !f.omit);
      const people=new Set([...g.old,...g.add].map(f=>f.role));
      const count=g.raw.match(/(?:^|[_ -])(\d+)(?:VS?|DUI|对)(\d+)(?=[_ -]|$)/i);
      const missing=(scan.markers || []).filter(s=>s.startsWith(g.raw+'_'))
        .map(s=>s.slice(g.raw.length+1)).filter(role=>!people.has(role));
      g.count=people.size;
      g.expected=Math.max(count ? +count[1]+ +count[2] : 0, people.size+new Set(missing).size);
      g.missing=[...new Set(missing)];
      g.partial=g.expected>people.size;
      const lengths=[...new Set([...g.old,...g.add].map(f=>f.frames))].sort((a,b)=>a-b);
      g.frames=lengths.length>1 ? lengths[0]+'–'+lengths.at(-1) : (lengths[0] || g.items[0].frames);
      g.mismatch=lengths.length>1;
      g.folders=[...new Set(g.items.map(f=>f.folder))];
      g.folderLabel=g.folders.map(f=>labels.get(f)).join('、');
      g.warning=g.partial || g.mismatch || g.conflict;
      g.eligible=!g.conflict && !!g.add.length;
      const keywords=opt.search.toLowerCase().split(/[,，\s]+/).filter(Boolean);
      const field=[g.group,...g.items.flatMap(f=>[f.name,f.role])].join(' ').toLowerCase();
      g.visible=(!keywords.length || keywords.some(s=>field.includes(s))) &&
        (!opt.folder || g.folders.includes(opt.folder)) &&
        (!opt.size || +opt.size===Math.max(g.expected,g.count)) &&
        (!opt.status || (opt.status==='ok' ? g.eligible && !g.warning : opt.status==='warn' ? g.warning : g.eligible));
      g.on=g.eligible && g.visible && !opt.off.has(g.group);
    }
    return {groups:output,labels};
  }

  function plan(scan,scene,opt) {
    const {groups,labels}=collect(scan,scene,opt);
    const slots=new Map(), fixed=new Map();
    const existing=scene.robots.map(r=>{
      const slot={key:'old/'+r.id, rid:r.id, cols:scene.models[r.model].nc, old:true, alias:r.alias, model:r.model,
        roles:new Set([r.alias,...r.datasets.map(d=>d.role??suffix(d.name))].filter(Boolean))};
      slots.set(slot.key,slot);
      return slot;
    });
    const pool=opt.fresh ? [] : existing;
    function fresh(key,cols) {
      if (!slots.has(key)) slots.set(key,{key,cols,old:false});
      return slots.get(key);
    }
    function manualSlot(key,cols) {
      return slots.get(key) || (key && !key.startsWith('old/') ? fresh(key,cols) : null);
    }
    if (opt.mode==='fixed') {
      const entries=new Map();
      for (const g of groups) for (const f of g.add) {
        const id=keyOf(f);
        if (!entries.has(id)) entries.set(id,{f,blocked:new Set()});
        for (const old of g.old) entries.get(id).blocked.add(old.rid);
      }
      const reserved=new Set();
      const sequence=[...entries].sort((a,b)=>order(a[1].f.role,b[1].f.role));
      for (const [id,{f,blocked}] of sequence) {
        const slot=manualSlot(opt.manual.get(id),f.cols);
        if (!slot || slot.cols!==f.cols || reserved.has(slot) || blocked.has(slot.rid)) continue;
        fixed.set(id,slot);
        reserved.add(slot);
      }
      for (const [id,{f,blocked}] of sequence) {
        if (fixed.has(id)) continue;
        const match=pool.find(s=>s.cols===f.cols && s.roles.has(f.role) && !blocked.has(s.rid) && !reserved.has(s));
        let key='fixed/'+id;
        while (reserved.has(slots.get(key))) key+='+';
        const slot=match || fresh(key,f.cols);
        fixed.set(id,slot);
        reserved.add(slot);
      }
    }
    const used=new Set(), rows=[];
    for (const g of groups) {
      const busy=new Set(g.old.map(d=>'old/'+d.rid));
      const put=(f,s)=>{
        if (!s || f.slot || s.cols!==f.cols || busy.has(s.key)) return false;
        f.slot=s;busy.add(s.key);return true;
      };
      // 先保留手动分配，其次优先匹配本场景中已经出现过的角色。
      for (const f of g.add)
        put(f,opt.mode==='fixed' ? fixed.get(keyOf(f)) : manualSlot(opt.manual.get(f.path),f.cols));
      if (opt.mode==='compact') for (const f of g.add)
        put(f,pool.find(s=>!busy.has(s.key) && s.cols===f.cols && s.roles.has(f.role)));
      for (const f of g.add) {
        if (!f.slot && !put(f,pool.find(s=>s.cols===f.cols && !busy.has(s.key)))) {
          let k=0;
          while (!put(f,fresh('next/'+f.cols+'/'+k++,f.cols))) { /* 寻找同组未占用的最小编号 */ }
        }
        if (g.on) {used.add(f.slot);rows.push(f);}
      }
    }
    // 只给实际导入的机器人分配编号，筛选和取消勾选都不会创建空机器人。
    const first=index(scene.next_robot);
    const pending=[...slots.values()].filter(s=>!s.old);
    pending.sort((a,b)=>order(a.key,b.key));
    let n=first;
    for (const s of pending) if (used.has(s)) s.rid=robotName(n++);
    const newCount=n-first;
    for (const s of pending) if (!s.rid) {s.rid=robotName(n++);s.unused=true;}
    const visible=groups.filter(g=>g.visible), selected=visible.filter(g=>g.on);
    return {groups,visible,selected,rows,used:[...used],slots:[...existing,...pending],newCount,labels};
  }
  // 选择已占用的位置时交换双方。固定角色模式同步修改其他组中同一角色的位置。
  function assign(state,plan,source,targetKey) {
    const old=source.slot.key;
    if (old===targetKey) return;
    const fixed=state.mode==='fixed', edits=new Map();
    for (const g of plan.groups) for (const f of g.add) if (fixed || f.group===source.group) {
      const next=f.slot.key===old ? targetKey : f.slot.key===targetKey ? old : null;
      if (!next) continue;
      if (g.old.some(d=>'old/'+d.rid===next))
        throw Error(g.group+' 中该位置已有动作，请改用另一台机器人');
      edits.set(fixed?keyOf(f):f.path,next);
    }
    for (const [key,value] of edits) state.manual.set(key,value);
  }
  function payload(scene,plan,resolve,run) {
    if (!plan.rows.length) throw new Error('请先选择要导入的动作组');
    const models={};
    for (const slot of plan.used) if (!slot.old) {
      const m=resolve(slot);
      if (!m || m.nc!==slot.cols) throw new Error('请为 '+slot.cols+' 列数据选择对应的 URDF');
      models[slot.rid]=m.model ? {model:m.model} : {urdf:m.urdf,sha:m.sha};
    }
    const rows=plan.rows.map(f=>({rid:f.slot.rid,path:f.path,sha:f.sha,group:f.group,role:f.role}));
    return {models,rows,next:scene.next_robot,folder:scene.folder||null,run};
  }
  return {plan,create,split,assign,payload,index,robotName,order,last,folderLabels,companions};
});
