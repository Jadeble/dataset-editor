// 主时间轴。全片滑条始终可用，局部放大只影响上面的轨道。
'use strict';
const Timeline = (() => {
  const inset=58, pad=12, H=78;
  const clamp=(x,a,b)=>Math.min(b,Math.max(a,x));
  let cv,base,lo=0,hi=0,selection=null,key='',drag=null,quality=null;
  function reset() { lo=0; hi=Math.max(0,S.n-1); selection=null; drag=null; quality=null; key=''; ticksDirty=true; }
  function groupChanged() {
    const k=JSON.stringify([S.scene.id,S.group,S.n,shown().map(RR=>[RR.id,RR.ds.id])]);
    if (key!==k) { reset(); key=k; }
    sync();
  }
  const selected=()=>selection?.slice()||null;
  const bounds=()=>selection && $('range-loop').checked ? selection : [0,S.n-1];
  function sync() {
    if (!cv) return;
    $('range-a').value=selection?selection[0]:'';
    $('range-b').value=selection?selection[1]:'';
    for (const id of ['range-loop','range-clear','range-zoom']) $(id).disabled=!selection;
    if (!selection) $('range-loop').checked=false;
    $('zoom-out').disabled=!lo && hi>=S.n-1;
    $('goto-frame').max=$('range-a').max=$('range-b').max=Math.max(0,S.n-1);
    ticksDirty=true;
  }
  function set(a,b,loop=false) {
    if (!S.n || a==null || b==null) selection=null;
    else selection=[a,b].map(v=>clamp(Math.round(v),0,S.n-1)).sort((x,y)=>x-y);
    if (loop) $('range-loop').checked=true;
    sync(); draw(); Studio.rangeChanged();
  }
  function focus(a=0,b=S.n-1) {
    const n=Math.max(0,S.n-1), len=clamp(Math.round(b-a),Math.min(6,n),n);
    lo=clamp(Math.round(a),0,n-len); hi=lo+len;
    sync(); draw();
  }
  function mark(first) {
    if (first) set(S.cur,selection && selection[1]>=S.cur?selection[1]:S.cur);
    else set(selection && selection[0]<=S.cur?selection[0]:S.cur,S.cur);
  }
  function time(f) {
    if (document.activeElement!==$('goto-frame')) $('goto-frame').value=S.n?f:'';
    $('time').textContent=!running()?'未运行':S.n?`/ ${S.n-1}  ·  ${(f/FPS).toFixed(2)} s`:'本组无数据';
    if (S.playing && (f<lo || f>hi)) focus(f-(hi-lo)*.15,f+(hi-lo)*.85);
  }
  function draw() {
    if (!cv) return;
    const w=cv.clientWidth||800, dpr=devicePixelRatio||1;
    if (cv.width!==Math.round(w*dpr) || cv.height!==Math.round(H*dpr)) {
      cv.width=base.width=Math.round(w*dpr); cv.height=base.height=Math.round(H*dpr);
      ticksDirty=true;
    }
    const ctx=cv.getContext('2d'), n=Math.max(1,hi-lo), width=w-inset-pad, x=f=>inset+(f-lo)*width/n;
    const bw=Math.max(1.4,width/n);
    if (ticksDirty) {
      ticksDirty=false;
      const bg=base.getContext('2d');
      bg.setTransform(dpr,0,0,dpr,0,0);
      bg.fillStyle='#111820'; bg.fillRect(0,0,w,H);
      bg.font='11px system-ui,sans-serif'; bg.textBaseline='middle';
      const step0=Math.max(1,n/(width/75)), mag=10**Math.floor(Math.log10(step0));
      const step=([1,2,5,10].find(x=>mag*x>=step0)||10)*mag;
      bg.fillStyle='#8f9fad';
      for (let f=Math.ceil(lo/step)*step; f<=hi; f+=step) {
        bg.fillText(f,Math.min(w-bg.measureText(f).width-4,x(f)+3),9);
        bg.fillRect(Math.round(x(f)),5,1,10);
      }
      const track=(y,label,test,color)=> {
        bg.fillStyle='#96a8b9'; bg.fillText(label,5,y+4);
        bg.fillStyle='#202c38'; bg.fillRect(inset,y,width,8);
        bg.fillStyle=color;
        for (let f=lo;f<=hi && f<S.n;f++) {
          const lit=test(f);
          if (lit) {
            bg.fillStyle=typeof lit==='string'?lit:color;
            const a=Math.max(inset,Math.floor(x(f)-bw/2));
            bg.fillRect(a,y,Math.min(inset+width,Math.ceil(x(f)+bw/2))-a,8);
          }
        }
      };
      track(19,'已改',f=>S.modF[f],'#c29e51');
      const candidates=shown().map(r=>r.ds).filter(d=>d.preview);
      track(31,candidates.length?'试算':'待存',f=>candidates.some(d=>f<d.len && EC.rowDiffers(d.work,d.preview,f,d.nc))?'#73ded5':S.pendF[f],'#e88246');
      for (const RR of shown()) {
        bg.fillStyle='#ffd595';
        const mark=f=>{if (f>=lo && f<=hi) bg.fillRect(x(f)-1,29,2,12);};
        for (const f of RR.ds.edits.keys()) mark(f);
        for (const op of RR.ds.stage?.ops||[]) mark(op.at);
      }
      track(43,'交叉',f=>S.cross[f]?.[0]?.pen>S.thr,'#ec6c74');
      const actor=S.R[S.edit], ds=actor?.ds, rig=actor && modelOf(actor).rig;
      let feet;
      if (ds && rig.feet.length && !S.dragRow && !Handles.dragging()) feet=Ground.scan({...ds,work:viewWork(ds)},rig).feet;
      for (const [i,id] of ['leftFoot','rightFoot'].entries()) {
        const foot=feet?.[id];
        track(55+i*12,i?'右脚':'左脚',f=>{
          const a=foot?.[f];
          if (!a || a.z>.024) return false;
          if (a.z<-.015) return '#dc6374';
          if (f && foot[f-1].z<.024 && a.slip>.009) return '#e7a148';
          return true;
        },'#36a997');
      }
      if (quality) {
        bg.fillStyle='#ff9962';
        for (const {peak} of quality) if (peak>=lo && peak<=hi) bg.fillRect(x(peak)-1,13,3,5);
      }
      if (selection) {
        const [a,b]=selection;
        bg.fillStyle='#72c6f224';
        bg.fillRect(x(clamp(a,lo,hi)),0,x(clamp(b,lo,hi))-x(clamp(a,lo,hi)),H);
        bg.fillStyle='#62c2ee';
        for (const edge of selection) if (edge>=lo && edge<=hi) {
          bg.fillRect(x(edge)-1,1,2,H-2); bg.fillRect(x(edge)-4,1,8,7);
        }
      }
    }
    ctx.setTransform(1,0,0,1,0,0); ctx.drawImage(base,0,0);
    ctx.setTransform(dpr,0,0,dpr,0,0);
    if (S.n && S.cur>=lo && S.cur<=hi) {
      ctx.fillStyle='#ebf9ff';
      ctx.fillRect(x(S.cur)-.8,0,1.6,H);
      ctx.beginPath(); ctx.moveTo(x(S.cur)-5,0); ctx.lineTo(x(S.cur)+5,0); ctx.lineTo(x(S.cur),8); ctx.fill();
    }
  }
  function frame(e) {
    const r=cv.getBoundingClientRect(), u=clamp((e.clientX-r.left-inset)/(r.width-inset-pad),0,1);
    return Math.round(lo+(hi-lo)*u);
  }
  function bind() {
    cv=$('ticks'); base=document.createElement('canvas');
    $('range-in').onclick=()=>mark(true); $('range-out').onclick=()=>mark(false);
    $('range-clear').onclick=()=>set(null,null);
    $('range-zoom').onclick=()=>{ if (selection) focus(...selection); };
    $('zoom-out').onclick=()=>focus();
    $('range-loop').onchange=()=>{if ($('range-loop').checked && selection) go(selection[0]);};
    for (const id of ['range-a','range-b','goto-frame']) {
      const input=$(id);
      input.addEventListener('keydown',e=>{ if (e.key==='Enter') { e.preventDefault(); input.blur(); } });
      input.onchange=()=>{
        const f=clamp(Math.round(input.valueAsNumber||0),0,S.n-1);
        if (id==='goto-frame') {
          input.value=f; go(f);
          if (f<lo || f>hi) focus(f-(hi-lo)/2,f+(hi-lo)/2);
        } else if (id==='range-a') set(f,Math.max(f,selection?.[1]??S.cur));
        else set(Math.min(f,selection?.[0]??S.cur),f);
      };
    }
    cv.addEventListener('wheel',e=>{
      if (!S.n) return;
      e.preventDefault();
      const f=frame(e), len=hi-lo;
      if (e.shiftKey) {
        const step=Math.round(Math.sign(e.deltaY)*len*.12);
        focus(lo+step,hi+step);
      } else {
        const size=clamp(Math.round(len*(e.deltaY>0?1.32:.76)),Math.min(6,S.n-1),S.n-1);
        const left=f-(f-lo)*size/(len||1);
        focus(left,left+size);
      }
    },{passive:false});
    cv.onpointerdown=e=>{
      if (e.button || !S.n) return;
      stop(); cv.setPointerCapture(e.pointerId);
      const f=frame(e), edge=selection?.findIndex(a=>Math.abs(a-f)*(cv.clientWidth-inset-pad)/Math.max(1,hi-lo)<6);
      if (e.shiftKey) { drag={from:f}; set(f,f); }
      else if (edge>=0 && e.offsetY<17) drag={from:selection[1-edge]};
      else { drag={from:null}; go(f); }
    };
    cv.onpointermove=e=>{
      const f=frame(e);
      if (!drag) return;
      if (drag.from==null) { if (f!==S.cur) go(f); } else set(drag.from,f);
    };
    cv.onlostpointercapture=()=>{drag=null;};
    cv.ondblclick=()=>{ if (selection && !lo && hi===S.n-1) focus(...selection); else focus(); };
    new ResizeObserver(draw).observe(cv);
  }
  function shortcut(e) {
    if (!S.n) return false;
    if (e.code==='KeyI') mark(true);
    else if (e.code==='KeyO') mark(false);
    else if (e.code==='KeyG') { $('goto-frame').focus(); $('goto-frame').select(); }
    else if (e.code==='KeyL' && selection) $('range-loop').click();
    else return false;
    e.preventDefault(); return true;
  }
  return { bind, reset, groupChanged, selected, set, focus, bounds, draw, time, shortcut,
    issues(list) { quality=list; ticksDirty=true; draw(); } };
})();
