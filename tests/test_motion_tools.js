// 可复现的小型关节树，无需读取用户场景。node tests/test_motion_tools.js
'use strict';
const assert = require('node:assert/strict');
const EC = require('../src/web/core.js');
const Edit = require('../src/web/edit_stack.js');
const Rig = require('../src/web/rig.js');
const Motion = require('../src/web/motion.js');
const Ground = require('../src/web/ground.js');
const Support = require('../src/web/support.js');
const Trajectory = require('../src/web/trajectory.js');
const Contact = require('../src/web/contact.js');
const Avoid = require('../src/web/avoid.js');
const Quality = require('../src/web/quality.js');

const close = (x,y,tol=1e-7) => assert.ok(Math.abs(x-y)<tol, x+' ≠ '+y);
const same = (a,b,tol=1e-7) => {assert.equal(a.length,b.length); for(let i=0;i<a.length;i++) close(a[i],b[i],tol);};
const span = (ds,f=50,pre=10,post=10) => Motion.band(ds,f,f,pre,post);
const Z=[0,0,1], Y=[0,1,0], X=[1,0,0], O=[0,0,0];
function box(lo,hi) {
  const v=[];
  for (let k=0;k<8;k++) v.push(lo.map((x,i)=>k & (1<<i) ? hi[i]:x));
  return v;
}
const links={pelvis:{}}, joints=[], verts={pelvis:box([-.06,-.08,-.08],[.06,.08,.08])};
function joint(parent,child,name,xyz,axis,limit=[-2.4,2.4]) {
  links[child]={};
  joints.push({name,type:'revolute',parent,child,col:7+joints.length,xyz,rpy:O,axis,limit});
}
joint('pelvis','torso_link','waist_yaw_joint',[0,0,.08],Z);
verts.torso_link=box([-.1,-.14,0],[.1,.14,.4]);
for(const side of ['left','right']) {
  const dir=side==='left'?1:-1;
  const hip=side+'_hip_pitch_link', roll=side+'_hip_roll_link', knee=side+'_knee_link', foot=side+'_ankle_roll_link';
  joint('pelvis',hip,side+'_hip_pitch_joint',[0,.1*dir,0],Y);
  joint(hip,roll,side+'_hip_roll_joint',O,X,[-.8,.8]);
  joint(roll,knee,side+'_knee_joint',[0,0,-.46],Y,[-.05,2.2]);
  joint(knee,foot,side+'_ankle_pitch_joint',[0,0,-.46],Y,[-1,1]);
  verts[foot]=box([-.1,-.05,-.05],[.16,.05,.03]);
  const shoulder=side+'_shoulder_pitch_link',elbow=side+'_elbow_link',hand=side+'_wrist_yaw_link';
  joint('torso_link',shoulder,side+'_shoulder_pitch_joint',[0,.23*dir,.31],Y);
  joint(shoulder,elbow,side+'_elbow_joint',[0,0,-.27],Y);
  joint(elbow,hand,side+'_wrist_yaw_joint',[0,0,-.24],Z);
  verts[hand]=box([-.05,-.04,-.08],[.06,.04,.02]);
}
const nc=7+joints.length, M=EC.buildModel({root:'pelvis',joints,links,nc}), rig=Rig.build(M,verts);
const {leftFoot,rightFoot,rightHand}=rig.parts;
const arm=rightHand.joints, leg=leftFoot.joints;
function blank(rid='A',len=101) {
  const x=new Float64Array(nc*len);
  for (let f=0;f<len;f++) {x[f*nc+2]=.97; x[f*nc+6]=1;}
  return {rid,nc,len,work:x,saved:x,orig:x,edits:new Map(),stage:null};
}
const checkLimits = (ds,work) => {
  Edit.validate(ds,work);
  for(let f=0;f<ds.len;f++) for(const j of M.revolute) {
    const x=work[f*nc+j.col];
    assert.ok(x>=j.limit[0]-1e-7 && x<=j.limit[1]+1e-7);
  }
};
function sameOutside(ds,work,s) {
  assert.deepEqual(ds.work.subarray(0,s.a*nc),work.subarray(0,s.a*nc));
  assert.deepEqual(ds.work.subarray((s.b+1)*nc),work.subarray((s.b+1)*nc));
}

