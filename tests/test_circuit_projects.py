"""Real SQLite and authenticated HTTP checks for the ungraded free circuit studio."""

import json
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from werkzeug.security import generate_password_hash

from backend.apis.circuit_projects import CATALOG
from backend.app import create_app
from backend.shared.db import connect, migrate

ORIGIN = "http://127.0.0.1:5173"
BASE = "/api/v1/circuit-projects"


def document():
    return {"schema_version": 1, "components": [
        {"id": "a", "type": "SWITCH", "x": 20, "y": 30, "label": "输入 A", "params": {"width": 1, "value": 1}},
        {"id": "lamp", "type": "LED", "x": 400, "y": 30, "label": "指示灯", "params": {"width": 1, "value": 0}},
    ], "wires": [{"id": "w1", "from": "a:OUT", "to": "lamp:IN"}]}


class CircuitProjectsTest(TestCase):
    def setUp(self):
        self.temporary = TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.path = Path(self.temporary.name) / "projects.db"
        migrate(self.path)
        self.app = create_app({"TESTING": True, "DATABASE_PATH": str(self.path),
                               "SECRET_KEY": "circuit-project-test-secret", "APP_ORIGIN": ORIGIN})
        self.clients = []
        with closing(connect(self.path)) as db:
            for number in ("FREE0001", "FREE0002"):
                db.execute("INSERT INTO user(student_no,name,password_hash,role,active,created_at,updated_at) "
                           "VALUES(?,?,?,'student',1,?,?)", (number, number,
                           generate_password_hash("test-password", method="pbkdf2:sha256:1000"),
                           "2026-12-02T00:00:00Z", "2026-12-02T00:00:00Z"))
        for number in ("FREE0001", "FREE0002"):
            client = self.app.test_client()
            response = client.post("/api/v1/auth/login", json={"student_no": number, "password": "test-password"},
                                   headers={"Origin": ORIGIN})
            self.assertEqual(response.status_code, 200, response.json)
            client.csrf = response.json["data"]["csrf_token"]
            self.clients.append(client)
        self.client, self.other = self.clients

    def send(self, method, path=BASE, data=None, client=None):
        client = client or self.client
        return client.open(path, method=method, json=data, headers={"Origin": ORIGIN, "X-CSRF-Token": client.csrf})

    def create(self):
        response = self.send("POST", data={"title": "我的电路", "document": document()})
        self.assertEqual(response.status_code, 201, response.json)
        return response.json["data"]

    def test_save_open_revision_conflict_delete_and_database_reopen(self):
        item = self.create()
        self.assertEqual(self.client.get(BASE).json["data"][0]["id"], item["id"])
        with closing(connect(self.path)) as db:
            saved = db.execute("SELECT document_json FROM circuit_project WHERE id=?", (item["id"],)).fetchone()
        self.assertEqual(json.loads(saved[0]), document())
        path = f"{BASE}/{item['id']}"
        self.assertEqual(self.client.get(path).json["data"]["document"], document())
        updated = self.send("PUT", path, {"title": "新名称", "document": document(), "revision": 1})
        self.assertEqual(updated.status_code, 200, updated.json)
        self.assertEqual(updated.json["data"]["revision"], 2)
        conflict = self.send("PUT", path, {"title": "迟到修改", "document": document(), "revision": 1})
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual(conflict.json["error"]["code"], "REVISION_CONFLICT")
        self.assertEqual(self.send("DELETE", path, {"revision": 1}).status_code, 409)
        self.assertEqual(self.send("DELETE", path, {"revision": 2}).status_code, 200)
        self.assertEqual(self.client.get(path).status_code, 404)

    def test_owner_isolation_for_read_update_delete_and_listing(self):
        item = self.create()
        path = f"{BASE}/{item['id']}"
        self.assertEqual(self.other.get(path).status_code, 404)
        self.assertEqual(self.send("PUT", path, {"title": "越权", "document": document(), "revision": 1}, self.other).status_code, 404)
        self.assertEqual(self.send("DELETE", path, {"revision": 1}, self.other).status_code, 404)
        self.assertEqual(self.other.get(BASE).json["data"], [])
        self.assertEqual(self.client.get(path).status_code, 200)

    def test_login_csrf_and_unknown_request_fields(self):
        anonymous = self.app.test_client()
        self.assertEqual(anonymous.get(BASE).status_code, 401)
        self.assertEqual(self.client.post(BASE, json={"title": "x", "document": document()}, headers={"Origin": ORIGIN}).status_code, 403)
        self.assertEqual(self.send("POST", data={"title": "x", "document": document(), "owner_id": 2}).status_code, 400)

    def test_import_validation_and_bad_values_do_not_write(self):
        variants = []
        for field, value in (("schema_version", True), ("components", {}), ("wires", [])):
            bad = document()
            bad[field] = value
            if field != "wires":
                variants.append(bad)
        for change in (lambda d: d["components"][0].update(type="__proto__"),
                       lambda d: d["components"][0].update(x=-1),
                       lambda d: d["components"][0]["params"].update(value=True),
                       lambda d: d["components"][0]["params"].update(width=31),
                       lambda d: d["components"][0]["params"].update(script="alert(1)"),
                       lambda d: d["wires"][0].update(to="missing:IN"),
                       lambda d: d["wires"][0].update(to="a:OUT"),
                       lambda d: d["components"][1]["params"].update(width=8),
                       lambda d: d["wires"].append({"id": "w2", "from": "a:OUT", "to": "lamp:IN"}),
                       lambda d: d["components"].append(d["components"][0].copy())):
            bad = document()
            change(bad)
            variants.append(bad)
        for bad in variants:
            with self.subTest(bad=bad):
                response = self.send("POST", data={"title": "坏电路", "document": bad})
                self.assertEqual(response.status_code, 400, response.json)
        self.assertEqual(self.client.get(BASE).json["data"], [])

    def test_shared_catalog_all_components_memory_and_limit(self):
        board = {"schema_version": 1, "components": [], "wires": []}
        for index, (kind, spec) in enumerate(CATALOG.items()):
            params = {"width": 1, "value": 0} if "width" in spec else {"words": list(range(16))} if kind in ("ROM16X8", "RAM16X8") else {}
            board["components"].append({"id": f"n{index}", "type": kind, "x": index * 10, "y": 20,
                                         "label": spec["label"], "params": params})
        good = self.send("POST", data={"title": "全部器件", "document": board})
        self.assertEqual(good.status_code, 201, good.json)
        board["components"] = [{**board["components"][0], "id": f"x{n}"} for n in range(129)]
        self.assertEqual(self.send("POST", data={"title": "过大", "document": board}).status_code, 400)
        bad = {"schema_version": 1, "components": [{"id": "rom", "type": "ROM16X8", "x": 0, "y": 0,
                                                    "label": "ROM", "params": {"words": [256] * 16}}], "wires": []}
        self.assertEqual(self.send("POST", data={"title": "坏内存", "document": bad}).status_code, 400)
        self.assertEqual(self.send("POST", data={"title": " ", "document": document()}).status_code, 400)

    def test_classroom_models_fix_visible_register_and_actual_store(self):
        from backend.apis.demo import (
            _cpu_initial,
            _cpu_step,
            _sequential_initial,
            _sequential_step,
        )
        register = _sequential_initial()
        values = set()
        for _ in range(8):
            register = _sequential_step(register)
            values.add(register["q"])
        self.assertGreater(len(values), 1)
        cpu = _cpu_initial()
        for _ in range(9):
            cpu = _cpu_step(cpu)
        self.assertEqual(cpu["ram"][0x20], 8)

    def test_comparator_all_cascade_combinations_follow_official_table(self):
        from backend.apis.circuit_lab import evaluate_7485
        table = [(1, 0, 1), (1, 0, 0), (0, 1, 0), (0, 1, 0),
                 (0, 0, 1), (0, 0, 0), (0, 1, 0), (0, 1, 0)]
        for a in range(16):
            for b in range(16):
                for k in range(8):
                    result = evaluate_7485(a, b, k >> 2, (k >> 1) & 1, k & 1)
                    expected = (1, 0, 0) if a > b else (0, 0, 1) if a < b else table[k]
                    self.assertEqual((result["gt"], result["eq"], result["lt"]), expected)
