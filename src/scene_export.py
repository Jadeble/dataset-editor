"""导出离线对比 HTML（双击即开，不需要本程序）：一个动作组里所有机器人的「原始 vs 修改」。

  半透明 = 原始（场景 原始/ 里的只读副本）    实心 = 修改（场景 修改/ 里已保存的版本；没有就同原始）

输出到 <场景>/导出/<动作组>_对比.html（同名覆盖）。只用标准库：差异在这里按 float64 逐帧比较，
网页里只负责显示；姿态以 float32 内嵌，网格按模型去重内嵌（同一模型的多个机器人共用一份）。
"""
import base64
import json
import math
import re
import struct
from pathlib import Path

import scene_core as sc
import urdf_model as um

EXPORT_DIR = "导出"
TOL_Q = 1e-5   # rad，关节角差异阈值（CSV 精度 1e-6）
TOL_P = 1e-5   # m，根位置
TOL_R = 1e-4   # rad，根姿态


def robot_index(rid):
    n = 0
    for ch in rid:
        n = n * 26 + (ord(ch) - 64)
    return n - 1


def pack(rows):
    flat = [v for r in rows for v in r]
    return base64.b64encode(struct.pack(f"<{len(flat)}f", *flat)).decode("ascii")


def qangle(a, b):
    na = math.sqrt(sum(x * x for x in a)) or 1.0
    nb = math.sqrt(sum(x * x for x in b)) or 1.0
    d = abs(sum(x * y for x, y in zip(a, b))) / (na * nb)
    return 2 * math.acos(min(1.0, d))


def diff_rows(orig, mod, nc):
    """按帧号对齐逐帧比较 → ({帧: [差异,…]}, 每列汇总)。差异：["pos", [dx,dy,dz] cm] / ["rot", 角度°] / [列, 原°, 改°]"""
    per, summ = {}, {}

    def note(key, v):
        s = summ.setdefault(key, [0, 0.0])
        s[0] += 1
        s[1] = max(s[1], v)

    for f in range(min(len(orig), len(mod))):
        o, m, lst = orig[f], mod[f], []
        dp = [m[i] - o[i] for i in range(3)]
        if max(abs(x) for x in dp) > TOL_P:
            lst.append(["pos", [round(x * 100, 2) for x in dp]])
            note("pos", math.sqrt(sum(x * x for x in dp)) * 100)
        a = qangle(o[3:7], m[3:7])
        if a > TOL_R:
            lst.append(["rot", round(math.degrees(a), 2)])
            note("rot", math.degrees(a))
        for c in range(7, nc):
            if abs(m[c] - o[c]) > TOL_Q:
                lst.append([c, round(math.degrees(o[c]), 2), round(math.degrees(m[c]), 2)])
                note(c, abs(math.degrees(m[c] - o[c])))
        if lst:
            per[f] = lst
    order = sorted(summ, key=lambda k: (-1 if k == "pos" else 0 if k == "rot" else k))
    return per, [dict(c=k, nf=summ[k][0], max=round(summ[k][1], 2)) for k in order]


def safe_name(s):
    s = re.sub(r'[\x00-\x1f/\\:*?"<>|]+', "_", str(s)).strip(" .")
    return s[:120] or "动作组"


def build(scene, group, items, vendor_dir, web_dir):
    """items: [{robot, dataset}] —— 当前动作组里每个机器人播放的数据集。返回 {path, size, robots}。"""
    if not scene.running:
        raise sc.SceneError("场景还没运行：先点「▶ 运行」")
    if not items:
        raise sc.SceneError("这个动作组里没有机器人")
    robots, models, seen = [], {}, set()
    for it in items:
        r, d = scene.dataset(it["robot"], it["dataset"])
        if r["id"] in seen:
            raise sc.SceneError(f"机器人 {r['id']} 重复")
        seen.add(r["id"])
        mid = r["model"]
        model = scene.models[mid]
        nc = model["nc"]
        orig = sc.read_csv(scene.source_of(d), nc)
        pm = scene.path(d["mod"])
        mod = sc.read_csv(pm, nc) if pm.exists() else None
        if mod == orig:
            mod = None
        warns = []
        per, summ = diff_rows(orig, mod, nc) if mod else ({}, [])
        if mod and len(mod) != len(orig):
            warns.append(f"修改版 {len(mod)} 帧 ≠ 原始 {len(orig)} 帧，只比较重叠的帧")
        robots.append(dict(id=r["id"], alias=sc.dataset_alias(r, d), model=mid, idx=robot_index(r["id"]), dataset=d["name"],
                           n=len(orig), n_mod=len(mod) if mod else len(orig), orig=pack(orig),
                           mod=pack(mod) if mod else None, frames=sorted(per),
                           diffs={str(f): v for f, v in per.items()}, summary=summ, warns=warns))
        if mid not in models:
            used = sorted({v["mesh"] for link in model["links"].values() for v in link["visuals"]})
            models[mid] = dict(raw=um.public(model),
                               meshes={rel: base64.b64encode(Path(model["meshes"][rel]).read_bytes()).decode("ascii")
                                       for rel in used})
    robots.sort(key=lambda x: x["idx"])
    meta = scene.data
    payload = dict(scene=dict(id=meta["id"], name=meta["name"]), group=group, fps=meta["fps"],
                   exported=sc.now_text(), robots=robots, models=models)

    web, vendor = Path(web_dir), Path(vendor_dir)
    parts = dict(THREE=(vendor / "three.min.js").read_text(encoding="utf-8"),
                 ORBIT=(vendor / "OrbitControls.js").read_text(encoding="utf-8"),
                 STL=(vendor / "STLLoader.js").read_text(encoding="utf-8"),
                 CORE=(web / "core.js").read_text(encoding="utf-8"),
                 APP=(web / "export_viewer.js").read_text(encoding="utf-8"),
                 DATA="const DATA = " + json.dumps(payload, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/") + ";")
    for k, v in parts.items():
        if "</script" in v.lower():
            raise sc.SceneError(f"导出模板的 {k} 部分含有 </script>，无法内嵌")
    template = (web / "export.template.html").read_text(encoding="utf-8")
    title = f"{meta['name'] or meta['id']} · {group} · 原始与修改对比"
    parts["TITLE"] = title.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    if any(template.count(f"__{k}__") != 1 for k in parts):
        raise sc.SceneError("导出模板缺少脚本或数据占位符")
    # 一次替换完，内嵌内容里碰巧出现的 __XXX__ 不会被二次替换
    html = re.sub(r"__(" + "|".join(parts) + r")__", lambda m: parts[m[1]], template)

    out_dir = scene.path(EXPORT_DIR)
    out = out_dir / f"{safe_name(group)}_对比.html"
    # 导出/ 必须真的在场景文件夹里（防符号链接指到别处），且不在 原始/ 下
    if not sc.inside(out_dir, scene.folder) or sc.inside(out_dir, scene.path("原始")) or not sc.inside(out, out_dir):
        raise sc.SceneError("导出路径无效")
    sc.atomic_write(out, html, mode=0o644)
    return dict(path=str(out), size=out.stat().st_size, robots=[x["id"] for x in robots],
                modified={x["id"]: len(x["frames"]) for x in robots})


def export_path_ok(scene, path):
    """只允许打开本场景 导出/ 下的 .html。"""
    if not scene.running or not path:
        return False
    p = Path(path)
    return p.suffix.lower() == ".html" and p.is_file() and sc.inside(p, scene.path(EXPORT_DIR))
