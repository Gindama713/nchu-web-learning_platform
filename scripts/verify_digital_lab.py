"""Real Chrome/Edge UI acceptance against a disposable database and built frontend.

Run after `npm run build` in frontend. All simulation results come from actual UI
actions; no response mocking, client-state injection or fake grading is used.
"""

import argparse
import json
import os
import secrets
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from contextlib import closing, contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory, gettempdir

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def stop_server(process):
    if os.name == 'nt':
        subprocess.run(['taskkill','/PID',str(process.pid),'/T','/F'],capture_output=True,check=False)
    else:
        process.terminate()
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=5)


@contextmanager
def temporary_workspace(prefix):
    temporary=TemporaryDirectory(prefix=prefix)
    # Only retry removal of the directory this helper just created in OS temp.
    target=Path(temporary.name).resolve()
    if target.parent!=Path(gettempdir()).resolve() or not target.name.startswith(prefix):
        raise RuntimeError('Unexpected test temporary directory')
    try:
        yield temporary.name
    finally:
        for attempt in range(20):
            try:
                temporary.cleanup()
                break
            except PermissionError:
                if attempt==19:raise
                time.sleep(.25)


def fixture_database(path, password):
    from werkzeug.security import generate_password_hash

    from backend.shared.db import connect, migrate
    migrate(path)
    with closing(connect(path)) as db:
        db.execute("INSERT INTO user(student_no,name,password_hash,role,active,created_at,updated_at) "
                   "VALUES('STUDIO001','实验验收',?,'student',1,?,?)", (generate_password_hash(password),
                   "2026-12-02T00:00:00Z", "2026-12-02T00:00:00Z"))


def lesson_manifest():
    script = "import {lessons} from './frontend/js/digital-lessons.js'; console.log(JSON.stringify(lessons.map(({id,title,steps})=>({id,title,steps}))));"
    result = subprocess.run(["node", "--input-type=module", "-e", script], cwd=ROOT,
                            check=True, capture_output=True, text=True, encoding="utf-8")
    return json.loads(result.stdout)


def wait_ready(url, process):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    deadline = time.monotonic() + 35
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError("Web server stopped during startup")
        try:
            try:
                response = opener.open(url + "/api/v1/health", timeout=2)
            except urllib.error.HTTPError as error:
                response = error
            with response:
                state = json.load(response).get("data", {})
                # This studio does not require a Logisim worker. A degraded grader
                # is expected in this isolated fixture; Web and DB must be ready.
                if state.get("web_ready") and state.get("db_ready"):
                    return
        except (OSError, ValueError, urllib.error.URLError):
            pass
        time.sleep(.2)
    raise RuntimeError("Web server did not become ready")


