"""后端回归测试。所有写入都在临时目录；模型和数据由 tools/make_example.py 现场生成。

    python3 -m unittest discover -s tests
"""
import base64
import datetime
import json
import math
import os
import re
import shutil
import stat
import sys
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT / "tools"))
import make_example  # noqa: E402
import scene_core as sc  # noqa: E402
import references  # noqa: E402
import scene_export  # noqa: E402
import urdf_model as um  # noqa: E402

NC = 7 + len(make_example.MOVABLE)   # 示例机器人：7 + 10 个关节 = 17 列
W1, W2, W3, W4 = (f"DEMO_WAVE_P{k}.csv" for k in (1, 2, 3, 4))
SQ1 = "DEMO_SQUAT_P1.csv"


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="dataset_editor_test_"))
        self.scenes = self.tmp / "场景"
        ex = make_example.write(self.tmp / "ex")
        self.urdf = ex / "toy_robot" / "toy_robot.urdf"
        self.src = ex / "data"

    def tearDown(self):
        for p in self.tmp.rglob("*"):
            if p.is_file():
                os.chmod(p, 0o644)
        shutil.rmtree(self.tmp, ignore_errors=True)

    def csv(self, name):
        return str(self.src / name)

    def new_scene(self, run=True):
        s = sc.Scene(self.scenes)
        mid = s.add_model(self.urdf)
        for name in (W1, W2):
            s.add_robot(mid, [self.csv(name)])
        if run:
            s.run()
        return s


class Repo(unittest.TestCase):
    def test_version_matches_pyproject(self):
        import app_main
        text = (ROOT / "pyproject.toml").read_text(encoding="utf-8")
        self.assertEqual(re.search(r'^version\s*=\s*"([^"]+)"', text, re.M).group(1), app_main.VERSION)

    def test_examples_up_to_date(self):
        """仓库里的 examples/ 必须与生成脚本的输出一致（改了 make_example.py 要重新生成）。"""
        with tempfile.TemporaryDirectory() as d:
            fresh = make_example.write(Path(d))
            mine = sorted(p.relative_to(fresh) for p in fresh.rglob("*") if p.is_file())
            repo = sorted(p.relative_to(ROOT / "examples") for p in (ROOT / "examples").rglob("*") if p.is_file())
            self.assertEqual(mine, repo)
            for rel in mine:
                self.assertEqual((fresh / rel).read_bytes(), (ROOT / "examples" / rel).read_bytes(), str(rel))

    def test_frontend_files(self):
        for n in ("three.min.js", "OrbitControls.js", "STLLoader.js"):
            self.assertTrue((ROOT / "src" / "vendor" / n).is_file(), n)
        for n in ("index.html", "app.js", "core.js", "panel.js", "scene_ui.js", "export_viewer.js", "export.template.html", "icon.svg",
                  "edit_stack.js", "rig.js", "motion.js", "ground.js", "support.js", "contact.js", "avoid.js", "quality.js",
                  "studio.js", "studio.css", "toolbox.js", "timeline.js", "handles.js", "curve.js",
                  "guide_data.js", "guide.js", "guide.css", "hints.js"):
            self.assertTrue((ROOT / "src" / "web" / n).is_file(), n)


class Naming(Base):
    def test_robot_names(self):
        self.assertEqual([sc.robot_name(i) for i in (0, 1, 25, 26, 27, 51, 52)], ["A", "B", "Z", "AA", "AB", "AZ", "BA"])

    def test_groups(self):
        self.assertEqual(sc.group_of("DEMO_WAVE_P1.csv"), "DEMO_WAVE")
        self.assertEqual(sc.group_of("FIGHT_004_L (2).csv"), "FIGHT_004")
        self.assertEqual(sc.suffix_of("DEMO_WAVE_P2.csv"), "P2")
        self.assertEqual(sc.group_of("plain.csv"), "plain")

    def test_scene_ids(self):
        day = datetime.date(2026, 11, 27)
        self.scenes.mkdir()
        self.assertEqual(sc.next_scene_id(self.scenes, day), "2026112701")
        (self.scenes / "2026112701").mkdir()
        (self.scenes / "2026112703").mkdir()
        self.assertEqual(sc.next_scene_id(self.scenes, day), "2026112702")
        (self.scenes / "2026112702").mkdir()
        self.assertEqual(sc.next_scene_id(self.scenes, day), "2026112704")
        for k in range(4, 100):
            (self.scenes / f"20261127{k:02d}").mkdir()
        self.assertEqual(sc.next_scene_id(self.scenes, day), "20261127100")


