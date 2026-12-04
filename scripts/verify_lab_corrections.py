"""Real palette drags, wired RAM, teacher/student UI and 150 authenticated readers.

No route mocking, Vue state injection or writes to an existing database.
"""
import argparse
import json
import os
import secrets
import statistics
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from scripts.verify_classroom_load import call, seed
from scripts.verify_digital_lab import (
    free_port,
    stop_server,
    temporary_workspace,
    wait_ready,
)


def browser_check(playwright,channel,base,password,output):
    from playwright.sync_api import expect
    browser=playwright.chromium.launch(channel=channel,headless=True)
    contexts=[];errors=[];requests=[]
    def login(number):
        context=browser.new_context(viewport={'width':1600,'height':1100},has_touch=True,accept_downloads=True)
        contexts.append(context)
        response=context.request.post(base+'/api/v1/auth/login',data={'student_no':number,'password':password},headers={'Origin':base})
        assert response.status==200,response.text()
        page=context.new_page();page.set_default_timeout(15000)
        page.on('pageerror',lambda e:errors.append(str(e)))
        page.on('console',lambda m:errors.append(m.text) if '[Vue warn]' in m.text else None)
        page.on('dialog',lambda d:d.accept())
        page.on('request',lambda r:requests.append((number,r.method,r.url)))
        page.goto(base+'/#lab=counter',wait_until='networkidle')
        return page,page.get_by_role('region',name='数字电路实验室',exact=True)
    teacher,lab=login('LOADTEACH')
    student,student_lab=login('LOAD00000')
    expect(lab.get_by_role('button',name='开始教师展示',exact=True)).to_be_enabled()
    expect(student_lab.get_by_role('button',name='跟随老师',exact=True)).to_be_enabled()
    # Entering the laboratory does not subscribe to a classroom display.
    assert not any('/digital-presentation' in url for _,_,url in requests),requests
    assert not any(any(path in url for path in ['/attendance-tasks','/leave-requests','/members?']) for _,_,url in requests),requests
    # Keep the teammate's accurate overview count, without loading it on lab entry.
    teacher.get_by_role('tab',name='课程与通知',exact=True).click()
    expect(teacher.locator('.sum-tile').filter(has_text='课程成员').locator('strong')).to_have_text('151')  # 150 students + teacher
    teacher.get_by_role('tab',name='实验与演示',exact=True).click()
    expect(lab.locator('.dlab-lesson h3')).to_contain_text('161')
    original=(lab.locator('.dlab-node').count(),lab.locator('.dlab-wire').count())
    lab.get_by_role('button',name='自由搭建',exact=True).click()
    lab.get_by_role('button',name='实验课程',exact=True).click()
    assert original==(lab.locator('.dlab-node').count(),lab.locator('.dlab-wire').count())
    lab.get_by_role('button',name='新建空白',exact=True).click()
    canvas=lab.locator('.dlab-canvas');svg=canvas.locator(':scope > svg')
    library=lab.locator('.dlab-library')
    def zoom(target):
        for _ in range(24):
            current=svg.evaluate('s=>s.getScreenCTM().a')
            if abs(current-target)<target*.12:return
            lab.get_by_role('button',name='放大画布' if current<target else '缩小画布',exact=True).click()
        raise AssertionError('Cannot reach zoom')
    def drag_part(part,group,fx=.4,fy=.25,outside=False,touch=False):
        lab.get_by_role('combobox',name='器件分类',exact=True).select_option(group)
        button=library.locator(f'[data-part="{part}"]');button.scroll_into_view_if_needed()
        canvas.scroll_into_view_if_needed()
        start=button.bounding_box();box=canvas.bounding_box()
        x=box['x']+box['width']*fx;y=box['y']+box['height']*fy
        if outside:x=start['x']+start['width']/2;y=start['y']+start['height']/2+25
        expected=svg.evaluate('''(s,p)=>{const v=new DOMPoint(p.x,p.y).matrixTransform(s.getScreenCTM().inverse());return [Math.round(Math.max(0,v.x-110)/10)*10,Math.round(Math.max(0,v.y-70)/10)*10]}''',{'x':x,'y':y})
        before=lab.locator('.dlab-node').count()
        sx=start['x']+start['width']/2;sy=start['y']+start['height']/2
        if touch:
            cdp=teacher.context.new_cdp_session(teacher)
            cdp.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':sx,'y':sy,'id':1}]})
            teacher.wait_for_timeout(80)
            for n in range(1,9):
                cdp.send('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':sx+(x-sx)*n/8,'y':sy+(y-sy)*n/8,'id':1}]})
                teacher.wait_for_timeout(30)
            cdp.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]});cdp.detach()
        else:
            teacher.mouse.move(sx,sy);teacher.mouse.down();teacher.mouse.move(x,y,steps=12);teacher.mouse.up()
        expect(lab.locator('.dlab-node')).to_have_count(before+(0 if outside else 1))
        if not outside:assert lab.locator('.dlab-node').last.get_attribute('transform')==f'translate({expected[0]},{expected[1]})'
        expect(lab.locator('.dlab-drag-preview')).to_have_count(0)
    lab.get_by_role('combobox',name='器件分类').select_option('门电路')
    library.locator('[data-part="AND"]').click()
    expect(lab.locator('.dlab-node')).to_have_count(0)
    drag_part('AND','门电路',outside=True)
    for target in [.5,1,2]:zoom(target);drag_part('AND','门电路')
    # Preserve the actual design while changing only the learning mode.
    transforms=lab.locator('.dlab-node').evaluate_all('ns=>ns.map(n=>n.getAttribute("transform"))')
    lab.get_by_role('button',name='实验课程',exact=True).click()
    lab.get_by_role('button',name='自由搭建',exact=True).click()
    assert transforms==lab.locator('.dlab-node').evaluate_all('ns=>ns.map(n=>n.getAttribute("transform"))')
    expect(lab.locator('.dlab-mode button')).to_have_count(2)
    canvas.screenshot(path=str(output/f'{channel}-real-palette-drag.png'))
    # A real touch drag on a 390px surface; not a synthetic DOM pointer event.
    teacher.set_viewport_size({'width':390,'height':844})
    lab.get_by_role('button',name='新建空白',exact=True).click();zoom(.7)
    drag_part('SWITCH','输入与观察',touch=True)
    assert teacher.evaluate('document.documentElement.scrollWidth<=innerWidth')
    teacher.set_viewport_size({'width':1600,'height':1100})
    # RAM controls and byte table operate the wired model, including read/write/hold/Z.
    lab.get_by_role('button',name='RAM 读写与保持',exact=True).click()
    lab.get_by_role('group',name='RAM RAM16X8',exact=True).focus()
    expect(lab.locator('.dlab-memory-grid tbody tr')).to_have_count(16)
    byte=lab.get_by_role('textbox',name='初始字节 0x03',exact=True);byte.fill('7E');byte.press('Tab')
    expect(lab.locator('.dlab-memory-grid tbody tr').nth(3).locator('output')).to_have_text('7E')
    lab.get_by_role('button',name='载入本步条件',exact=True).click()
    lab.get_by_role('button',name='单拍',exact=True).click()
    expect(lab.locator('.dlab-memory-grid tbody tr').nth(3).locator('output')).to_have_text('2A')
    lab.get_by_role('button',name='下一步',exact=True).click()
    lab.get_by_role('button',name='载入本步条件',exact=True).click()
    lab.get_by_role('button',name='验证本步',exact=True).click()
    expect(lab.locator('.dlab-message[role=status]')).to_contain_text('验证通过')
    lab.locator('.dlab-inspector').screenshot(path=str(output/f'{channel}-ram-bytes.png'))
    # Save the student's own board before following; it must survive both switches.
    student_lab.get_by_role('textbox',name='电路作品名称').fill('学生自己的计数器')
    student_before=student_lab.locator('.dlab-node').count()
    lab.get_by_role('button',name='开始教师展示',exact=True).click()
    expect(lab.get_by_role('button',name='结束教师展示',exact=True)).to_be_visible()
    expect(library).to_be_visible()
    lab.get_by_role('button',name='投屏布局',exact=True).click();expect(library).to_be_hidden()
    lab.get_by_role('button',name='返回编辑布局',exact=True).click();expect(library).to_be_visible()
    student_lab.get_by_role('button',name='跟随老师',exact=True).click()
    expect(student_lab.get_by_role('textbox',name='电路作品名称')).to_have_value('RAM 读写与保持')
    expect(student_lab.get_by_role('button',name='单拍',exact=True)).to_be_disabled()
    expect(student_lab.get_by_role('button',name='保存作品',exact=True)).to_be_disabled()
    student_lab.get_by_role('group',name='RAM RAM16X8',exact=True).focus()
    expect(student_lab.locator('.dlab-memory-grid tbody tr').nth(3).locator('output')).to_have_text('2A')
    expect(student_lab.get_by_role('textbox',name='初始字节 0x03',exact=True)).to_be_disabled()
    teacher_nodes=lab.locator('.dlab-node').count()
    drag_part('AND','门电路',fx=.7,fy=.5)
    expect(student_lab.locator('.dlab-node')).to_have_count(teacher_nodes+1,timeout=20000)
    # Continuous teacher edits coalesce, and the student's read-only frame changes.
    lab.get_by_role('textbox',name='输入 写入数据',exact=True).fill('99')
    lab.get_by_role('textbox',name='输入 写入数据',exact=True).press('Tab')
    lab.get_by_role('button',name='切换 /WE 写使能',exact=True).click()
    lab.get_by_role('button',name='单拍',exact=True).click()
    expect(student_lab.locator('.dlab-memory-grid tbody tr').nth(3).locator('output')).to_have_text('63',timeout=20000)
    lab.get_by_role('button',name='投屏布局',exact=True).click()
    lab.screenshot(path=str(output/f'{channel}-teacher-presentation.png'))
    student_lab.screenshot(path=str(output/f'{channel}-student-following.png'))
    student_lab.get_by_role('button',name='退出跟随',exact=True).click()
    expect(student_lab.get_by_role('textbox',name='电路作品名称')).to_have_value('学生自己的计数器')
    expect(student_lab.locator('.dlab-node')).to_have_count(student_before)
    student_lab.get_by_role('button',name='跟随老师',exact=True).click()
    student_lab.get_by_role('button',name='复制老师电路到我的画布',exact=True).click()
    expect(student_lab.get_by_role('textbox',name='电路作品名称')).to_have_value('RAM 读写与保持（我的副本）')
    expect(student_lab.get_by_role('button',name='单拍',exact=True)).to_be_enabled()
    student_lab.get_by_role('button',name='跟随老师',exact=True).click()
    lab.get_by_role('button',name='结束教师展示',exact=True).click()
    expect(student_lab.get_by_role('button',name='跟随老师',exact=True)).to_be_visible(timeout=20000)
    # Page changes must stop all explicit presentation subscriptions.
    for page in [teacher,student]:page.get_by_role('tab',name='教学助手',exact=True).click()
    before=len(requests);teacher.wait_for_timeout(14000)
    assert not any('/digital-presentation' in url for _,_,url in requests[before:]),requests[before:]
    assert not errors,errors
    result={'channel':channel,'overview_members':151,'lab_entry_has_no_overview_queries':True,'palette_drag_zoom':[.5,1,2],'click_no_add':True,'outside_cancel':True,'touch_drag_390':True,
            'ram_edit_write_follow':True,'teacher_student_restore_copy_end':True,'no_inactive_display_queries':True,'errors':errors}
    print(json.dumps(result,ensure_ascii=False),flush=True)
    for context in contexts:context.close()
    browser.close();return result


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--channels',nargs='+',default=['chrome','msedge']);args=parser.parse_args()
    output=ROOT/'test-tmp/lab-corrections';output.mkdir(parents=True,exist_ok=True)
    with temporary_workspace('lab-corrections-') as directory:
        path=Path(directory)/'lab.db';secret=secrets.token_hex(32);users,password=seed(path,secret,150)
        base=f'http://127.0.0.1:{free_port()}'
        env={**os.environ,'DATABASE_PATH':str(path),'UPLOAD_ROOT':str(Path(directory)/'uploads'),'SECRET_KEY':secret,'APP_ORIGIN':base,
             'APP_ENV':'development','AUTO_CLEANUP':'0','SERVE_DIST':'1','PORT':base.rsplit(':',1)[1],'PYTHONUTF8':'1'}
        with (output/'web.log').open('w',encoding='utf-8') as log:
            process=subprocess.Popen([sys.executable,'-B','-m','backend.serve'],cwd=ROOT,env=env,stdout=log,stderr=log)
            try:
                wait_ready(base,process)
                from playwright.sync_api import sync_playwright
                with sync_playwright() as playwright:results=[browser_check(playwright,channel,base,password,output) for channel in args.channels]
                # 150 separate authenticated readers, three concurrent bursts of unchanged snapshots.
                _,latest,_=call(base,'GET','/api/v1/courses/1/digital-presentation',None,users[0]['token'],users[0]['csrf'])
                revision=latest['data']['revision']
                def read(user):
                    status,data,ms=call(base,'GET',f'/api/v1/courses/1/digital-presentation?after_revision={revision}',None,user['token'],user['csrf'])
                    assert status==200,(status,data)
                    assert data['data']['unchanged'] and 'frame' not in data['data'],data
                    return ms
                times=[];started=time.perf_counter()
                with ThreadPoolExecutor(max_workers=150) as pool:
                    for _ in range(3):times.extend(pool.map(read,users))
                report={'browser':results,'display_readers':150,'display_requests':len(times),'errors':0,
                        'display_elapsed_s':round(time.perf_counter()-started,3),'display_p95_ms':round(sorted(times)[int(len(times)*.95)-1],2),
                        'display_median_ms':round(statistics.median(times),2)}
                (output/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps(report,ensure_ascii=False),flush=True)
            finally:stop_server(process)


if __name__=='__main__':main()
