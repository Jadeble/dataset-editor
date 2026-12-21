// 一段手脚轨迹的联合逆解。用同一个世界坐标增量平移整条轨迹，或让一个材料点停在世界空间。
// 仅使用所选肢体的关节，控制修改量的速度和加速度，限制接缝处的突变。
(function (root, factory) {
  if (typeof module !== 'undefined') module.exports = factory(require('./core.js'),require('./rig.js'),require('./motion.js'),require('./support.js'));
  else root.Trajectory = factory(root.EC,root.Rig,root.Motion,root.Support);
})(globalThis, (EC,Rig,Motion,Support) => {
  'use strict';
  const {add,sub,mul,norm,cross,clamp}=Rig.V;
  function solve(ds,rig,s,part,delta,{hold=false,orient=false}={}) {
    const {nc}=ds, {joints}=part, m=joints.length, n=s.b-s.a+1;
    if (!m) throw new Error('所选部位没有可动关节');
    if (s.at<s.l || s.at>s.r) throw new Error('请把当前帧放到所选区间内');
    if (n*m*(2*m+1)>1500000) throw new Error('轨迹区间过长，请缩短选段或过渡帧数');
    const work=ds.work.slice(), p=Rig.pose(rig,ds.work,s.at);
    const anchor=add(Rig.point(p,part),delta), fixedQ=Rig.quat(p,part.li);
    const goals=[];
    for (let f=s.a;f<=s.b;f++) {
      Rig.pose(rig,ds.work,f,p);
      const w=Motion.weight(s,f), origin=Rig.point(p,part), q=Rig.quat(p,part.li);
      const pos=add(origin,mul(hold?sub(anchor,origin):delta,w));
      goals.push({pos,q:hold && orient?Motion.qblend(q,fixedQ,w):q,w});
      // 给直膝、直肘等一阶导数退化的位置一个可行的起始姿态。
      const row=Motion.row(ds,work,f);
      if (norm(sub(pos,origin))>.001)
        Rig.ik(rig,row,part,pos,{q:goals.at(-1).q,steps:5,orient:orient ? .16 : .02});
    }
    const atLimit=(j,v)=>j.limit && (v<=j.limit[0]+1e-6 || v>=j.limit[1]-1e-6);
    for (let iter=0;iter<14;iter++) {
      const sys=new Support.System(n*m,2*m+1);
      for (let i=0;i<n;i++) {
        const f=s.a+i, index=i*m, offset=f*nc, goal=goals[i];
        Rig.pose(rig,work,f,p);
        const pt=Rig.point(p,part), e=sub(pt,goal.pos);
        const angle=EC.qlog(EC.qmul(Rig.quat(p,part.li),EC.qconj(goal.q)));
        const ids=[], jac=[], axes=[];
        for (const [k,j] of joints.entries()) {
          const id=index+k, c=offset+j.col, d=t=>work[c-t*nc]-ds.work[c-t*nc];
          const axis=EC.qrot(Rig.quat(p,j.child),j.axis);
          ids.push(id); axes.push(axis); jac.push(cross(axis,sub(pt,Rig.pos(p,j.child))));
          sys.term([id],[1],d(0),.03+.38*goal.w);
          sys.term([id],[1],0,.09);
          if (i) sys.term([id-m,id],[-1,1],d(0)-d(1),.035);
          if (i>1) sys.term([id-2*m,id-m,id],[1,-2,1],d(0)-2*d(1)+d(2),.0045);
          if ((i<2 && s.a && f<s.l) || (i>=n-2 && s.b<ds.len-1 && f>s.r))
            sys.term([id],[1],d(0),.001);
          if (iter>0 && atLimit(j,work[c])) sys.term([id],[1],0,.001);
        }
        const fade=1+7*(1-goal.w)**2, robust=Math.sqrt(Math.max(1,norm(e)/.012));
        for (let k=0;k<3;k++) {
          sys.term(ids,jac.map(v=>v[k]),e[k],.0018*fade*robust);
          sys.term(ids,axes.map(v=>v[k]),angle[k],(orient ? .014 : .20)*fade);
        }
      }
      const dx=sys.solve();
      let max=0;
      for (let i=0;i<n;i++) for (let k=0;k<m;k++) {
        const j=joints[k], c=(s.a+i)*nc+j.col, step=clamp(.7*dx[i*m+k],-.15,.15);
        const x=Rig.bounded(j,work[c]+step,ds.work[c]);
        max=Math.max(max,Math.abs(work[c]-x)); work[c]=x;
      }
      if (max<.00002) break;
    }
    let sum=0, peak=s.l, max=0;
    for (let f=s.l;f<=s.r;f++) {
      const pos=Rig.point(Rig.pose(rig,work,f,p),part);
      const distance=norm(sub(pos,goals[f-s.a].pos));
      if (distance>max) {max=distance; peak=f;}
      sum+=distance;
    }
    return {work,max,peak,mean:sum/(s.r-s.l+1)};
  }
  return {solve};
});
