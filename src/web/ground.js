// 网格离地高度、步态感知的水平过渡、支撑脚锁定和质量检查。
(function (root, factory) {
  if (typeof module !== 'undefined') module.exports = factory(require('./core.js'),require('./rig.js'),require('./motion.js'));
  else root.Ground = factory(root.EC,root.Rig,root.Motion);
})(globalThis, (EC,Rig,Motion) => {
  'use strict';
  const { add,sub,mul,clamp } = Rig.V;
  const { ease,weight } = Motion;
  const cache = new WeakMap();
  function quantile(xs,t) {
    if (!xs.length) return 0;
    const a=Float64Array.from(xs).sort();
    return a[Math.round((a.length-1)*t)];
  }
  // 比较连续两帧同一个脚底材料点。直接相减两帧的最低点会把脚跟换脚尖误报成滑步。
  function slip(a,b) {
    const local=mul(add(a.local,b.local),.5);
    const d=sub(Rig.atLocal(a,local),Rig.atLocal(b,local));
    return Math.hypot(d[0],d[1]);
  }
  function scan(ds,rig) {
    const hit=cache.get(ds.work);
    if (hit && hit.rig===rig) return hit;
    if (!rig.meshes.length) throw new Error('模型中没有可用于测量的网格');
    const n=ds.len, feet={}, z=new Float64Array(n), low=new Float64Array(n);
    const p=Rig.pose(rig,ds.work,0);
    for (const foot of rig.feet) feet[foot.id]=[];
    for (let f=0; f<n; f++) {
      Rig.pose(rig,ds.work,f,p);
      let h=Infinity;
      for (const foot of rig.feet) {
        const a=feet[foot.id], s=Rig.sole(p,foot);
        s.slip=f?slip(s,a[f-1]):0; a.push(s);
        h=Math.min(h,s.z);
      }
      z[f]=Rig.lowest(p,rig,h);
      low[f]=h;
    }
    const data={ rig,feet,z,low,base:quantile(z,.25) };
    cache.set(ds.work,data);
    return data;
  }
  function segments(flags,min=1) {
    const out=[];
    for (let i=0;i<flags.length;) {
      if (!flags[i]) { i++; continue; }
      const a=i++;
      while (flags[i]) i++;
      if (i-a>=min) out.push([a,i-1]);
    }
    return out;
  }
  // 离地事件需由低位上升，并且连着多帧腾空。取上升沿较低的那一帧供改时使用。
  function takeoff(data,at,lo,hi) {
    if (!data.rig.feet.length) return null;
    const {z,base}=data, candidates=[];
    const threshold=clamp(base,-.2,.2)+.055;
    for (const [a,b] of segments(z.map(x=>+(x>threshold)),4)) {
      if (a===0 || a<lo || a>hi || Math.max(...z.subarray(a,Math.min(b+1,a+14)))<threshold+.04) continue;
      let start=a;
      while (start>Math.max(lo,1,a-4) && z[start-1]>base+.005 && z[start-1]-z[start-2]>.012) start--;
      candidates.push(start);
    }
    return candidates.sort((a,b)=>Math.abs(a-at)-Math.abs(b-at))[0]??null;
  }
  // 最小化带权拟合误差 + 一阶、二阶差分。五对角 LDLᵀ 求解，单次复杂度 O(帧数)。
  // 腾空帧没有贴地目标，由起落两边的修正量平滑跨过。
  function curve(target,w,first=.45,second=8) {
    const n=target.length, d=new Float64Array(n), a=new Float64Array(n), b=new Float64Array(n), y=new Float64Array(n);
    for (let i=0;i<n;i++) {
      d[i]+=w[i]+1e-7; y[i]=target[i]*w[i];
      if (i) { d[i-1]+=first; d[i]+=first; a[i]-=first; }
      if (i>1) {
        d[i-2]+=second; d[i-1]+=4*second; d[i]+=second;
        a[i-1]-=2*second; a[i]-=2*second; b[i]+=second;
      }
    }
    for (let i=0;i<n;i++) {
      if (i>1) {
        b[i]/=d[i-2]; a[i]-=b[i]*a[i-1]*d[i-2];
        d[i]-=b[i]**2*d[i-2]; y[i]-=b[i]*y[i-2];
      }
      if (i) { a[i]/=d[i-1]; d[i]-=a[i]**2*d[i-1]; y[i]-=a[i]*y[i-1]; }
    }
    for (let i=n-1;i>=0;i--) y[i]=y[i]/d[i]-(i+1<n?a[i+1]*y[i+1]:0)-(i+2<n?b[i+2]*y[i+2]:0);
    return y;
  }
  function floor(ds,rig,s,mode='fit',height=.001) {
    const {z,base}=scan(ds,rig), h=z.subarray(s.l,s.r+1);
    const ground=mode==='frame'?z[s.at]:quantile(h,.25);
    const offset=height-ground, out=ds.work.slice();
    let count=0;
    if (mode==='fit') {
      const n=s.b-s.a+1, target=new Float64Array(n), w=new Float64Array(n);
      const normal=Math.min(base,ground);
      for (let i=0;i<n;i++) {
        const f=i+s.a, y=z[f], dist=y-normal;
        const speed=Math.abs(z[Math.min(ds.len-1,f+1)]-z[Math.max(0,f-1)])*.5;
        const trust=ease((.091-dist)/.055)*Math.max(ease((.045-speed)/.034),ease((.025-dist)/.03));
        w[i]=trust+.0003;
        target[i]=trust>.005?height-y:height-normal;
        if (trust>.2 && f>=s.l && f<=s.r) count++;
      }
      if (!count) throw new Error(ds.rid+' 区间内没有明显支撑，可扩大范围或用当前帧校准');
      const offsets=curve(target,w);
      // 用宽度有限的平滑抬升消除剩余穿地，避免逐帧 max 截断产生折角。
      const deficits=Array.from(offsets,(x,i)=>[height-z[s.a+i]-x,i]).filter(x=>x[0]>0).sort((a,b)=>b[0]-a[0]);
      for (const [,i] of deficits) {
        const rise=height-z[s.a+i]-offsets[i];
        if (rise<=.0001) continue;
        for (let j=Math.max(0,i-4);j<=Math.min(n-1,i+4);j++) offsets[j]+=rise*ease(1-Math.abs(i-j)/5);
      }
      for (let f=s.a; f<=s.b; f++) out[f*ds.nc+2]+=weight(s,f)*offsets[f-s.a];
    } else {
      for (let f=s.a; f<=s.b; f++) out[f*ds.nc+2]+=weight(s,f)*offset;
    }
    return {work:out,count,offset:out[s.at*ds.nc+2]-ds.work[s.at*ds.nc+2]};
  }
  // 优先在腾空时改变落点。没有腾空则按换步与单支撑分配，站定不动时告知用户。
  function travel(ds,rig,s) {
    const { z,feet,base }=scan(ds,rig), profile=new Float64Array(ds.len), modes=[];
    profile.fill(1,s.l,s.r+1);
    function side(a,b,reverse) {
      if (b<=a) return;
      const dt=b-a, lifted=[];
      for (let f=a; f<=b; f++) lifted.push(z[f]>base+.075);
      const air=segments(lifted,5).sort((x,y)=>(y[1]-y[0])-(x[1]-x[0]))[0];
      const use=(f,t)=>{profile[f]=reverse?1-t:t;};
      if (air) {
        const l=Math.max(0,air[0]-2), r=Math.min(dt,air[1]+2);
        for (let i=0;i<=dt;i++) use(a+i,ease((i-l)/(r-l)));
        modes.push({mode:'腾空',a:a+l,b:a+r});
        return;
      }
      const velocity=[0];
      let sum=0;
      for (let f=a+1;f<=b;f++) {
        const samples=Object.values(feet).map(ar=>ar[f]);
        const height=Math.max(0,...samples.map(x=>x.z-base)), v=Math.max(0,...samples.map(x=>x.slip));
        const step=ease((height-.025)/.09)*Math.max(.05,ease((v-.001)/.022));
        sum+=step; velocity.push(sum);
      }
      const stepping=sum>Math.max(1,dt*.035);
      for (let i=0;i<=dt;i++) use(a+i,ease(stepping?velocity[i]/sum:i/dt));
      modes.push({mode:stepping?'换步':'无换步',a,b});
    }
    side(s.a,s.l,false); side(s.r,s.b,true);
    return { profile,modes };
  }
  return { scan, quantile, slip, segments, takeoff, floor, travel, curve };
});
