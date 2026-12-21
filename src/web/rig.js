// 连杆局部坐标、网格支撑点与单条运动链的逆解。与 Three 场景、CSV 保存层无关。
(function (root, factory) {
  if (typeof module !== 'undefined') module.exports = factory(require('./core.js'));
  else root.Rig = factory(root.EC);
})(globalThis, EC => {
  'use strict';
  const add = (a,b) => [a[0]+b[0], a[1]+b[1], a[2]+b[2]];
  const sub = (a,b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
  const mul = (a,t) => [a[0]*t, a[1]*t, a[2]*t];
  const dot = (a,b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  const cross = (a,b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
  const norm = a => Math.hypot(...a);
  const unit = a => mul(a,1/(norm(a)||1));
  const clamp = (x,a,b) => Math.min(b,Math.max(a,x));
  const zero = [0,0,0], up = [0,0,1];
  const V = { add, sub, mul, dot, cross, norm, unit, clamp, up, zero };
  const pos = (p,i) => [p.P[i*3],p.P[i*3+1],p.P[i*3+2]];
  const quat = (p,i) => [p.Q[i*4],p.Q[i*4+1],p.Q[i*4+2],p.Q[i*4+3]];
  const point = (p,part,local = part.local) => add(pos(p,part.li),EC.qrot(quat(p,part.li),local));
  function pose(rig,arr,f,into) {
    const { M } = rig, p = into || { P: new Float64Array(M.nL*3), Q: new Float64Array(M.nL*4) };
    EC.fk(M,arr,f,p.P,p.Q);
    return p;
  }
  function mesh(vertices) {
    const xyz = new Float32Array(vertices.length*3), lo = [Infinity,Infinity,Infinity], hi = lo.map(x => -x);
    for (let i=0; i<vertices.length; i++) for (let j=0; j<3; j++) {
      const v = vertices[i][j];
      xyz[i*3+j] = v; lo[j] = Math.min(v,lo[j]); hi[j] = Math.max(v,hi[j]);
    }
    const mid = mul(add(lo,hi),.5);
    return { xyz, lo, hi, mid, radius: norm(sub(hi,lo))*.5 };
  }
  // 沿任意方向对实际网格取极值，返回局部点。脚尖翘起时最低点会换到后跟。
  function support(g,dir) {
    const v = g.xyz, x = dir[0], y = dir[1], z = dir[2];
    let idx = 0, best = Infinity;
    for (let i=0; i<v.length; i+=3) {
      const d = v[i]*x + v[i+1]*y + v[i+2]*z;
      if (d < best) { best = d; idx = i; }
    }
    return { d: best, v: [v[idx],v[idx+1],v[idx+2]] };
  }
  function sole(p,part) {
    const q = quat(p,part.li), o = pos(p,part.li);
    const x = support(part.g,EC.qrot(EC.qconj(q),up));
    return { z: o[2]+x.d, local: x.v, o, q };
  }
  const atLocal = (s,local) => add(s.o,EC.qrot(s.q,local));
  function lowest(p,rig,initial = Infinity) {
    let z = initial;
    for (const g of rig.meshes) {
      const q = quat(p,g.li), h = p.P[g.li*3+2];
      if (h + EC.qrot(q,g.mid)[2] - g.radius >= z) continue;
      z = Math.min(z,h + support(g,EC.qrot(EC.qconj(q),up)).d);
    }
    return z;
  }
  function chain(M,li) {
    const out = [];
    for (let l=li; l>=0 && l!==M.rootIdx; l=M.parentOf[l]) {
      const j = M.jointOf[l];
      if (j?.col !== undefined) out.unshift(j);
    }
    return out;
  }
  function build(M,verts) {
    const meshes = [], parts = {}, surfaces = {};
    const byLink = M.linkNames.map((name,li) => {
      if (!verts[name]?.length) return null;
      const g = { ...mesh(verts[name]), li };
      meshes.push(g);
      return g;
    });
    const find = choices => {
      for (const name of choices) {
        const i = typeof name === 'string' ? M.li[name] : M.linkNames.findIndex((l,k) => byLink[k] && name.test(l));
        if (byLink[i]) return i;
      }
      return -1;
    };
    const put = (id,name,li,kind,local,normal) => {
      if (li<0) return;
      const g = byLink[li];
      let joints = chain(M,li);
      const first = joints.findIndex(j => /shoulder|upper_arm|hip|thigh/i.test(j.name));
      if (first>0) joints = joints.slice(first); // 拖手臂时不带动腰部和另一只手
      const obj = { id, name, li, kind, local: local || g?.mid || zero, normal, g, joints };
      (kind==='surface' ? surfaces : parts)[id] = obj;
      return obj;
    };
    put('root','整体',M.rootIdx,'root',zero);
    for (const [side,s] of [['left','左'],['right','右']]) {
      const sideRe = words => new RegExp('^('+side+'|'+side[0]+'_).*('+words+')','i');
      const foot = find([side+'_ankle_roll_link',side+'_foot_link',sideRe('foot|ankle_roll|ankle')]);
      const hand = find([side+'_hand_link',side+'_wrist_yaw_link',side+'_palm_link',sideRe('hand|palm|wrist|forearm')]);
      for (const [li,key,title] of [[foot,'Foot','脚'],[hand,'Hand','手']]) {
        if (li<0) continue;
        const { lo,hi,mid } = byLink[li], at = mid.slice();
        if (key==='Foot') at[2] = lo[2] + .25*(hi[2]-lo[2]);
        else {
          const d = sub(hi,lo), k = d.indexOf(Math.max(...d));
          at[k] += Math.sign(at[k]) * d[k]*.25;
        }
        put(side+key,s+title,li,key==='Foot'?'foot':'hand',at);
      }
    }
    const torso = find(['torso_link','chest_link',/torso|chest|trunk/i]);
    function face(id,name,li,axis,sign,fraction) {
      if (li<0) return;
      const { lo,hi,mid,xyz } = byLink[li], c = mid.slice(), n = [0,0,0];
      n[axis] = sign;
      if (fraction !== undefined) c[2] = lo[2] + fraction*(hi[2]-lo[2]);
      // 在所选横截面附近找外表面。稀疏的方块网格回退到该面的包围盒。
      let best = -Infinity;
      for (let i=0; i<xyz.length; i+=3) {
        const a=(axis+1)%3, b=(axis+2)%3;
        const d=(xyz[i+a]-c[a])**2+(xyz[i+b]-c[b])**2;
        if (d < .04**2) best = Math.max(best,xyz[i+axis]*sign);
      }
      c[axis] = isFinite(best) ? best*sign : sign<0 ? lo[axis] : hi[axis];
      put(id,name,li,'surface',c,n);
    }
    face('back','背部',torso,0,-1,.52);
    face('chest','胸前',torso,0,1,.52);
    face('leftSide','躯干左侧',torso,1,1,.47);
    face('rightSide','躯干右侧',torso,1,-1,.47);
    if (byLink[M.rootIdx]) face('pelvis','骨盆后侧',M.rootIdx,0,-1);
    const head = find(['head_yaw_link','head_link',/head/i]);
    face('head','头部前侧',head,0,1);
    for (const part of Object.values(parts)) if (part.kind!=='root') {
      const { g } = part, d = sub(g.hi,g.lo), i = d.indexOf(Math.max(...d));
      face(part.id,part.name,part.li,i,Math.sign(g.mid[i]) || 1);
    }
    const feet = Object.values(parts).filter(p => p.kind==='foot');
    return { M, parts, surfaces, meshes, byLink, feet };
  }
  function picked(rig,li,local,normal) {
    if (!rig.byLink[li]) throw new Error('所选连杆没有网格');
    return { id:'picked', name:'拾取点', li, kind:'surface', g:rig.byLink[li], local, normal:unit(normal) };
  }
  // 以目标点外法线为准，求源部位中心的应到位置，穿入为正，留距为负。
  // 对位时同时消除切平面上的偏差，不能仅用两点距离或单轴穿入判断接触。
  function contact(p,part,targetPose,surface,depth=0,offset=zero) {
    const q = quat(targetPose,surface.li), n = EC.qrot(q,surface.normal);
    const target = point(targetPose,surface,add(surface.local,offset));
    const center = point(p,part), delta = sub(center,target);
    const localN = EC.qrot(EC.qconj(quat(p,part.li)),n), s = support(part.g,localN);
    const radius = dot(part.local,localN)-s.d, desired = add(target,mul(n,radius-depth));
    const lateral = sub(delta,mul(n,dot(delta,n)));
    return { n,target,center,desired,delta:sub(desired,center),depth:radius-dot(delta,n),
      lateral:norm(lateral), tip:point(p,part,s.v), error:norm(sub(desired,center)) };
  }
  // 小型正定线性系统，Cholesky 原地分解。
  function solve(A,b,n) {
    for (let i=0; i<n; i++) {
      for (let j=0; j<=i; j++) {
        let v=A[i*n+j];
        for (let k=0; k<j; k++) v-=A[i*n+k]*A[j*n+k];
        A[i*n+j] = i===j ? Math.sqrt(Math.max(1e-14,v)) : v/A[j*n+j];
      }
      for (let j=0; j<i; j++) b[i]-=A[i*n+j]*b[j];
      b[i]/=A[i*n+i];
    }
    for (let i=n-1; i>=0; i--) {
      for (let j=i+1; j<n; j++) b[i]-=A[j*n+i]*b[j];
      b[i]/=A[i*n+i];
    }
    return b;
  }
  const bounded = (j,x,ref) => j.limit ? clamp(x,Math.min(ref,j.limit[0]),Math.max(ref,j.limit[1])) : x;
  // 阻尼最小二乘。目标点以米计，orient 是姿态误差相当的力臂（米）。
  // 只解手/脚到同侧肩/髋，限位按 URDF，原数据已越界的关节不允许越界更多。
  function ik(rig,row,part,target,options={}) {
    const { joints } = part, m = joints.length, local = options.local || part.local;
    if (!m) throw new Error('这个部位没有可动关节');
    const ref = options.ref || row.slice(), p = pose(rig,row,0);
    const desiredQ = options.q || quat(p,part.li), orient = options.orient ?? .035;
    const bias = options.bias ?? .006, weights = options.weights || [1,1,1];
    const A = new Float64Array(m*m), b = new Float64Array(m), axes = [], J = [];
    const tip = () => point(p,part,local);
    const weighted = v => v.map((x,i)=>x*weights[i]);
    const angle = () => EC.qlog(EC.qmul(desiredQ,EC.qconj(quat(p,part.li))));
    const score = () => {
      const e = weighted(sub(target,tip())), r = angle();
      let v = dot(e,e)+orient**2*dot(r,r);
      for (const j of joints) v+=bias**2*(row[j.col]-ref[j.col])**2;
      return v;
    };
    let best = score(), damping = .022;
    for (let it=0; it<(options.steps??26); it++) {
      const current=tip(), error=weighted(sub(target,current)), r=angle();
      if (norm(error)<.00008 && (!orient || norm(r)<.003)) break;
      for (let i=0; i<m; i++) {
        const j=joints[i], axis=EC.qrot(quat(p,j.child),j.axis);
        axes[i]=axis;
        J[i]=weighted(cross(axis,sub(current,pos(p,j.child))));
        b[i]=dot(J[i],error) + orient**2*dot(axis,r) - bias**2*(row[j.col]-ref[j.col]);
        for (let k=0; k<=i; k++) A[i*m+k]=dot(J[i],J[k])+orient**2*dot(axis,axes[k]);
        A[i*m+i]+=damping*damping+bias*bias;
      }
      solve(A,b,m);
      // 完全伸直的腿向上收时，一阶雅可比的竖直分量为 0，先给膝盖一个小的弯曲方向。
      if (it===0 && Math.hypot(...b)<.001 && norm(error)>.002) {
        const i=joints.findIndex(j=>/knee|elbow/i.test(j.name));
        if (i>0 && dot(sub(current,pos(p,joints[0].child)),error)<0) {
          b[i]=.10; b[0]=-.05;
          const pitch=joints.findIndex(j=>/ankle_pitch/.test(j.name));
          if (pitch>0) b[pitch]=-.05;
        }
      }
      const scale = Math.min(1,.22/Math.max(1e-9,...Array.from(b,Math.abs)));
      const before = joints.map(j => row[j.col]);
      for (let i=0; i<m; i++) {
        const j=joints[i];
        row[j.col]=bounded(j,before[i]+b[i]*scale,ref[j.col]);
      }
      pose(rig,row,0,p);
      const v = score();
      if (v<best-1e-13) { best=v; damping=Math.max(.002,damping*.7); }
      else {
        for (let i=0;i<m;i++) row[joints[i].col]=before[i];
        pose(rig,row,0,p);
        if ((damping*=3)>.8 || Math.hypot(...b)<.00001) break;
      }
    }
    return { p, pos:tip(), error:norm(sub(target,tip())) };
  }
  return { V, build, picked, pose, pos, quat, point, sole, atLocal, lowest, contact, bounded, ik };
});
