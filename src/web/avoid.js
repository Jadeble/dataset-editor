// 选定时间段内的手臂避让。球胶囊提供最近点和外推方向，整段联合优化关节修正。
(function (root, factory) {
  if (typeof module !== 'undefined') module.exports = factory(require('./core.js'),require('./rig.js'),require('./support.js'));
  else root.Avoid = factory(root.EC,root.Rig,root.Support);
})(globalThis, (EC,Rig,Support) => {
  'use strict';
  const {sub,mul,cross,dot,clamp}=Rig.V;
  function nearest(left,right,margin) {
    let best=null;
    for (const a of left) for (const b of right) {
      const d={}, dist=EC.segDist(a.p,a.q,b.p,b.q,d);
      const pen=a.r+b.r+margin-dist;
      if (pen>0 && (!best||pen>best.pen)) best={pen,point:d.a,normal:dist>1e-9?mul(sub(d.a,d.b),1/dist):[0,1,0]};
    }
    return best;
  }
  function solve(actor,others,s,arms,margin=.012) {
    const {ds,rig,B}=actor, {nc}=ds;
    const work=ds.work.slice(), targets=[];
    const n=s.b-s.a+1;
    if (!others.length) throw new Error('需要另一个有数据的机器人');
    if (!arms.length) throw new Error('未找到可调节的手臂');
    if (n>2000) throw new Error('请分段选择需避让的动作，每次最多 2000 帧');
    for (let f=s.l; f<=s.r; f++) {
      targets[f]=[];
      for (const other of others) {
        const p=Rig.pose(other.rig,other.ds.work,Math.min(f,other.ds.len-1));
        targets[f].push(...EC.worldCaps(other.B,p.P,p.Q));
      }
    }
    let start=0,end=0;
    const peaks=new Set();
    for (const arm of arms) {
      const joints=arm.joints, m=joints.length;
      const parts=[];
      B.bodies.forEach((body,i)=>{
        const k=joints.findIndex(j=>j.child===body.li);
        if (k>0) parts.push([i,k]);
      });
      if (!parts.length) continue;
      let maxPen=0;
      for (let iter=0;iter<=11;iter++) {
        maxPen=0;
        const mat=new Support.System(n*m,2*m+1);
        for (let i=0;i<n;i++) {
          const f=s.a+i;
          if (f>=s.l && f<=s.r) {
            const p=Rig.pose(rig,work,f), own=EC.worldCaps(B,p.P,p.Q);
            for (const [bi,k] of parts) for (const caps of targets[f]) {
              const h=nearest(own[bi],caps,margin);
              if (!h) continue;
              const idx=[], jac=[];
              for (let j=0;j<=k;j++) {
                const joint=joints[j], axis=EC.qrot(Rig.quat(p,joint.child),joint.axis);
                idx.push(i*m+j);
                jac.push(dot(h.normal,cross(axis,sub(h.point,Rig.pos(p,joint.child)))));
              }
              mat.term(idx,jac,-h.pen,.003);
              maxPen=Math.max(maxPen,h.pen);
              if (iter===0) peaks.add(f);
            }
          }
          for (let j=0;j<m;j++) {
            const id=i*m+j, o=f*nc+joints[j].col, d=k=>work[o-k*nc]-ds.work[o-k*nc];
            mat.term([id],[1],d(0),.17);
            mat.term([id],[1],0,.22);
            if (i) mat.term([id-m,id],[-1,1],d(0)-d(1),.042);
            if (i>1) mat.term([id-2*m,id-m,id],[1,-2,1],d(0)-2*d(1)+d(2),.01);
            if ((i<2 && s.a>0 && f<s.l) || (i>=n-2 && s.b<ds.len-1 && f>s.r)) mat.term([id],[1],d(0),.0001);
            const lim=joints[j].limit;
            if (lim && iter && (work[o]<=lim[0]+1e-5 || work[o]>=lim[1]-1e-5)) mat.term([id],[1],0,.001);
          }
        }
        if (!iter) start=Math.max(start,maxPen);
        if (maxPen<.001 || iter===11) break;
        const dx=mat.solve();
        for (let i=0;i<n;i++) for (let j=0;j<m;j++) {
          const o=(s.a+i)*nc+joints[j].col;
          work[o]=Rig.bounded(joints[j],work[o]+clamp(dx[i*m+j]*.72,-.18,.18),ds.work[o]);
        }
      }
      end=Math.max(end,maxPen);
    }
    return {work,count:peaks.size,start:Math.max(0,start-margin),end:Math.max(0,end-margin)};
  }
  return { solve };
});
