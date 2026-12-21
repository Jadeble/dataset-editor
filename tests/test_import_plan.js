// 不读取真实数据。覆盖混合阵容、手动调换、筛选、同名文件和旧场景追加。
'use strict';
const assert=require('node:assert/strict');
const P=require('../src/web/import_plan.js');
const empty=()=>({robots:[],models:{},next_robot:'A'});
function csv(name,folder='1',frames=100,cols=38,sha=name) {
  return {path:'/clips/'+folder+'/'+name+'.csv',name:name+'.csv',folder:'/clips/'+folder,frames,cols,sha};
}
function team(group,people,folder) {
  return people.split(' ').map(r=>csv(group+'_'+r,folder));
}
const scan={files:[...team('M_1V1_001','Y G'),...team('M_1V2_002','G JS XC'),
  ...team('M_1V2_003','S JS G','2'),...team('M_1V2_004','XJ XY','2')],
  markers:['M_1V2_004_ZH']};
const cast=g=>Object.fromEntries(g.add.map(f=>[f.role,f.slot.rid]));
const group=(p,name)=>p.groups.find(g=>g.group===name);

function testGrouping() {
  assert.deepEqual(P.split(csv('WAVE_003_S (2)')),{group:'WAVE_003',role:'S'});
  assert.deepEqual(P.split(csv('123_0002')),{group:'123_0002',role:''});
  assert.deepEqual(P.split(csv('123_0002'),'_'),{group:'123',role:'0002'});
  assert.deepEqual(P.split(csv('one')),{group:'one',role:''});
  assert.deepEqual(P.split(csv('H2.001.XC')),{group:'H2.001',role:'XC'});
  assert.deepEqual(P.split(csv('A_KICK_003'),'first'),{group:'KICK_003',role:'A'});
  assert.deepEqual(P.split(csv('动作 1-甲')),{group:'动作 1',role:'甲'});
  assert.deepEqual(P.split(csv('AB_C','甲'),'parent'),{group:'AB_C',role:'甲'});
  assert.deepEqual(P.split(csv('ABC','格斗'),'folder'),{group:'格斗',role:'ABC'});
  assert.deepEqual(P.split(csv('AB_C','甲'),'solo'),{group:'AB_C',role:''});
  const a=csv('CLIP_S'),b=csv('CLIP_R'), other=csv('CLIP_L','2');
  const one={files:[a],siblings:[b,other,csv('OTHER_R')]};
  assert.deepEqual(P.companions(one,'auto'),[b]);
  assert.deepEqual(P.companions(one,'solo'),[]);
  assert.deepEqual([0,25,26,34,51,52,702].map(P.robotName),['A','Z','AA','AI','AZ','BA','AAA']);
  for (let n=0;n<1200;n++) assert.equal(P.index(P.robotName(n)),n);
}
function testRoster() {
  const st=P.create(), p=P.plan(scan,empty(),st);
  assert.equal(p.newCount,3);
  assert.equal(p.rows.length,10);
  assert.deepEqual(cast(p.groups[1]),{G:'A',JS:'B',XC:'C'});
  assert.deepEqual(cast(p.groups[2]),{G:'A',JS:'B',S:'C'});
  assert.deepEqual(p.groups[3].missing,['ZH']);
  assert.equal(p.groups[3].partial,true);
  assert.equal(p.groups[3].expected,3);
  const q=P.plan({...scan,files:[...scan.files].reverse()},empty(),st);
  assert.deepEqual(q.groups.map(cast),p.groups.map(cast));
  const z=P.plan({files:team('SC_1DUI3_011','L XX P4')},empty(),st);
  assert.equal(z.groups[0].expected,4);
  const u=P.plan({files:team('RUN_003','P10 P2 P1')},empty(),st);
  assert.deepEqual(cast(u.groups[0]),{P1:'A',P2:'B',P10:'C'});
}
function testFixedAndMixed() {
  const st=P.create();
  st.mode='fixed';
  const p=P.plan(scan,empty(),st);
  assert.equal(p.newCount,7);
  const roles=new Map();
  for (const f of p.rows) {
    if (roles.has(f.role)) assert.equal(roles.get(f.role),f.slot.rid);
    roles.set(f.role,f.slot.rid);
  }
  const a=p.groups[1].add;
  P.assign(st,p,a[0],a[1].slot.key);
  const q=P.plan(scan,empty(),st);
  assert.equal(cast(q.groups[1]).G,roles.get('JS'));
  assert.equal(cast(q.groups[0]).G,roles.get('JS'));
  assert.equal(cast(q.groups[2]).JS,roles.get('G'));
  const extended=P.plan({files:[...scan.files,...team('ADDED','G JS')]},empty(),st);
  assert.equal(cast(group(extended,'ADDED')).G,roles.get('JS'));
  const mixed={files:[csv('group_a','1',180,38),csv('group_b','1',120,17),csv('test_c','1',40,17)]};
  const r=P.plan(mixed,empty(),P.create());
  assert.equal(r.newCount,2);
  assert.equal(cast(r.groups[0]).b,cast(r.groups[1]).c);
  assert.equal(r.groups[0].mismatch,true);
  assert.throws(()=>P.payload(empty(),r,()=>({nc:38}),true),/17 列/);
  const req=P.payload(empty(),r,x=>({nc:x.cols,model:'sample'+x.cols}),false);
  assert.equal(req.models[cast(r.groups[0]).b].model,'sample17');
  assert.equal(req.rows.length,3);
}
function testFilteringAndSwap() {
  const st=P.create();
  st.search='002，003';
  let p=P.plan(scan,empty(),st);
  assert.equal(p.rows.length,6);
  assert.equal(p.selected.length,2);
  const a=p.visible[0].add;
  P.assign(st,p,a[0],a[2].slot.key);
  p=P.plan(scan,empty(),st);
  assert.deepEqual(cast(p.visible[0]),{G:'C',JS:'B',XC:'A'});
  assert.deepEqual(cast(p.visible[1]),{G:'A',JS:'B',S:'C'});
  st.off.add(p.visible[0].group);
  assert.equal(P.plan(scan,empty(),st).rows.length,3);
  st.off.clear(); st.search=''; st.size='3';st.status='ok';
  assert.equal(P.plan(scan,empty(),st).rows.length,6);
  st.folder='/clips/1';
  assert.equal(P.plan(scan,empty(),st).rows.length,3);
  st.folder='';st.status='warn';
  assert.equal(P.plan(scan,empty(),st).rows.length,2);
  st.mode='fixed';st.manual.clear();
  const short=P.plan(scan,empty(),st);
  assert.deepEqual(cast(short.selected[0]),{XJ:'A',XY:'B'});
  assert.equal(short.newCount,2);
}
function testConflicts() {
  const st=P.create();
  const one=csv('RUN_R','source1'), other=csv('RUN_R','source2',50,38,'different');
  const same=P.plan({files:[one,csv('RUN_R','copy')]},empty(),st);
  assert.equal(same.rows.length,1);
  assert.ok(same.groups[0].items.some(f=>f.skip));
  const input={files:[one,other,csv('TEST_X')]};
  let p=P.plan(input,empty(),st);
  assert.equal(group(p,'RUN').conflict,true);
  assert.equal(p.rows.length,1);
  st.omit.add(one.path);
  p=P.plan(input,empty(),st);
  assert.equal(p.rows.length,2);
  assert.equal(group(p,'RUN').add[0].path,other.path);
  st.omit.clear();
  st.edits.set(other.path,{group:'第二版',role:'R'});
  assert.equal(P.plan(input,empty(),st).selected.length,3);
  st.edits.clear();st.separate=true;
  assert.equal(P.plan(input,empty(),st).selected.length,3);
}
function testExistingAndSupplement() {
  const current={models:{a:{nc:38},b:{nc:17}},next_robot:'E',folder:'/scenes/1',
    robots:[{id:'A',model:'a',alias:'G',datasets:[{...csv('M_1V2_002_G'),group:'M_1V2_002'}]},
      {id:'C',model:'a',alias:'XC',datasets:[{...csv('M_1V2_002_XC'),group:'M_1V2_002'}]},
      {id:'D',model:'b',alias:'P1',datasets:[]}]};
  const st=P.create(), p=P.plan(scan,current,st);
  assert.equal(p.rows.length,8);
  assert.equal(p.newCount,1);
  assert.deepEqual(cast(p.groups[1]),{JS:'E'});
  assert.equal(p.groups[1].partial,false);
  assert.ok(!p.used.some(s=>s.rid==='D'));
  const req=P.payload(current,p,slot=>({nc:slot.cols,model:'a'}),true);
  assert.deepEqual(req.models,{E:{model:'a'}});
  assert.equal(req.folder,current.folder);
  const conflict=P.plan({files:[csv('M_1V2_002_G','2',100,38,'wrong')]},current,st);
  assert.ok(conflict.groups[0].conflict && !conflict.rows.length);
  st.fresh=true;
  assert.equal(P.plan(scan,current,st).newCount,3);
}
for (const test of [testGrouping,testRoster,testFixedAndMixed,testFilteringAndSwap,testConflicts,testExistingAndSupplement]) {
  test();
  console.log(test.name+' ok');
}
