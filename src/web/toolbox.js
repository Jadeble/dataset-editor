// 每个动作工具独立维护自己的参数。试算只返回候选数组和测量结果，不写文件或工作层。
'use strict';
const Toolbox=(()=>{
  const titles={move:'拖动',pair:'对位',floor:'贴地',pin:'锁脚',time:'改时',pose:'借姿',filter:'去抖',avoid:'避让'};
  const icons={
    move:'M12 2v20M2 12h20M9 5l3-3 3 3M9 19l3 3 3-3M5 9l-3 3 3 3M19 9l3 3-3 3',
    pair:'M8 5H4v14h4M16 5h4v14h-4M2 12h6m8 0h6M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
    floor:'M12 3v12m-5-5 5 5 5-5M3 20h18',
    pin:'M6 10V8a6 6 0 0 1 12 0v2M5 10h14v11H5ZM12 14v3',
    time:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 6v6l4 2',
    pose:'M8 3h12v14M4 7h12v14H4ZM10 10v4m-3-2 3 2 3-2m-6 6 3-4 3 4',
    filter:'M2 17c4 0 5-10 10-10s6 10 10 10M2 10l4-4 3 3m6 4 3 4 4-4',
    avoid:'M3 12h6m-3-3 3 3-3 3m15-3h-6m3-3-3 3 3 3M12 3v4m0 10v4'
  };
  const icon=k=>`<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7"><path d="${icons[k]}"/></svg>`;
  const el=id=>$('tool-'+id);
  const val=id=>el(id)?.value;
  const on=id=>!!el(id)?.checked;
  const fmt=x=>(Math.abs(x)<.005?0:x).toFixed(2);
  const cm=x=>fmt(x*100)+' cm';
  const mm=x=>+(x*1000).toFixed(2)+' mm';
  const actor=RR=>({ds:RR.ds,rig:modelOf(RR).rig,B:modelOf(RR).B});
  const enabled=(id,yes)=>{if(el(id)) el(id).hidden=!yes;};
  const opts=(pairs,v)=>pairs.map(([key,label])=>`<option value="${esc(key)}"${String(key)===String(v)?' selected':''}>${esc(label)}</option>`).join('');
  const select=(id,pairs,v,tip='')=>`<select id="tool-${id}" title="${esc(tip)}">${opts(pairs,v)}</select>`;
  const num=(id,v,min,max,step=1,tip='')=>`<input type="number" id="tool-${id}" min="${min}" max="${max}" value="${v}" step="${step}" title="${esc(tip)}">`;
  const tick=(id,label,checked=false,tip='')=>`<label title="${esc(tip)}"><input type="checkbox" id="tool-${id}" ${checked?'checked':''}> ${label}</label>`;
  const row=(caption,contents,id='')=>`<div class="field"${id?' id="tool-'+id+'"':''}><span>${caption}</span><div class="r">${contents}</div></div>`;
  const tip=msg=>`<p class="tool-tip">${msg}</p>`;
  const title=t=>`<h4>${t}</h4>`;
  const named=list=>Object.values(list).map(p=>[p.id,p.name]);
  const button=(id,label,t='')=>`<button id="tool-${id}" title="${t}">${label}</button>`;
  const end=RR=>RR.ds?.len-1||0;
  const frameField=(id,v,limit)=>num(id,v,0,limit);
  const read=(id,integer=false)=>{
    const input=el(id), n=input.valueAsNumber;
    if (!Number.isFinite(n)||n<+input.min||n>+input.max||integer && !Number.isInteger(n)) {
      input.focus();
      throw new Error(`请填入 ${input.min}–${input.max} ${integer?'之间的整数':'之间的数值'}`);
    }
    return n;
  };
  const header=(RR,s,pre=10,post=10)=> {
    const scopes=[['now','当前帧'],['range','时间轴选段'],['all','整条动作']];
    return (s?row('作用范围',select('scope',scopes,s)+'<span class="meta" id="tool-span"></span>'):'')+
      row('过渡帧数',`前 ${num('pre',pre,0,99999)} 后 ${num('post',post,0,99999)}`,'fade');
  };
  const group=()=>row('同步修改',shown().map(RR=>`<label class="member"><input type="checkbox" name="tool-group" value="${esc(RR.id)}" ${RR.id===S.edit?'checked disabled':''}>${esc(RR.id)}</label>`).join('')+(shown().length>1?button('everyone','全选'):''),'group');
  function batchGroups() {
    const other=S.groups.filter(g=>g!==S.group);
    if (!other.length) return '';
    return `<details id="tool-batch"><summary>同时校准其他动作组 <span id="tool-count"></span></summary>
      ${tip('按上方勾选的角色，在其他组中各自校准整条数据。当前组始终包含在内。')}
      <div class="r">${button('groups','全选其他组')} ${button('ungroup','清空')}</div>
      ${other.map(g=>`<label class="group-option"><input name="more-groups" type="checkbox" value="${esc(g)}"> ${esc(g)}</label>`).join('')}</details>`;
  }
  const batchSelected=()=>[...document.querySelectorAll('[name="more-groups"]:checked')].map(x=>x.value);
  const bodySets=rig=>{
    const parts=[['upper','上半身'],['upperPose','上半身与根朝向'],['torso','腰和头'],['joints','全部关节'],['pose','全身与根朝向'],['rotation','根朝向'],['position','根位置'],['root','根位置与朝向'],['all','完整动作（含位置）']];
    return [...Object.values(rig.parts).filter(p=>p.joints.length).map(p=>[p.id,p.name.replace('脚','腿').replace('手','臂')]),...parts].filter(([id])=>Motion.entries(rig,id).length);
  };
  function bodySelector(RR,selected) {
    const md=modelOf(RR), sets=bodySets(md.rig);
    const channels=UI.makeRows(md).filter(row=>row.kind!=='rot').map(row=>['col-'+row.key,row.full]);
    return `<select id="tool-keys"><optgroup label="部位">${opts(sets,selected)}</optgroup><optgroup label="单个关节或坐标">${opts(channels,selected)}</optgroup></select>`;
  }
  let picked=null,catalog=[],versionCache=null,request=0;
  const otherActors=RR=>shown().filter(other=>RR!==other);
  function layout(tool,RR,partId,settings={}) {
    picked=null; request++;
    const {rig}=actor(RR), n=end(RR), f=S.cur, active=rig.parts[partId]||rig.parts.root;
    const limbs=Object.values(rig.parts).filter(p=>p.joints.length), others=otherActors(RR);
    const hand=limbs.filter(p=>p.kind==='hand');
    let h='';
    if (tool==='move') {
      h=row('拖动部位',select('part',named([rig.parts.root,...limbs]),active.id)+tick('path','轨迹',true))+
        row('拖动平面',select('plane',[['screen','随画面'],['xy','地面 XY'],['x','只改 X'],['y','只改 Y'],['z','只改 Z']],active.kind==='root'?'xy':'screen'))+
        '<div class="xyz">'+['x','y','z'].map((k,i)=>`<label class="axis axis-${k}">${'XYZ'[i]} <small>cm</small>${num(k,0,-5000,5000,.1)}</label>`).join('')+'</div>'+
        row('转向',num('yaw',0,-360,360,.5)+' ° '+select('pivot',[['local','原地转身'],['fixed','整条轨迹绕当前点']]),'turn')+
        row('逆解',tick('orient','尽量保持手脚朝向'),'keep')+
        row('选段轨迹',select('trajectory',[['shift','整段平移手脚轨迹'],['hold','固定到当前帧的目标点'],['spread','只传播关节改变量']]),'trajectory-row')+
        '<div id="tool-anchor-info" class="readout"></div>'+
        row('移动保护',tick('travel','优先换步时移位',false,'把水平移动优先分配给腾空或换步时间')+tick('stable','稳住支撑脚',false,'按移动前的支撑段调整腿部关节，抑制脚底滑动。松手后试算。'),'travel-row')+
        group()+header(RR,'now',12,12)+
        tip('拖动圆点或彩色轴。按住 Shift 可精调。数值表示相对工作层的位移，轨迹橙色为之前、青色为之后。');
    } else if (tool==='pair') {
      if (!others.length || !limbs.length) return tip('对位需要同组至少两个有数据的机器人，且主动方有可动的手或脚。');
      const part=active.kind==='root'?(rig.parts.rightFoot||limbs[0]):active;
      h=row('主动部位',select('part',named(limbs),part.id)+tick('path','轨迹',true))+
        row('目标',select('target',others.map(r=>[r.id,robotLabel(r)]))+select('surface',[])+button('pick','点选','在目标机器人的修改层表面拾取一个点'))+
        row('穿入深度',num('depth',0,-100,60,.1)+' cm '+button('half','半个脚')+button('touch','相切'))+
        '<div class="readout" id="tool-measure"></div>'+
        row('水平对位',select('share',[[0,'移动目标方'],[.5,'双方各移动一半'],[1,'移动主动方'],['none','不动根位置']]))+
        row('手脚调整',select('limb',[['height','优先调高度，尽量保留方向'],['solve','尽量用手脚够到目标'],['none','保留原姿态']]))+
        row('目标时机',tick('takeoff','接触后离地')+num('delay',9,1,500)+' 帧')+
        '<div id="tool-when" class="readout" role="status" hidden></div>'+
        row('原离地帧',num('takefrom','',0,n)+' '+button('detect','自动识别'),'take-row')+
        row('姿态保护',tick('align','腰部转向来向')+tick('arms','双方避让',false,'让未参与对位的手臂错开，抑制滑步时目标方脚部也会尝试让开'))+
        row('脚底支撑',tick('floor','贴地')+tick('stable','抑制滑步')+tick('travel','换步时移位',true))+
        header(RR,null,110,100)+
        `<details><summary>触点偏移与肢体过渡</summary>
        ${row('局部偏移','Y '+num('lateral',0,-100,100,.1)+' Z '+num('vertical',0,-100,100,.1)+' cm')}
        ${row('肢体过渡','前 '+num('limbpre',16,0,500)+' 后 '+num('limbpost',16,0,500))}
        ${tip('穿入按目标表面法线估算，负值为留空。与交叉面板的胶囊深度口径不同。')}</details>`;
    } else if (tool==='floor') {
      h=title('校准支撑高度')+row('处理方式',select('mode',[['fit','跟随支撑，保留腾空'],['offset','整段等量移动'],['frame','以当前帧为准等量移动']]))+
        row('离地间隙',num('height',.1,-50,100,.1)+' cm')+group()+header(RR,'all',12,12)+
        '<div class="readout" id="tool-ground"></div>'+batchGroups()+
        tip('按所选机器人的网格分别测量，倒地时也考虑背、手和膝盖。等量移动只改根高度，适合整条数据统一偏高或偏低。');
    } else if (tool==='pin') {
      if (!rig.feet.length) return tip('当前模型没有识别到脚部，请使用关节精调。');
      h=title('固定支撑点')+row('脚部',select('foot',[...named(rig.feet),['both','双脚']],active.kind==='foot'?active.id:'both'))+
        row('锁定方式',select('kind',[['auto','自动识别支撑，允许转脚'],['pivot','固定当前着地点'],['flat','整脚踩平'],['toe','绕前脚掌转动'],['heel','固定脚跟']]))+
        row('离地间隙',num('height',.1,-50,100,.1)+' cm')+row('根位置',tick('rootfit','允许身体配合支撑脚移动'))+
        header(RR,Timeline.selected()?'range':'all',12,12)+'<div class="readout" id="tool-ground"></div>'+
        tip('自动模式只调整贴近地面的支撑段。要钉住一只脚，请先在时间轴框选站立区间，停在站稳的一帧作为锚点。');
    } else if (tool==='time') {
      h=title('把原动作移到指定帧')+row('原姿态帧',frameField('from',f,n)+button('take-current','用当前帧')+button('detect','找离地'))+
        row('移到',frameField('to',Math.min(f+8,n),n)+button('to-current','用当前帧'))+
        row('变速范围',select('mode',[['auto','自动留过渡'],['range','时间轴选段']]))+
        row('原速保留','前 '+num('lead',0,0,n)+' 后 '+num('trail',0,0,n))+
        group()+'<div class="readout" id="tool-rate"></div>'+
        tip('把起跳、触地或挥手对齐到另一个角色。保速段内只平移时机，前后变速接回原动作，帧数保持不变。');
    } else if (tool==='pose') {
      h=row('参考场景',select('scene',[])+button('reload','刷新'))+row('数据集',select('source',[]))+
        row('版本',select('version',[]))+
        row('参考帧',num('sample',f,0,999999)+'<span class="meta" id="tool-length"></span>')+
        row('借用部位',bodySelector(RR,active.kind==='root'?'upper':active.id))+
        row('混合比例',num('strength',100,1,100)+' % '+tick('track','跟随参考动作'))+
        header(RR,'now',14,14)+tip('源帧对齐当前帧。勾选跟随后，前后帧也按相对时刻借用。默认保留原来的站位和根朝向。');
    } else if (tool==='filter') {
      h=title('去除局部抖动')+row('处理部位',bodySelector(RR,'joints'))+
        row('滤波半径',num('radius',3,1,60)+' 帧')+row('强度',num('strength',80,1,100)+' %')+
        header(RR,Timeline.selected()?'range':'now',8,8)+tip('对所选轨迹做高斯平滑，根旋转使用四元数。关键接触帧建议先用小半径试算。');
    } else if (tool==='avoid') {
      if (!others.length || !hand.length) return tip('需要可动手臂和同一动作组里的另一名角色。');
      h=title('让手臂绕开另一个角色')+row('调整手臂',select('arm',[['both','双臂'],...named(hand)],active.kind==='hand'?active.id:'both'))+
        row('避开对象',select('target',[['all','其他所有角色'],...others.map(r=>[r.id,robotLabel(r)])]))+
        row('额外间距',num('gap',1,0,20,.1)+' cm')+
        header(RR,Timeline.selected()?'range':'now',12,12)+tip('只调整所选手臂，保留站位和腿部。框选交叉区间，前后留出过渡，预览后在交叉面板复核。');
    }
    return h;
  }
  const list=()=>[...document.querySelectorAll('[name="tool-group"]:checked')].map(x=>S.R[x.value]);
  function selectedSpan(ds,at) {
    const r=Timeline.selected();
    if (!r) throw new Error('请在时间轴上按住 Shift 拖选区间，或输入起止帧');
    if (r[1]>=ds.len) throw new Error(ds.rid+' 的数据只到第 '+(ds.len-1)+' 帧，请缩短选段');
    return r;
  }
  function range(ds,at) {
    const scope=val('scope');
    if (scope==='all') return Motion.band(ds,0,ds.len-1,0,0,at);
    const [l,r]=scope==='range'?selectedSpan(ds,at):[at,at];
    return Motion.band(ds,l,r,read('pre',true),read('post',true),at);
  }
  function timing(ds) {
    const from=read('from',true),to=read('to',true),lead=read('lead',true),trail=read('trail',true);
    const pad=Math.max(30,Math.round(2.6*Math.abs(to-from)));
    const [a,b]=val('mode')==='range'?selectedSpan(ds,to):[Math.max(0,Math.min(to,from)-lead-pad),Math.min(ds.len-1,Math.max(to,from)+trail+pad)];
    return Motion.clock(ds,from,to,a,b,lead,trail);
  }
  function lookup(RR) {
    const src={...actor(RR),part:modelOf(RR).rig.parts[val('part')]}, target=S.R[val('target')];
    if (!target?.ds || !src.part) return null;
    const dest={...actor(target),part:val('surface')==='picked'?picked:modelOf(target).rig.surfaces[val('surface')]};
    if (!dest.part) return null;
    const offset=[0,(+val('lateral')||0)/100,(+val('vertical')||0)/100];
    return { src,dest,offset };
  }
  function measure(RR,f=S.cur) {
    const pair=lookup(RR);
    if (!pair || f>=pair.dest.ds.len || f>=pair.src.ds.len) return null;
    const current=r=>({...r,ds:{...r.ds,work:viewWork(r.ds)}});
    return Contact.measure(current(pair.src),current(pair.dest),f,(+val('depth')||0)/100,pair.offset);
  }
  function setPicked(part) {
    picked=part;
    const sel=el('surface');
    if (![...sel.options].some(o=>o.value==='picked')) sel.add(new Option('拾取点','picked'));
    sel.value='picked'; el('align').checked=false;
    el('lateral').value=el('vertical').value=0;
  }
  function update(tool,RR,rebuild=false) {
    const {ds,rig}=actor(RR);
    if (!ds) return;
    const part=rig.parts[val('part')];
    if (el('scope')) {
      if (tool==='move' && part.kind!=='root' && val('scope')==='all') el('scope').value='now';
      if (tool==='pin') {
        const fixed=val('kind')!=='auto';
        if (fixed && val('scope')==='all') el('scope').value='range';
        el('scope').querySelector('[value="all"]').disabled=fixed;
      }
      enabled('fade',val('scope')!=='all');
      const sel=Timeline.selected();
      el('span').textContent=val('scope')==='all'?ds.len+' 帧':val('scope')==='range'?(sel?'f'+sel.join('–'):'Shift 拖选'):'f'+S.cur;
    }
    if (tool==='move') {
      const root=part?.kind==='root';
      for (const id of ['turn','group']) enabled(id,root);
      enabled('travel-row',root && rig.feet.length && val('scope')!=='all');
      enabled('keep',!root);
      const segment=!root && val('scope')==='range';
      enabled('trajectory-row',segment);
      enabled('anchor-info',segment);
      if (segment) el('anchor-info').textContent=val('trajectory')==='hold'?
        '把手脚固定在当前帧的落点。可以直接预览，也可以拖动调整落点。':
        val('trajectory')==='shift'?'每帧在世界坐标中移动同样距离。松手后对整段求解。':'只在当前帧逆解，选段内每帧的关节角同步增减。';
      el('scope').querySelector('[value="all"]').disabled=!root;
    }
    if (tool==='pair' && el('part')) {
      const other=S.R[val('target')];
      if (rebuild && other) {
        picked=null;
        el('surface').innerHTML=opts(named(modelOf(other).rig.surfaces));
        el('takefrom').max=end(other);
        el('takefrom').placeholder='自动';
      }
      enabled('half',part?.kind==='foot');
      enabled('take-row',on('takeoff'));
      el('delay').disabled=!on('takeoff');
      el('stable').disabled=!on('floor');
      if (!on('floor')) el('stable').checked=false;
    }
    if (tool==='floor' && el('batch')) {
      enabled('batch',val('scope')==='all' && val('mode')!=='frame');
      el('count').textContent=batchSelected().length?'· 已选 '+batchSelected().length+' 组':'';
    }
    if (tool==='time') {
      try {
        const t=timing(ds);
        el('rate').textContent=`f${t.a}–${t.b} · ${fmt(t.vmin)}× 至 ${fmt(t.vmax)}×`;
      } catch (e) { el('rate').textContent=e.message; }
    }
    updateFrame(tool,RR);
  }
  function updateFrame(tool,RR) {
    const ds=RR?.ds, f=S.cur;
    if (tool==='pair' && el('when')) {
      const out=el('when'), target=S.R[val('target')], delay=el('delay');
      out.hidden=!on('takeoff');
      if (!out.hidden && target?.ds) {
        const after=delay.valueAsNumber, to=f+after;
        const warning=!Number.isInteger(after)||!delay.validity.valid?'延迟请填 1–500 的整数。':
          f>=ds.len||f>=target.ds.len?'当前帧缺少一方的动作数据。':
          to>=target.ds.len?'超出 '+target.id+' 的末帧 f'+end(target)+'，请缩短延迟。':
          to===end(target)||after>=el('post').valueAsNumber?'离地后还要留出过渡，请缩短延迟或增加后过渡。':'';
        out.classList.toggle('warn',!!warning);
        out.textContent=warning||`f${f} 接触 ＋ ${after} 帧 → ${target.id} 预计在 f${to} 离地`;
      }
    }
    if (!ds || f>=ds.len) {
      for (const id of ['measure','ground','span']) if (el(id)) el(id).textContent='本帧无数据';
      return;
    }
    if (el('span') && val('scope')==='now') el('span').textContent='f'+f;
    if (tool==='pair' && el('measure')) {
      const hit=measure(RR);
      if (hit) {
        const near=hit.lateral<.08 && Math.abs(hit.depth)<.23;
        el('measure').textContent=near?`法线${hit.depth<0?'间距':'穿入'} ${cm(Math.abs(hit.depth))} · 横向偏差 ${cm(hit.lateral)}`:
          `距目标位置 ${cm(hit.error)} · 横向偏差 ${cm(hit.lateral)}`;
      } else el('measure').textContent='当前帧没有可用的目标';
    }
    if (el('ground') && modelOf(RR).rig.meshes.length) {
      const d=Ground.scan({...ds,work:viewWork(ds)},modelOf(RR).rig);
      el('ground').textContent=['最低 '+cm(d.z[f]),...d.rig.feet.map(foot=>foot.name+' '+cm(d.feet[foot.id][f].z))].join(' · ');
    }
  }
  function referenceOptions(RR,what) {
    if (!el('scene')) return;
    const rid=RR.id, ds=RR.ds;
    if (what==='all') {
      const scenes=new Map(catalog.map(it=>[it.scene,it.scene+(it.current?' · 当前':'')]));
      el('scene').innerHTML=opts([...scenes],catalog.find(it=>it.current)?.scene);
    }
    if (what==='scene' || what==='all') {
      const items=catalog.map((it,i)=>[it,i]).filter(([it])=>it.scene===val('scene'));
      const best=items.find(([it])=>it.rid===rid && it.dataset===ds.id)||items.find(([it])=>it.rid===rid);
      el('source').innerHTML=opts(items.map(([it,i])=>[i,it.rid+' · '+it.dataset]),best?.[1]);
    }
    const item=catalog[+val('source')];
    if (!item) return;
    const versions=item.versions.map(v=>[v.id,v.label]);
    if (item.current && S.R[item.rid]?.data[item.dataset]) versions.unshift(['work','当前工作层']);
    el('version').innerHTML=opts(versions);
    el('length').textContent='共 '+item.frames+' 帧';
  }
  async function loadCatalog(RR) {
    const gen=++request;
    el('length').textContent='读取中…'; versionCache=null; catalog=[];
    try {
      const data=await api('/api/references?robot='+enc(RR.id));
      if (request!==gen || !el('scene')) return;
      catalog=data.items;
      if (!catalog.length) throw new Error('没有兼容的参考数据');
      referenceOptions(RR,'all');
    } catch(e) { if (request===gen && el('length')) el('length').textContent=e.message; }
  }
  async function reference() {
    const item=catalog[+val('source')], version=val('version');
    if (!version || !item) throw new Error('请选择参考数据');
    if (version==='work') {
      const robot=S.R[item.rid], d=robot?.data[item.dataset];
      if (!d) throw new Error('参考数据集已经切换，请刷新列表');
      return {...d,names:modelOf(robot).raw.joint_names};
    }
    if (versionCache?.version===version) return versionCache;
    const info=await api('/api/reference?robot='+enc(S.edit)+'&version='+enc(version));
    versionCache={version,len:info.frames,work:Float64Array.from(info.values),nc:info.names.length+7,names:info.names};
    return versionCache;
  }
  function configure(tool,RR) {
    if (!RR?.ds || !el('pre') && !el('from')) return;
    if (tool==='pose') loadCatalog(RR);
    update(tool,RR,true);
  }
  function input(tool,RR,id) {
    if (tool==='pose' && ['scene','source'].includes(id)) referenceOptions(RR,id);
    if (tool==='pair' && id==='takeoff' && on('takeoff')) {
      el('floor').checked=true; el('stable').checked=true;
      el('align').checked=['back','chest','leftSide','rightSide'].includes(val('surface'));
      el('arms').checked=['back','chest','leftSide','rightSide'].includes(val('surface'));
    }
    if (tool==='pair' && id==='target') el('takefrom').value='';
    if (tool==='pair' && id==='surface' && !['back','chest','leftSide','rightSide'].includes(val('surface')))
      el('align').checked=el('arms').checked=false;
    if (tool==='move' && id==='part') {
      el('plane').value=val('part')==='root'?'xy':'screen';
      if (Timeline.selected() && val('part')!=='root' && val('scope')==='now') el('scope').value='range';
    }
    update(tool,RR,id==='target');
  }
  function click(tool,RR,id) {
    if (id==='groups' || id==='ungroup') {
      for (const input of document.querySelectorAll('[name="more-groups"]')) input.checked=id==='groups';
    }
    if (id==='everyone') {
      const others=[...document.querySelectorAll('[name="tool-group"]:not(:disabled)')];
      const all=others.every(x=>x.checked);
      others.forEach(x=>x.checked=!all); el(id).textContent=all?'全选':'仅自己';
    }
    if (id==='touch') el('depth').value=0;
    if (id==='half') {
      const g=modelOf(RR).rig.parts[val('part')].g;
      el('depth').value=((g.hi[0]-g.lo[0])*50).toFixed(1);
    }
    if (id==='detect') {
      const other=tool==='pair'?S.R[val('target')]:RR;
      const from=Ground.takeoff(Ground.scan(other.ds,modelOf(other).rig),S.cur,Math.max(0,S.cur-60),Math.min(end(other),S.cur+60));
      if (from===null) throw new Error('附近没有连续腾空，请手动输入离地帧');
      el(tool==='pair'?'takefrom':'from').value=from;
    }
    if (id==='take-current') el('from').value=S.cur;
    if (id==='to-current') el('to').value=S.cur;
    if (id==='reload') loadCatalog(RR);
    update(tool,RR);
  }
  async function floorBatch(players,at,progress) {
    const items=[], notes=[], queue=[], groups=el('batch') && !el('batch').hidden?batchSelected():[];
    for (const robot of players) {
      queue.push([robot,robot.ds.id]);
      for (const d of robot.pub.datasets) if (groups.includes(d.group)) queue.push([robot,d.id]);
    }
    const mode=val('mode'), height=read('height')/100;
    const label=el('mode').selectedOptions[0].text+'，间隙 '+val('height')+' cm';
    for (const [i,[robot,id]] of queue.entries()) {
      if (queue.length>1) {progress?.(`贴地试算 ${i+1} / ${queue.length} · ${robot.id} / ${id}`); await sleep0();}
      const d=await loadDS(robot.id,id), anchor=mode==='frame'?at:Math.min(at,d.len-1);
      try {
        const x=Ground.floor(d,modelOf(robot).rig,range(d,anchor),mode,height);
        items.push({ds:d,work:x.work,label,at:anchor});
        notes.push(robot.id+' · '+d.group+' · f'+anchor+' 高度修正 '+cm(x.offset));
      } catch(e) {throw new Error(d.name+' · '+e.message);}
    }
    if (groups.length) notes.unshift('共选中 '+(groups.length+1)+' 组，视口只显示当前组。应用后可一起撤销。');
    return {items,notes};
  }
  function solve(tool,RR,at,live=false,progress=null) {
    const rig=modelOf(RR).rig, ds=RR.ds, part=rig.parts[val('part')];
    if (!ds || at>=ds.len) throw new Error('当前位置没有动作数据');
    const items=[], notes=[];
    function output(d,work,label,remap,anchor=at) {
      items.push({ds:d,work,label,remap,at:anchor});
    }
    function supportInfo(r,x) {
      if (x.count) notes.push(r+' '+x.count+' 段支撑，平均滑动 '+mm(x.avg0)+' → '+mm(x.avg)+'/帧');
    }
    function travelInfo(r,movement) {
      if (!movement) return;
      notes.push(r+' '+movement.modes.map(x=>x.mode+' f'+x.a+'–'+x.b).join('，'));
      if (movement.modes.some(m=>m.mode==='无换步')) notes.push('未找到换步，建议放宽过渡或配合锁脚检查滑动');
    }
    if (tool==='move') {
      const delta=['x','y','z'].map(k=>read(k)/100);
      if (part.kind==='root') {
        const yaw=read('yaw'), pivot=val('pivot')==='fixed'?Motion.row(ds,ds.work,at):null;
        for (const other of list()) {
          const d=other.ds, anchor=val('scope')==='all'?Math.min(d.len-1,at):at;
          const s=range(d,anchor), otherRig=modelOf(other).rig;
          const adjust=!live && val('scope')!=='all' && otherRig.feet.length && (yaw || delta.some(Boolean));
          const travel=adjust && on('travel') && (delta[0]||delta[1]||yaw) ? Ground.travel(d,otherRig,s):null;
          let w=Motion.move(d,s,delta,yaw*Math.PI/180,travel?.profile,pivot);
          let label=`整体位移 (${delta.map(x=>fmt(100*x)).join(', ')}) cm，转向 ${yaw}°`;
          if (adjust && on('stable')) {
            const l=s.a+Math.min(7,Math.floor((s.l-s.a)/3)), r=s.b-Math.min(7,Math.floor((s.b-s.r)/3));
            const lock=Motion.band(d,l,r,l-s.a,s.b-r,at);
            const res=Support.solve({...d,work:w},otherRig,lock,otherRig.feet,{reference:d});
            if (res.count) {
              w=res.work; label+='，稳脚';
              supportInfo(d.rid,res);
              if (res.maxZ>.02 || res.maxSlip>.015) notes.push(d.rid+' 身体偏移较大，脚底未完全锁定，请检查落点');
            } else notes.push(d.rid+' 没有可用的支撑段，可先贴地或增加过渡帧数');
          }
          output(d,w,label,null,anchor);
          travelInfo(d.rid,travel);
        }
      } else {
        const s=range(ds,at);
        if (at<s.l || at>s.r) throw new Error('请把当前帧放到所选区间内');
        const label=part.name+'移动 ('+delta.map(x=>fmt(100*x)).join(', ')+') cm';
        if (!live && val('scope')==='range' && val('trajectory')!=='spread') {
          const x=Trajectory.solve(ds,rig,s,part,delta,{hold:val('trajectory')==='hold',orient:on('orient')});
          output(ds,x.work,label+' · '+el('trajectory').selectedOptions[0].text);
          notes.push('平均偏差 '+mm(x.mean)+' · 最大 '+cm(x.max)+'（f'+x.peak+'）');
          if (x.max>.015) notes.push('部分帧无法够到，请缩短选段或配合移动身体');
        } else {
          const x=Motion.reach(ds,rig,s,part,delta,on('orient'));
          output(ds,x.work,label);
          notes.push('逆解剩余距离 '+cm(x.error)+(x.error>.015?'，请调整目标或移动整体':''));
        }
      }
    } else if (tool==='pair') {
      const pair=lookup(RR);
      if (!pair) throw new Error('请选择目标部位或拾取表面点');
      const {src,dest}=pair, atLabel=src.ds.rid+src.part.name+' → '+dest.ds.rid+dest.part.name;
      const cfg={at,pre:read('pre',true),post:read('post',true),depth:read('depth')/100,
        offset:[0,read('lateral')/100,read('vertical')/100],limb:val('limb'),limbPre:read('limbpre',true),limbPost:read('limbpost',true),
        share:val('share')==='none'?null:+val('share'),after:on('takeoff')?read('delay',true):null,
        from:on('takeoff') && val('takefrom')!==''?read('takefrom',true):null,turn:on('align'),separate:on('arms'),stabilize:on('stable'),ground:on('floor'),stepping:on('travel')};
      const {source,target,before,result,approach}=Contact.align(src,dest,cfg);
      const label=atLabel+'，目标'+(cfg.depth>=0?'穿入 ':'间距 ')+cm(Math.abs(cfg.depth))+
        (target.to!=null?`，离地 f${target.from} → f${target.to}`:'')+(cfg.stabilize?'，稳脚':'')+(cfg.turn?'，转腰':'')+(cfg.separate?'，双方避让':'');
      const lines=['对位偏差 '+cm(before.error)+' → '+mm(result.error)];
      if (result.error<.04) lines.push((result.depth>=0?'穿入 ':'间距 ')+cm(Math.abs(result.depth)));
      notes.push(lines.join(' · '));
      if (target.to!=null) {
        const measure=Ground.scan(target.ds,target.rig);
        const feet=target.rig.feet.map(foot=>measure.feet[foot.id][at].z);
        const touch=feet.filter(z=>Math.abs(z)<.012).length;
        const state=touch===2?'双脚着地':touch===1?'单脚着地':'请复核支撑';
        notes.push(target.ds.rid+' 在 f'+at+' '+state+' · 离地 f'+target.from+' → f'+target.to);
        const detected=Ground.takeoff(measure,target.to,Math.max(0,at-10),Math.min(target.ds.len-1,target.to+20));
        if (detected===null || Math.abs(detected-target.to)>2)
          notes.push(detected===null?'没有测到明显腾空，请复核原离地帧':'按网格测得约在 f'+detected+' 离地，请核对原离地帧');
      }
      if (approach<.15) notes.push('来向与目标表面不一致，可尝试调整朝向或更换接触帧');
      if (result.error>.025) notes.push('仍有偏差，请调整目标高度、肢体逆解或站位');
      output(ds,source.ds.work,label);
      output(dest.ds,target.ds.work,label,target.timing?.remap);
      for (const player of [source,target]) {
        const x=player.separation;
        if (x) notes.push(player.ds.rid+' 手臂最大交叉 '+cm(x.start)+' → '+cm(x.end));
        if (player.support) supportInfo(player.ds.rid,player.support);
        if (player.travel) travelInfo(player.ds.rid,player.travel);
      }
    } else if (tool==='floor') {
      return floorBatch(list(),at,progress);
    } else if (tool==='pin') {
      const feet=val('foot')==='both'?rig.feet:[rig.parts[val('foot')]], s=range(ds,at);
      const kind=val('kind');
      if (kind!=='auto' && (at<s.l || at>s.r)) throw new Error('锁定时请把当前帧停在选段内的支撑姿态上');
      const x=Support.solve(ds,rig,s,feet,{rootFit:on('rootfit'),kind,height:read('height')/100});
      if (!x.count) throw new Error('没有识别到连续支撑，请先贴地或选用固定着地点');
      output(ds,x.work,el('foot').selectedOptions[0].text+' · '+el('kind').selectedOptions[0].text);
      supportInfo(RR.id,x);
      notes.push((kind==='auto'?'单帧最大滑动 ':'最大锚点偏差 ')+mm(x.maxSlip)+'，高度误差 '+mm(x.maxZ));
      if (x.maxZ>.01 || x.maxSlip>.015) notes.push('目标可能超出关节范围，建议缩短锁定段或允许身体配合');
    } else if (tool==='time') {
      for (const other of list()) {
        const t=timing(other.ds), w=Motion.retime(other.ds,t);
        output(other.ds,w,`改时 f${t.from} → f${t.to}，保速 −${val('lead')} / +${val('trail')}`,t.remap,t.to);
        notes.push(other.id+' 变速 f'+t.a+'–'+t.b+' · '+fmt(t.vmin)+'× 至 '+fmt(t.vmax)+'×');
      }
    } else if (tool==='filter') {
      const s=range(ds,at);
      output(ds,Motion.filter(ds,s,Motion.entries(rig,val('keys')),read('radius',true),read('strength')/100),
        '去抖 · '+el('keys').selectedOptions[0].text+'，半径 '+val('radius')+' 帧，强度 '+val('strength')+'%');
    } else if (tool==='avoid') {
      const others=otherActors(RR).filter(o=>val('target')==='all'||o.id===val('target')).map(actor);
      const arms=Object.values(rig.parts).filter(p=>p.kind==='hand' && (val('arm')==='both'||val('arm')===p.id));
      const x=Avoid.solve(actor(RR),others,range(ds,at),arms,read('gap')/100);
      if (!x.count) throw new Error('所选手臂与目标之间已留有足够间距');
      output(ds,x.work,el('arm').selectedOptions[0].text+'避让 · '+el('target').selectedOptions[0].text+'，留距 '+val('gap')+' cm');
      notes.push(x.count+' 帧接近，最大穿入 '+cm(x.start)+' → '+cm(x.end));
    } else if (tool==='pose') {
      return reference().then(source=>{
        const s=range(ds,at), sample=read('sample',true), keys=Motion.entries(rig,val('keys'));
        if (at<s.l || at>s.r) throw new Error('请将当前帧放在选段内以对齐参考帧');
        const w=Motion.blend(ds,rig,s,source,sample,keys,read('strength')/100,on('track'));
        const item=catalog[+val('source')];
        const label=`借用 ${item.scene}/${item.rid}/${item.group} · ${el('version').selectedOptions[0].text} f${sample} · ${el('keys').selectedOptions[0].text} ${val('strength')}%`;
        output(ds,w,label); notes.push(label);
        return {items,notes};
      });
    }
    return {items,notes};
  }
  return {titles,icon,layout,configure,click,input,update,updateFrame,measure,solve,lookup,setPicked,el,val,on,cm,fmt,
    forgetVersion(){versionCache=null;},
    clear(){catalog=[]; picked=null; versionCache=null; request++;}};
})();
