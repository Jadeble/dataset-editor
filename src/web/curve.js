// 单通道曲线与精调页共享关键帧。拖动使用冻结的坐标轴，避免图表自动缩放导致数值跳跃。
'use strict';
const Channel=(()=>{
  let api,cv,row,enabled=false,visible=false,drag=null,scale=null;
  const delta=()=>$('curve-diff').checked;
  const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
  function show(active) {
    visible=active && enabled;
    $('channel').hidden=!visible;
    $('curve-toggle').classList.toggle('on',enabled);
    draw();
  }
  function setRow(r) {row=r;draw();}
  function draw() {
    if (!visible || !row || !api) return;
    const ds=api.edDS(), ok=ds && !api.editable();
    $('channel').hidden=!ok;
    if (!ok) return;
    const f=S.cur,w=cv.clientWidth,h=cv.clientHeight,dpr=devicePixelRatio||1;
    if (!w || !h) return;
    if (cv.width!==Math.round(w*dpr)||cv.height!==Math.round(h*dpr)) {
      cv.width=Math.round(w*dpr); cv.height=Math.round(h*dpr);
    }
    const ctx=cv.getContext('2d'), diff=delta(), key=ds.edits.get(f)?.get(row.key);
    $('curve-name').textContent=row.full+' · f'+f;
    const v=api.val(ds,row,ds.work,f), orig=api.origVal(ds,row,f);
    const fmt=x=>+x.toFixed(2)+(row.kind==='pos'?' cm':'°');
    $('curve-value').textContent=fmt(v)+'（Δ '+fmt(v-orig)+'）';
    for (const name of ['pre','post']) {
      const el=$('curve-'+name);
      el.disabled=!key;
      if (document.activeElement!==el) el.value=key?key[name]:'';
    }
    $('curve-drop').disabled=!key;
    $('curve-help').textContent=key?'当前点平滑窗口':'点击定位，拖曲线调值';
    const selection=Timeline.selected();
    let a=0,b=ds.len-1;
    if (selection && selection[0]<selection[1] && f>=selection[0] && f<=selection[1]) {
      a=selection[0]; b=Math.min(b,selection[1]);
    } else if (ds.len>220) {
      a=Math.max(0,Math.min(f-100,ds.len-201)); b=a+200;
    }
    if (drag) {a=drag.a;b=drag.b;}
    const raw=[], edit=[];
    let lo=Infinity,hi=-Infinity;
    for (let i=a;i<=b;i++) {
      const base=api.origVal(ds,row,i), actual=api.val(ds,row,ds.work,i);
      const v0=diff?0:base, v1=diff?actual-base:actual;
      raw.push(v0); edit.push(v1);
      lo=Math.min(lo,v0,v1); hi=Math.max(hi,v0,v1);
    }
    const mid=(lo+hi)/2, range=Math.max(2,(hi-lo)*.68);
    lo=mid-range;hi=mid+range;
    if (drag) {lo=drag.lo;hi=drag.hi;}
    const x=i=>46+(i-a)*(w-60)/Math.max(1,b-a);
    const y=v=>10+(hi-v)*(h-29)/(hi-lo);
    scale={a,b,lo,hi,x,y,frame:u=>clamp(Math.round(a+(u-46)*Math.max(1,b-a)/(w-60)),a,b),
      step:(hi-lo)/(h-29),edit};
    ctx.setTransform(dpr,0,0,dpr,0,0);
    ctx.clearRect(0,0,w,h);
    ctx.textBaseline='middle';ctx.font='11px system-ui';
    if (key && (key.pre || key.post)) {
      ctx.fillStyle='#56d7c520';
      const l=x(Math.max(a,f-key.pre)),r=x(Math.min(b,f+key.post));
      ctx.fillRect(l,3,r-l,h-17);
    }
    for (let i=0;i<=2;i++) {
      const g=lo+i*(hi-lo)/2;
      ctx.fillStyle='#2b3b4a';ctx.fillRect(46,y(g),w-60,1);
      ctx.fillStyle='#90a3b5';ctx.fillText(+g.toFixed(2),1,y(g));
    }
    const line=(data,color,width)=>{
      ctx.beginPath();ctx.strokeStyle=color;ctx.lineWidth=width;
      data.forEach((v,i)=>ctx.lineTo(x(a+i),y(v)));ctx.stroke();
    };
    line(raw,'#6b89a7',1.25); line(edit,'#61dec9',2);
    ctx.fillStyle='#b4dbf8';ctx.fillRect(x(f)-.5,4,1,h-20);
    for (let i=a;i<=b;i++) if (i===f || ds.edits.get(i)?.has(row.key)) {
      ctx.fillStyle=i===f?'#fff':'#ffc97c';
      ctx.beginPath();ctx.arc(x(i),y(edit[i-a]),i===f?4:3,0,2*Math.PI);ctx.fill();
    }
    ctx.fillStyle='#a5b7ca';
    for (const i of new Set([a,f,b])) {
      if (i!==f && Math.abs(x(i)-x(f))<34) continue;
      ctx.fillText(i,Math.min(w-32,x(i)-7),h-7);
    }
  }
  function bind(callbacks) {
    api=callbacks;cv=$('curve');
    $('curve-toggle').onclick=()=>{enabled=!enabled;show(true);};
    $('curve-close').onclick=()=>{enabled=false;show(false);};
    $('curve-diff').onchange=draw;
    $('curve-drop').onclick=()=>api.drop(api.edDS(),S.cur,row.key);
    for (const name of ['pre','post']) {
      const input=$('curve-'+name);
      input.onkeydown=e=>{if(e.key==='Enter') input.blur();};
      input.onchange=()=>{
        stop();
        const ds=api.edDS(), key=ds.edits.get(S.cur)?.get(row.key);
        if (!key) return;
        input.value=clamp(Math.round(input.valueAsNumber||0),0,500);
        api.applyWindows(ds,[[key,+$('curve-pre').value,+$('curve-post').value]]);
        draw();
      };
    }
    cv.onpointerdown=e=>{
      if (e.button || !scale || api.editable()) return;
      stop();
      const ds=api.edDS(), f=scale.frame(e.offsetX);
      const over=Math.abs(e.offsetY-scale.y(scale.edit[f-scale.a]))<12;
      drag={...scale,f,over,ds,start:e.offsetY,v:api.val(ds,row,ds.work,f)};
      cv.setPointerCapture(e.pointerId);go(f);
    };
    cv.onpointermove=e=>{
      if (!drag || drag.ds!==api.edDS()) return;
      if (!drag.over) {go(drag.frame(e.offsetX));return;}
      const dy=drag.start-e.offsetY;
      if (!drag.changed && Math.abs(dy)<2) return;
      if (!drag.changed) { api.pushUndo(drag.ds); drag.changed=true; S.dragRow=cv; }
      const v=drag.v+dy*drag.step*(e.shiftKey ? .2 : 1);
      api.setVal(row,row.lim?clamp(v,...row.lim):v);
    };
    cv.onlostpointercapture=()=>{drag=null;S.dragRow=null;invalidateWork([]);draw();};
    new ResizeObserver(draw).observe(cv);
  }
  return {bind,setRow,draw,show};
})();
