"""Account-private digital circuit designs; simulation is a learning tool, not a grade."""

import json
import math
import re
from pathlib import Path

from flask import Blueprint, request

from backend.shared.api import ApiError, audit, body, result, stamp, text_field
from backend.shared.auth import require_user
from backend.shared.db import get_db, write

bp = Blueprint("circuit_projects", __name__)
CATALOG = json.loads((Path(__file__).resolve().parents[2] / "frontend/js/digital-catalog.json").read_text(encoding="utf-8"))
ID = re.compile(r"[a-zA-Z0-9_-]{1,64}\Z")


def invalid(message):
    raise ApiError(400, "VALIDATION_ERROR", message)


def integer(value, low, high):
    return type(value) is int and low <= value <= high


def validate_document(document):
    """Validate every imported/saved node and edge using the same catalog as the UI."""
    if (not isinstance(document, dict) or set(document) != {"schema_version", "components", "wires"}
            or type(document.get("schema_version")) is not int or document["schema_version"] != 1):
        invalid("电路文件格式不正确")
    components, wires = document["components"], document["wires"]
    if not isinstance(components, list) or not isinstance(wires, list) or len(components) > 128 or len(wires) > 512:
        invalid("电路超过 128 个器件或 512 条导线")
    pins, ids = {}, set()
    for comp in components:
        if not isinstance(comp, dict) or set(comp) != {"id", "type", "x", "y", "label", "params"}:
            invalid("器件格式不正确")
        cid, kind = comp["id"], comp["type"]
        if not isinstance(cid, str) or not ID.fullmatch(cid) or cid in ids or not isinstance(kind, str) or kind not in CATALOG:
            invalid("器件编号重复或类型未知")
        ids.add(cid)
        for coordinate in (comp["x"], comp["y"]):
            if type(coordinate) not in (int, float) or not math.isfinite(coordinate) or not 0 <= coordinate <= 12000:
                invalid("器件坐标超出范围")
        if not isinstance(comp["label"], str) or len(comp["label"]) > 80:
            invalid("器件名称过长")
        params, definition = comp["params"], CATALOG[kind]
        expected = {"width", "value"} if "width" in definition else {"words"} if kind in ("ROM16X8", "RAM16X8") else set()
        if not isinstance(params, dict) or set(params) != expected:
            invalid("器件参数不正确")
        if "width" in definition:
            if not integer(params["width"], 1, 8) or params["width"] not in (1, 2, 3, 4, 8):
                invalid("不支持该位宽")
            if not integer(params["value"], 0, (1 << params["width"]) - 1):
                invalid("输入值超出位宽")
        if "words" in expected and (not isinstance(params["words"], list) or len(params["words"]) != 16
                                    or not all(integer(v, 0, 255) for v in params["words"])):
            invalid("存储器必须包含 16 个 0—255 的字节")
        for name, direction, width in definition["pins"]:
            pins[f"{cid}:{name}"] = (direction, params["width"] if width == "width" else width)
    wire_ids, targets = set(), set()
    for wire in wires:
        if not isinstance(wire, dict) or set(wire) != {"id", "from", "to"}:
            invalid("导线格式不正确")
        wid, start, end = wire["id"], wire["from"], wire["to"]
        if not isinstance(wid, str) or not ID.fullmatch(wid) or wid in wire_ids:
            invalid("导线编号重复或无效")
        if not isinstance(start, str) or not isinstance(end, str) or start not in pins or end not in pins:
            invalid("接线端口不存在")
        if pins[start][0] != "out" or pins[end][0] != "in" or pins[start][1] != pins[end][1] or end in targets:
            invalid("接线方向、位宽或驱动源不正确")
        wire_ids.add(wid)
        targets.add(end)
    return document


def owned(project_id, user_id):
    row = get_db().execute("SELECT * FROM circuit_project WHERE id=? AND owner_id=?", (project_id, user_id)).fetchone()
    if not row:
        raise ApiError(404, "NOT_FOUND", "作品不存在")
    return row


def serialize(row, detail=False):
    value = {key: row[key] for key in ("id", "title", "revision", "created_at", "updated_at")}
    if detail:
        value["document"] = json.loads(row["document_json"])
    return value


def payload(update=False):
    if request.content_length and request.content_length > 256 * 1024:
        raise ApiError(413, "FILE_TOO_LARGE", "作品文件不得超过 256 KiB")
    data = body(("title", "document", "revision") if update else ("title", "document"))
    title = text_field(data["title"], "title", maximum=80)
    document = validate_document(data["document"])
    if update and not integer(data["revision"], 1, 2**31 - 1):
        invalid("版本号不正确")
    return data, title, json.dumps(document, ensure_ascii=False, separators=(",", ":"))


@bp.get("/circuit-projects")
def list_projects():
    user = require_user()
    rows = get_db().execute("SELECT id,title,revision,created_at,updated_at FROM circuit_project "
                            "WHERE owner_id=? ORDER BY updated_at DESC,id DESC LIMIT 30", (user["id"],)).fetchall()
    return result([serialize(row) for row in rows])


@bp.post("/circuit-projects")
def create_project():
    user = require_user()
    _data, title, document = payload()
    db = get_db()
    with write(db):
        if db.execute("SELECT COUNT(*) FROM circuit_project WHERE owner_id=?", (user["id"],)).fetchone()[0] >= 30:
            raise ApiError(409, "PROJECT_LIMIT", "最多保存 30 个作品，请导出或删除旧作品")
        at = stamp()
        pid = db.execute("INSERT INTO circuit_project(owner_id,title,document_json,created_at,updated_at) VALUES(?,?,?,?,?)",
                         (user["id"], title, document, at, at)).lastrowid
        audit("create", "circuit_project", pid, after={"title": title})
    return result(serialize(owned(pid, user["id"]), True), 201)


@bp.get("/circuit-projects/<int:project_id>")
def get_project(project_id):
    user = require_user()
    return result(serialize(owned(project_id, user["id"]), True))


@bp.put("/circuit-projects/<int:project_id>")
def update_project(project_id):
    user = require_user()
    data, title, document = payload(True)
    db = get_db()
    with write(db):
        row = owned(project_id, user["id"])
        if row["revision"] != data["revision"]:
            raise ApiError(409, "REVISION_CONFLICT", "作品已在其他页面更新，请先导出当前电路再重新打开")
        db.execute("UPDATE circuit_project SET title=?,document_json=?,revision=revision+1,updated_at=? WHERE id=?",
                   (title, document, stamp(), project_id))
        audit("update", "circuit_project", project_id, after={"revision": row["revision"] + 1})
    return result(serialize(owned(project_id, user["id"]), True))


@bp.delete("/circuit-projects/<int:project_id>")
def delete_project(project_id):
    user = require_user()
    data = body(("revision",))
    if not integer(data["revision"], 1, 2**31 - 1):
        invalid("版本号不正确")
    db = get_db()
    with write(db):
        row = owned(project_id, user["id"])
        if row["revision"] != data["revision"]:
            raise ApiError(409, "REVISION_CONFLICT", "作品已在其他页面更新，请刷新列表")
        db.execute("DELETE FROM circuit_project WHERE id=?", (project_id,))
        audit("delete", "circuit_project", project_id)
    return result({"deleted": True})
