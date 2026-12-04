"""Real login/UI request trace and overlapping 150-user login-to-entry chains.

Uses an isolated synthetic DB; never saves cookies, passwords or raw SQL.
SQL tracing is diagnostic overhead, not a production latency benchmark.
"""
import argparse
import asyncio
import http.client
import json
import os
import secrets
import subprocess
import sys
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from scripts.verify_classroom_load import seed
from scripts.verify_digital_lab import (
    free_port,
    stop_server,
    temporary_workspace,
    wait_ready,
)


async def keepalive_probe(base,count):
    writers=[];started=time.perf_counter()
    async def client():
        before=time.perf_counter()
        try:
            async with asyncio.timeout(15):
                reader,writer=await asyncio.open_connection('127.0.0.1',int(base.rsplit(':',1)[1]))
                writers.append(writer)
                writer.write(b'GET / HTTP/1.1\r\nHost: localhost\r\nConnection: keep-alive\r\n\r\n');await writer.drain()
                header=await reader.readuntil(b'\r\n\r\n')
                length=next(int(line.split(b':',1)[1]) for line in header.split(b'\r\n') if line.lower().startswith(b'content-length:'))
                await reader.readexactly(length)
                return {'ok':header.startswith(b'HTTP/1.1 200'),'ms':round((time.perf_counter()-before)*1000,2)}
        except Exception as e:return {'ok':False,'error_type':type(e).__name__}
    try:rows=await asyncio.gather(*(client() for _ in range(count)))
    finally:
        for writer in writers:writer.close()
        await asyncio.gather(*(writer.wait_closed() for writer in writers),return_exceptions=True)
    times=sorted(r['ms'] for r in rows if r['ok'])
    return {'connections':count,'ok':len(times),'failures':count-len(times),'held_until_all_requests_complete':True,
            'deadline_seconds':15,'elapsed_seconds':round(time.perf_counter()-started,2),'p95_ms':times[int((len(times)-1)*.95)] if times else None}


