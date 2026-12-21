// 支撑期时空逆解。整段一起优化，约束脚底高度、切向速度和关节修正的一阶/二阶差分。
// 每帧仅依赖相邻帧，正规方程为窄带阵，无需外部求解器。
(function (root, factory) {
  if (typeof module !== 'undefined') module.exports = factory(require('./core.js'),require('./rig.js'),require('./motion.js'),require('./ground.js'));
  else root.Support = factory(root.EC,root.Rig,root.Motion,root.Ground);
})(globalThis, (EC,Rig,Motion,Ground) => {
  'use strict';
  const { add,sub,mul,cross,clamp,dot }=Rig.V;
  class System {
    constructor(n,width) {
      this.n=n; this.w=width;
      this.A=new Float64Array(n*width);
      this.b=new Float64Array(n);
    }
    // term: residual + J dx，idx 必须严格递增。
    term(idx,J,residual,sigma) {
      const {A,w,b}=this, c=1/(sigma*sigma);
      for (let i=0;i<idx.length;i++) {
        const u=idx[i], g=J[i]*c;
        if (!g) continue;
        b[u]-=g*residual;
        for (let k=0;k<=i;k++) A[u*w+u-idx[k]]+=g*J[k];
      }
    }
    solve() {
      const {A,w,n,b}=this;
      for (let i=0;i<n;i++) {
        const lo=Math.max(0,i-w+1), a=i*w;
        for (let j=lo;j<i;j++) {
          let x=A[a+i-j];
          const p=a+i, q=j*w+j;
          for (let k=lo;k<j;k++) x-=A[p-k]*A[q-k];
          A[a+i-j]=x/A[j*w];
          A[a]-=A[a+i-j]**2;
          b[i]-=A[a+i-j]*b[j];
        }
        A[a]=Math.sqrt(Math.max(1e-10,A[a]));
        b[i]/=A[a];
      }
      for (let i=n-1;i>=0;i--) {
        for (let j=i+1;j<Math.min(n,i+w);j++) b[i]-=A[j*w+j-i]*b[j];
        b[i]/=A[i*w];
      }
      return b;
    }
  }
  function runs(ds,rig,s,foot,margin=.024) {
    const d=Ground.scan(ds,rig), a=d.feet[foot.id];
    const flags=a.slice(s.l,s.r+1).map((x,i)=>
      x.z<=margin+Math.min(0,d.base+.025) && x.z<d.z[s.l+i]+.06 && x.slip<=.048 && x.z>-.21);
    for (let i=1;i+1<flags.length;i++) {
      const v=a[i+s.l];
      if (flags[i-1] && flags[i+1] && v.z<margin+.01 && v.slip<.05) flags[i]=true;
    }
    return Ground.segments(flags,5).map(([a,b])=>({foot,l:a+s.l,r:b+s.l}));
  }
  function task(ds,rig,run,kind,at) {
    const {l,r,foot}=run, a=Ground.scan(ds,rig).feet[foot.id], anchor=a[clamp(at,l,r)];
    const {lo,hi,mid}=foot.g;
    const x=kind==='toe'?hi[0]-.14*(hi[0]-lo[0]):kind==='heel'?lo[0]+.14*(hi[0]-lo[0]):mid[0];
    const local=kind==='pivot'?anchor.local:[x,mid[1],lo[2]];
    const center=Rig.atLocal(anchor,local);
    const flat=EC.qrot(anchor.q,[1,0,0]);
    return { l,r,foot,local,center,kind,q:EC.qaxis([0,0,1],Math.atan2(flat[1],flat[0])) };
  }
  const flatAxis=[[1,0,0],[0,1,0],[0,0,1]];
  function differential(p,foot,indices,root) {
    const state=Rig.sole(p,foot), axes=[], origins=[];
    for (const j of foot.joints) {
      axes.push(EC.qrot(Rig.quat(p,j.child),j.axis)); origins.push(Rig.pos(p,j.child));
    }
    const d=local=>{
      const pt=Rig.atLocal(state,local);
      const jac=axes.map((v,i)=>cross(v,sub(pt,origins[i])));
      if (root) jac.unshift(...flatAxis);
      return { pt, jac };
    };
    return { state,d,indices,axes };
  }
  // 选取相邻两帧接触材料点，约束足底在世界 XY 的速度。允许脚跟离地和绕脚尖旋转。
  function constrain(sys,g,current,previous,height) {
    const {state,d,indices}=current;
    const v=d(state.local);
    sys.term(indices,v.jac.map(a=>a[2]),state.z-height,.0009);
    if (g.kind!=='auto') {
      const fixed=d(g.local);
      for (let j=0;j<2;j++) sys.term(indices,fixed.jac.map(a=>a[j]),fixed.pt[j]-g.center[j],.0016);
      if (g.kind==='flat') {
        const angle=EC.qlog(EC.qmul(state.q,EC.qconj(g.q)));
        for (let k=0;k<3;k++) sys.term(indices.slice(-current.axes.length),current.axes.map(a=>a[k]),angle[k],.012);
      }
    }
    if (!previous) return;
    const local=g.kind==='auto'?mul(add(state.local,previous.state.local),.5):g.local;
    const now=d(local), then=previous.d(local);
    const idx=[...previous.indices,...indices];
    for (let j=0;j<2;j++) {
      const J=[...then.jac.map(a=>-a[j]),...now.jac.map(a=>a[j])];
      sys.term(idx,J,now.pt[j]-then.pt[j],.00065);
    }
  }
  // 不在解算后单独推脚。把两人脚部之间的水平分离量与支撑速度同时纳入求解，
  // 这样绕开的支撑脚在该步内仍有稳定的落点。
  function clearance(sys,foot,cur,other) {
    if (!other) return;
    const oq=EC.qconj(cur.state.q);
    let best=null;
    for (const cap of other.own.get(foot.li)||[]) for (const b of other.world) {
      const a=Rig.atLocal(cur.state,cap.p), z=Rig.atLocal(cur.state,cap.q), hit={};
      const dist=EC.segDist(a,z,b.p,b.q,hit), amount=cap.r+b.r+.008-dist;
      if (amount<-.015 || dist<1e-7 || best && best.amount>=amount) continue;
      const normal=mul(sub(hit.a,hit.b),1/dist); normal[2]=0;
      if (dot(normal,normal)<.05) continue;
      best={normal,amount,pt:hit.a};
    }
    if (best) {
      const point=cur.d(EC.qrot(oq,sub(best.pt,cur.state.o)));
      sys.term(cur.indices,point.jac.map(v=>dot(best.normal,v)),-Math.max(best.amount,0),.002);
    }
  }
  function barriers(rig,s,B,other) {
    if (!B || !other?.B) return null;
    const localCaps=(r,bodies)=>new Map(bodies.filter(b=>r.feet.some(x=>x.li===b.li)).map(b=>[b.li,b.caps]));
    const own=localCaps(rig,B.bodies), theirs=localCaps(other.rig,other.B.bodies);
    const by=[];
    for(let f=s.l;f<=s.r;f++) {
      const p=Rig.pose(other.rig,other.ds.work,Math.min(f,other.ds.len-1)), world=[];
      for (const [li,caps] of theirs) for (const c of caps) {
        world.push({r:c.r,p:Rig.point(p,{li},c.p),q:Rig.point(p,{li},c.q)});
      }
      by[f]={own,world};
    }
    return by;
  }
  // 整段最小二乘。仅优化实际涉及的腿，预留前后过渡，工具区间之外的三个样本保持零修改。
  function solveBlock(ds,rig,s,tasks,out,options) {
    const {rootFit=false,height=.001,iterations=7}=options;
    const feet=options.barriers ? options.feet : [...new Set(tasks.map(g=>g.foot))];
    const js=[...new Set(feet.flatMap(foot=>foot.joints))];
    const cols=[...(rootFit?[0,1,2]:[]),...js.map(j=>j.col)];
    const joints=new Map(js.map(j=>[j.col,j]));
    const m=cols.length, n=s.b-s.a+1;
    if (!m) throw new Error('该部位缺少可动关节');
    const p=Rig.pose(rig,out,s.a);
    const indices=new Map(feet.map(foot=>[foot,[...(rootFit?[0,1,2]:[]),...foot.joints.map(j=>cols.indexOf(j.col))]]));
    const ground=Ground.scan(options.reference||ds,rig);
    const guarded=new Set(options.guarded?.joints.map(j=>j.col));
    for (let iter=0;iter<iterations;iter++) {
      const sys=new System(n*m,2*m+1);
      for (let i=0;i<n;i++) {
        const f=s.a+i;
        Rig.pose(rig,out,f,p);
        for (const foot of feet) {
          const g=tasks.find(t=>t.foot===foot && f>=t.l && f<=t.r);
          const other=options.barriers?.[f];
          if (!g && !other) continue;
          const idx=indices.get(foot).map(k=>i*m+k);
          const now=differential(p,foot,idx,rootFit);
          if (g) {
            constrain(sys,g,now,f===g.l?null:g.prev,height);
            // 选区收尾处仍在站定时，把脚的落点接回原来的位置，避免过渡帧产生二次滑移。
            if (g.kind==='auto' && (f===s.r && s.r<ds.len-1 || f===s.l && s.l>0 && g.r<s.r)) {
              const track=ground.feet[foot.id], original=track[f], sign=f===s.r?1:-1;
              const next=track[clamp(f+3*sign,0,ds.len-1)];
              if (original.slip<.004 && next.slip<.0025 && next.z<.035) {
                const v=now.d(original.local), ref=Rig.atLocal(original,original.local);
                for(let j=0;j<2;j++) sys.term(idx,v.jac.map(a=>a[j]),v.pt[j]-ref[j],.0015);
              }
            }
            g.prev=now;
          } else {
            // 摆动脚只在水平方向让开，保留原有离地高度。
            const v=now.d(now.state.local);
            sys.term(idx,v.jac.map(a=>a[2]),now.state.z-ground.feet[foot.id][f].z,.0025);
          }
          if (other) clearance(sys,foot,now,other);
        }
        for (let k=0;k<m;k++) {
          const col=cols[k], isRoot=col<3, id=i*m+k, o=f*ds.nc+col;
          const delta=j=>out[o-j*ds.nc]-ds.work[o-j*ds.nc];
          const d=delta(0), reg=isRoot ? .043 : .22;
          sys.term([id],[1],d,reg);
          sys.term([id],[1],0,reg*1.8);
          if (i) sys.term([id-m,id],[-1,1],d-delta(1),isRoot ? .009 : .048);
          if (i>=2) sys.term([id-2*m,id-m,id],[1,-2,1],d-2*delta(1)+delta(2),isRoot ? .0015 : .008);
          const edge=Math.min(s.a===0?Infinity:i,s.b===ds.len-1?Infinity:n-1-i);
          if (edge<3 && (f<s.l || f>s.r)) sys.term([id],[1],d,(isRoot ? .00005 : .0003)*(1+edge**3));
          if (guarded.has(col) && Math.abs(f-s.at)<=2) sys.term([id],[1],d,.00001);
          const j=joints.get(col);
          if (j?.limit && iter>0 && (out[o]<=j.limit[0]+1e-6 || out[o]>=j.limit[1]-1e-6))
            sys.term([id],[1],0,.0005);
        }
      }
      const dx=sys.solve();
      let large=0;
      for (let i=0;i<n;i++) for (let k=0;k<m;k++) {
        const col=cols[k], o=(s.a+i)*ds.nc+col, j=joints.get(col);
        const step=dx[i*m+k], max=j ? .22 : .046;
        const x=out[o]+clamp(step,-max,max)*(iter<3 ? .83 : .67);
        const v=guarded.has(col) && Math.abs(s.a+i-s.at)<=2 ? ds.work[o] : j?Rig.bounded(j,x,ds.work[o]):x;
        large=Math.max(large,Math.abs(v-out[o])); out[o]=v;
      }
      if (large<.00003) break;
    }
  }
  function solve(ds,rig,s,feet,options={}) {
    const {kind='auto',height=.001}=options;
    if (!feet.length || feet.some(x=>!x?.joints.length)) throw new Error('模型中没有可用的脚部关节链');
    // 平移身体后脚可能暂时悬空。按移动前的姿态判断支撑，求解仍从预览位置开始。
    const reference=options.reference||ds;
    const list=feet.flatMap(foot=>kind==='auto'?runs(reference,rig,s,foot,options.margin):[{foot,l:s.l,r:s.r}]);
    if (!list.length) return {work:ds.work,count:0,maxSlip:0,maxZ:0};
    const tasks=list.map(g=>task(reference,rig,g,kind,s.at));
    options={...options,feet,barriers:barriers(rig,s,options.B,options.avoid)};
    const work=ds.work.slice();
    // 使用小块重叠求解，限制长片段的临时内存。两侧窗函数拼接，避免分块边界产生折角。
    const size=Math.max(240,Math.floor(9000/(feet.length*6+3))), overlap=28;
    for (let a=s.a;a<=s.b;a+=size-overlap) {
      const b=Math.min(s.b,a+size-1);
      const goals=tasks.filter(g=>g.l<=b && g.r>=a).map(g=>({...g,l:Math.max(a,g.l),r:Math.min(b,g.r)}));
      // 长片段只复制重叠的帧。下一块没有支撑任务时同样淡出上一块的修正。
      const start=a*ds.nc, end=Math.min(b+1,a+overlap)*ds.nc;
      const prev=a===s.a ? null : work.slice(start,end);
      if (prev) work.set(ds.work.subarray(start,end),start);
      if (goals.length) solveBlock(ds,rig,{...s,a,b},goals,work,options);
      if (prev) for (let k=start;k<end;k++) {
        const t=Motion.ease((Math.floor(k/ds.nc)-a+1)/(overlap+1));
        work[k]=prev[k-start]+t*(work[k]-prev[k-start]);
      }
      if (b===s.b) break;
    }
    const after=Ground.scan({...ds,work},rig);
    let maxSlip=0, maxZ=0, sum=0, sum0=0, n=0;
    for (const g of tasks) {
      const track=after.feet[g.foot.id], before=Ground.scan(ds,rig).feet[g.foot.id];
      for (let f=g.l;f<=g.r;f++) {
        const a=track[f];
        maxZ=Math.max(maxZ,Math.abs(a.z-height));
        if (f>g.l) {
          sum0+=before[f].slip; sum+=a.slip; n++;
          if (kind==='auto') maxSlip=Math.max(maxSlip,a.slip);
        }
        if (kind!=='auto') {
          const v=sub(Rig.atLocal(a,g.local),g.center);
          maxSlip=Math.max(maxSlip,Math.hypot(v[0],v[1]));
        }
      }
    }
    return {work,count:tasks.length,maxSlip,maxZ,avg:sum/(n||1),avg0:sum0/(n||1)};
  }
  return { runs, solve, System };
});