class Model(Base):
    def test_example_robot(self):
        m = um.parse(self.urdf)
        self.assertEqual((m["robot"], m["root"], m["nc"]), ("toy_robot", "pelvis", NC))
        cols = {j["name"]: j["col"] for j in m["joints"] if "col" in j}
        self.assertEqual(m["joint_names"], make_example.MOVABLE, "CSV 列按 URDF 中关节的出现顺序")
        self.assertEqual([cols[n] for n in m["joint_names"]], list(range(7, NC)))
        self.assertNotIn("head_camera_joint", cols, "fixed 关节不占列")
        by = {j["name"]: j for j in m["joints"]}
        self.assertNotIn("limit", by["head_yaw_joint"], "continuous 关节没有限位")
        self.assertEqual(by["left_knee_joint"]["limit"], [0.0, 2.4])
        self.assertEqual(len(m["meshes"]), len(make_example.MESHES))

    def _copy_model(self, mesh_ref):
        d = self.tmp / "pkg" / "my_robot"
        shutil.rmtree(d, ignore_errors=True)
        (d / "urdf").mkdir(parents=True)
        shutil.copytree(self.urdf.parent / "meshes", d / "meshes")
        text = self.urdf.read_text(encoding="utf-8")
        for p in (self.urdf.parent / "meshes").iterdir():
            text = text.replace(f'"meshes/{p.name}"', f'"{mesh_ref(p.name, d)}"')
        (d / "urdf" / "r.urdf").write_text(text, encoding="utf-8")
        return d / "urdf" / "r.urdf"

    def test_mesh_paths(self):
        ref = um.parse(self.urdf)
        for kind, fn in (("package", lambda n, d: f"package://my_robot/meshes/{n}"),
                         ("absolute", lambda n, d: str(d / "meshes" / n)),
                         ("relative", lambda n, d: f"../meshes/{n}")):
            with self.subTest(kind):
                m = um.parse(self._copy_model(fn))
                self.assertEqual(len(m["meshes"]), len(ref["meshes"]))
                self.assertTrue(all(Path(p).is_file() for p in m["meshes"].values()))
                xml = um.rewrite_urdf(m["urdf"], m)
                self.assertNotIn("package://", xml)

    def test_missing_mesh(self):
        p = self._copy_model(lambda n, d: f"package://my_robot/meshes/{n}")
        victim = sorted((p.parent.parent / "meshes").iterdir())[0]
        os.remove(victim)
        with self.assertRaises(um.ModelError) as cm:
            um.parse(p)
        self.assertIn("找不到网格", str(cm.exception))

    def test_bad_joint_type(self):
        p = self.tmp / "bad.urdf"
        p.write_text(self.urdf.read_text(encoding="utf-8").replace('type="continuous"', 'type="prismatic"'), encoding="utf-8")
        shutil.copytree(self.urdf.parent / "meshes", self.tmp / "meshes")
        with self.assertRaises(um.ModelError) as cm:
            um.parse(p)
        self.assertIn("prismatic", str(cm.exception))


