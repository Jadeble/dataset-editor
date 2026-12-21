// 双人接触编排。把改时、朝向、触点、支撑和移动拆成同样可单独使用的动作操作。
(function (root, factory) {
  if (typeof module !== 'undefined') module.exports = factory(require('./core.js'),require('./rig.js'),require('./motion.js'),require('./ground.js'),require('./support.js'),require('./avoid.js'));
  else root.Contact = factory(root.EC,root.Rig,root.Motion,root.Ground,root.Support,root.Avoid);
})(globalThis, (EC,Rig,Motion,Ground,Support,Avoid) => {
  'use strict';
  const { add,sub,mul,dot,norm,unit,clamp }=Rig.V;
  const { band,row,weight }=Motion;
  const atPose=(actor,at)=>Rig.pose(actor.rig,actor.ds.work,at);
  const replace=(actor,work)=>({...actor,ds:{...actor.ds,work}});
  const measure=(source,target,at,depth,offset)=>Rig.contact(atPose(source,at),source.part,atPose(target,at),target.part,depth,offset);
  function incoming(source,target,at) {
    const p=f=>Rig.point(atPose(source,clamp(f,0,source.ds.len-1)),source.part);
    let d=sub(p(at-1),p(at+1));
    if (Math.hypot(d[0],d[1])<.025) d=sub(p(at),Rig.point(atPose(target,at),target.part));
    return unit([d[0],d[1],0]);
  }
  // 只使用目标部位所在链上的腰部 yaw。以一维搜索处理非标准 URDF 的轴向和骨架倾斜。
  function turn(target,span,dir) {
    const {ds,rig,part}=target, {at}=span;
    const yaw=rig.M.revolute.find(j=>/waist.*yaw|torso.*yaw/i.test(j.name));
    if (!yaw || !norm(dir)) return null;
    let parent=part.li;
    while (parent>=0 && parent!==yaw.child) parent=rig.M.parentOf[parent];
    if (parent<0) return null;
    const x=row(ds,ds.work,at).slice(), now=x[yaw.col], p=Rig.pose(rig,x,0);
    const [lo,hi]=yaw.limit||[now-Math.PI,now+Math.PI];
    let best=now, score=-Infinity;
    for (let i=0;i<=180;i++) {
      x[yaw.col]=lo+(hi-lo)*i/180;
      Rig.pose(rig,x,0,p);
      const n=EC.qrot(Rig.quat(p,part.li),part.normal);
      const value=dot(n,dir)-.006*(x[yaw.col]-now)**2;
      if (value>score) { score=value; best=x[yaw.col]; }
    }
    const w=ds.work.slice();
    const range=band(ds,at,at,Math.min(27,span.pre),Math.min(25,span.post));
    for (let f=range.a;f<=range.b;f++) {
      const i=f*ds.nc+yaw.col;
      w[i]+=weight(range,f)*(best-w[i]);
    }
    return { work:w, angle:best-now };
  }
  function warp(target,s,after,from) {
    const {ds,rig}=target, to=s.at+after;
    from=from??Ground.takeoff(Ground.scan(ds,rig),s.at,Math.max(s.a,s.at-55),Math.min(s.b,s.at+55));
    if (from===null) throw new Error('附近没有识别到连续腾空。可填写原离地帧，或关闭「接触后离地」');
    if (to===from) return { ...target,from,to };
    const d=Math.abs(to-from);
    const a=Math.max(s.a,Math.min(s.at,from)-Math.max(48,2*d+10));
    const b=Math.min(s.b,Math.max(to,from)+Math.max(79,3*d+30));
    const keepBefore=Math.max(0,Math.min(after+1,Math.min(to,from)-a-1));
    const keepAfter=Math.max(0,Math.min(30,Math.floor((b-Math.max(to,from))*.4)));
    const timing=Motion.clock(ds,from,to,a,b,keepBefore,keepAfter);
    return { ...replace(target,Motion.retime(ds,timing)),timing,from,to };
  }
  function settle(actor,s) {
    const {ds,rig}=actor;
    const left=Math.min(s.at,s.a+Math.min(20,Math.floor((s.at-s.a)/3)));
    const right=Math.max(s.at,s.b-Math.min(20,Math.floor((s.b-s.at)/3)));
    const span=band(ds,left,right,left-s.a,s.b-right,s.at);
    return replace(actor,Ground.floor(ds,rig,span).work);
  }
  function fit(source,target,s,cfg) {
    const {ds,rig,part}=source, {at}=s;
    const initial=row(ds,ds.work,at).slice(), x=initial.slice();
    const p=Rig.pose(rig,x,0), q=Rig.quat(p,part.li), pt=atPose(target,at), origin=Rig.point(p,part);
    const limit=cfg.limb==='height'?[.015,.015,1]:[1,1,1];
    let soft=false;
    for (let i=0;i<4;i++) {
      const hit=Rig.contact(Rig.pose(rig,x,0),part,pt,target.part,cfg.depth,cfg.offset);
      const goal=hit.desired.slice();
      if (cfg.limb==='height') { goal[0]=origin[0]; goal[1]=origin[1]; }
      const error=cfg.limb==='height'?Math.abs(hit.delta[2]):hit.error;
      if (error<.00025) break;
      // 先尽量保留朝向。接近伸直且仍未够到时，逐渐放松姿态约束。
      soft ||= i>=2 && error>.002;
      Rig.ik(rig,x,part,goal,{q,ref:initial,orient:soft ? .003 : .027,
        weights:soft && cfg.limb==='height'?[.002,.002,1]:limit,bias:soft ? .002 : .01});
    }
    const span=band(ds,at,at,Math.min(s.pre,cfg.limbPre??16),Math.min(s.post,cfg.limbPost??16));
    return replace(source,Motion.spread(ds,span,part.joints,x));
  }
  function translate(actor,s,d,stepping) {
    if (norm(d)<1e-7) return actor;
    const {ds,rig}=actor;
    const travel=stepping && rig.feet.length ? Ground.travel(ds,rig,s) : null;
    return { ...replace(actor,Motion.move(ds,s,d,0,travel?.profile)), travel, shift:d };
  }
  // 选中点可能是肢体上的固定附属连杆。整条控制它的运动链都应保留。
  function drives(limb,part,rig) {
    for (let i=part.li;i>=0;i=rig.M.parentOf[i]) {
      if (limb.li===i || limb.joints.some(j=>j.child===i)) return true;
    }
    return false;
  }
  function separate(actor,other,s) {
    const {ds,rig}=actor;
    const arms=Object.values(rig.parts).filter(p=>p.kind==='hand' && p.joints.length && !drives(p,actor.part,rig));
    if (!arms.length || !actor.B || !other.B) return actor;
    const l=Math.max(s.at-90,s.a+Math.min(12,Math.floor((s.at-s.a)/3)));
    const r=Math.min(s.at+90,s.b-Math.min(12,Math.floor((s.b-s.at)/3)));
    const span=band(ds,l,r,Math.min(12,l-s.a),Math.min(12,s.b-r),s.at);
    const {work,...separation}=Avoid.solve(actor,[other],span,arms,.012);
    return separation.count?{...replace(actor,work),separation}:actor;
  }
  function stabilize(actor,s,source,avoid) {
    const {ds,rig}=actor;
    const guarded=rig.feet.find(foot=>drives(foot,actor.part,rig));
    const protect=guarded && Ground.scan(ds,rig).feet[guarded.id][s.at].z<.12;
    const feet=rig.feet.filter(foot=>!(protect && foot===guarded));
    if (!feet.length) return actor;
    // 近地对位的脚不锁定。腾空的脚只修正前后落点，保持接触前后两帧不变。
    const l=Math.max(s.a+Math.min(12,s.pre),s.at-62);
    const r=Math.min(s.b-Math.min(12,s.post),actor.to!=null?actor.to-1:s.at+32);
    if (r<l+4) return actor;
    const span=band(ds,l,r,Math.min(14,l-s.a),Math.min(14,s.b-r),s.at);
    const {work,...support}=Support.solve(ds,rig,span,feet,{margin:source ? .032 : actor.to!=null ? .035 : .024,B:actor.B,avoid,guarded});
    return { ...replace(actor,work),support };
  }
  // share 是水平对位差中由主动方承担的比例。默认不抬高根节点去掩盖肢体够不着的问题。
  function align(source,target,cfg) {
    const {at,pre,post,depth,offset,share,after}=cfg;
    if (source.ds===target.ds || source.ds.rid===target.ds.rid) throw new Error('请选择另一个机器人作为目标');
    if (!source.part?.g || !target.part?.normal) throw new Error('请选择手脚和目标表面');
    const s=band(source.ds,at,at,pre,post), t=band(target.ds,at,at,pre,post);
    const before=measure(source,target,at,depth,offset);
    if (after!=null) target=warp(target,t,after,cfg.from);
    if (cfg.ground) { source=settle(source,s); target=settle(target,t); }
    const dir=incoming(source,target,at);
    if (cfg.turn) {
      const result=turn(target,t,dir);
      if (!result) throw new Error('该部位不随腰部转动，请关闭「腰部转向来向」');
      target={...replace(target,result.work),angle:result.angle};
    }
    if (cfg.limb!=='none') source=fit(source,target,s,cfg);
    const hit=measure(source,target,at,depth,offset);
    if (share!=null) {
      const d=[hit.delta[0],hit.delta[1],0];
      source=translate(source,s,mul(d,share),cfg.stepping);
      target=translate(target,t,mul(d,share-1),cfg.stepping);
    }
    if (cfg.stabilize) {
      source=stabilize(source,s,true);
      target=stabilize(target,t,false,cfg.separate?source:null);
    }
    if (cfg.separate) {
      target=separate(target,source,t);
      source=separate(source,target,s);
    }
    const result=measure(source,target,at,depth,offset);
    return {source,target,before,result,approach:dot(dir,result.n)};
  }
  return { measure,align };
});
