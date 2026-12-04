"""150 independent real-HTTP sessions; synthetic DB, no mocked business responses."""
import argparse
import http.client
import json
import os
import platform
import re
import secrets
import sqlite3
import statistics
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.poll_burst_20261112 import mint_sessions, stamp
from scripts.verify_digital_lab import (
    free_port,
    stop_server,
    temporary_workspace,
    wait_ready,
)


def serve_profiled():
    """Test-only aggregate instrumentation; never saves SQL text or credentials."""
    from flask import g, has_request_context, request

    counts={};background={};lock=threading.Lock()
    original = sqlite3.connect
    def traced(*args,**kwargs):
        connection = original(*args,**kwargs)
        def count(statement):
            if has_request_context():
                g.load_sql = getattr(g,'load_sql',0)+1
            else:
                kind=statement.split(None,1)[0].upper() if statement.strip() else 'EMPTY'
                with lock:background[kind]=background.get(kind,0)+1
        connection.set_trace_callback(count)
        return connection
    sqlite3.connect = traced
    from backend.app import app
    @app.teardown_request
    def collect(_error):
        if request.path!='/_classroom_load_profile':
            with lock:
                row=counts.setdefault(request.path,{'requests':0,'sql_total':0,'sql_max':0})
                row['requests']+=1;row['sql_total']+=getattr(g,'load_sql',0)
                row['sql_max']=max(row['sql_max'],getattr(g,'load_sql',0))
    @app.get('/_classroom_load_profile')
    def profile():
        from backend.apis.logs import buffer_status
        with lock:
            return {'paths':dict(counts),'background_sql_by_verb':dict(background),'access_log_buffer':buffer_status()}
    from backend.serve import main as serve
    serve()


def call(base, method, path, payload, cookie, csrf, timeout=90, connection=None):
    # Direct loopback HTTP: urllib's Windows proxy discovery on every request
    # measures registry/proxy contention rather than this local server.
    started = time.perf_counter()
    owned=connection is None
    connection = connection or http.client.HTTPConnection('127.0.0.1', int(base.rsplit(':', 1)[1]), timeout=timeout)
    try:
        connection.request(method, path, None if payload is None else json.dumps(payload),
                           {'Origin':base, 'Content-Type':'application/json', 'Accept-Encoding':'gzip', 'Cookie':f'cpu_session={cookie}', 'X-CSRF-Token':csrf})
        response = connection.getresponse()
        raw=response.read()
        try:data=json.loads(raw or '{}')
        except (ValueError,UnicodeError):data={'bytes':len(raw),'encoding':response.getheader('Content-Encoding')}
        return response.status, data, (time.perf_counter()-started)*1000
    except (OSError, ValueError, http.client.HTTPException) as error:
        return 0, {'error':{'code':type(error).__name__}}, (time.perf_counter()-started)*1000
    finally:
        if owned:connection.close()