def browser_trace(playwright,base,password,baseline,path):
    from playwright.sync_api import expect
    browser=playwright.chromium.launch(channel='chrome',headless=True)
    context=browser.new_context(viewport={'width':1500,'height':1000})
    page=context.new_page();page.set_default_timeout(15000)
    requests=[];errors=[]
    page.on('request',lambda r:requests.append((r.method,r.url.removeprefix(base))) if '/api/v1/' in r.url else None)
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.goto(base,wait_until='networkidle')
    page.locator('#username').fill('LOAD00000');page.locator('#password').fill(password)
    button=page.locator('#login');expect(button).to_be_enabled();box=button.bounding_box()
    # Same physical pointer location: repeat clicks while the first password hash is pending.
    page.mouse.click(box['x']+box['width']/2,box['y']+box['height']/2,click_count=3,delay=5)
    expect(page.locator('.course-card')).to_have_count(2)
    page.wait_for_timeout(1000)
    def counts(rows):return dict(Counter(method+' '+url for method,url in rows))
    login=counts(requests)
    start=len(requests)
    page.locator('.course-card').filter(has_text='150人合成课程').click()
    expect(page.get_by_role('heading',name='考勤与请假',exact=True)).to_be_visible()
    page.wait_for_timeout(1000)
    switch=counts(requests[start:])
    start=len(requests)
    page.get_by_role('tab',name='实验与演示',exact=True).click()
    expect(page.get_by_role('region',name='数字电路实验室',exact=True)).to_be_visible()
    page.wait_for_timeout(30000)
    idle=counts(requests[start:])
    result={'triple_click_login':login,'switch_course_into_attendance':switch,'lab_entry_and_idle_30s':idle,'errors':errors}
    from backend.shared.db import connect
    with closing(connect(path)) as db:result['analysis_runs_without_expanding']=db.execute('SELECT COUNT(*) FROM analysis_run').fetchone()[0]
    if not baseline:
        assert login.get('POST /api/v1/auth/login')==1,login
        assert login.get('GET /api/v1/courses?page_size=100')==1,login
        assert login.get('GET /api/v1/notifications?page_size=100')==1,login
        for query in ['attendance-tasks?page_size=100','leave-requests?page_size=100']:
            assert switch.get('GET /api/v1/courses/1/'+query)==1,switch
        assert not any('/analytics?' in key for key in switch),switch
        assert result['analysis_runs_without_expanding']==0,result
        assert not any('/attendance-tasks' in key or '/leave-requests' in key for key in idle),idle
        assert not errors,errors
        # Explicit analysis still works and creates its ordinary authorized snapshot.
        page.get_by_role('tab',name='考勤与学情',exact=True).click()
        page.get_by_text('查看我的学习统计',exact=True).click()
        expect(page.get_by_role('heading',name='知识与成绩分析',exact=True)).to_be_visible()
        expect(page.locator('.analytics-bank')).to_have_attribute('aria-busy','false')
        with closing(connect(path)) as db:result['analysis_runs_after_expanding']=db.execute('SELECT COUNT(*) FROM analysis_run').fetchone()[0]
        assert result['analysis_runs_after_expanding']==1,result
        # Audit other student entry points too; keep module-level duplicate reads visible.
        result['other_tabs']={}
        for label in ['教学内容','测评与练习']:
            start=len(requests)
            page.get_by_role('tab',name=label,exact=True).click()
            page.wait_for_load_state('networkidle')
            page.wait_for_timeout(600)
            result['other_tabs'][label]=counts(requests[start:])
        registration=context.browser.new_context()
        signup=registration.new_page();signup_requests=[]
        signup.on('request',lambda r:signup_requests.append((r.method,r.url.removeprefix(base))) if '/api/v1/' in r.url else None)
        signup.goto(base,wait_until='networkidle')
        signup.get_by_role('tab',name='注册',exact=True).click()
        signup.locator('#username').fill('REGISTER0001');signup.locator('input[name="name"]').fill('合成注册核查')
        box=signup.locator('#login').bounding_box()
        signup.mouse.click(box['x']+box['width']/2,box['y']+box['height']/2,click_count=3,delay=5)
        expect(signup.get_by_role('heading',name='课程概览',exact=True)).to_be_visible()
        result['triple_click_register']=counts(signup_requests)
        assert result['triple_click_register'].get('POST /api/v1/auth/register')==1,result
        assert result['triple_click_register'].get('POST /api/v1/auth/login')==1,result
        registration.close()
    print(json.dumps({'browser':result},ensure_ascii=False),flush=True)
    context.close();browser.close();return result


