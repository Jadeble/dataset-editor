// 按区间处理整条动作。输入只读，返回新的 Float64Array，算完才允许并入工作层。
(function (root, factory) {
  if (typeof module !== 'undefined') module.exports = factory(require('./core.js'),require('./rig.js'));
  else root.Motion = factory(root.EC,root.Rig);
})(globalThis, (EC,Rig) => {
  'use strict';
  const { add,sub,mul,dot,norm,clamp,up } = Rig.V;
  const ease = t => t<=0 ? 0 : t>=1 ? 1 : t*t*(3-2*t);
  const lerp = (a,b,t) => a+(b-a)*t;
  const row = (ds,arr,f) => arr.subarray(f*ds.nc,(f+1)*ds.nc);
  function band(ds,l,r,pre=0,post=0,at=l) {
    if (![l,r,pre,post,at].every(Number.isInteger) || l<0 || r>=ds.len || l>r || pre<0 || post<0 || at<0 || at>=ds.len)
      throw new Error(ds.rid + ' 的区间无效，可用帧为 0–' + (ds.len-1));
    return { a:Math.max(0,l-pre), b:Math.min(ds.len-1,r+post), l,r,pre,post,at };
  }
  const weight = (s,f) => f<s.l ? ease(1-(s.l-f)/(s.pre+1)) : f>s.r ? ease(1-(f-s.r)/(s.post+1)) : 1;
  function qblend(a,b,t) {
    const d = EC.qlog(EC.qmul(b,EC.qconj(a)));
    return EC.qnorm(EC.qmul(EC.qexp(mul(d,t)),a));
  }
  const entries = (rig,kind) => {
    const all = rig.M.revolute.map(j=>j.col);
    if (/^col-\d+$/.test(kind)) {
      const col=Number(kind.slice(4));
      return col<3 || all.includes(col) ? [col] : [];
    }
    if (kind==='all') return [0,1,2,'rot',...all];
    if (kind==='pose') return ['rot',...all];
    if (kind==='joints') return all;
    if (kind==='root') return [0,1,2,'rot'];
    if (kind==='position') return [0,1,2];
    if (kind==='rotation') return ['rot'];
    if (kind==='upper' || kind==='upperPose') {
      const legs = new Set(rig.feet.flatMap(part=>part.joints.map(j=>j.col)));
      const list = all.filter(k=>!legs.has(k));
      return kind==='upper' ? list : ['rot',...list];
    }
    if (kind==='torso') return rig.M.revolute.filter(j=>/waist|head|neck|torso/i.test(j.name)).map(j=>j.col);
    if (rig.parts[kind]?.joints.length) return rig.parts[kind].joints.map(j=>j.col);
    return [];
  };
  // 整体移动或绕指定竖轴旋转。xy 可使用按步态分配的过渡，z 始终按时间过渡。
  function move(ds,s,xyz,yaw=0,travel=null,pivot=null) {
    const out=ds.work.slice();
    for (let f=s.a; f<=s.b; f++) {
      const w=weight(s,f), t=travel ? travel[f] : w, o=f*ds.nc;
      if (yaw) {
        const q = EC.qaxis(up,yaw*t);
        out.set(EC.qnorm(EC.qmul(q,EC.getQ(out,f,ds.nc))),o+3);
        if (pivot) {
          const d = EC.qrot(q,[out[o]-pivot[0],out[o+1]-pivot[1],0]);
          out[o]=pivot[0]+d[0]; out[o+1]=pivot[1]+d[1];
        }
      }
      out[o]+=xyz[0]*t; out[o+1]+=xyz[1]*t; out[o+2]+=xyz[2]*w;
    }
    return out;
  }
  // 用关键姿态上的解，平滑传播关节差值。避免在运动段逐帧求解造成肘膝跳支。
  function spread(ds,s,joints,solved) {
    const out=ds.work.slice(), source=row(ds,ds.work,s.at);
    for (let f=s.a; f<=s.b; f++) {
      const w=weight(s,f);
      for (const j of joints) {
        const i=f*ds.nc+j.col;
        out[i]=Rig.bounded(j,out[i]+w*(solved[j.col]-source[j.col]),out[i]);
      }
    }
    return out;
  }
  function reach(ds,rig,s,part,delta,keepAngle=false) {
    const source=row(ds,ds.work,s.at).slice(), start=Rig.point(Rig.pose(rig,source,0),part);
    const target=add(start,delta);
    const solved=Rig.ik(rig,source,part,target,{orient:keepAngle ? .27 : .018});
    return { work:spread(ds,s,part.joints,source), error:solved.error, target, pos:solved.pos };
  }
  // 使用梯形速度积分。变速段两端回到 1 倍速，即便压缩很大也保持严格单调。
  function clock(ds,from,to,a,b,before=0,after=0) {
    if (![a,b,from,to,before,after].every(Number.isInteger) || a<0 || b>=ds.len || before<0 || after<0 ||
        Math.min(from,to)-before<=a || Math.max(from,to)+after>=b)
      throw new Error('需在原帧和目标帧的两侧留出过渡帧，请扩大变速区间或缩短保速段');
    const delta=to-from, l=to-before, r=to+after;
    function ramp(t,w,compression) {
      const k=clamp((1-compression/w)*.8,.00001,.5);
      return (t<k ? t*t/(2*k) : t>1-k ? 1-k-(1-t)**2/(2*k) : t-k/2)/(1-k);
    }
    const times=new Float64Array(ds.len);
    let vmin=1,vmax=1;
    for (let f=0;f<ds.len;f++) {
      const w=f<=a || f>=b ? 0 : f<l ? ramp((f-a)/(l-a),l-a,delta) : f>r ? ramp((b-f)/(b-r),b-r,-delta) : 1;
      times[f]=f-delta*w;
      if (f) { vmin=Math.min(vmin,times[f]-times[f-1]); vmax=Math.max(vmax,times[f]-times[f-1]); }
    }
    if (vmin<=0) throw new Error('该区间太短，无法保持时间顺序');
    // 把已有手动关键帧迁移到最接近的输出帧。
    const remap = f => {
      if (f<=a || f>=b) return f;
      let lo=a, hi=b;
      while (lo+1<hi) { const m=(lo+hi)>>1; if (times[m]<f) lo=m; else hi=m; }
      return f-times[lo]<times[hi]-f ? lo : hi;
    };
    return { times,remap,vmin,vmax,a,b,from,to };
  }
  const tangent = (a,b) => a*b<=0 ? 0 : 2*a*b/(a+b);
  function retime(ds,timing) {
    const { a,b,times }=timing, nc=ds.nc, x=ds.work, out=x.slice();
    for (let f=a+1;f<b;f++) {
      const t=times[f], i=Math.floor(t), h=t-i, o=f*nc;
      if (h===0) out.set(row(ds,x,i),o);
      else {
        const h2=h*h, h3=h*h2;
        for (let k=0;k<nc;k++) {
          if (k>=3 && k<=6) continue;
          const j=i*nc+k, v=x[j], d=x[j+nc]-v;
          const u=i?tangent(v-x[j-nc],d):d, w=i+2<ds.len?tangent(d,x[j+2*nc]-x[j+nc]):d;
          out[o+k]=v+d*(3*h2-2*h3)+u*(h3-2*h2+h)+w*(h3-h2);
        }
        out.set(qblend(EC.getQ(x,i,nc),EC.getQ(x,i+1,nc),h),o+3);
      }
      const q=EC.getQ(out,f,nc), prev=EC.getQ(out,f-1,nc);
      if (q.reduce((s,v,i)=>s+v*prev[i],0)<0) out.set(q.map(v=>-v),o+3);
    }
    return out;
  }
  // 借用另一帧或一段动作。默认不改世界位置，按 URDF 关节名映射。
  function blend(ds,rig,s,source,center,keys,strength=1,track=true) {
    if (!keys.length) throw new Error('没有可用关节');
    const low=center+(track?s.a-s.at:0), high=center+(track?s.b-s.at:0);
    if (!Number.isInteger(center) || low<0 || high>=source.len)
      throw new Error('参考区间超出 0–'+(source.len-1)+'，可缩短过渡或改为单帧姿态');
    if (strength<=0 || strength>1) throw new Error('混合比例应大于 0 且不超过 100%');
    const out=ds.work.slice(), cols=new Map();
    for (const j of rig.M.revolute) {
      if (!keys.includes(j.col)) continue;
      const col=source.names ? source.names.indexOf(j.name)+7 : j.col;
      if (col<7 || col>=source.nc) throw new Error('参考数据缺少关节 '+j.name);
      cols.set(j.col,{j,col});
    }
    for (let f=s.a;f<=s.b;f++) {
      const t=center+(track?f-s.at:0), w=weight(s,f)*strength, o=f*ds.nc;
      for (const k of keys) {
        if (k==='rot') out.set(qblend(EC.getQ(out,f,ds.nc),EC.getQ(source.work,t,source.nc),w),o+3);
        else {
          const c=cols.get(k), v=lerp(out[o+k],source.work[t*source.nc+(c?.col??k)],w);
          out[o+k]=c?Rig.bounded(c.j,v,out[o+k]):v;
        }
      }
    }
    return out;
  }
  // 高斯低通。四元数在局部切空间里求平均，避免 q / -q 抵消。
  function filter(ds,s,keys,radius=3,strength=1) {
    if (!keys.length) throw new Error('没有可用关节');
    if (!Number.isInteger(radius) || radius<1 || radius>60) throw new Error('滤波半径应在 1–60 帧');
    const nc=ds.nc, out=ds.work.slice(), x=ds.work;
    const kernel=Array.from({length:radius+1},(_,i)=>Math.exp(-.5*(2*i/radius)**2));
    for (let f=s.a;f<=s.b;f++) {
      const o=f*nc, lo=Math.max(0,f-radius), hi=Math.min(ds.len-1,f+radius), w=weight(s,f)*strength;
      let total=0;
      for (let t=lo;t<=hi;t++) total+=kernel[Math.abs(t-f)];
      for (const k of keys) {
        if (k==='rot') {
          const q=EC.getQ(x,f,nc), qi=EC.qconj(q);
          let d=[0,0,0];
          for (let t=lo;t<=hi;t++) d=add(d,mul(EC.qlog(EC.qmul(EC.getQ(x,t,nc),qi)),kernel[Math.abs(t-f)]));
          out.set(EC.qnorm(EC.qmul(EC.qexp(mul(d,w/total)),q)),o+3);
        } else {
          let v=0;
          for (let t=lo;t<=hi;t++) v+=kernel[Math.abs(t-f)]*x[t*nc+k];
          out[o+k]=lerp(out[o+k],v/total,w);
        }
      }
    }
    return out;
  }
  return { band, weight, ease, row, qblend, entries, move, spread, reach, clock, retime, blend, filter };
});
