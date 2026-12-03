"""Installed Chrome/Edge: actual input, real HTTP, disposable course database."""
import json
import os
import secrets
import subprocess
import sys
from contextlib import closing
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from scripts.verify_digital_lab import (
    check_browser,
    fixture_database,
    free_port,
    lesson_manifest,
    stop_server,
    temporary_workspace,
    wait_ready,
)


def upgraded(playwright, channel, base, password, output):
    from playwright.sync_api import expect
    browser=playwright.chromium.launch(channel=channel,headless=True)
    context=browser.new_context(viewport={'width':1600,'height':1100},has_touch=True,is_mobile=True)
    assert context.request.post(base+'/api/v1/auth/login',data={'student_no':'STUDIO001','password':password},headers={'Origin':base}).status==200
    page=context.new_page();page.set_default_timeout(10000)
    errors=[];requests=[];asset_encodings=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.on('console',lambda m:errors.append(m.text) if '[Vue warn]' in m.text else None)
    page.on('request',lambda r:requests.append(r.url.split(base)[-1]))
    page.on('response',lambda r:asset_encodings.append(r.headers.get('content-encoding')) if '/assets/' in r.url and r.url.endswith(('.js','.css')) else None)
    page.on('dialog',lambda d:d.accept())
    page.goto(base+'/#lab=counter',wait_until='networkidle')
    assert asset_encodings and all(value=='gzip' for value in asset_encodings),asset_encodings
    lab=page.get_by_role('region',name='数字电路实验室',exact=True)
    expect(lab.locator('.dlab-lesson h3')).to_contain_text('161')
    lab.get_by_role('button',name='复制实验链接',exact=True).click()
    expect(lab.get_by_role('textbox',name='实验直达链接')).to_have_value(base+'/#lab=counter')
    assert not any(any(part in p for part in ['/alu/','/circuit-lab/','/demo-','/attendance-records','/attendance-tasks','/leave-requests']) for p in requests),requests
    entry_requests=[p for p in requests if '/api/v1/' in p]
    canvas=lab.locator('.dlab-canvas');svg=canvas.locator(':scope > svg')
    def scale():return svg.evaluate('s=>s.getScreenCTM().a')
    def zoom(target):
        for _ in range(24):
            current=scale()
            if abs(current-target)<target*.12:return current
            lab.get_by_role('button',name='放大画布' if current<target else '缩小画布',exact=True).click()
        raise AssertionError('zoom target unreachable')
    def snapshot():return lab.locator('.dlab-node').evaluate_all('ns=>ns.map(n=>n.getAttribute("transform"))')
    original=snapshot()
    for target in [.5,1,2]:
        zoom(target)
        lab.get_by_role('group',name='74LS161 74LS161',exact=True).focus()
        lab.get_by_role('button',name='定位选中',exact=True).click()
        expect(lab.locator('.dlab-wire.related').first).to_have_count(1)
        assert snapshot()==original
    lab.get_by_role('button',name='适应画布',exact=True).click()
    canvas.scroll_into_view_if_needed()
    box=canvas.bounding_box();before=scale()
    page.mouse.move(box['x']+box['width']*.5,box['y']+box['height']*.5)
    page.keyboard.down('Control');page.mouse.wheel(0,-240);page.keyboard.up('Control')
    page.wait_for_timeout(150);assert scale()>before*1.3
    # Wire details and endpoint navigation use actual keyboard/mouse controls.
    wire=lab.locator('.dlab-wire-hit').first;wire.focus();wire.press('Enter')
    expect(lab.locator('.dlab-properties')).to_contain_text('已选中导线')
    lab.get_by_role('button',name='定位终点',exact=True).click()
    expect(lab.locator('.dlab-node.selected')).to_have_count(1)
    lab.get_by_role('button',name='适应画布',exact=True).click()
    lab.locator('.dlab-workspace').screenshot(path=str(output/f'{channel}-counter-desktop.png'))
    # Real free placement and pin clicks at three scales.
    lab.get_by_role('button',name='新建空白',exact=True).click()
    page.goto(base+'/#lab=free')
    library=lab.get_by_role('complementary',name='器件库')
    for name in ['输入开关','非门','灯 / 总线探针']:library.get_by_text(name,exact=True).locator('..').press('Enter')
    for target in [.5,1,2]:
        zoom(target)
        node=lab.locator('.dlab-node').first
        node.focus();lab.get_by_role('button',name='定位选中',exact=True).click();zoom(target)
        header=node.locator('.dlab-node-header');header.scroll_into_view_if_needed()
        old=node.get_attribute('transform');b=header.bounding_box()
        page.mouse.move(b['x']+b['width']*.8,b['y']+b['height']*.5)
        page.mouse.down();page.mouse.move(b['x']+b['width']*.8,b['y']+b['height']*.5+80,steps=5);page.mouse.up()
        assert node.get_attribute('transform')!=old,(channel,target,old)
        def pin(name):
            p=lab.get_by_role('button',name='接线 '+name,exact=True).locator('.dlab-pin-dot')
            p.scroll_into_view_if_needed();p.click()
        pin('输入开关.OUT 1位 输出');pin('非门.A 1位 输入')
        expect(lab.locator('.dlab-wire')).to_have_count(1)
        w=lab.locator('.dlab-wire-hit').first;w.focus();w.press('Enter');w.press('Delete')
        expect(lab.locator('.dlab-wire')).to_have_count(0)
        lab.get_by_role('button',name='撤销电路编辑',exact=True).click()
        expect(lab.locator('.dlab-wire')).to_have_count(1)
        w=lab.locator('.dlab-wire-hit').first;w.focus();w.press('Enter');w.press('Delete')
    # Save/reopen verifies viewport operations did not corrupt the actual design.
    lab.get_by_role('textbox',name='电路作品名称').fill('缩放操作-'+channel)
    lab.get_by_role('button',name='保存作品',exact=True).click()
    expect(lab.locator('.dlab-message[role=status]')).to_contain_text('作品已保存到账号')
    expected=snapshot();page.reload(wait_until='networkidle');assert snapshot()==expected
    # A selected chip with no wiring is sent to the existing teaching assistant.
    library.get_by_text('74LS161 · 同步计数器',exact=True).locator('..').press('Enter')
    lab.get_by_role('button',name='问问助手',exact=True).click()
    expect(page.locator('.assistant-diagnostics')).to_contain_text('CLK')
    expect(page.locator('.assistant-steps')).not_to_be_empty()
    expect(page.locator('.assistant-caveats').last).to_contain_text('没有执行仿真')
    page.locator('.assistant').screenshot(path=str(output/f'{channel}-assistant.png'))
    count=sum('/assistant/ask' in p for p in requests)
    page.get_by_role('tab',name='实验与演示',exact=True).click()
    page.get_by_role('tab',name='教学助手',exact=True).click()
    page.wait_for_timeout(600)
    assert sum('/assistant/ask' in p for p in requests)==count
    page.get_by_role('tab',name='实验与演示',exact=True).click()
    # CDP sends real touch input in the browser's input pipeline.
    page.set_viewport_size({'width':390,'height':844})
    lab.get_by_role('button',name='适应画布',exact=True).click();canvas.scroll_into_view_if_needed()
    box=canvas.bounding_box();cx=box['x']+box['width']/2;cy=box['y']+180
    before=scale();client=context.new_cdp_session(page)
    def touch(kind,distance):
        points=[] if kind=='touchEnd' else [{'x':cx-distance,'y':cy,'id':1},{'x':cx+distance,'y':cy,'id':2}]
        client.send('Input.dispatchTouchEvent',{'type':kind,'touchPoints':points})
    touch('touchStart',35)
    for distance in [45,55,65,75]:touch('touchMove',distance);page.wait_for_timeout(30)
    touch('touchEnd',0);assert scale()>before*1.7,(before,scale())
    # Pan an empty part of the canvas through the same touch input pipeline.
    original=snapshot()
    old_scroll=canvas.evaluate('e=>e.scrollLeft')
    client.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':cx+45,'y':cy,'id':1}]})
    page.wait_for_timeout(60)
    for distance in [25,5,-15,-45]:
        client.send('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':cx+distance,'y':cy,'id':1}]})
        page.wait_for_timeout(60)
    client.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]})
    page.wait_for_timeout(150)
    assert canvas.evaluate('e=>e.scrollLeft')>old_scroll
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
    canvas.screenshot(path=str(output/f'{channel}-touch.png'))
    assert snapshot()==original
    lab.get_by_role('button',name='新建空白',exact=True).click()
    def tap(locator):
        # One input session and realistic finger duration, rather than a
        # zero-duration fling/tap that Chrome suppresses as a gesture.
        locator.scroll_into_view_if_needed();rect=locator.bounding_box()
        client.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':rect['x']+rect['width']/2,'y':rect['y']+rect['height']/2,'id':1}]})
        page.wait_for_timeout(80)
        client.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]})
        page.wait_for_timeout(100)
    for index,name in enumerate(['输入开关','灯 / 总线探针']):
        button=library.get_by_text(name,exact=True)
        button.locator('..').press('Enter')
        expect(lab.locator('.dlab-node')).to_have_count(index+1)
    zoom(.7)
    for name in ['输入开关.OUT 1位 输出','灯 / 总线探针.IN 1位 输入']:
        pin=lab.get_by_role('button',name='接线 '+name,exact=True).locator('.dlab-pin-dot')
        tap(pin)
    expect(lab.locator('.dlab-wire')).to_have_count(1)
    source=lab.get_by_role('button',name='操作输入 输入开关',exact=True)
    tap(source)
    expect(lab.locator('.dlab-canvas .dlab-lamp text')).to_have_text('1')
    # Tap selection then drag a title on the narrow touch surface.
    node=lab.locator('.dlab-node').first;header=node.locator('.dlab-node-header')
    tap(header);expect(node).to_have_class('dlab-node selected')
    old=node.get_attribute('transform');b=header.bounding_box()
    x=b['x']+b['width']*.8;y=b['y']+b['height']/2
    client.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':x,'y':y,'id':1}]})
    page.wait_for_timeout(60)
    for delta in [10,20,30,40,50]:
        client.send('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':x,'y':y+delta,'id':1}]})
        page.wait_for_timeout(40)
    client.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]});client.detach()
    assert node.get_attribute('transform')!=old
    lab.get_by_role('button',name='适应画布',exact=True).click()
    canvas.screenshot(path=str(output/f'{channel}-mobile-connected.png'))
    # Thirty seconds of idle lab should issue only the bounded classroom scanners.
    start=len(requests);page.wait_for_timeout(30000)
    idle=[p for p in requests[start:] if '/api/v1/' in p]
    assert len(idle)<=8,idle
    assert not any('/assistant/ask' in p for p in idle),idle
    page.get_by_role('tab',name='考勤与学情',exact=True).click()
    expect(page.get_by_role('heading',name='考勤与请假',exact=True)).to_be_visible()
    page.wait_for_timeout(500)
    assert any('/attendance-tasks' in p for p in requests[start:]),requests[start:]
    page.get_by_role('tab',name='实验与演示',exact=True).click()
    assert not errors,errors
    result={'channel':channel,'zoom_drag_connect_delete_undo':[.5,1,2], 'deep_link':True,'touch_pinch_390px':True,'touch_pan_tap_connect_switch_drag':True,
            'wire_endpoint_navigation':True,'assistant_context_once':True,'asset_encodings':asset_encodings,'entry_requests':entry_requests,'idle_30s_requests':idle,'errors':errors}
    print(json.dumps(result,ensure_ascii=False),flush=True)
    context.close();browser.close();return result


