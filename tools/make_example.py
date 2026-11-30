"""生成 examples/ 里的示例：一个用方块拼成的小机器人（URDF + STL）和几段合成动作（CSV）。

    python3 tools/make_example.py            # 写到 <仓库>/examples/
    python3 tools/make_example.py 目录        # 写到别的目录（测试用）

只用标准库，输出完全确定（同样的代码每次生成同样的字节），所以 examples/ 可以直接提交到仓库。
示例数据是程序生成的，与任何真实机器人或采集数据无关。
"""
import math
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FPS = 50
STAND_Z = 0.89          # 关节全 0 时脚底贴地的根高度

# 网格：名字 → 方块尺寸（x 前后, y 左右, z 上下），以原点为中心
MESHES = {
    "pelvis": (0.20, 0.30, 0.12),
    "torso": (0.18, 0.32, 0.36),
    "head": (0.16, 0.16, 0.18),
    "upper_arm": (0.07, 0.07, 0.28),
    "forearm": (0.06, 0.06, 0.26),
    "thigh": (0.09, 0.09, 0.40),
    "shin": (0.08, 0.08, 0.38),
    "foot": (0.20, 0.09, 0.05),
}

# 连杆：名字 → [(网格, 视觉原点 xyz)]
LINKS = {
    "pelvis": [("pelvis", (0, 0, 0))],
    "torso_link": [("torso", (0, 0, 0.20))],
    "head_yaw_link": [("head", (0, 0, 0.10))],
    "head_camera": [],                               # 没有网格的连杆（fixed 关节挂上去）
    "left_upper_arm_link": [("upper_arm", (0, 0, -0.14))],
    "left_forearm_link": [("forearm", (0, 0, -0.13))],
    "right_upper_arm_link": [("upper_arm", (0, 0, -0.14))],
    "right_forearm_link": [("forearm", (0, 0, -0.13))],
    "left_thigh_link": [("thigh", (0, 0, -0.20))],
    "left_shin_link": [("shin", (0, 0, -0.19))],
    "left_foot_link": [("foot", (0.04, 0, -0.025))],
    "right_thigh_link": [("thigh", (0, 0, -0.20))],
    "right_shin_link": [("shin", (0, 0, -0.19))],
    "right_foot_link": [("foot", (0.04, 0, -0.025))],
}

# 关节：(名字, 类型, 父, 子, 原点 xyz, 轴, 限位)；CSV 列按这里的顺序（fixed 不占列）
JOINTS = [
    ("waist_yaw_joint", "revolute", "pelvis", "torso_link", (0, 0, 0.08), (0, 0, 1), (-1.0, 1.0)),
    ("head_yaw_joint", "continuous", "torso_link", "head_yaw_link", (0, 0, 0.40), (0, 0, 1), None),
    ("head_camera_joint", "fixed", "head_yaw_link", "head_camera", (0.08, 0, 0.10), None, None),
    ("left_shoulder_pitch_joint", "revolute", "torso_link", "left_upper_arm_link", (0, 0.21, 0.34), (0, 1, 0), (-3.0, 1.2)),
    ("left_elbow_joint", "revolute", "left_upper_arm_link", "left_forearm_link", (0, 0, -0.28), (0, 1, 0), (-2.2, 0.1)),
    ("right_shoulder_pitch_joint", "revolute", "torso_link", "right_upper_arm_link", (0, -0.21, 0.34), (0, 1, 0), (-3.0, 1.2)),
    ("right_elbow_joint", "revolute", "right_upper_arm_link", "right_forearm_link", (0, 0, -0.28), (0, 1, 0), (-2.2, 0.1)),
    ("left_hip_pitch_joint", "revolute", "pelvis", "left_thigh_link", (0, 0.10, -0.06), (0, 1, 0), (-2.0, 0.6)),
    ("left_knee_joint", "revolute", "left_thigh_link", "left_shin_link", (0, 0, -0.40), (0, 1, 0), (0.0, 2.4)),
    ("left_ankle_joint", "fixed", "left_shin_link", "left_foot_link", (0, 0, -0.38), None, None),
    ("right_hip_pitch_joint", "revolute", "pelvis", "right_thigh_link", (0, -0.10, -0.06), (0, 1, 0), (-2.0, 0.6)),
    ("right_knee_joint", "revolute", "right_thigh_link", "right_shin_link", (0, 0, -0.40), (0, 1, 0), (0.0, 2.4)),
    ("right_ankle_joint", "fixed", "right_shin_link", "right_foot_link", (0, 0, -0.38), None, None),
]
MOVABLE = [j[0] for j in JOINTS if j[1] != "fixed"]


def fmt(v):
    return " ".join(f"{x:g}" for x in v)


