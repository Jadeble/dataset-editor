// 用于人工复核的异常候选。门限单位为每帧的厘米、度，不作为物理可执行性判据。
(function (root, factory) {
  if (typeof module !== 'undefined') module.exports = factory(require('./core.js'),require('./rig.js'),require('./ground.js'));
  else root.Quality = factory(root.EC,root.Rig,root.Ground);
})(globalThis, (EC,Rig,Ground) => {
  'use strict';
  const {sub,norm}=Rig.V, rad=180/Math.PI;
  const defaults={floor:1.5,slip:.9,pos:3,angle:9,limit:.2};
  const labels={floor:'穿地',slip:'疑似滑步',pos:'位置突变',angle:'角度突变',limit:'超限'};
  function inspect(ds,rig,range=[0,ds.len-1],t=defaults) {
    const [a,b]=range, {nc,work:x}=ds;
    const signals=new Map(), events=[];
    const floor=rig.meshes.length ? Ground.scan(ds,rig):null;
    function add(kind,part,f,v) {
      if (!(v>t[kind])) return;
      const id=kind+'/'+part;
      if (!signals.has(id)) signals.set(id,{kind,part,items:[]});
      signals.get(id).items.push({f,v});
    }
    let worstRoot=0,worstJoint=0,lowest=Infinity,drift=0,stance=0;
    for (let f=Math.max(a,0);f<=Math.min(b,ds.len-1);f++) {
      const i=f*nc;
      if (floor) {
        add('floor','',f,-100*floor.z[f]);
        lowest=Math.min(lowest,100*floor.z[f]);
        if (f>0) for (const foot of rig.feet) {
          const track=floor.feet[foot.id], s=track[f];
          if (s.z>.024 || track[f-1].z>.024 || Math.abs(s.z-track[f-1].z)>.016) continue;
          add('slip',foot.id,f,100*s.slip);
          drift+=100*s.slip; stance++;
        }
      }
      const middle=f>0 && f<ds.len-1;
      if (f>0) worstRoot=Math.max(worstRoot,100*Math.hypot(x[i]-x[i-nc],x[i+1]-x[i+1-nc],x[i+2]-x[i+2-nc]));
      if (middle) {
        const acceleration=[0,1,2].map(k=>x[i+nc+k]-2*x[i+k]+x[i-nc+k]);
        add('pos','root',f,100*norm(acceleration));
        const q=k=>EC.getQ(x,f+k,nc), delta=(u,v)=>EC.qlog(EC.qmul(u,EC.qconj(v)));
        add('angle','rot',f,rad*norm(sub(delta(q(1),q(0)),delta(q(0),q(-1)))));
      }
      for (const joint of rig.M.revolute) {
        const c=i+joint.col, v=x[c], lim=joint.limit;
        if (lim) add('limit',joint.col,f,rad*Math.max(lim[0]-v,v-lim[1]));
        if (f>0) worstJoint=Math.max(worstJoint,rad*Math.abs(v-x[c-nc]));
        if (middle) add('angle',joint.col,f,rad*Math.abs(x[c+nc]-2*v+x[c-nc]));
      }
    }
    for (const {kind,part,items} of signals.values()) {
      let e;
      for (const {f,v} of items) {
        if (!e || f>e.b+2) {
          e={rid:ds.rid,kind,part,a:f,b:f,peak:f,v,samples:0};
          events.push(e);
        }
        e.b=f; e.samples++;
        if (v>e.v) { e.v=v; e.peak=f; }
      }
    }
    const issues=events.filter(e=>e.kind!=='slip'||e.samples>=3).sort((a,b)=>a.a-b.a);
    return { issues, worstRoot, worstJoint, lowest:isFinite(lowest)?lowest:null, drift:stance?drift/stance:null };
  }
  return { defaults, labels, inspect };
});