def check_browser(playwright, channel, base, password, output, manifest):
    from playwright.sync_api import expect

    browser = playwright.chromium.launch(channel=channel, headless=True)
    context = browser.new_context(viewport={"width": 1600, "height": 1100}, accept_downloads=True)
    response = context.request.post(base + "/api/v1/auth/login", data={"student_no": "STUDIO001", "password": password},
                                    headers={"Origin": base})
    assert response.status == 200, response.text()
    page = context.new_page()
    page.set_default_timeout(10000)
    errors, warnings = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("console", lambda message: warnings.append(message.text) if "[Vue warn]" in message.text else None)
    page.on("dialog", lambda dialog: dialog.accept())

    def enter():
        page.goto(base, wait_until="networkidle")
        page.get_by_role("tab", name="实验与演示", exact=True).click()
        expect(page.get_by_role("region", name="数字电路实验室", exact=True)).to_be_visible()

    enter()
    lab = page.get_by_role("region", name="数字电路实验室", exact=True)
    checked = []
    for lesson in manifest:
        lab.get_by_role('combobox',name='实验课程',exact=True).select_option(lesson['id'])
        for index, step in enumerate(lesson["steps"]):
            lab.get_by_role("button", name="载入本步条件", exact=True).click()
            for _ in range(step["pulses"]):
                lab.get_by_role("button", name="单拍", exact=True).click()
            lab.get_by_role("button", name="验证本步", exact=True).click()
            expect(lab.locator(".dlab-message[role=status]")).to_contain_text("验证通过")
            expect(lab.locator("[role=alert]")).to_have_count(0)
            checked.append(f"{lesson['id']}/{index + 1}")
            if index < len(lesson["steps"]) - 1:
                lab.get_by_role("button", name="下一步", exact=True).click()
        if lesson["id"] == "ram":
            lab.get_by_role("group", name="RAM RAM16X8", exact=True).focus()
            expect(lab.locator(".dlab-memory code")).to_contain_text("00 00 00 2a a5")
    print(f"{channel}: {len(checked)} guided steps passed", flush=True)

    # Editing real ROM contents must change CPU execution, not just its text box.
    lab.get_by_role("group", name="ROM ROM16X8", exact=True).focus()
    editor = lab.get_by_role("textbox", name="存储器初始内容", exact=True)
    editor.fill("13 24 f0 " + "00 " * 13)
    editor.press("Tab")
    for _ in range(9):
        lab.get_by_role("button", name="单拍", exact=True).click()
    expect(lab.get_by_role("group", name="累加器 ACC LED", exact=True).locator(".dlab-lamp text")).to_have_text("0x07")
    lab.get_by_role("button", name="复位状态", exact=True).click()
    lab.get_by_role("button", name="运行", exact=True).click()
    expect(lab.locator(".dlab-tick")).not_to_have_text("0 拍", timeout=5000)
    lab.get_by_role("button", name="暂停", exact=True).click()

    lab.get_by_role("button", name="新建空白", exact=True).click()
    expect(lab.locator(".dlab-node")).to_have_count(0)
    library = lab.get_by_role("complementary", name="器件库", exact=True)

    def add_move(label, x, y):
        library.get_by_text(label, exact=True).locator('..').press('Enter')
        node = lab.locator(".dlab-node").last
        header = node.locator(".dlab-node-header")
        lab.locator(".dlab-canvas").evaluate("el=>el.scrollIntoView({block:'center'})")
        scale = float(lab.locator(".dlab-canvas > svg").evaluate("s=>s.getScreenCTM().a"))
        header.hover(position={"x": 195 * scale, "y": 12 * scale})
        destination = lab.locator(".dlab-canvas > svg").evaluate("""(svg, pos) => {
          const p=svg.createSVGPoint(); p.x=pos.x+195; p.y=pos.y+12;
          const v=p.matrixTransform(svg.getScreenCTM()); return {x:v.x,y:v.y};
        }""", {"x": x, "y": y})
        page.mouse.down()
        page.mouse.move(destination["x"], destination["y"], steps=8)
        page.mouse.up()
        transform = node.get_attribute("transform")
        assert transform is not None

    add_move("输入开关", 50, 80)
    add_move("非门", 400, 80)
    add_move("灯 / 总线探针", 750, 80)
    expect(lab.locator(".dlab-node")).to_have_count(3)
    lab.locator(".dlab-canvas").screenshot(path=str(output / f"{channel}-placement.png"))
    print(channel, "placement:", lab.locator(".dlab-node").evaluate_all("nodes=>nodes.map(n=>n.getAttribute('transform'))"), flush=True)

    def pin(label):
        lab.get_by_role("button", name="接线 " + label, exact=True).locator(".dlab-pin-dot").click()

    pin("输入开关.OUT 1位 输出")
    pin("非门.A 1位 输入")
    pin("非门.Y 1位 输出")
    pin("灯 / 总线探针.IN 1位 输入")
    expect(lab.locator(".dlab-wire")).to_have_count(2)
    expect(lab.locator(".dlab-canvas .dlab-lamp text")).to_have_text("1")
    lab.get_by_role("button", name="切换 输入开关", exact=True).click()
    expect(lab.locator(".dlab-canvas .dlab-lamp text")).to_have_text("0")

    # Keyboard selection, Delete and undo use the same public controls as mouse work.
    wire = lab.locator(".dlab-wire-hit").first
    wire.focus()
    wire.press("Enter")
    wire.press("Delete")
    expect(lab.locator(".dlab-wire")).to_have_count(1)
    lab.get_by_role("button", name="撤销电路编辑", exact=True).click()
    expect(lab.locator(".dlab-wire")).to_have_count(2)
    lab.get_by_role("textbox", name="电路作品名称", exact=True).fill(f"自由电路验收-{channel}")
    lab.get_by_role("button", name="保存作品", exact=True).click()
    expect(lab.locator(".dlab-message[role=status]")).to_contain_text("作品已保存到账号")
    listing = context.request.get(base + "/api/v1/circuit-projects").json()["data"]
    item = next(p for p in listing if p["title"] == f"自由电路验收-{channel}")
    persisted = context.request.get(f"{base}/api/v1/circuit-projects/{item['id']}").json()["data"]
    assert len(persisted["document"]["components"]) == 3
    assert len(persisted["document"]["wires"]) == 2
    positions = [(c["x"], c["y"]) for c in persisted["document"]["components"]]
    assert positions[1][0] > positions[0][0] + 200 and positions[2][0] > positions[1][0] + 200, positions

    lab.get_by_text('作品与文件',exact=True).click()
    with page.expect_download() as download_info:
        lab.get_by_role("button", name="导出文件", exact=True).click()
    exported_path = output / f"{channel}-circuit.json"
    download_info.value.save_as(exported_path)
    exported = json.loads(exported_path.read_text(encoding="utf-8"))
    assert exported["document"] == persisted["document"]
    enter()
    expect(lab.get_by_role("textbox", name="电路作品名称", exact=True)).to_have_value(f"自由电路验收-{channel}")
    expect(lab.locator(".dlab-node")).to_have_count(3)
    lab.get_by_role("button", name="新建空白", exact=True).click()
    lab.get_by_text('作品与文件',exact=True).click()
    with page.expect_file_chooser() as chooser:
        lab.get_by_role('button',name='导入文件',exact=True).click()
    chooser.value.set_files(exported_path)
    expect(lab.locator(".dlab-node")).to_have_count(3)
    malformed = output / "malformed-circuit.json"
    malformed.write_text('{"schema_version":1,"components":[{"type":"bad"}],"wires":[]}', encoding="utf-8")
    lab.locator('input[type="file"]').set_input_files(malformed)
    expect(lab.locator("[role=alert]")).to_contain_text("导入失败")
    expect(lab.locator(".dlab-node")).to_have_count(3)
    lab.get_by_role("button", name="保存作品", exact=True).click()
    expect(lab.locator(".dlab-message[role=status]")).to_contain_text("作品已保存到账号")

    # Reopen from the server after deleting the local browser draft.
    page.evaluate("Object.keys(localStorage).filter(k=>k.startsWith('cpu-digital-draft:')).forEach(k=>localStorage.removeItem(k))")
    enter()
    lab.get_by_text('作品与文件',exact=True).click()
    lab.get_by_role("combobox", name="已保存的电路作品", exact=True).select_option(str(item["id"]))
    lab.get_by_role("button", name="打开作品", exact=True).click()
    expect(lab.get_by_role("textbox", name="电路作品名称", exact=True)).to_have_value(f"自由电路验收-{channel}")
    expect(lab.locator(".dlab-wire")).to_have_count(2)
    lab.locator(".dlab-canvas").screenshot(path=str(output / f"{channel}-canvas.png"))
    lab.screenshot(path=str(output / f"{channel}-desktop.png"))

    page.set_viewport_size({"width": 390, "height": 844})
    menu = lab.locator('.dlab-project-menu')
    if not menu.is_visible():
        lab.get_by_text('作品与文件', exact=True).click()
    box = menu.bounding_box()
    assert box and box['x'] >= 0 and box['x'] + box['width'] <= 390, box
    expect(lab.get_by_role('button', name='导入文件', exact=True)).to_be_visible()
    page.screenshot(path=str(output / f"{channel}-mobile-project-menu.png"))
    lab.get_by_text('作品与文件', exact=True).click()
    lab.get_by_role("button", name="收起器件库", exact=True).click()
    overflow = page.evaluate("({width:innerWidth,scroll:document.documentElement.scrollWidth})")
    assert overflow["scroll"] <= overflow["width"], overflow
    expect(lab.get_by_role("button", name="单拍", exact=True)).to_be_visible()
    lab.screenshot(path=str(output / f"{channel}-mobile.png"))
    assert not errors, errors
    assert not warnings, warnings
    context.close()
    browser.close()
    return {"channel": channel, "guided_steps": len(checked), "lessons": len(manifest), "free_circuit": True,
            "drag_and_connect": True, "save_reopen_export_import": True, "memory_editor_changes_cpu": True, "mobile_width": 390,
            "document_overflow": overflow, "page_errors": errors, "vue_warnings": warnings}


