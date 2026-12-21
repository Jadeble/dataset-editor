"""批量导入只在临时副本中测试，包含追加失败和目录记忆。"""
import copy
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
import batch_import  # noqa: E402
import import_sources as sources  # noqa: E402
import scene_core as sc  # noqa: E402
import scene_server  # noqa: E402


class Batch(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="test_import_")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.scenes = self.root / "场景"
        self.config = self.root / "settings"
        self.base = self.root / "数据 测试"
        self.urdf = ROOT / "examples/toy_robot/toy_robot.urdf"
        self.model = sources.model_option(self.urdf, "示例模型")
        self.svc = self.service()
        self.scene = self.svc.scene
        self.files = []
        for name, src in [("1/TEST_1V1_001_G.csv", "WAVE_P1"), ("1/TEST_1V1_001_S.CSV", "WAVE_P2"),
                          ("2/TEST_1V2_003_G.csv", "SQUAT_P1"), ("2/TEST_1V2_003_JS.csv", "SQUAT_P2"),
                          ("2/TEST_1V2_003_XC.csv", "WAVE_P3")]:
            p = self.base / name
            p.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(ROOT / f"examples/data/DEMO_{src}.csv", p)
            self.files.append(p)

    def service(self, dialog=None):
        svc = scene_server.Service(self.scenes, ROOT / "src/web", ROOT / "src/vendor",
                                   config_dir=self.config, dialog=dialog)
        self.addCleanup(svc.shutdown)
        return svc

    def payload(self, indices, run=True):
        rows = []
        names = "ABABC"
        for i in indices:
            path = self.files[i]
            rows.append(dict(path=str(path), sha=sc.sha_file(path), group=sc.group_of(path), role=sc.suffix_of(path),
                             rid=names[i]))
        return dict(rows=rows, folder=str(self.scene.folder) if self.scene.running else None,
                    models={rid: self.model for rid in "ABC"}, run=run,
                    next=sc.robot_name(self.scene.data["next_robot"]))

    def apply(self, indices, run=True):
        return self.svc.post("/api/import/apply", self.payload(indices, run))

    def snapshot(self):
        return (copy.deepcopy(self.scene.data), sorted(self.scene.models),
                {str(p.relative_to(self.scenes)): sc.sha_file(p) if p.is_file() else None
                 for p in self.scenes.rglob("*")})

    def test_recursion_shape_missing_and_skip(self):
        (self.base / "1" / "_缺_TEST_1V1_005_L.txt").write_text("任意说明")
        (self.base / "1" / "回放.html").write_text("<html></html>")
        (self.base / "2" / "循环").symlink_to(self.base, target_is_directory=True)
        for name in (".tmp", "_备份", "_回收站"):
            (self.base / name).mkdir()
            shutil.copy(self.files[0], self.base / name / "ignored.csv")
        self.assertEqual(sources.scan([self.base], recursive=False)["files"], [])
        info = sources.scan([f'"{self.base}"', str(self.files[1]), self.base.as_uri()])
        self.assertEqual(info["markers"], ["TEST_1V1_005_L"])
        self.assertEqual(info["problems"], [])
        self.assertEqual(len(info["files"]), 5)
        self.assertEqual({x["cols"] for x in info["files"]}, {self.model["nc"]})
        self.assertTrue(all(x["frames"] and x["sha"] == sc.sha_file(x["path"]) for x in info["files"]))

    def test_numeric_preflight(self):
        cases = ["", "a,b,c", "1,2,3", "0,0,0,0,0,0,0", "0,0,nan,0,0,0,1",
                 "0,0,0,0,0,0,1\n0,0,0,0,0,0,1,0"]
        for i, text in enumerate(cases):
            (self.base / f"{i}.csv").write_text(text)
        (self.base / "bom.csv").write_text("\ufeff0,0,0,0,0,0,1\n")
        result = sources.scan([self.base, self.root / "不存在"])
        self.assertEqual(len(result["problems"]), len(cases) + 1)
        self.assertEqual(len(result["files"]), 6)
        self.assertEqual(sc.read_csv(self.base / "bom.csv", 7)[0][-1], 1)
        self.assertRaises(sc.SceneError, sources.local_path, "file://network/data.csv")

    def test_partial_selection_lists_siblings_without_importing(self):
        info = sources.scan([self.files[2]])
        self.assertEqual([f["path"] for f in info["files"]], [str(self.files[2])])
        self.assertEqual({f["path"] for f in info["siblings"]}, {str(f) for f in self.files[3:]})
        self.assertFalse(any("sha" in f for f in info["siblings"]))
        self.assertFalse(self.scenes.exists())

    def test_memory_then_run_shared_model_and_custom_groups(self):
        result = self.apply([0, 1], run=False)
        self.assertFalse(self.scene.running)
        self.assertFalse(self.scenes.exists())
        self.assertEqual(result["created"], ["A", "B"])
        req = self.payload([4, 3, 2])
        for row in req["rows"]:
            row["group"] = "组名调整"
        self.svc.post("/api/import/apply", req)
        self.assertTrue(self.scene.running)
        self.assertEqual(len(self.scene.models), 1)
        self.assertEqual(len(list((self.scene.folder / "模型").glob("*"))), 1)
        self.assertEqual(self.scene.data["next_robot"], 3)
        self.assertEqual(self.scene.robot("C")["datasets"][0]["group"], "组名调整")
        self.assertEqual(sc.dataset_alias(self.scene.robot("B"), self.scene.robot("B")["datasets"][1]), "JS")
        self.scene.update_robot("B", alias="自定义")
        self.assertEqual(sc.dataset_alias(self.scene.robot("B"), self.scene.robot("B")["datasets"][1]), "自定义")
        self.scene.release_lock()
        again = sc.open_scene(self.scenes, self.scene.folder)
        self.addCleanup(again.release_lock)
        self.assertEqual(again.data, self.scene.data)
        for r in again.data["robots"]:
            for d in r["datasets"]:
                self.assertEqual(sc.sha_file(again.source_of(d)), d["sha256"])
                self.assertEqual(again.source_of(d).stat().st_mode & 0o777, 0o444)
                self.assertEqual(again.load_dataset(r["id"], d["id"])["frames"], d["frames"])

    def test_append_existing_preserves_edits_and_source(self):
        self.apply([0, 1])
        original = self.scene.robot("A")["datasets"][0]
        saved = self.scene.path(original["mod"])
        saved.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(self.files[1], saved)
        sha = sc.sha_file(saved)
        self.scene.write_draft({"items": [{"id": 123}]})
        self.scene.set_meta(group=original["group"])
        draft = self.scene.read_draft()
        result = self.apply([2, 3])
        self.assertEqual(result["created"], [])
        result = self.apply([4])
        self.assertEqual(result["created"], ["C"])
        self.assertEqual(len(self.scene.models), 1)
        self.assertEqual(self.scene.read_draft(), draft)
        self.assertEqual(self.scene.data["group"], original["group"])
        self.assertEqual(sc.sha_file(saved), sha)
        self.assertEqual(self.scene.robot("A")["datasets"][0], original)
        self.assertEqual(self.scene.robot("A")["active"], original["id"])
        before = self.snapshot()
        with self.assertRaisesRegex(sc.SceneError, "已有"):
            self.apply([0])
        self.assertEqual(before, self.snapshot())
        self.assertFalse(sources.scan([self.scene.folder])["files"])

    def test_bad_input_does_not_leave_robots_or_files(self):
        before = self.snapshot()
        req = self.payload([0, 1])
        for key, value in [("sha", "stale"), ("rid", "A"), ("role", "G"), ("rid", "E"), ("group", "")]:
            case = copy.deepcopy(req)
            case["rows"][1][key] = value
            with self.assertRaises(sc.SceneError, msg=key):
                batch_import.commit(self.scene, case)
            self.assertEqual(self.snapshot(), before)
        case = copy.deepcopy(req)
        case["models"]["A"]["sha"] = "changed"
        with self.assertRaisesRegex(sc.SceneError, "模型"):
            batch_import.commit(self.scene, case)
        self.files[1].write_text("0,0,0,0,0,0,1")
        with self.assertRaisesRegex(sc.SceneError, "列"):
            batch_import.commit(self.scene, req)
        self.assertEqual(self.snapshot(), before)

    def test_moved_source_or_stale_preview(self):
        self.apply([0, 1])
        req = self.payload([2, 3, 4])
        before = self.snapshot()
        self.files[4].write_bytes(self.files[0].read_bytes())
        with self.assertRaisesRegex(sc.SceneError, "发生变化"):
            batch_import.commit(self.scene, req)
        req["folder"] = None
        with self.assertRaisesRegex(sc.SceneError, "场景已切换"):
            batch_import.commit(self.scene, req)
        self.assertEqual(self.snapshot(), before)

    def test_rollback_append_on_disk_error(self):
        self.apply([0, 1])
        req = self.payload([2, 3, 4])
        another = self.root / "另一个模型"
        shutil.copytree(self.urdf.parent, another)
        path = another / self.urdf.name
        path.write_text(path.read_text() + "\n")
        req["models"]["C"] = sources.model_option(path, "新模型")
        before = self.snapshot()
        with patch.object(sc, "write_json", side_effect=OSError("disk full")):
            with self.assertRaisesRegex(OSError, "disk full"):
                batch_import.commit(self.scene, req)
        self.assertEqual(self.snapshot(), before)
        batch_import.commit(self.scene, req)
        self.assertEqual(len(self.scene.models), 2)
        self.assertTrue(all(Path(m["urdf"]).is_file() for m in self.scene.models.values()))

    def test_untracked_file_is_never_replaced(self):
        self.apply([0, 1])
        for sub in ("原始", "修改"):
            dest = self.scene.folder / sub / "C" / self.files[4].name
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_text("Keep this")
            before = self.snapshot()
            with self.assertRaisesRegex(sc.SceneError, "已存在"):
                self.apply([2, 3, 4])
            self.assertEqual(self.snapshot(), before)
            dest.unlink()

    def test_path_history_by_type_after_restart(self):
        starts = []
        supplied = iter([[str(self.files[0])], [str(self.urdf)], [], [str(self.base / "2")],
                         [str(self.root / "场景" / "编号")], [], [], []])
        (self.root / "场景" / "编号").mkdir(parents=True)

        def pick(kind, title, start):
            starts.append(Path(start))
            return next(supplied)
        service = self.service(pick)
        for k in ("csv", "urdf", "csv", "dir", "scene_dir"):
            service.dialog_call(dict(kind=k))
        service = self.service(pick)
        for k in ("csv", "urdf", "scene_dir"):
            service.dialog_call(dict(kind=k))
        self.assertEqual(starts[2:4], [self.base / "1"] * 2)
        self.assertEqual(starts[5:], [self.base / "2", self.urdf.parent, self.scenes])
        service.history.file.write_text("not json")
        self.assertTrue(Path(self.service().history.start("csv")).is_dir())

    def test_multiple_source_order_catalog_and_portable_copy(self):
        a, b = str(self.base / "1"), str(self.base / "2")
        self.svc.post("/api/import/scan", dict(paths=[a, b], added=[b]))
        self.svc.post("/api/import/scan", dict(paths=[a, b], added=[]))
        self.assertEqual(self.service().history.start("csv"), b)
        self.apply(range(5))
        self.svc.history.file.unlink()
        self.assertTrue(self.scene.locked)
        before = self.snapshot()
        result = self.service().get("/api/import/sources", {})
        self.assertTrue(any(f["path"] == str(self.base) and f["combined"] for f in result["dirs"]))
        self.assertTrue(sc.inside(result["models"][0]["urdf"], self.scene.folder))
        self.assertEqual(self.snapshot(), before)


if __name__ == "__main__":
    unittest.main()