class Lifecycle(Base):
    def test_draft_scene_in_memory(self):
        s = self.new_scene(run=False)
        self.assertFalse(s.running)
        self.assertFalse(self.scenes.exists())
        self.assertEqual([r["id"] for r in s.data["robots"]], ["A", "B"])
        self.assertEqual([r["alias"] for r in s.data["robots"]], ["P1", "P2"])
        self.assertEqual(len(s.data["models"]), 1, "同一 URDF 只存一份")
        d = s.load_dataset("A", W1)
        self.assertEqual(d["nc"], NC)
        self.assertIsNone(d["mod"])

    def test_run_layout(self):
        s = self.new_scene()
        today = f"{datetime.date.today():%Y%m%d}"
        self.assertEqual(s.folder.name, today + "01")
        for rel in ("scene.json", "场景.lock", "模型/toy_robot/toy_robot.urdf", f"原始/A/{W1}", f"原始/B/{W2}", "修改"):
            self.assertTrue((s.folder / rel).exists(), rel)
        mode = stat.S_IMODE((s.folder / f"原始/A/{W1}").stat().st_mode)
        self.assertEqual(mode & 0o222, 0, "原始副本应只读")
        meshes = list((s.folder / "模型/toy_robot/meshes").iterdir())
        self.assertEqual(len(meshes), len(make_example.MESHES))
        m = um.parse(s.folder / "模型/toy_robot/toy_robot.urdf")
        self.assertTrue(all(sc.inside(p, s.folder) for p in m["meshes"].values()))
        data = json.loads((s.folder / "scene.json").read_text(encoding="utf-8"))
        self.assertNotIn(str(self.src), json.dumps(data["robots"][0]["datasets"][0]["orig"]))
        s2 = self.new_scene()
        self.assertEqual(s2.folder.name, today + "02")

    def test_reuse_model_and_add_more(self):
        s = self.new_scene()
        mid2 = s.add_model(self.urdf)
        self.assertEqual(list(s.data["models"]), [mid2])
        r = s.add_robot(mid2, [self.csv(W3), self.csv(W4)])
        self.assertEqual(r["id"], "C")
        self.assertEqual(len(r["datasets"]), 2)
        self.assertTrue((s.folder / f"原始/C/{W4}").exists())
        added, skipped = s.add_datasets("A", [self.csv(W1), self.csv(SQ1)])
        self.assertEqual([d["id"] for d in added], [SQ1])
        self.assertEqual(len(skipped), 1)
        self.assertEqual(added[0]["group"], "DEMO_SQUAT")
        # 同名不同内容 → 自动改名
        other = self.tmp / "other"
        other.mkdir()
        shutil.copyfile(self.src / W2, other / W1)
        added, _ = s.add_datasets("A", [str(other / W1)])
        self.assertEqual(added[0]["id"], "DEMO_WAVE_P1 (2).csv")
        self.assertEqual(added[0]["group"], "DEMO_WAVE")

    def test_bad_csv(self):
        s = self.new_scene()
        bad = self.tmp / "bad.csv"
        bad.write_text("1,2,3\n", encoding="utf-8")
        with self.assertRaises(sc.SceneError) as cm:
            s.add_datasets("A", [str(bad)])
        self.assertIn(f"{NC} 列", str(cm.exception))
        hdr = self.tmp / "hdr.csv"
        hdr.write_text("a,b\n", encoding="utf-8")
        with self.assertRaises(sc.SceneError):
            s.add_datasets("A", [str(hdr)])

    def test_run_rejects_changed_source(self):
        s = self.new_scene(run=False)
        first = (self.src / W1).read_text(encoding="utf-8").splitlines(keepends=True)[0]
        with open(self.src / W1, "a", encoding="utf-8") as f:
            f.write(first)
        with self.assertRaises(sc.SceneError):
            s.run()
        self.assertFalse(s.running)
        self.assertEqual(list(self.scenes.iterdir()), [], "失败的运行不留下文件夹")