def main():
    output=ROOT/'test-tmp/classroom-upgrade/ui';output.mkdir(parents=True,exist_ok=True)
    with temporary_workspace(prefix='classroom-ui-') as directory:
        path=Path(directory)/'ui.db';password=secrets.token_urlsafe(24);fixture_database(path,password)
        from backend.shared.db import connect
        with closing(connect(path)) as db:
            db.execute("INSERT INTO course(title,teacher_id,created_at,updated_at) VALUES('UI合成课程',1,'2026-12-02T00:00:00Z','2026-12-02T00:00:00Z')")
            db.execute("INSERT INTO course_member(course_id,user_id,member_role,created_at,updated_at) VALUES(1,1,'student','2026-12-02T00:00:00Z','2026-12-02T00:00:00Z')")
        base=f'http://127.0.0.1:{free_port()}'
        env={**os.environ,'DATABASE_PATH':str(path),'UPLOAD_ROOT':str(Path(directory)/'uploads'),'SECRET_KEY':secrets.token_hex(32),
             'APP_ORIGIN':base,'APP_ENV':'development','AUTO_CLEANUP':'0','SERVE_DIST':'1','PORT':base.rsplit(':',1)[1],'PYTHONUTF8':'1'}
        with (output/'web.log').open('w',encoding='utf-8') as log:
            process=subprocess.Popen([sys.executable,'-B','-m','backend.serve'],cwd=ROOT,env=env,stdout=log,stderr=log)
            try:
                wait_ready(base,process)
                from playwright.sync_api import sync_playwright
                with sync_playwright() as playwright:
                    results=[upgraded(playwright,channel,base,password,output) for channel in ['chrome','msedge']]
                    baseline=[check_browser(playwright,channel,base,password,output,lesson_manifest()) for channel in ['chrome','msedge']]
                (output/'report.json').write_text(json.dumps({'upgrade':results,'regression':baseline},ensure_ascii=False,indent=2),encoding='utf-8')
            finally:stop_server(process)


if __name__=='__main__':main()