def box_stl(sx, sy, sz):
    """以原点为中心的长方体，二进制 STL（12 个三角形，法线朝外）。"""
    hx, hy, hz = sx / 2, sy / 2, sz / 2
    faces = []
    for axis in range(3):
        for sign in (1, -1):
            n = [0.0, 0.0, 0.0]
            n[axis] = float(sign)
            u, v = [(1, 2), (2, 0), (0, 1)][axis]
            quad = []
            for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                p = [0.0, 0.0, 0.0]
                p[axis] = sign
                p[u], p[v] = a * sign, b
                quad.append(tuple(c * h for c, h in zip(p, (hx, hy, hz))))
            faces += [(n, quad[0], quad[1], quad[2]), (n, quad[0], quad[2], quad[3])]
    out = bytearray(b"toy_robot example mesh".ljust(80, b"\0"))
    out += struct.pack("<I", len(faces))
    for n, a, b, c in faces:
        out += struct.pack("<12fH", *n, *a, *b, *c, 0)
    return bytes(out)


def urdf_text():
    lines = ['<?xml version="1.0"?>', '<!-- 示例机器人：由 tools/make_example.py 生成，方块拼成，仅用于演示 -->',
             '<robot name="toy_robot">']
    for name, vis in LINKS.items():
        if not vis:
            lines.append(f'  <link name="{name}"/>')
            continue
        lines.append(f'  <link name="{name}">')
        for mesh, xyz in vis:
            lines += [ "    <visual>", f'      <origin xyz="{fmt(xyz)}" rpy="0 0 0"/>',
                      f'      <geometry><mesh filename="meshes/{mesh}.stl"/></geometry>', "    </visual>"]
        lines.append("  </link>")
    for name, typ, parent, child, xyz, axis, lim in JOINTS:
        lines += [f'  <joint name="{name}" type="{typ}">', f'    <parent link="{parent}"/>', f'    <child link="{child}"/>',
                  f'    <origin xyz="{fmt(xyz)}" rpy="0 0 0"/>']
        if axis:
            lines.append(f'    <axis xyz="{fmt(axis)}"/>')
        if lim:
            lines.append(f'    <limit lower="{lim[0]:g}" upper="{lim[1]:g}" effort="10" velocity="5"/>')
        lines.append("  </joint>")
    lines.append("</robot>")
    return "\n".join(lines) + "\n"


def quat_yaw(yaw):
    return (0.0, 0.0, math.sin(yaw / 2), math.cos(yaw / 2))


def row(x, y, z, yaw, q):
    vals = [x, y, z, *quat_yaw(yaw)] + [q.get(n, 0.0) for n in MOVABLE]
    return ",".join(f"{v:.6f}" for v in vals)


def wave(k, frames=150):
    """四个机器人围成一圈，面朝圆心，轮流挥手。k = 0..3"""
    ang = math.pi / 4 + k * math.pi / 2
    x, y = 0.8 * math.cos(ang), 0.8 * math.sin(ang)
    out = []
    for f in range(frames):
        t = f / FPS
        ph = 2 * math.pi * (t / 3.0) - k * math.pi / 2
        lift = max(0.0, math.sin(ph))
        q = {"left_shoulder_pitch_joint": -2.6 * lift, "left_elbow_joint": -0.6 * lift * (1 + 0.5 * math.sin(6 * ph)),
             "right_shoulder_pitch_joint": 0.15 * math.sin(ph), "right_elbow_joint": -0.3,
             "waist_yaw_joint": 0.2 * math.sin(ph), "head_yaw_joint": 0.4 * math.sin(ph + 0.5)}
        out.append(row(x, y, STAND_Z, ang + math.pi, q))
    return out


def squat(k, frames=200):
    """两个机器人面对面下蹲，节奏错开。k = 0..1"""
    x, yaw = (0.6, math.pi) if k == 0 else (-0.6, 0.0)
    out = []
    for f in range(frames):
        t = f / FPS
        phi = 0.55 * (1 - math.cos(2 * math.pi * (t / 2.0) + k * math.pi)) / 2
        z = 0.06 + (0.40 + 0.43) * math.cos(phi)      # 髋 0.06 + 大腿 0.40 + 小腿到脚底 0.43
        q = {"left_hip_pitch_joint": -phi, "right_hip_pitch_joint": -phi, "left_knee_joint": 2 * phi,
             "right_knee_joint": 2 * phi, "left_shoulder_pitch_joint": -1.2 * phi / 0.55,
             "right_shoulder_pitch_joint": -1.2 * phi / 0.55}
        out.append(row(x, 0.0, z, yaw, q))
    return out


def write(dst):
    dst = Path(dst)
    model = dst / "toy_robot"
    (model / "meshes").mkdir(parents=True, exist_ok=True)
    (model / "toy_robot.urdf").write_text(urdf_text(), encoding="utf-8")
    for name, size in MESHES.items():
        (model / "meshes" / f"{name}.stl").write_bytes(box_stl(*size))
    data = dst / "data"
    data.mkdir(parents=True, exist_ok=True)
    files = {f"DEMO_WAVE_P{k + 1}.csv": wave(k) for k in range(4)}
    files |= {f"DEMO_SQUAT_P{k + 1}.csv": squat(k) for k in range(2)}
    for name, rows in files.items():
        (data / name).write_text("\n".join(rows) + "\n", encoding="utf-8")
    return dst


if __name__ == "__main__":
    out = write(sys.argv[1] if len(sys.argv) > 1 else ROOT / "examples")
    print(f"已生成 {out}")