class Saving(Base):
    def rows(self, s, rid, did, delta=0.1, frame=5, col=10):
        d = s.load_dataset(rid, did)
        nc = d["nc"]
        rows = [d["orig"][i * nc:(i + 1) * nc] for i in range(d["frames"])]
        rows[frame][col] += delta
        return rows, d

    def test_preserve_unapplied_draft(self):
        s = self.new_scene()
        self.assertIsNone(s.archive_draft())
        s.write_draft({"items": [{"robot": "A", "dataset": W1, "stage": {"ops": ["动作"]}}]})
        current = s.read_draft()
        backup = s.archive_draft()
        self.assertEqual(s.archive_draft(), backup)
        s.write_draft(None)
        self.assertIsNone(s.read_draft())
        self.assertEqual(json.loads((s.folder / backup).read_text(encoding="utf-8")), current)

    def test_save_only_mod(self):
        s = self.new_scene()
        before = {p: p.read_bytes() for p in (s.folder / "原始").rglob("*.csv")}
        rows, d = self.rows(s, "A", W1)
        written, entry = s.save([dict(robot="A", dataset=W1, rows=rows, mtime=d["mtime"])],
                                log=dict(note="测试", items=[dict(robot="A", alias="P1", dataset=W1,
                                                                   keyframes=[dict(f=5, pre=0, post=0, cols=[dict(name="x", **{"from": 0, "to": 1})])],
                                                                   changed=[[5, 5]])]))
        target = s.folder / f"修改/A/{W1}"
        self.assertTrue(target.exists())
        self.assertEqual(list(written), [f"A/{W1}"])
        self.assertEqual({p: p.read_bytes() for p in (s.folder / "原始").rglob("*.csv")}, before)
        self.assertFalse((s.folder / "修改/B").exists())
        self.assertTrue((s.folder / "修改记录.json").exists())
        self.assertIn("未平滑", (s.folder / "修改记录.md").read_text(encoding="utf-8"))
        again = s.load_dataset("A", W1)
        self.assertAlmostEqual(again["mod"][5 * NC + 10], rows[5][10], places=6)
        self.assertEqual(len(again["log"]), 1)
        self.assertTrue(s.public()["robots"][0]["datasets"][0]["modified"])
        # 第二次保存：有备份；旧 mtime → 冲突
        rows2, _ = self.rows(s, "A", W1, delta=0.2)
        with self.assertRaises(sc.Conflict):
            s.save([dict(robot="A", dataset=W1, rows=rows2, mtime=None)])
        written, _ = s.save([dict(robot="A", dataset=W1, rows=rows2, mtime=again["mtime"])])
        self.assertTrue((s.folder / written[f"A/{W1}"]["backup"]).exists())

    def test_rollback_on_second_csv_or_log_error(self):
        s = self.new_scene()
        def item(rid, did, delta):
            rows, d = self.rows(s, rid, did, delta=delta)
            return dict(robot=rid, dataset=did, rows=rows, mtime=d["mtime"])
        s.save([item("A", W1, 0.1)])
        s.write_draft({"items": [{"robot": "A", "dataset": W1, "edits": []}]})
        before = {p: p.read_bytes() for p in s.folder.rglob("*") if p.is_file()}
        batch = [item("A", W1, 0.2), item("B", W2, 0.2)]
        real_replace = os.replace
        for failed in [s.folder / f"修改/B/{W2}", s.folder / sc.LOG_MD, s.folder / sc.SCENE_FILE]:
            def replace(src, dest):
                if dest == failed:
                    raise OSError("模拟写入失败")
                return real_replace(src, dest)
            with self.subTest(failed), patch.object(os, "replace", side_effect=replace):
                with self.assertRaisesRegex(OSError, "模拟写入失败"):
                    s.save(batch, draft=None)
                self.assertEqual({p: p.read_bytes() for p in s.folder.rglob("*") if p.is_file()}, before)
        op = dict(label="两人对位", at=5, a=1, b=10, count=10)
        s.save(batch, log=dict(items=[dict(robot="A", dataset=W1, operations=[op])]), draft=None)
        self.assertIsNone(s.read_draft())
        self.assertIn("两人对位", s.path(sc.LOG_MD).read_text())
        self.assertEqual(s.load_dataset("A", W1)["log"][-1]["items"][0]["operations"], [op])

    def test_read_only_reference_and_backups(self):
        s = self.new_scene()
        for delta in [0.25, 0.5]:
            rows, d = self.rows(s, "A", W1, delta)
            s.save([dict(robot="A", dataset=W1, rows=rows, mtime=d["mtime"])])
        other = self.new_scene()
        before = {p: p.stat().st_mtime_ns for p in self.scenes.rglob("*") if p.is_file()}
        items = references.catalog(other, "A")["items"]
        ref = next(i for i in items if i["scene"] == s.folder.name and i["rid"] == "A")
        self.assertFalse(ref["current"])
        self.assertEqual(len(ref["versions"]), 3)
        data = [references.load(other, "A", v["id"]) for v in ref["versions"]]
        self.assertEqual(data[0]["names"], s.models[s.robot("A")["model"]]["joint_names"])
        values = [r["values"][5*NC+10] for r in data]
        self.assertAlmostEqual(values[0]-values[1], 0.5, places=6)
        self.assertAlmostEqual(values[2]-values[1], 0.25, places=6)
        self.assertEqual({p: p.stat().st_mtime_ns for p in self.scenes.rglob("*") if p.is_file()}, before)
        with self.assertRaises(sc.SceneError):
            references.load(other, "A", "../" + W1)
        src = s.path(f"修改/A/{W1}")
        src.unlink()
        src.symlink_to(self.src / W1)
        with self.assertRaises(sc.SceneError):
            references.load(other, "A", ref["versions"][0]["id"])

    def test_duplicate_save_and_late_conflict(self):
        s = self.new_scene()
        rows, _ = self.rows(s, "A", W1)
        item = dict(robot="A", dataset=W1, rows=rows, mtime=None)
        with self.assertRaisesRegex(sc.SceneError, "重复"):
            s.save([item, item])
        real_backup = s._backup
        def race(rid, target):
            target.write_text("外部写入", encoding="utf-8")
            return real_backup(rid, target)
        with patch.object(s, "_backup", side_effect=race):
            with self.assertRaises(sc.Conflict):
                s.save([item])
        self.assertEqual(s.path(f"修改/A/{W1}").read_text(), "外部写入")

    def test_validation_before_write(self):
        s = self.new_scene()
        good, d = self.rows(s, "A", W1)
        bad, _ = self.rows(s, "B", W2)
        bad[3][3] = 5.0  # 四元数未归一化
        with self.assertRaises(sc.SceneError):
            s.save([dict(robot="A", dataset=W1, rows=good, mtime=None),
                    dict(robot="B", dataset=W2, rows=bad, mtime=None)])
        self.assertFalse((s.folder / f"修改/A/{W1}").exists(), "校验失败时一条都不写")
        with self.assertRaises(sc.SceneError):
            s.save([dict(robot="A", dataset=W1, rows=good[:-1], mtime=None)])

    def test_refuse_outside_targets(self):
        s = self.new_scene()
        rows, _ = self.rows(s, "A", W1)
        r, d = s.dataset("A", W1)
        for evil in (f"原始/A/{W1}", "../evil.csv", "修改/../原始/A/x.csv"):
            d["mod"] = evil
            with self.subTest(evil), self.assertRaises(sc.SceneError):
                s.save([dict(robot="A", dataset=W1, rows=rows, mtime=None)], force=True)
        self.assertFalse((self.scenes / "evil.csv").exists())

    def test_not_running(self):
        s = self.new_scene(run=False)
        with self.assertRaises(sc.SceneError):
            s.save([dict(robot="A", dataset=W1, rows=[], mtime=None)])