def check_trainer_browser(playwright, channel, base, password, output, manifest):
    """Exercise the expanded legacy trainer through its actual directory and controls."""
    from playwright.sync_api import expect

    browser = playwright.chromium.launch(channel=channel, headless=True)
    context = browser.new_context(viewport={"width": 1600, "height": 1100})
    response = context.request.post(base + '/api/v1/auth/login', data={'student_no': 'STUDIO001', 'password': password},
                                    headers={'Origin': base})
    assert response.status == 200, response.text()
    page = context.new_page()
    page.set_default_timeout(10000)
    errors, warnings, requests = [], [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('console', lambda message: warnings.append(message.text) if '[Vue warn]' in message.text else None)
    page.on('request', lambda request: requests.append(request.url))
    page.on('dialog', lambda dialog: dialog.accept())
    page.goto(base + '/#lab=ram', wait_until='networkidle')
    page.locator('.lab-legacy > summary').click()
    trainer = page.get_by_role('region', name='电路实验台', exact=True)
    expect(trainer.locator('.clab-side-item')).to_have_count(14)
    expect(trainer.locator('.clab-switch')).not_to_have_count(0)
    for label in ['7485 · 4 位数值比较器', '74181 + 7400 · 4 位加减运算']:
        trainer.locator('.clab-side-item').filter(has_text=label).click()
        trainer.get_by_role('button', name='提交', exact=True).click()
        expect(trainer.locator('.clab-feedback')).to_contain_text('提交通过')
    saved_draft = page.evaluate("localStorage.getItem('cpu-digital-draft:v1:1')")
    original_hash = page.evaluate('location.hash')
    before = len(requests)
    checked = 0
    for lesson in manifest:
        trainer.locator('.clab-side-item').filter(has_text=lesson['title']).click()
        lab = trainer.locator('.dlab.trainer')
        expect(lab.locator('.clab-trainer-head h2')).to_have_text(lesson['title'])
        for index, step in enumerate(lesson['steps']):
            lab.get_by_role('button', name='载入本步条件', exact=True).click()
            for _ in range(step['pulses']):
                lab.get_by_role('button', name='单拍', exact=True).click()
            lab.get_by_role('button', name='验证本步', exact=True).click()
            expect(lab.locator('.dlab-message[role=status]')).to_contain_text('验证通过')
            expect(lab.locator('[role=alert]')).to_have_count(0)
            checked += 1
            if index < len(lesson['steps']) - 1:
                lab.get_by_role('button', name='下一步', exact=True).click()
        if lesson['id'] == 'ram':
            lab.get_by_role('group', name='RAM RAM16X8', exact=True).focus()
            cell = lab.get_by_role('textbox', name='初始字节 0x03', exact=True)
            cell.fill('7B')
            cell.press('Tab')
            expect(lab.locator('.dlab-memory-grid tbody tr').nth(3).locator('output')).to_have_text('7B')
            trainer.screenshot(path=str(output / f'{channel}-trainer-ram.png'))
        print(f'{channel} trainer: {lesson["id"]} passed', flush=True)
    expect(trainer.locator('.clab-records tbody tr')).to_have_count(checked + 2)
    assert page.evaluate("localStorage.getItem('cpu-digital-draft:v1:1')") == saved_draft
    assert page.evaluate('location.hash') == original_hash
    ids = page.locator('[id]').evaluate_all('nodes=>nodes.map(n=>n.id)')
    assert len(ids) == len(set(ids)), 'Two experiment canvases generated duplicate IDs'
    extra = [url for url in requests[before:] if any(path in url for path in
             ['/circuit-projects', '/circuit-lab/', '/digital-presentation'])]
    assert not extra, extra
    trainer.locator('.clab-side-item').filter(has_text='RAM 读写与保持').click()
    page.set_viewport_size({'width': 390, 'height': 844})
    lab = trainer.locator('.dlab.trainer')
    lab.get_by_role('group', name='RAM RAM16X8', exact=True).focus()
    expect(lab.locator('.dlab-memory-grid tbody tr')).to_have_count(16)
    expect(trainer.get_by_role('combobox', name='实验箱实验目录', exact=True).locator('option')).to_have_count(14)
    overflow = page.evaluate('({width:innerWidth,scroll:document.documentElement.scrollWidth})')
    assert overflow['scroll'] <= overflow['width'], overflow
    trainer.screenshot(path=str(output / f'{channel}-trainer-mobile.png'))
    trainer.get_by_role('combobox', name='实验箱实验目录', exact=True).select_option('7485')
    expect(trainer.locator('.clab-switch')).not_to_have_count(0)
    assert not errors, errors
    assert not warnings, warnings
    context.close()
    browser.close()
    return {'channel': channel, 'experiments': 14, 'trainer_steps': checked, 'classic_submissions': 2,
            'ram_edit': True, 'draft_and_hash_isolated': True, 'extra_trainer_requests': extra,
            'document_overflow': overflow, 'page_errors': errors, 'vue_warnings': warnings}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=ROOT / "test-tmp/digital-lab-live")
    parser.add_argument("--channels", nargs="+", default=["chrome", "msedge"])
    args = parser.parse_args()
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    if not (ROOT / "frontend/dist/index.html").is_file():
        raise RuntimeError("Build frontend first")
    manifest = lesson_manifest()
    with temporary_workspace(prefix="digital-lab-") as directory:
        path = Path(directory) / "acceptance.db"
        password = secrets.token_urlsafe(24)
        fixture_database(path, password)
        port = free_port()
        base = f"http://127.0.0.1:{port}"
        env = {**os.environ, "DATABASE_PATH": str(path), "UPLOAD_ROOT": str(Path(directory) / "uploads"),
               "APP_ORIGIN": base, "SECRET_KEY": secrets.token_hex(32), "SERVE_DIST": "1", "PORT": str(port),
               "APP_ENV": "development", "AUTO_CLEANUP": "0", "PYTHONUTF8": "1"}
        with (output / "web.log").open("w", encoding="utf-8") as log:
            process = subprocess.Popen([sys.executable, "-B", "-m", "backend.serve"], cwd=ROOT, env=env, stdout=log, stderr=log)
            try:
                wait_ready(base, process)
                from playwright.sync_api import sync_playwright
                with sync_playwright() as playwright:
                    results = [check_browser(playwright, channel, base, password, output, manifest) for channel in args.channels]
                    trainers = [check_trainer_browser(playwright, channel, base, password, output, manifest) for channel in args.channels]
                report = {"results": results, "trainers": trainers, "fixtures": "temporary synthetic student and isolated database; real HTTP and installed browsers"}
                (output / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
                print(json.dumps(report, ensure_ascii=False), flush=True)
            finally:
                stop_server(process)


if __name__ == "__main__":
    main()
