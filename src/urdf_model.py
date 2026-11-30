"""URDF 解析与网格路径解析（数据集修改器用，只依赖标准库）。

parse(urdf_path) → 模型字典：
  robot / root / links{name: {name, visuals:[{mesh, xyz, rpy, scale}]}} / joints（父在前）/ nc
  其中 visuals[].mesh 为“模型内相对路径”（posix），meshes{相对路径: 绝对源路径} 给出实际文件。
CSV 列约定：0–2 根位置，3–6 根四元数 xyzw，之后按 URDF 中转动关节的出现顺序各占一列。
"""
import hashlib
import os
import xml.etree.ElementTree as ET
from pathlib import Path, PurePosixPath
from urllib.parse import unquote, urlparse

SUPPORTED_MESH = {".stl"}
MOVABLE = ("revolute", "continuous")


class ModelError(ValueError):
    pass


def _vec(el, attr, default):
    if el is None or el.get(attr) is None:
        return list(default)
    vals = [float(v) for v in el.get(attr).split()]
    if len(vals) != len(default):
        raise ModelError(f"属性 {attr}=\"{el.get(attr)}\" 应有 {len(default)} 个数")
    return vals


def resolve_mesh(filename, urdf_path):
    """URDF 中的 mesh filename → 绝对路径（不检查存在性）。支持相对路径、package://、file://、绝对路径。"""
    urdf_dir = Path(urdf_path).resolve().parent
    if filename.startswith("package://"):
        rest = filename[len("package://"):]
        pkg, _, sub = rest.partition("/")
        candidates = []
        for anc in [urdf_dir, *urdf_dir.parents]:
            if anc.name == pkg:
                candidates.append(anc / sub)
            candidates.append(anc / pkg / sub)
        candidates += [urdf_dir / sub, urdf_dir.parent / sub]
        for c in candidates:
            if c.is_file():
                return c.resolve()
        return candidates[0]
    if filename.startswith("file://"):
        return Path(unquote(urlparse(filename).path)).resolve()
    p = Path(filename)
    return (p if p.is_absolute() else urdf_dir / p).resolve()


def _layout(urdf_path, mesh_abs):
    """给每个网格分配模型目录内的相对路径：在 URDF 目录下的保持原相对布局，其余放到 meshes_外部/。"""
    base = Path(urdf_path).resolve().parent
    out, used = {}, set()
    for src in mesh_abs:
        try:
            rel = PurePosixPath(src.relative_to(base).as_posix())
        except ValueError:
            rel = PurePosixPath("meshes_外部") / src.name
            k = 2
            while str(rel) in used:
                rel = PurePosixPath("meshes_外部") / f"{src.stem}_{k}{src.suffix}"
                k += 1
        used.add(str(rel))
        out[src] = str(rel)
    return out