class Deleting(Base):
    def test_recycle(self):
        s = self.new_scene()
        s.add_datasets("A", [self.csv(SQ1)])
        moved = s.delete_dataset("A", SQ1)
        self.assertTrue((s.folder / moved / f"原始/A/{SQ1}").exists())
        self.assertFalse((s.folder / f"原始/A/{SQ1}").exists())
        mid = s.data["robots"][0]["model"]
        with self.assertRaises(sc.SceneError) as cm:
            s.delete_model(mid)
        self.assertIn("A", str(cm.exception))
        s.delete_robot("A")
        s.delete_robot("B")
        self.assertEqual(s.data["robots"], [])
        s.delete_model(mid)
        self.assertFalse((s.folder / "模型" / mid).exists())
        self.assertGreater(s.recycle_size(), 0)
        s.empty_recycle()
        self.assertEqual(s.recycle_size(), 0)
        r = s.add_robot(s.add_model(self.urdf), [self.csv(W3)])
        self.assertEqual(r["id"], "C", "删除后名字不复用")

    def test_active_after_delete(self):
        s = self.new_scene()
        s.add_datasets("A", [self.csv(SQ1)])
        s.delete_dataset("A", W1)
        self.assertEqual(s.robot("A")["active"], SQ1)
        s.delete_dataset("A", SQ1)
        self.assertIsNone(s.robot("A")["active"])


class Reopen(Base):
    def test_reopen_and_lock(self):
        s = self.new_scene()
        s.set_meta(name="挥手测试", smooth=dict(pre=5, post=15), group="DEMO_WAVE", view=dict(p=[1, 2, 3]))
        s.write_draft(dict(edits={"A": 1}))
        # 另一个活着的编辑器进程持锁 → 拒绝打开
        import subprocess
        other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)", "app_main"])
        try:
            (s.folder / "场景.lock").write_text(json.dumps(dict(pid=other.pid, host=os.uname().nodename)), encoding="utf-8")
            with self.assertRaises(sc.SceneError):
                sc.open_scene(self.scenes, s.folder)
        finally:
            other.kill()
            other.wait()
        s.locked = False
        s2 = sc.open_scene(self.scenes, s.folder)
        pub = s2.public()
        self.assertEqual((pub["name"], pub["smooth"], pub["group"]), ("挥手测试", dict(pre=5, post=15), "DEMO_WAVE"))
        self.assertEqual([r["id"] for r in pub["robots"]], ["A", "B"])
        self.assertTrue(pub["has_draft"])
        self.assertEqual(s2.read_draft()["edits"], {"A": 1})
        self.assertEqual(s2.load_dataset("B", W2)["frames"], s.load_dataset("B", W2)["frames"])
        s2.release_lock()
        self.assertFalse((s.folder / "场景.lock").exists())

    def test_stale_lock(self):
        s = self.new_scene()
        s.release_lock()
        (s.folder / "场景.lock").write_text(json.dumps(dict(pid=999999999, host=os.uname().nodename)), encoding="utf-8")
        s2 = sc.open_scene(self.scenes, s.folder)
        self.assertTrue(s2.locked)

    def test_import_scene(self):
        s = self.new_scene()
        s.release_lock()
        ext = self.tmp / "外部" / "旧场景"
        shutil.copytree(s.folder, ext.parent / s.folder.name)
        (ext.parent / s.folder.name).rename(ext)
        new = sc.import_scene(self.scenes, ext)
        self.assertNotEqual(new.name, s.folder.name)
        self.assertEqual(json.loads((new / "scene.json").read_text(encoding="utf-8"))["id"], new.name)
        self.assertFalse((new / "场景.lock").exists())
        s3 = sc.open_scene(self.scenes, new)
        self.assertEqual(len(s3.data["robots"]), 2)
        self.assertEqual(len(sc.list_scenes(self.scenes)), 2)
        with self.assertRaises(sc.SceneError):
            sc.import_scene(self.scenes, new)