def seed(path, secret, count):
    from werkzeug.security import generate_password_hash

    from backend.shared.db import connect, migrate
    migrate(path)
    password = secrets.token_urlsafe(20)
    hashed, at = generate_password_hash(password), stamp()
    with closing(connect(path)) as db:
        db.execute('BEGIN')
        db.execute("INSERT INTO user(student_no,name,password_hash,role,active,created_at,updated_at) VALUES('LOADTEACH','并发教师',?,'teacher',1,?,?)", (hashed, at, at))
        db.execute("INSERT INTO course(title,teacher_id,created_at,updated_at) VALUES('150人合成课程',1,?,?)", (at, at))
        db.execute("INSERT INTO course_member(course_id,user_id,member_role,created_at,updated_at) VALUES(1,1,'teacher',?,?)", (at, at))
        for n in range(count):
            uid = db.execute("INSERT INTO user(student_no,name,password_hash,role,active,created_at,updated_at) VALUES(?,?,?,'student',1,?,?)", (f'LOAD{n:05d}', f'合成学生{n}', hashed, at, at)).lastrowid
            db.execute("INSERT INTO course_member(course_id,user_id,member_role,created_at,updated_at) VALUES(1,?,'student',?,?)", (uid, at, at))
        db.execute("INSERT INTO chapter(course_id,title,position) VALUES(1,'组成原理',0)")
        for n in range(60):
            title = '程序计数器 PC' if n == 0 else f'组成部件知识{n}'
            db.execute("INSERT INTO knowledge_point(chapter_id,title,content,example,published) VALUES(1,?,?,?,1)",
                       (title, '程序计数器保存下一条指令地址，取指后顺序递增，也可由跳转指令装载地址。' if n == 0 else '数字逻辑实验包含组合逻辑、寄存器、时钟和存储器。' * 12, '观察取指译码执行。'))
        event_at=stamp(datetime.now(UTC)-timedelta(days=1))
        for n in range(20):
            qid=db.execute('INSERT INTO question(course_id,ever_public) VALUES(1,1)').lastrowid
            vid=db.execute("INSERT INTO question_version(question_id,version,type,stem,options_json,answer_json,difficulty,practice_available) VALUES(?,1,'boolean',?,'[]','true','easy',1)",(qid,f'合成判断题{n}')).lastrowid
            db.execute('INSERT INTO question_knowledge(question_version_id,knowledge_id) VALUES(?,?)',(vid,n+1))
            for uid in range(2,count+2):
                right=int((uid+n)%4!=0)
                db.execute('INSERT INTO practice_attempt(student_id,question_version_id,answer_json,answered,correct,score_hundredths,created_at) VALUES(?,?,?,1,?,?,?)',
                           (uid,vid,'true' if right else 'false',right,right*10000,event_at))
        for day in range(1,4):
            start=datetime.now(UTC)-timedelta(days=day,hours=1);end=start+timedelta(hours=1)
            tid=db.execute("INSERT INTO attendance_task(course_id,title,start_at,late_at,end_at,code_hash,code_expires_at,status,created_at,updated_at) VALUES(1,?,?,?,?,?,?,'closed',?,?)",
                           (f'合成已结算课{day}',stamp(start),stamp(start+timedelta(minutes=10)),stamp(end),'synthetic-unused-code',stamp(end),stamp(start),stamp(end))).lastrowid
            for uid in range(2,count+2):
                db.execute('INSERT INTO attendance_participant(task_id,student_id) VALUES(?,?)',(tid,uid))
                db.execute("INSERT INTO attendance_record(task_id,student_id,status,source,created_at,updated_at) VALUES(?,?,?,'close',?,?)",
                           (tid,uid,'present' if (uid+day)%5 else 'absent',stamp(end),stamp(end)))
        db.commit()
    return mint_sessions(str(path), secret, 1, count), password


def phase(label, users, requests):
    barrier = threading.Barrier(len(users))
    def student(user):
        barrier.wait(timeout=30)
        answers = []
        for method, path, payload, expected in requests:
            value = payload(user) if callable(payload) else payload
            status, data, ms = call(BASE, method, path, value, user['token'], user['csrf'], timeout=90,connection=user['_http'])
            valid = status == expected
            if valid and path.endswith('/assistant/ask'):
                valid = data.get('data', {}).get('student_id') == user['id']
                if value.get('question')=='我哪里薄弱？':
                    valid=valid and any(f.get('label')=='你的客观题掌握度' and f.get('value')==75 for f in data['data']['facts'])
            answers.append((status, ms, valid, path, data.get('error', {}).get('code') if isinstance(data, dict) else str(data)[:80]))
        return answers
    begin = time.perf_counter()
    with ThreadPoolExecutor(max_workers=len(users)) as pool:
        rows = [row for group in pool.map(student, users) for row in group]
    latency = sorted(row[1] for row in rows)
    def percentile(p):
        return round(latency[min(len(latency)-1, int((len(latency)-1)*p))], 2)
    codes = {str(code): sum(r[0] == code for r in rows) for code in sorted({r[0] for r in rows})}
    report = {'phase': label, 'requests': len(rows), 'failures': sum(not r[2] for r in rows), 'codes': codes,
              'p50_ms': percentile(.5), 'p95_ms': percentile(.95), 'p99_ms': percentile(.99),
              'max_ms': round(max(latency),2), 'mean_ms': round(statistics.mean(latency),2),
              'elapsed_seconds': round(time.perf_counter()-begin,2), 'errors': [list(r[3:]) for r in rows if not r[2]][:8]}
    report['paths']={path:{'count':sum(r[3]==path for r in rows),'p95_ms':round(sorted(r[1] for r in rows if r[3]==path)[int((sum(r[3]==path for r in rows)-1)*.95)],2)} for path in sorted({r[3] for r in rows})}
    report['error_codes']={str(code):sum(not r[2] and r[4]==code for r in rows) for code in {r[4] for r in rows if not r[2]}}
    print(json.dumps(report, ensure_ascii=False), flush=True)
    return report