function testRig() {
  const ds=blank(), original=ds.work.slice(), s=span(ds);
  const p=Rig.pose(rig,ds.work,0);
  assert.equal(arm.length,3);
  assert.ok(arm.every(j=>!j.name.includes('waist')));
  assert.equal(leg.length,4);
  close(Rig.sole(p,leftFoot).z,0);
  close(Rig.lowest(p,rig),0);
  const next=Motion.move(ds,s,[.1,-.2,.3],Math.PI/2);
  sameOutside(ds,next,s); same(next.subarray(50*nc,50*nc+3),[.1,-.2,1.27]);
  same(EC.qrot(EC.getQ(next,50,nc),X),Y);
  const reach=Motion.reach(ds,rig,s,rightHand,[.08,0,.03]);
  assert.ok(reach.error<.005,'手部目标可达');
  sameOutside(ds,reach.work,s);
  for (let i=0;i<reach.work.length;i++) if (!arm.some(j=>j.col===i%nc)) assert.equal(reach.work[i],ds.work[i]);
  const impossible=Motion.reach(ds,rig,s,leftFoot,[0,3,0]);
  assert.ok(impossible.error>1);
  checkLimits(ds,impossible.work);
  assert.deepEqual(ds.work,original);
  const picked=Rig.picked(rig,M.li.torso_link,[-.1,0,.2],[-1,0,0]);
  const hit=Rig.contact(p,rightFoot,p,picked,.13);
  const moved=Motion.move(ds,s,hit.delta);
  const aligned=Rig.contact(Rig.pose(rig,moved,50),rightFoot,p,picked,.13);
  close(aligned.error,0);close(aligned.lateral,0);close(aligned.depth,.13);
}
function testRetime() {
  const ds=blank();
  for(let i=0;i<ds.len;i++) {
    ds.work[i*nc]=Math.sin(i*.022);
    ds.work[i*nc+7]=Math.sin(i*.1);
    ds.work.set(EC.qaxis(Z,.035*i).map(x=>i%2?-x:x),i*nc+3);
  }
  for (const [f,t] of [[45,56],[71,31],[12,85],[84,13],[30,30]]) {
    const clock=Motion.clock(ds,f,t,3,97,3,6);
    const w=Motion.retime(ds,clock);
    for(let k=1;k<ds.len;k++) assert.ok(clock.times[k]>clock.times[k-1]);
    for(let k=-3;k<=6;k++) {
      assert.equal(clock.times[t+k],f+k);
      close(w[(t+k)*nc],ds.work[(f+k)*nc]);
      close(EC.qdist(EC.getQ(w,t+k,nc),EC.getQ(ds.work,f+k,nc)),0);
    }
    assert.equal(clock.remap(f),t);
    sameOutside(ds,w,clock); checkLimits(ds,w);
  }
  assert.throws(()=>Motion.clock(ds,45,60,40,60),/过渡/);
  assert.throws(()=>Motion.clock(ds,55,30,40,72),/过渡/);
  const other=blank('B');
  other.names=joints.map(j=>j.name).reverse();
  other.work[60*nc+7]=.8;
  const keys=Motion.entries(rig,'rightHand');
  const w=Motion.blend(ds,rig,span(ds),other,60,keys,.5,true);
  close(w[50*nc+nc-1],.4);close(w[50*nc+7],ds.work[50*nc+7]);
  assert.throws(()=>Motion.blend(ds,rig,span(ds),other,0,keys,1,true));
  assert.deepEqual(Motion.entries(rig,'col-7'),[7]);
  assert.deepEqual(Motion.entries(rig,'col-3'),[]);
  assert.deepEqual(Motion.entries(rig,'col-1'),[1]);
  const f=Motion.filter(ds,span(ds),['rot',7],3,.8);
  checkLimits(ds,f); sameOutside(ds,f,span(ds));
  assert.ok(EC.qdist(EC.getQ(f,50,nc),EC.getQ(ds.work,50,nc))<1e-5);
}
function testGround() {
  const ds=blank(), all=Motion.band(ds,0,100);
  for(let f=0;f<ds.len;f++) {
    ds.work[f*nc+2]+=.1+Math.max(0,1-Math.abs(f-50)/13)*.38;
    ds.work[f*nc]=f*.001;
  }
  const g=Ground.scan(ds,rig);
  close(g.base,.1);
  const shift=Ground.floor(ds,rig,all,'offset',0);
  close(shift.work[2],.97);
  close(shift.work[50*nc+2],1.35);
  const fit=Ground.floor(ds,rig,all,'fit',.001), y=Ground.scan({...ds,work:fit.work},rig).z;
  assert.ok(y[50]>.32 && Math.abs(y[12]-.001)<.003);
  assert.ok(Ground.takeoff(g,45,0,100)>35);
  const travel=Ground.travel(ds,rig,span(ds,63,50,20));
  assert.equal(travel.modes[0].mode,'腾空');
  close(travel.profile[30],0); close(travel.profile[63],1);
  for (const id of ['fit','frame','offset']) {
    const s=span(ds,25,15,10), w=Ground.floor(ds,rig,s,id);
    sameOutside(ds,w.work,s);
    for(let i=0;i<w.work.length;i++) if (i%nc!==2) assert.equal(ds.work[i],w.work[i]);
  }
  const d=blank();
  for(let f=0;f<d.len;f++) d.work[f*nc]=.0009*f;
  const s=Motion.band(d,30,70,15,15,50);
  for (const kind of ['auto','pivot','flat','toe','heel']) {
    const x=Support.solve(d,rig,s,rig.feet,{kind,rootFit:true});
    assert.equal(x.count,2);
    assert.ok(x.avg<x.avg0*.1,kind+' '+x.avg);
    assert.ok(x.maxZ<.002,kind);
    sameOutside(d,x.work,s);
    checkLimits(d,x.work);
  }
}
function testTrajectory() {
  const ds=blank(), s=Motion.band(ds,38,62,16,20,50);
  const delta=[-.025,0,.035];
  for(let f=0;f<ds.len;f++) {
    ds.work[f*nc]=.0005*f;
    ds.work[f*nc+arm[1].col]=.64;
  }
  const old=ds.work.slice();
  const point=(work,f)=>Rig.point(Rig.pose(rig,work,f),rightHand);
  for (const hold of [true,false]) {
    const result=Trajectory.solve(ds,rig,s,rightHand,delta,{hold});
    assert.ok(result.max<.002,result.max);
    sameOutside(ds,result.work,s); checkLimits(ds,result.work); same(old,ds.work);
    for(let f=s.l;f<=s.r;f++) {
      same(point(result.work,f),Rig.V.add(point(ds.work,hold?50:f),delta),.002);
      for(let k=0;k<nc;k++) if (!arm.some(j=>j.col===k)) assert.equal(result.work[f*nc+k],ds.work[f*nc+k]);
    }
    const problems=Quality.inspect({...ds,work:result.work},rig);
    assert.ok(!problems.issues.some(e=>e.kind==='angle'||e.kind==='limit'));
  }
  const far=Trajectory.solve(ds,rig,s,rightHand,[4,1,0],{hold:true,orient:true});
  assert.ok(far.max>2);
  checkLimits(ds,far.work);
  assert.throws(()=>Trajectory.solve(ds,rig,{...s,at:2},rightHand,delta),/区间内/);
}
function testLongSupport() {
  const ds=blank('A',1280);
  for (let f=0;f<ds.len;f++) ds.work[f*nc]+=.016*Math.sin(f*.041);
  const s=Motion.band(ds,10,1260,10,15,620);
  const out=Support.solve(ds,rig,s,rig.feet,{rootFit:true});
  checkLimits(ds,out.work); sameOutside(ds,out.work,s);
  assert.ok(out.avg<out.avg0/4);
  const quality=Quality.inspect({...ds,work:out.work},rig);
  assert.ok(!quality.issues.some(i=>['angle','pos','limit'].includes(i.kind)));
}
function testFootClearance() {
  const ds=blank(), other=blank('C');
  for (let i=0;i<ds.len;i++) other.work[i*nc]=.057;
  const f=rightFoot, B={bodies:[{li:f.li,caps:[{p:f.local,q:f.local,r:.04}]}]};
  const range=Motion.band(ds,28,72,14,14,50);
  const x=Support.solve(ds,rig,range,[f],{avoid:{ds:other,rig,B},B});
  const p=Rig.point(Rig.pose(rig,x.work,50),f);
  const q=Rig.point(Rig.pose(rig,other.work,50),f);
  assert.ok(Rig.V.norm(Rig.V.sub(p,q))>.079);
  assert.ok(x.avg<.001);
  sameOutside(ds,x.work,range);checkLimits(ds,x.work);
  const guarded=Support.solve(ds,rig,range,[f],{avoid:{ds:other,rig,B},B,guarded:f});
  for(let i=48;i<=52;i++) same(Motion.row(ds,guarded.work,i),Motion.row(ds,ds.work,i));
}
function testEditStack() {
  const a=blank(), b=blank('B'), key=(t,pre=10,post=10)=>({t,pre,post});
  a.edits.set(40,new Map([[0,key(.055,25,5)],[7,key(.4,10,1)],['rot',key(EC.qaxis(X,.24),6,9)]]));
  a.edits.set(65,new Map([[0,key(.22,22,8)],['rot',key(EC.qaxis(Z,-.12),20,4)]]));
  a.work=Edit.compute(a);
  const before=Edit.snapshot([a,b]), orig=a.work.slice();
  const w=Motion.move(a,span(a,42,20,30),[.28,-.34,0],.14), wb=Motion.move(b,span(b),[0,.2,0]);
  const ops=[{ds:a,work:w,label:'调整 A',at:42},{ds:b,work:wb,label:'调整 B',at:50}].map(Edit.prepare);
  for(const {ds,stage,edits} of ops){ds.stage=stage;ds.edits=edits;ds.work=Edit.compute(ds);}
  same(a.work,w);same(b.work,wb);
  assert.equal(a.edits.get(40).get(0).pre,25);
  assert.equal(a.edits.get(40).get(7).post,1);
  const stored=JSON.parse(JSON.stringify(Edit.pack(a)));
  const stage=Edit.unpack(a,stored);
  same(Edit.compute({...a,stage}),w);
  assert.throws(()=>Edit.unpack(a,{...stored,nc:11}));
  assert.throws(()=>Edit.unpack(a,{...stored,runs:[[nc*101,[1]]]}));
  assert.throws(()=>Edit.unpack(a,{...stored,runs:[[6,[0]]]}));
  const redo=Edit.applyStep(before);
  same(Edit.compute(a),orig);assert.equal(Edit.dirty(b),false);
  Edit.applyStep(redo);same(Edit.compute(a),w);same(Edit.compute(b),wb);
  const history=[before,redo,Edit.snapshot([a,b])];
  Edit.trim(history,1024);
  assert.equal(history.length,1);
  const stack={undo:[before],redo:[redo]};
  Edit.forget(stack,new Set([a]));assert.equal(stack.undo.length+stack.redo.length,0);
  const clock=Motion.clock(a,40,52,4,84), warped=Motion.retime(a,clock);
  const next=Edit.prepare({ds:a,work:warped,at:52,label:'改时',remap:clock.remap});
  same(Edit.compute({...a,...next}),warped);
  assert.ok(next.edits.get(52).has('rot'));
  assert.equal(next.edits.get(52).get(0).pre,25);
  const bad=a.work.slice();bad[1]=NaN;
  assert.throws(()=>Edit.prepare({ds:a,work:bad}));
  Edit.clear(a);assert.equal(Edit.dirty(a),false);
}
function testContactAndChecks() {
  const a=blank('A'), c=blank('C'), b=blank('B');
  for (let f=0;f<a.len;f++) {
    a.work[f*nc]=.58;
    a.work[f*nc+2]+=.48*Math.max(0,1-Math.abs(f-60)/11);
    c.work[f*nc]=.003*f;
    c.work[f*nc+2]+=1.25;
    b.work[f*nc]=.045*f;
    b.work[f*nc+2]-=.05;
  }
  const src={ds:c,rig,part:rightFoot},dst={ds:a,rig,part:rig.surfaces.back};
  const old=c.work.slice(), saved=a.work.slice();
  const hit=Contact.align(src,dst,{at:52,depth:.07,pre:50,post:46,offset:O,after:6,from:51,turn:false,ground:false,
    stabilize:false,stepping:false,limb:'height',share:.5});
  assert.equal(hit.target.timing.times[58],51);
  assert.ok(hit.result.error<.003);
  close(hit.result.depth,.07,.001);
  same(c.work,old);same(a.work,saved);
  assert.throws(()=>Contact.align(src,{...dst,ds:c},{at:40}),/另一个/);
  const noMove=Contact.align(src,dst,{at:52,depth:.12,pre:15,post:16,limb:'none',share:null});
  assert.equal(noMove.target.ds.work,a.work);
  assert.equal(noMove.source.ds.work,c.work);
  b.work[50*nc]+=.4;b.work[35*nc+7]=3;
  const report=Quality.inspect(b,rig);
  for (const name of ['pos','floor','slip','limit','angle']) assert.ok(report.issues.some(e=>e.kind===name));
  assert.equal(Quality.inspect(blank(),rig).issues.length,0);
  const ca=blank(),cb=blank('B');
  const ai=Rig.point(Rig.pose(rig,ca.work,0),rightHand);
  const B={bodies:[{li:rightHand.li,caps:[{p:rightHand.local,q:rightHand.local,r:.04}]}]};
  for(let f=0;f<cb.len;f++) cb.work[f*nc]=.05;
  const s=Motion.band(ca,45,55,12,12,50);
  const res=Avoid.solve({ds:ca,rig,B},[{ds:cb,rig,B}],s,[rightHand],.005);
  assert.ok(res.start>.02 && res.end<.002);
  const after=Rig.point(Rig.pose(rig,res.work,50),rightHand);
  assert.ok(ai[0]-after[0]>.02);
  sameOutside(ca,res.work,s);checkLimits(ca,res.work);
}
for (const test of [testRig,testRetime,testGround,testTrajectory,testLongSupport,testFootClearance,testEditStack,testContactAndChecks]) {
  test(); console.log(test.name+' ok');
}