class Export(Base):
    WEB = ROOT / "src" / "web"
    VENDOR = ROOT / "src" / "vendor"
    rows = Saving.rows

    def test_diff_rows(self):
        o = [[0, 0, 1, 0, 0, 0, 1, 0.0, 0.0] for _ in range(4)]
        m = [list(r) for r in o]
        m[1][8] += 0.1
        m[2][0] += 0.02
        m[3][3:7] = [0.0, 0.0, 0.0998334, 0.9950042]   # 绕 z 转 0.2 rad
        per, summ = scene_export.diff_rows(o, m, 9)
        self.assertEqual(sorted(per), [1, 2, 3])
        self.assertEqual(per[1], [[8, 0.0, round(math.degrees(0.1), 2)]])
        self.assertEqual(per[2], [["pos", [2.0, 0.0, 0.0]]])
        self.assertAlmostEqual(per[3][0][1], math.degrees(0.2), places=1)
        self.assertEqual([x["c"] for x in summ], ["pos", "rot", 8])

    def test_build(self):
        s = self.new_scene()
        before = {p: p.read_bytes() for p in (s.folder / "原始").rglob("*.csv")}
        rows, d = self.rows(s, "A", W1, delta=0.05, frame=7)
        s.save([dict(robot="A", dataset=W1, rows=rows, mtime=d["mtime"])])
        items = [dict(robot="B", dataset=W2), dict(robot="A", dataset=W1)]
        r = scene_export.build(s, "DEMO_WAVE", items, self.VENDOR, self.WEB)
        out = Path(r["path"])
        self.assertEqual(out, s.folder / "导出" / "DEMO_WAVE_对比.html")
        self.assertEqual((r["robots"], r["modified"]), (["A", "B"], dict(A=1, B=0)))
        html = out.read_text(encoding="utf-8")
        # three.min.js 自己就含 __THREE__（全局版本号），所以只检查模板里的占位符位置
        self.assertNotRegex(html, r"<script>__[A-Z]+__</script>|<title>__")
        data = json.loads(html.split("const DATA = ", 1)[1].split(";</script>", 1)[0].replace("<\\/", "</"))
        a, b = data["robots"]
        self.assertEqual((a["id"], a["frames"], list(a["diffs"])), ("A", [7], ["7"]))
        self.assertEqual(a["diffs"]["7"][0][0], 10)
        self.assertIsNone(b["mod"])
        self.assertEqual(len(data["models"]), 1, "同一模型只嵌入一份")
        self.assertEqual(len(base64.b64decode(a["orig"])), a["n"] * NC * 4)
        self.assertEqual({p: p.read_bytes() for p in (s.folder / "原始").rglob("*.csv")}, before)
        self.assertTrue(scene_export.export_path_ok(s, str(out)))
        self.assertFalse(scene_export.export_path_ok(s, str(s.folder / "scene.json")))
        self.assertFalse(scene_export.export_path_ok(s, str(s.folder / "原始" / "A" / W1)))
        # 动作组名里的路径字符不会跑出 导出/
        r2 = scene_export.build(s, "../../逃逸", items[:1], self.VENDOR, self.WEB)
        self.assertEqual(Path(r2["path"]).parent, s.folder / "导出")

    def test_not_running(self):
        s = self.new_scene(run=False)
        with self.assertRaises(sc.SceneError):
            scene_export.build(s, "DEMO_WAVE", [dict(robot="A", dataset=W1)], self.VENDOR, self.WEB)


if __name__ == "__main__":
    unittest.main()