def mixed_login(base,password,count):
    barrier=threading.Barrier(count)
    def student(n):
        connection=http.client.HTTPConnection('127.0.0.1',int(base.rsplit(':',1)[1]),timeout=90)
        cookie='';csrf='';statuses=[];paths=[];login_ms=None;started=time.perf_counter()
        def send(method,path,payload=None):
            nonlocal cookie,csrf,login_ms
            before=time.perf_counter()
            connection.request(method,path,json.dumps(payload) if payload else None,
                               {'Origin':base,'Content-Type':'application/json','Cookie':cookie,'X-CSRF-Token':csrf})
            response=connection.getresponse();body=json.loads(response.read() or '{}')
            statuses.append(response.status);paths.append(method+' '+path)
            if method=='POST':
                cookie=response.getheader('Set-Cookie','').split(';',1)[0]
                csrf=body.get('data',{}).get('csrf_token','');login_ms=(time.perf_counter()-before)*1000
            assert response.status==200,(path,response.status,body.get('error',{}))
            return body
        try:
            barrier.wait(timeout=30);started=time.perf_counter()
            send('POST','/api/v1/auth/login',{'student_no':f'LOAD{n:05d}','password':password})
            send('GET','/api/v1/courses?page_size=100');send('GET','/api/v1/notifications?page_size=100')
            send('GET','/api/v1/courses/1/attendance-tasks?page_size=100');send('GET','/api/v1/courses/1/leave-requests?page_size=100')
            send('GET','/api/v1/courses/1/polls?status=open&page_size=50');send('GET','/api/v1/seat-swaps/incoming')
            send('GET','/api/v1/circuit-projects')
            return {'ok':True,'login_ms':login_ms,'flow_ms':(time.perf_counter()-started)*1000,'paths':paths}
        except Exception as e:
            return {'ok':False,'error_type':type(e).__name__,'statuses':statuses,'paths':paths}
        finally:connection.close()
    started=time.perf_counter()
    with ThreadPoolExecutor(max_workers=count) as pool:rows=list(pool.map(student,range(count)))
    good=[r for r in rows if r['ok']]
    def p95(key):return round(sorted(r[key] for r in good)[int((len(good)-1)*.95)],2) if good else None
    return {'students':count,'requests':sum(len(r['paths']) for r in rows),'failures':count-len(good),
            'elapsed_seconds':round(time.perf_counter()-started,2),'login_p95_ms':p95('login_ms'),'flow_p95_ms':p95('flow_ms'),
            'paths':dict(Counter(path for r in rows for path in r['paths'])),
            'errors':[{k:v for k,v in r.items() if k!='paths'} for r in rows if not r['ok']]}


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--baseline',action='store_true');parser.add_argument('--students',type=int,default=150)
    parser.add_argument('--connections',type=int,default=0)
    parser.add_argument('--output',type=Path,default=ROOT/'test-tmp/classroom-request-audit/report.json');args=parser.parse_args()
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with temporary_workspace('classroom-request-audit-') as directory:
        path=Path(directory)/'audit.db';secret=secrets.token_hex(32);_,password=seed(path,secret,args.students)
        from backend.shared.db import connect
        with closing(connect(path)) as db:
            db.execute("INSERT INTO course(id,title,teacher_id,created_at,updated_at) VALUES(2,'切课核查课程',1,'2026-12-04T00:00:00Z','2026-12-04T00:00:00Z')")
            for uid,role in [(1,'teacher'),(2,'student')]:
                db.execute("INSERT INTO course_member(course_id,user_id,member_role,created_at,updated_at) VALUES(2,?,?,?,?)",(uid,role,'2026-12-04T00:00:00Z','2026-12-04T00:00:00Z'))
        base=f'http://127.0.0.1:{free_port()}'
        env={**os.environ,'DATABASE_PATH':str(path),'UPLOAD_ROOT':str(Path(directory)/'uploads'),'SECRET_KEY':secret,'APP_ORIGIN':base,
             'APP_ENV':'development','AUTO_CLEANUP':'0','SERVE_DIST':'1','PORT':base.rsplit(':',1)[1],'PYTHONUTF8':'1'}
        with args.output.with_suffix('.web.log').open('w',encoding='utf-8') as log:
            process=subprocess.Popen([sys.executable,'-B','-c','from scripts.verify_classroom_load import serve_profiled; serve_profiled()'],cwd=ROOT,env=env,stdout=log,stderr=log)
            try:
                wait_ready(base,process)
                if args.connections:
                    report={'baseline':args.baseline,'keepalive':asyncio.run(keepalive_probe(base,args.connections)),
                            'scope':'HTTP/1.1 held keep-alive socket capacity probe; not 150 actual graphical browsers.'}
                    if not args.baseline:assert report['keepalive']['failures']==0,report
                else:
                    from playwright.sync_api import sync_playwright
                    with sync_playwright() as p:ui=browser_trace(p,base,password,args.baseline,path)
                    report={'baseline':args.baseline,'browser':ui,'scope':'Real browser request counts and real HTTP login chains, isolated synthetic DB. SQL-traced server adds overhead; not 150 browser processes.'}
                if not args.baseline and not args.connections:
                    # Browser checks used one account. Reset only the synthetic rate windows
                    # before measuring a fresh 150-login classroom burst on this fixture.
                    with closing(connect(path)) as db:db.execute('DELETE FROM rate_event')
                    report['mixed_login']=mixed_login(base,password,args.students)
                    assert not report['mixed_login']['failures'],report['mixed_login']
                import urllib.request
                opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
                with opener.open(base+'/_classroom_load_profile') as response:report['sql_profile']=json.load(response)
                args.output.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
                print(json.dumps({k:v for k,v in report.items() if k not in ['browser','sql_profile']},ensure_ascii=False),flush=True)
            finally:stop_server(process)


if __name__=='__main__':main()