def main():
    global BASE
    parser = argparse.ArgumentParser()
    parser.add_argument('--students', type=int, default=150)
    parser.add_argument('--output', type=Path, default=ROOT/'test-tmp/classroom-upgrade/load-after.json')
    parser.add_argument('--baseline', action='store_true')
    parser.add_argument('--entry-only', action='store_true')
    parser.add_argument('--profile-sql', action='store_true', help='Trace all SQLite connections; diagnostic overhead affects latency')
    args = parser.parse_args()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with temporary_workspace(prefix='classroom-load-') as directory:
        path = Path(directory)/'load.db'
        secret = secrets.token_hex(32)
        users, password = seed(path, secret, args.students)
        port = free_port(); BASE = f'http://127.0.0.1:{port}'
        for user in users:user['_http']=http.client.HTTPConnection('127.0.0.1',port,timeout=90)
        env = {**os.environ, 'DATABASE_PATH':str(path), 'UPLOAD_ROOT':str(Path(directory)/'uploads'),
               'SECRET_KEY':secret, 'APP_ORIGIN':BASE, 'APP_ENV':'development', 'AUTO_CLEANUP':'0',
               'PYTHONUTF8':'1', 'SERVE_DIST':'1', 'PORT':str(port), 'WEB_THREADS':'8'}
        with args.output.with_suffix('.web.log').open('w',encoding='utf-8') as log:
            command=[sys.executable,'-B','-c','from scripts.verify_classroom_load import serve_profiled; serve_profiled()'] if args.profile_sql else [sys.executable,'-B','-m','backend.serve']
            process = subprocess.Popen(command,cwd=ROOT,env=env,stdout=log,stderr=log)
            try:
                wait_ready(BASE,process)
                reports=[]
                assets=re.findall(r'(?:src|href)="(/assets/[^\"]+\.(?:js|css))"',(ROOT/'frontend/dist/index.html').read_text(encoding='utf-8'))
                reports.append(phase('initial_static_download',users,[('GET',p,None,200) for p in ['/',*assets]]))
                # The split production build loads these modules only on entry.
                for name in ['digital-lab-view','assistant-view']:
                    chunks=sorted((ROOT/'frontend/dist/assets').glob(name+'-*.js'))
                    if chunks:reports.append(phase('lazy_'+name+'_download',users,[('GET','/assets/'+p.name,None,200) for p in chunks]))
                reports.append(phase('simultaneous_lab_entry',users,[('GET','/api/v1'+p,None,200) for p in ['/auth/session','/courses?page_size=100','/notifications?page_size=100','/circuit-projects']]))
                entry=['/auth/session','/courses?page_size=100','/notifications?page_size=100',
                       '/courses/1/attendance-tasks?page_size=100','/courses/1/leave-requests?page_size=100',
                       '/courses/1/attendance-records?page_size=100','/courses/1/seat-swaps','/circuit-projects']
                reports.append(phase('simultaneous_entry',users,[('GET','/api/v1'+p,None,200) for p in entry]))
                if args.entry_only:
                    args.output.write_text(json.dumps({'students':len(users),'phases':reports},ensure_ascii=False,indent=2),encoding='utf-8')
                    return
                reports.append(phase('knowledge_assistant_cold',users,[('POST','/api/v1/courses/1/assistant/ask',{'question':'程序计数器是什么？'},200)]))
                reports.append(phase('knowledge_assistant_warm',users,[('POST','/api/v1/courses/1/assistant/ask',{'question':'程序计数器有什么作用？'},200)]))
                reports.append(phase('lab_assistant',users,[('POST','/api/v1/courses/1/assistant/ask',{'question':'为什么当前电路不计数？','lab_context':{'lesson_id':'counter','document':{'schema_version':1,'components':[{'id':'counter','type':'74LS161','x':80,'y':80,'label':'计数器','params':{}}],'wires':[]}}},200)]))
                reports.append(phase('personal_assistant',users,[('POST','/api/v1/courses/1/assistant/ask',{'question':'我哪里薄弱？'},200)]))
                polling=[('GET','/api/v1/seat-swaps/incoming',None,200),('GET','/api/v1/courses/1/polls?status=open',None,200)]
                for n in range(3):
                    if n: time.sleep(10)
                    reports.append(phase(f'classroom_poll_round_{n+1}',users,polling))
                from backend.shared.db import connect
                with closing(connect(path)) as db:
                    db.execute('UPDATE session SET last_seen_at=?',(stamp(datetime.now(UTC)-timedelta(minutes=2)),))
                reports.append(phase('simultaneous_session_heartbeat',users,[('GET','/api/v1/auth/session',None,200)]))
                reports.append(phase('save_circuit',users,[('POST','/api/v1/circuit-projects',{'title':'并发作品','document':{'schema_version':1,'components':[],'wires':[]}},201)]))
                reports.append(phase('shared_nat_login',users,[('POST','/api/v1/auth/login',lambda u:{'student_no':u['no'],'password':password},200)]))
                with closing(connect(path)) as db:
                    mode=db.execute('PRAGMA journal_mode').fetchone()[0]
                profile={}
                if args.profile_sql:_,profile,_=call(BASE,'GET','/_classroom_load_profile',None,users[0]['token'],users[0]['csrf'])
                machine={'os':platform.platform(),'python':platform.python_version(),'cpu':platform.processor(),'logical_cpus':os.cpu_count(),'web_threads':8,'journal_mode':mode}
                if os.name=='nt':
                    import ctypes
                    memory=ctypes.c_ulonglong()
                    if ctypes.windll.kernel32.GetPhysicallyInstalledSystemMemory(ctypes.byref(memory)):
                        machine['installed_ram_gib']=round(memory.value/1024/1024,1)
                web_log=args.output.with_suffix('.web.log').read_text(encoding='utf-8')
                result={'students':len(users),'machine':machine,
                        'recorded_at_utc':stamp(),
                        'transport':'one independent HTTP/1.1 keep-alive connection per student, reused across phases',
                        'instrumentation':'all SQLite connections with trace callbacks' if args.profile_sql else 'normal production server; no SQL tracing',
                        'dataset':{'published_knowledge':60,'questions':20,'practice_attempts':len(users)*20,'attendance_tasks':3,'attendance_records':len(users)*3},
                        'sql_profile':profile,
                        'sqlite_contention':{'http_db_busy':sum(p['error_codes'].get('DB_BUSY',0) for p in reports),
                                             'heartbeat_skipped':web_log.count('session heartbeat skipped'),
                                             'access_flush_failures':web_log.count('Access log flush failed')},
                        'phases':reports,'total_failures':sum(p['failures'] for p in reports),
                        'scope':'real HTTP on local host; synthetic users; initial sessions minted directly, shared NAT login uses actual password hashing; not 150 graphical browsers or classroom acceptance'}
                args.output.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
                if result['total_failures'] and not args.baseline: raise RuntimeError('Load acceptance failed; inspect report')
            finally:
                for user in users:user['_http'].close()
                stop_server(process)


if __name__=='__main__':
    main()
