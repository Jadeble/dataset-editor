// 右上角的本地图文帮助。示例仅供查阅，不读取当前场景文件，也不替用户套用参数。
'use strict';
const Guide=(()=>{
  const {chapters,shortcuts}=GuideBook;
  const find=id=>chapters.find(c=>c.id===id)||chapters[0];
  const path=step=>'/static/guide/'+step.img+'.png';
  const icon=id=>Toolbox.titles[id]?Toolbox.icon(id):'';
  const focus=el=>el?.isConnected && el.focus({preventScroll:true});
  const memory=new Map();
  let reader=null,mini=null;
  function route(id,i) {
    const c=find(id);
    return {c,i:Math.max(0,Math.min(i??memory.get(id)??0,c.steps.length-1))};
  }
  const stepButton=(action,label,disabled=false,extra='')=>
    `<button type="button" data-guide="${action}" ${disabled?'disabled':''} class="${extra}">${label}</button>`;
  function instructions(s) {
    return `<ol class="lesson-list">${s.lines.map(t=>`<li>${esc(t)}</li>`).join('')}</ol>
      <p class="lesson-note">${esc(s.tip)}</p>`;
  }
  function related(c) {
    return c.related.map(id=>`<button data-lesson="${id}">${esc(find(id).title)} ↗</button>`).join('');
  }
  function overview() {
    return `<div class="guide-home">
      <div class="guide-intro">
        <b>第一次使用</b>
        <p>先<a data-lesson="import" href="#">批量导入</a>或<a data-lesson="manage" href="#">打开场景</a>，再点顶栏角色。
        按 G 跳到问题帧，用<a data-lesson="timeline" href="#">时间轴</a>划范围。
        在动作工具里先<a data-lesson="preview" href="#">预览并检查</a>，确认后应用，最后按 Ctrl+S 全部保存。</p>
      </div>
      <h2>想改什么？</h2>
      <div class="guide-choices">${Object.entries(Toolbox.titles).map(([id,name])=>{
        const c=find(id);
        return `<button data-lesson="${id}"><span>${icon(id)}${name}</span><b>${esc(c.goal)}</b><small>${esc(c.example)}</small></button>`;
      }).join('')}</div>
      <div class="guide-links">${related(find('home'))}</div>
      <p class="guide-caption">示例在数据副本上分开演示。截图只用于对照，不会载入或修改当前场景。悬停圆圈问号看解释，点击直达相应步骤。</p>
    </div>`;
  }
  function keyTable() {
    return `<div class="guide-keys">${shortcuts.map(([name,rows])=>`<div><h2>${esc(name)}</h2>
      ${rows.map(([k,v])=>`<p><kbd>${esc(k)}</kbd><span>${esc(v)}</span></p>`).join('')}</div>`).join('')}</div>`;
  }
  // 悬停放大当前位置，点击可在整窗内比较细节。
  function picture(host,s,large=false) {
    const btn=host.querySelector('.guide-pic'), img=btn.querySelector('img'), lens=btn.querySelector('span');
    img.alt=s.title+'操作截图';
    img.onerror=()=>{
      const msg=document.createElement('p');
      msg.className='lesson-note';msg.textContent='这一步的截图未能加载。请检查安装包中的 web/guide 文件夹，文字步骤仍可阅读。';
      btn.replaceWith(msg);
    };
    img.src=path(s);
    btn.onpointermove=e=>{
      if (!img.naturalWidth||e.pointerType==='touch') return;
      const box=img.getBoundingClientRect();
      const scale=Math.min(box.width/img.naturalWidth,box.height/img.naturalHeight);
      const w=img.naturalWidth*scale,h=img.naturalHeight*scale;
      const x=e.clientX-box.left-(box.width-w)/2,y=e.clientY-box.top-(box.height-h)/2;
      lens.hidden=x<0||x>w||y<0||y>h;
      if (lens.hidden) return;
      const z=Math.max(1.35,scale*1.8), lw=lens.clientWidth, lh=lens.clientHeight;
      const clamp=(q,a,b)=>Math.max(a,Math.min(b,q));
      const pos=(p,n,l)=>clamp(p/scale*z-l/2,0,n*z-l);
      lens.style.backgroundImage='url("'+img.src+'")';
      lens.style.backgroundSize=img.naturalWidth*z+'px '+img.naturalHeight*z+'px';
      lens.style.backgroundPosition=-pos(x,img.naturalWidth,lw)+'px '+(-pos(y,img.naturalHeight,lh))+'px';
      lens.style.left=(x>w*.5?8:btn.clientWidth-lw-12)+'px';
      lens.style.top=clamp(e.clientY-box.top-lh/2,8,btn.clientHeight-lh-12)+'px';
    };
    btn.onpointerleave=()=>{lens.hidden=true;};
    if (large) btn.setAttribute('aria-label','单击返回文字步骤');
  }
  async function zoom(c,i,returnTo) {
    const s=c.steps[i];
    stop();
    await SceneUI.modal({title:c.title+'   ·   '+(i+1)+' / '+c.steps.length+'　'+s.title,
      wide:true,body:'<button class="guide-pic" data-guide="shrink"><img><span hidden></span></button>',
      buttons:[{label:'返回步骤  Esc',primary:true}],
      onOpen:ctx=>{
        ctx.el.classList.add('guide-lightbox');
        picture(ctx.body,s,true);
        ctx.body.onclick=()=>ctx.close();
      }});
    focus(returnTo);
  }
  function render(view) {
    const {c,i}=view, s=c.steps[i], root=view.ctx.body;
    const pane=root.querySelector('.guide-pane'), home=c.id==='home', lesson=!!s;
    memory.set(c.id,i);
    pane.innerHTML=`<header><div><h1>${icon(c.id)}${esc(c.heading)}</h1>
      <p>${esc(c.source)}</p></div>${lesson?stepButton('float','边看边做 ↗'):''}</header>`+
      (home?overview():!lesson?keyTable():`<div class="guide-steps" aria-label="教程步骤">${c.steps.map((st,j)=>
        `<button data-step="${j}" aria-current="${j===i?'step':'false'}"><b>${j+1}</b>${esc(st.tab)}</button>`).join('')}</div>
        <div class="guide-detail">
          <div class="guide-shot"><button class="guide-pic" data-guide="zoom" aria-label="放大本步截图"><img><span hidden></span></button>
          <div class="guide-caption">图 ${i+1} / ${c.steps.length}　·　悬停看细节　·　点击看大图</div></div>
          <section class="guide-copy" aria-live="polite">
            <small>第 ${i+1} 步　/　共 ${c.steps.length} 步</small>
            <h2>${esc(s.title)}</h2>${instructions(s)}
          </section>
        </div>
        <footer><div class="guide-links">${related(c)}</div>
          ${stepButton('prev','← 上一步',!i)}
          ${i===c.steps.length-1?stepButton('done','返回目录',false,'on'):stepButton('next','下一步 →',false,'primary')}
        </footer>`);
    if (lesson) picture(pane,s);
    pane.scrollTop=0;
    const current=pane.querySelector('.guide-steps [aria-current=step]');
    if (current) current.parentElement.scrollLeft=Math.max(0,current.offsetLeft-current.parentElement.clientWidth+current.offsetWidth+8);
  }
  function menu(view,scroll=false) {
    const query=view.search.value.trim(),hits=!!query;
    let group='',html='';
    for(const {c,target} of GuideBook.search(query,Hints.topics)) {
      if (group!==c.group && !hits) { group=c.group;html+=`<h4>${esc(group)}</h4>`; }
      html+=`<button data-lesson="${c.id}" ${target>=0?'data-at="'+target+'"':''} aria-current="${c.id===view.c.id?'page':'false'}">
        <span>${icon(c.id)}${esc(c.title)}</span>${hits&&target>=0?`<small>${esc(c.steps[target].title)}</small>`:''}</button>`;
    }
    view.nav.innerHTML=html||'<p>没找到匹配的步骤。可以搜「滑步」「对位」或「平滑」。</p>';
    if (scroll && view.c.id!=='home') view.nav.querySelector('[aria-current=page]')?.scrollIntoView({block:'nearest'});
    else view.nav.scrollTop=0;
  }
  function navigate(view,id,i,fromMenu=false) {
    if ((id!==view.c.id || id==='home') && !fromMenu) view.search.value='';
    Object.assign(view,route(id,i));render(view);menu(view,true);
  }
  function events(view) {
    const {ctx,search,nav}=view;
    search.oninput=()=>menu(view);
    ctx.el.onkeydown=e=>{
      if (e.isComposing) return;
      if (e.key==='Tab') {
        const list=[...ctx.el.querySelectorAll('button:enabled,input,a')];
        if (e.shiftKey && e.target===list[0]) {e.preventDefault(); focus(list.at(-1));}
        else if(!e.shiftKey && e.target===list.at(-1)) {e.preventDefault(); focus(list[0]);}
      }
      if (e.target===search) {
        if(e.key==='Enter') {e.preventDefault(); nav.querySelector('[data-lesson]')?.click();focus(ctx.body.querySelector('.guide-close'));}
        return;
      }
      if (e.code==='ArrowLeft'||e.code==='ArrowRight') {
        e.preventDefault();navigate(view,view.c.id,view.i+(e.code==='ArrowRight'?1:-1));
        focus(ctx.body.querySelector('.guide-pane'));
      }
    };
    ctx.body.onclick=e=>{
      const btn=e.target.closest('button,a'); if (!btn) return;
      e.preventDefault();
      const {lesson,at,step,guide}=btn.dataset;
      if (lesson) navigate(view,lesson,at!=null?+at:undefined,nav.contains(btn));
      if (step!=null) navigate(view,view.c.id,+step);
      if (guide==='prev'||guide==='next') navigate(view,view.c.id,view.i+(guide==='next'?1:-1));
      if (guide==='done') navigate(view,'home',0);
      if (guide==='close'||guide==='float') ctx.close(guide);
      if (guide==='zoom') zoom(view.c,view.i,btn);
      if (!btn.isConnected) focus(ctx.body.querySelector('.guide-pane'));
    };
  }
  // 侧边小窗不接管时间轴、角色或工具，关闭后仍保留本次阅读位置。
  function removeMini() {
    if (!mini) return;
    removeEventListener('resize',mini.clamp);
    mini.el.remove(); mini=null;
  }
  function floating(c,i) {
    removeMini();
    const el=document.createElement('aside');
    el.className='guide-mini';el.setAttribute('aria-label','跟随教程');
    el.innerHTML=`<header><b>${esc(c.title)}</b>${stepButton('book','目录')}${stepButton('fold','收起')}${stepButton('dismiss','关闭')}</header>
      <section></section>`;
    const header=el.querySelector('header'), section=el.querySelector('section');
    function clamp() {
      const r=el.getBoundingClientRect();
      el.style.left=Math.max(4,Math.min(innerWidth-r.width-4,r.left))+'px';
      el.style.top=Math.max(4,Math.min(innerHeight-r.height-4,r.top))+'px';
    }
    function draw() {
      const s=c.steps[i];memory.set(c.id,i);
      section.innerHTML=`<h2>${i+1} / ${c.steps.length}　${esc(s.title)}</h2>
        <div class="mini-copy"><button data-guide="zoom" title="打开大图"><img src="${path(s)}" alt="${esc(s.title)}"></button>
        ${instructions(s)}</div>
        <footer>${stepButton('prev','← 上一步',!i)}
        ${i===c.steps.length-1?stepButton('dismiss','完成阅读',false,'on'):stepButton('next','下一步 →',false,'primary')}</footer>`;
      clamp();
    }
    let offset;
    header.onpointerdown=e=>{
      if (e.button!==0 || e.target.closest('button')) return;
      const r=el.getBoundingClientRect();offset=[e.clientX-r.left,e.clientY-r.top];
      header.setPointerCapture(e.pointerId);
    };
    header.onpointermove=e=>{
      if (!header.hasPointerCapture(e.pointerId)) return;
      el.style.left=e.clientX-offset[0]+'px';el.style.top=e.clientY-offset[1]+'px';clamp();
    };
    el.onkeydown=e=>{
      if (e.code==='Enter'||e.code==='Space') e.stopPropagation();
    };
    el.onclick=e=>{
      const btn=e.target.closest('button');if (!btn) return;
      switch(btn.dataset.guide) {
        case 'zoom': zoom(c,i,btn);break;
        case 'book': open(c.id,i);break;
        case 'fold': section.hidden=!section.hidden;btn.textContent=section.hidden?'展开':'收起';clamp();break;
        case 'dismiss': removeMini();break;
        case 'prev': i--;draw();break;
        case 'next': i++;draw();break;
      }
    };
    document.body.append(el);mini={el,clamp};
    addEventListener('resize',clamp);
    draw();
  }
  async function open(id='home',i) {
    if (reader || S.busy || S.saving || Handles.dragging()) return;
    stop(); Hints.hide();removeMini();
    const origin=document.activeElement;
    const view=reader=route(id,i);
    const result=await SceneUI.modal({title:'图文帮助',wide:true,buttons:[],
      body:`<div class="guide-top"><strong>图文帮助</strong><span>数据集修改器</span>
        <div class="grow"></div><small>← → 翻步　·　Esc 返回</small>
        <button data-lesson="home">按问题找工具</button><button data-lesson="keys">快捷键</button>
        ${stepButton('close','关闭',false,'guide-close')}</div>
        <div class="guide-grid"><aside>
        <input type="search" id="guide-search" placeholder="搜滑步、目标时机…" aria-label="搜索教程">
        <nav aria-label="教程目录"></nav></aside><div class="guide-pane" tabindex="-1"></div></div>`,
      onOpen:ctx=>{
        view.ctx=ctx;ctx.el.classList.add('guide-reader');ctx.el.setAttribute('aria-label','图文帮助');
        view.nav=ctx.body.querySelector('nav');view.search=ctx.body.querySelector('input');
        render(view);menu(view,true);events(view);focus(ctx.body.querySelector('.guide-pane'));
      }});
    reader=null;
    if (result==='float') floating(view.c,view.i);
    else focus(origin);
  }
  return {open};
})();
