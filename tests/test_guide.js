// 检查帮助目录、交叉引用和发行时所需图片，完全不依赖用户场景。
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chapters,shortcuts,search}=require('../src/web/guide_data.js');
const dir=path.join(__dirname,'../src/web/guide');
const ids=new Set(chapters.map(c=>c.id));
const tools=['move','pair','floor','pin','time','pose','filter','avoid'];
const images=[];
assert.equal(ids.size,chapters.length,'帮助章节重名');
assert.equal(chapters[0].id,'home');
assert.ok(ids.has('keys') && shortcuts.some(([,rows])=>rows.some(([key])=>key==='F1')));
assert.deepEqual(chapters.filter(c=>c.goal).map(c=>c.id),tools,'问题索引缺少动作工具');
for (const c of chapters) {
  assert.match(c.id,/^[a-z]+$/);
  assert.ok(c.title && c.heading && c.source && c.keywords,c.id);
  for (const id of c.related) assert.ok(ids.has(id) && id!==c.id,c.id+' → '+id);
  if (['home','keys'].includes(c.id)) continue;
  if (tools.includes(c.id)) assert.ok(c.goal && c.example,c.id);
  assert.ok(c.steps.length>=2,c.id+' 缺少操作步骤');
  c.steps.forEach((s,i)=>{
    assert.equal(s.img,c.id+'-'+(i+1));
    assert.ok(s.tab && s.title && s.tip && s.lines.length && s.lines.every(Boolean),s.img);
    const file=s.img+'.png';
    images.push(file);
    const bytes=fs.readFileSync(path.join(dir,file));
    assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a',file);
    assert.equal(bytes.readUInt32BE(16),1500,file);
    assert.equal(bytes.readUInt32BE(20),900,file);
    assert.equal(bytes.subarray(-8,-4).toString(),'IEND',file);
  });
}
assert.deepEqual(fs.readdirSync(dir).sort(),images.sort(),'截图和步骤不匹配');
assert.equal(search(' ').length,chapters.length);
assert.equal(search('找不到的参数').length,0);
for (const [query,id,step] of [
  ['滑步','pin'],['脚滑','pin'],['穿地','floor'],['平滑','joint'],['前100后10','joint',4],
  ['对位','pair',1],['锁脚','pin',1],['对位 目标时机','pair',3],['ＣＴＲＬ＋Ｓ','keys']
]) {
  const first=search(query)[0];
  assert.equal(first?.c.id,id,query);
  if (step) assert.equal(first.target+1,step,query);
}
console.log('图文帮助通过，'+chapters.filter(c=>c.steps.length).length+' 篇，'+images.length+' 张图');