def parse(urdf_path):
    urdf_path = Path(urdf_path).resolve()
    if not urdf_path.is_file():
        raise ModelError(f"找不到 URDF：{urdf_path}")
    try:
        root = ET.parse(urdf_path).getroot()
    except ET.ParseError as e:
        raise ModelError(f"URDF 不是有效的 XML：{e}") from None
    if root.tag != "robot":
        raise ModelError("URDF 根元素应为 <robot>")

    raw_vis, problems, mesh_abs = {}, [], []
    for l in root.findall("link"):
        name = l.get("name")
        vis = []
        for v in l.findall("visual"):
            m = v.find("geometry/mesh")
            if m is None:
                continue  # box/cylinder 等基本形状不显示
            fn = m.get("filename") or ""
            src = resolve_mesh(fn, urdf_path)
            if src.suffix.lower() not in SUPPORTED_MESH:
                problems.append(f"{name}: 网格格式不支持（只支持 STL）：{fn}")
                continue
            if not src.is_file():
                problems.append(f"{name}: 找不到网格 {fn}（解析为 {src}）")
                continue
            o = v.find("origin")
            vis.append(dict(src=src, xyz=_vec(o, "xyz", [0, 0, 0]), rpy=_vec(o, "rpy", [0, 0, 0]),
                            scale=_vec(m, "scale", [1, 1, 1])))
            if src not in mesh_abs:
                mesh_abs.append(src)
        raw_vis[name] = vis
    if problems:
        raise ModelError("URDF 网格有问题：\n" + "\n".join(problems[:30]) + (f"\n…另有 {len(problems) - 30} 项" if len(problems) > 30 else ""))
    if not raw_vis:
        raise ModelError("URDF 里没有 <link>")
    # 碰撞网格不显示，但一并复制，让场景里的 URDF 完整可用；缺失只提示。
    warnings = []
    for m in root.iter("mesh"):
        src = resolve_mesh(m.get("filename") or "", urdf_path)
        if src in mesh_abs:
            continue
        if src.is_file():
            mesh_abs.append(src)
        else:
            warnings.append(f"碰撞/其他网格不存在，复制时跳过：{m.get('filename')}")

    joints, col = [], 7
    for j in root.findall("joint"):
        o, lim = j.find("origin"), j.find("limit")
        try:
            parent, child = j.find("parent").get("link"), j.find("child").get("link")
        except AttributeError:
            raise ModelError(f"关节 {j.get('name')} 缺少 parent/child") from None
        if parent not in raw_vis or child not in raw_vis:
            raise ModelError(f"关节 {j.get('name')} 引用了不存在的连杆")
        d = dict(name=j.get("name"), type=j.get("type"), parent=parent, child=child,
                 xyz=_vec(o, "xyz", [0, 0, 0]), rpy=_vec(o, "rpy", [0, 0, 0]), axis=_vec(j.find("axis"), "xyz", [1, 0, 0]))
        if d["type"] in MOVABLE:
            d["col"] = col
            col += 1
            if d["type"] == "revolute" and lim is not None and lim.get("lower") is not None and lim.get("upper") is not None:
                d["limit"] = [float(lim.get("lower")), float(lim.get("upper"))]
        elif d["type"] != "fixed":
            raise ModelError(f"不支持的关节类型：{d['name']}（{d['type']}），只支持 revolute / continuous / fixed")
        joints.append(d)
    children = {j["child"] for j in joints}
    roots = [n for n in raw_vis if n not in children]
    if len(roots) != 1:
        raise ModelError(f"URDF 应只有一个根连杆，现在有 {len(roots)} 个：{'、'.join(roots[:5])}")
    known, ordered, rest = {roots[0]}, [], joints[:]
    while rest:
        nxt = [j for j in rest if j["parent"] in known]
        if not nxt:
            raise ModelError("URDF 关节树不连通")
        for j in nxt:
            ordered.append(j)
            known.add(j["child"])
            rest.remove(j)

    layout = _layout(urdf_path, mesh_abs)
    links = {n: dict(name=n, visuals=[dict(mesh=layout[v["src"]], xyz=v["xyz"], rpy=v["rpy"], scale=v["scale"]) for v in vis])
             for n, vis in raw_vis.items()}
    return dict(robot=root.get("name") or urdf_path.stem, root=roots[0], links=links, joints=ordered, nc=col,
                joint_names=[j["name"] for j in sorted((j for j in ordered if "col" in j), key=lambda j: j["col"])],
                meshes={rel: str(src) for src, rel in layout.items()}, urdf=str(urdf_path), warnings=warnings)


def file_sha(path, h=None):
    h = h or hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h


def model_sha(model):
    """URDF 内容 + 每个网格（相对路径与内容）的哈希，用于判断“同一个模型”。"""
    h = hashlib.sha256()
    file_sha(model["urdf"], h)
    for rel in sorted(model["meshes"]):
        h.update(rel.encode("utf-8") + b"\0")
        file_sha(model["meshes"][rel], h)
    return h.hexdigest()


def rewrite_urdf(urdf_path, model):
    """把 URDF 中的 mesh filename 改写为模型目录内的相对路径，返回 XML 文本。"""
    tree = ET.parse(urdf_path)
    urdf_path = Path(urdf_path).resolve()
    by_src = {Path(src): rel for rel, src in model["meshes"].items()}
    for m in tree.getroot().iter("mesh"):
        fn = m.get("filename")
        if fn is None:
            continue
        src = resolve_mesh(fn, urdf_path)
        if src in by_src:
            m.set("filename", by_src[src])
    return ET.tostring(tree.getroot(), encoding="unicode", xml_declaration=False)


def public(model):
    """发给网页的模型（不含本机绝对路径）。"""
    return {k: v for k, v in model.items() if k not in ("meshes", "urdf")} | dict(mesh_files=sorted(model["meshes"]))


def summary(model):
    n_vis = sum(len(l["visuals"]) for l in model["links"].values())
    return dict(robot=model["robot"], links=len(model["links"]), joints=model["nc"] - 7, nc=model["nc"],
                meshes=len(model["meshes"]), visuals=n_vis, joint_names=model["joint_names"],
                warnings=model.get("warnings", []))
