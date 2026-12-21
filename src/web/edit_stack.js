// 工作层 = 已保存 CSV + 区间工具的结果 + 可继续调整窗口的手动关键帧。
// 每个区间操作只保留一份不可变的基底。连续拖动和多人编辑各占一步撤销。
(function (root, factory) {
  if (typeof module !== 'undefined') module.exports = factory(require('./core.js'));
  else root.EditStack = factory(root.EC);
})(globalThis, EC => {
  'use strict';
  const base = ds => ds.stage?.base || ds.saved;
  const dirty = ds => !!ds.stage || ds.edits.size > 0;
  const compute = ds => ds.edits.size ? EC.computeWork(base(ds), ds.len, ds.nc, ds.edits) : base(ds);
  function clear(ds) { ds.stage = null; ds.edits = new Map(); }
  function cloneKeys(edits) {
    const copy = new Map();
    for (const [f, m] of edits) copy.set(f, new Map([...m].map(([k, v]) =>
      [k, { t: Array.isArray(v.t) ? v.t.slice() : v.t, pre: v.pre, post: v.post }])));
    return copy;
  }
  function snapshot(datasets) {
    return [...new Set(datasets)].map(ds => ({ ds, stage: ds.stage, edits: cloneKeys(ds.edits) }));
  }
  // 同一份区间基底在许多手动步骤间共享，大批量编辑时按实际数组大小限制历史。
  function trim(undo,maxBytes=128*1024*1024) {
    const seen=new Set();
    let bytes=0;
    for (let i=undo.length-1;i>=0;i--) {
      for (const s of undo[i]) {
        const b=s.stage?.base;
        if (b && !seen.has(b)) { seen.add(b); bytes+=b.byteLength; }
        for (const items of s.edits.values()) bytes+=80+items.size*120;
      }
      if (undo.length-i>300 || (bytes>maxBytes && i<undo.length-1)) {undo.splice(0,i+1);break;}
    }
  }
  function applyStep(step) {
    const back = snapshot(step.map(s => s.ds));
    for (const { ds, stage, edits } of step) { ds.stage = stage; ds.edits = edits; }
    return back;
  }
  function forget(S, gone) {
    const keep = step => !step.some(s => gone.has(s.ds));
    S.undo = S.undo.filter(keep); S.redo = S.redo.filter(keep);
  }
  // 手动关键帧的增量从新动作反向扣除，避免重复平滑。时间重排时连同锚点迁移。
  // 未被区间工具触及的手动项也保留各自的窗口，之后仍能单独改值、取消和复位。
  function rebase(ds, work, remap) {
    const next = work.slice(), edits = new Map(), old = base(ds), nc = ds.nc;
    let merged = 0;
    for (const [k, list] of EC.keyframesByKey(ds.edits)) {
      const keyed = new Map();
      for (const [f, e] of list) {
        const at = remap ? remap(f) : f;
        if (!Number.isInteger(at) || at < 0 || at >= ds.len) throw new Error('动作改时超出了数据集');
        if (keyed.has(at)) merged++;
        const d = k === 'rot' ? EC.qlog(EC.qmul(e.t, EC.qconj(EC.getQ(old, f, nc)))) : [e.t - old[f*nc+k]];
        keyed.set(at, [at, d, e.pre, e.post]);
        if (!edits.has(at)) edits.set(at, new Map());
        edits.get(at).set(k, { ...e, t: k === 'rot' ? EC.getQ(work, at, nc) : work[at*nc+k] });
      }
      EC.propagate([...keyed.values()].sort((a,b) => a[0]-b[0]), ds.len, (f,d) => {
        if (k === 'rot') next.set(EC.qnorm(EC.qmul(EC.qconj(EC.qexp(d)), EC.getQ(work,f,nc))), f*nc+3);
        else next[f*nc+k] -= d[0];
      });
    }
    return { base: next, edits, merged };
  }
  function validate(ds, w) {
    if (!(w instanceof Float64Array) || w.length !== ds.len*ds.nc || !w.every(Number.isFinite))
      throw new Error(ds.rid + ' 的帧数、列数或数值异常');
    for (let f = 0; f < ds.len; f++) {
      const q = EC.getQ(w,f,ds.nc);
      if (Math.abs(Math.hypot(...q)-1) > .01) throw new Error(ds.rid + ' 第 ' + f + ' 帧旋转异常');
    }
  }
  function extent(ds, work, prev = ds.work) {
    let a = -1, b = -1, count = 0;
    for (let f = 0; f < ds.len; f++) {
      if (!EC.rowDiffers(work,prev,f,ds.nc)) continue;
      if (a < 0) a = f;
      b = f; count++;
    }
    return count ? { a, b, count } : null;
  }
  // 先算完全部角色，再一起提交。任何一个失败都不触碰原有工作层。
  function prepare({ ds, work, label, at, remap }) {
    validate(ds, work);
    const range = extent(ds,work);
    if (!range) return null;
    const { base: b, edits, merged } = rebase(ds,work,remap);
    const op = { ...range, label, at };
    if (merged) op.label += '（合并 ' + merged + ' 个落在同帧的关键点）';
    const stage = { base: b, ops: [...(ds.stage?.ops || []), op] };
    return { ds, stage, edits };
  }
  // 草稿仅记录基底相对磁盘改变的连续数值。避免把几千帧展开成手动关键帧。
  function pack(ds) {
    if (!ds.stage) return undefined;
    const { base: b, ops } = ds.stage, runs = [];
    for (let i = 0; i < b.length;) {
      if (b[i] === ds.saved[i]) { i++; continue; }
      const start = i++;
      while (i < b.length && b[i] !== ds.saved[i]) i++;
      runs.push([start, Array.from(b.subarray(start,i))]);
    }
    return { nc: ds.nc, len: ds.len, ops, runs };
  }
  function unpack(ds, data) {
    if (!data) return null;
    if (ds.nc !== data.nc || ds.len !== data.len || !Array.isArray(data.runs) || !Array.isArray(data.ops))
      throw new Error('草稿与当前数据集的长度或列数不一致');
    let end = 0;
    const b = ds.saved.slice();
    for (const [i, values] of data.runs) {
      if (!Number.isInteger(i) || i < end || !Array.isArray(values) || !values.every(Number.isFinite) || i + values.length > b.length)
        throw new Error('草稿中有无效的动作数据');
      b.set(values, i); end = i + values.length;
    }
    validate(ds,b);
    const frame = n => Number.isInteger(n) && n >= 0 && n < ds.len;
    const ops = data.ops.map(({ a,b,count,label,at }) => {
      if (!frame(a) || !frame(b) || a > b || !frame(at) || typeof label !== 'string' || !Number.isInteger(count) || count < 1 || count > b-a+1)
        throw new Error('草稿中的动作记录无效');
      return { a,b,count,label,at };
    });
    return { base: b, ops };
  }
  return { base, dirty, compute, clear, snapshot, trim, applyStep, forget, validate, extent, prepare, pack, unpack };
});
