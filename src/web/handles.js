// 三维控制柄投影到与视口同尺寸的 SVG。抓取时在起点处固定拖动平面，缩放后仍以米为单位。
'use strict';
const Handles=(()=>{
  let canvas,svg,hot=[],drag=null,dirty=true,pathCache=null;
  const {add,sub,mul,norm}=Rig.V;
  const axes=[[1,0,0],[0,1,0],[0,0,1]], colors=['#ff777b','#69dc97','#5ebaff'];
  const world=v=>new THREE.Vector3(v[0],v[2],-v[1]);
  const xyz=p=>[p.x,-p.z,p.y];
  const statePose=RR=>({P:RR.P.m,Q:RR.Q.m});
  function project(v) {
    const q=world(v).project(camera);
    if (q.z>1 || q.z< -1) return null;
    return [(q.x+1)*canvas.clientWidth/2,(1-q.y)*canvas.clientHeight/2,q.z];
  }
  const line=(a,b,color,width=2,extra='')=>`<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="${color}" stroke-width="${width}" ${extra}/>`;
  const dot=(p,r,color,fill,thick=2)=>`<circle cx="${p[0]}" cy="${p[1]}" r="${r}" fill="${fill}" stroke="${color}" stroke-width="${thick}"/>`;
  const text=(p,string,color='#fff',dy=4)=>`<text x="${p[0]}" y="${p[1]+dy}" fill="${color}" text-anchor="middle" style="font:600 11px system-ui">${esc(string)}</text>`;
  function trajectory(RR,part) {
    const {ds}=RR, arr=viewWork(ds), rig=modelOf(RR).rig;
    if (!pathCache || pathCache.arr!==arr || pathCache.part!==part || pathCache.f!==S.cur) {
      const list=[], p=Rig.pose(rig,arr,S.cur);
      for (let f=Math.max(0,S.cur-22);f<=Math.min(ds.len-1,S.cur+22);f++)
        list.push({v:Rig.point(Rig.pose(rig,arr,f,p),part),past:f<=S.cur});
      pathCache={arr,part,f:S.cur,list};
    }
    let last=null,h='';
    for (const {v,past} of pathCache.list) {
      const p=project(v);
      if (p && last) h+=line(last,p,past?'#ffa56f':'#77e6dc',1.7,'opacity=".85"');
      if (p) h+=dot(p,1.4,'none',past?'#ffb388':'#c1fff5');
      last=p;
    }
    return h;
  }
  function draw() {
    if (!svg || !dirty) return;
    dirty=false; hot=[];
    const state=Studio.handleState();
    if (!state || !$('show-mod').checked) { svg.replaceChildren(); return; }
    const {RR,part,target,interactive,path}=state, rig=modelOf(RR).rig;
    const point=Rig.point(statePose(RR),part), p=project(point);
    let h=path && !drag?trajectory(RR,part):'';
    if (target) {
      const q=project(target);
      if (q && p) h+=line(p,q,'#ffcb71',2,'stroke-dasharray="5 5"');
      if (q) h+=dot(q,8,'#ffcb71','#1e252acc')+dot(q,2,'#ffe4aa','#ffcb71');
    }
    if (interactive && !S.playing && !drag && !Studio.previewing()) for (const other of Object.values(rig.parts)) {
      if (part===other || (other.kind!=='root' && !other.joints.length)) continue;
      const v=Rig.point(statePose(RR),other), q=project(v);
      if (!q) continue;
      h+=dot(q,6,'#a6fff4','#103e44b8',1.7)+dot(q,1.5,'none','#c8fff7');
      hot.push({p:q,v,other,r:10});
    }
    if (p) {
      if (drag && drag.goal) {
        const to=project(drag.goal);
        if (to) h+=line(p,to,'#fff',1,'stroke-dasharray="3 4"')+dot(to,5,'#ffdb8c','none');
      }
      if (interactive && !S.playing) for (let k=0;k<3;k++) {
        const axis=axes[k], color=colors[k], q=project(add(point,mul(axis,.015)));
        if (!q) continue;
        const dx=q[0]-p[0], dy=q[1]-p[1], len=Math.hypot(dx,dy);
        if (len<.34) continue;
        const end=[p[0]+dx*55/len,p[1]+dy*55/len];
        h+=line(p,end,'#08141cd9',4.8)+line(p,end,color,2.5)+dot(end,9,color,'#12202b')+text(end,'XYZ'[k],color);
        hot.push({p:end,v:point,other:part,r:14,axis:k});
      }
      h+=dot(p,interactive?9:7,'#101e28','#64f6df',3)+dot(p,interactive?9:7,'#9efff0','none',1.5)+dot(p,2.5,'none','#142131');
      if (interactive && !S.playing) hot.push({p,v:point,other:part,r:13});
    }
    svg.innerHTML=h;
  }
  function cursor(e) {
    const r=canvas.getBoundingClientRect();
    return [e.clientX-r.left,e.clientY-r.top];
  }
  function hit(e) {
    const [x,y]=cursor(e);
    return hot.slice().reverse().find(h=>Math.hypot(x-h.p[0],y-h.p[1])<h.r);
  }
  function delta(d,e) {
    const [x,y]=cursor(e), dx=x-d.start[0], dy=y-d.start[1], p=project(d.v);
    if (!p) return [0,0,0];
    const factor=e.shiftKey ? .2 : 1;
    if (d.axis!=null) {
      const axis=axes[d.axis], q=project(add(d.v,mul(axis,.01)));
      if (!q) return [0,0,0];
      const ux=(q[0]-p[0])*100, uy=(q[1]-p[1])*100;
      return mul(axis,factor*(dx*ux+dy*uy)/Math.max(1,ux*ux+uy*uy));
    }
    const ndc=(x,y)=>new THREE.Vector3(x/canvas.clientWidth*2-1,1-y/canvas.clientHeight*2,p[2]);
    if (d.plane==='xy') {
      const ray=new THREE.Raycaster(), plane=new THREE.Plane(new THREE.Vector3(0,1,0),-d.v[2]);
      ray.setFromCamera(ndc(p[0]+dx,p[1]+dy),camera);
      const point=ray.ray.intersectPlane(plane,new THREE.Vector3());
      if (point && Math.abs(ray.ray.direction.y)>.04) return mul(sub(xyz(point),d.v),factor);
      // 平视时，竖向鼠标移动沿相机的地面朝向，避免射线与地面近乎平行。
      const right=new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld,0);
      const forward=new THREE.Vector3().crossVectors(new THREE.Vector3(0,1,0),right);
      const meters=2*camera.position.distanceTo(world(d.v))*Math.tan(camera.fov*Math.PI/360)/canvas.clientHeight;
      return mul(xyz(right.multiplyScalar(dx).addScaledVector(forward,-dy)),factor*meters);
    }
    return mul(sub(xyz(ndc(p[0]+dx,p[1]+dy).unproject(camera)),d.v),factor);
  }
  function stopDrag(abort=false) {
    const d=drag; if (!d) return;
    drag=null; controls.enabled=true; dirty=true; canvas.style.cursor='';
    if (canvas.hasPointerCapture(d.pointerId)) canvas.releasePointerCapture(d.pointerId);
    if (d.moved) Studio.endDrag(abort);
  }
  function bind() {
    canvas=renderer.domElement; svg=$('handles');
    controls.addEventListener('change',()=>{dirty=true;});
    new ResizeObserver(()=>{dirty=true;}).observe(canvas);
    canvas.addEventListener('pointerdown',e=>{
      if (e.button!==0 || S.playing || S.busy || S.saving || SceneUI.modalOpen()) return;
      draw(); const h=hit(e); if (!h) return;
      e.stopImmediatePropagation(); e.preventDefault();
      const plane=Studio.controlPart(h.other);
      if (!plane) return;
      const axis=h.axis??({x:0,y:1,z:2})[plane];
      drag={...h,start:cursor(e),pointerId:e.pointerId,axis,plane,moved:false};
      canvas.setPointerCapture(e.pointerId); controls.enabled=false; canvas.style.cursor='grabbing';
    },true);
    canvas.addEventListener('pointermove',e=>{
      if (!drag) { canvas.style.cursor=hit(e)?'grab':''; return; }
      if (drag.pointerId!==e.pointerId) return;
      e.stopImmediatePropagation();
      const v=delta(drag,e);
      if (!drag.moved && norm(v)<.0006) return;
      if (norm(v)>5) return;
      drag.moved=true; drag.goal=add(drag.v,v); Studio.drag(v); dirty=true;
    },true);
    canvas.addEventListener('pointerup',e=>{
      if (drag && e.pointerId===drag.pointerId) {e.stopImmediatePropagation(); stopDrag();}
    },true);
    canvas.addEventListener('lostpointercapture',()=>stopDrag(true));
    canvas.addEventListener('pointercancel',()=>stopDrag(true));
    window.addEventListener('blur',()=>stopDrag(true));
  }
  function view(cmd) {
    const dir=camera.position.clone().sub(controls.target).normalize();
    if (cmd==='focus') {
      const st=Studio.handleState(), RR=S.R[S.edit];
      if (!RR || !RR.ds || !RR.layers.m.root.visible) return centerCamera(dir);
      const a=Rig.point(statePose(RR),st?.part||modelOf(RR).rig.parts.root);
      const b=st?.target||a, midpoint=world(mul(add(a,b),.5));
      controls.target.copy(midpoint);
      camera.position.copy(midpoint).addScaledVector(dir,Math.max(st?.target?1.65:st?.part.kind==='root'?2.85:1.25,norm(sub(a,b))*1.9));
      S.follow=followState(S.cur,true); controls.update();
    } else {
      const dirs={front:[1,.04,0],side:[0,.04,1],top:[0,1,.0001],all:dir.toArray()};
      centerCamera(new THREE.Vector3(...dirs[cmd]));
    }
    dirty=true; marksDirty=true;
  }
  return { bind, draw, view, stopDrag, dragging:()=>!!drag, invalidate:()=>{dirty=true;}, project };
})();
