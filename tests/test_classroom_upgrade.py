"""Actual retrieval, circuit context, permissions and shared classroom login checks."""
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory, gettempdir
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch

from flask import Flask

from backend.models import qa
from backend.shared.db import connect
from tests import test_assistant as fixture_module


class ClassroomUpgradeTest(TestCase):
    def setUp(self):
        self.fx=fixture_module.AssistantTest('test_empty_samples_do_not_invent_numbers')
        self.fx.setUp()
        self.addCleanup(self.fx.tearDown)
        self.fx.auth(self.fx.student,'STUDENT01')

    def context(self):
        return {'lesson_id':'counter','document':{'schema_version':1,'components':[
            {'id':'counter','type':'74LS161','x':100,'y':100,'label':'计数器','params':{}}], 'wires':[]}}

    def test_lab_retrieval_reports_real_missing_clock_without_faking_output(self):
        response=self.fx.ask(self.fx.student,'当前电路为什么不计数？',lab_context=self.context())
        self.assertEqual(response.status_code,200,response.json)
        data=response.json['data']
        self.assertEqual(data['intent'],'lab_assistance')
        self.assertEqual(data['retrieval_algorithm'],'qa-tfidf-v1')
        self.assertTrue(any(item['port']=='CLK' and item['component_id']=='counter' for item in data['diagnostics']))
        self.assertEqual(data['facts'][0]['value'],1)
        self.assertEqual(data['actions'][0]['payload']['lesson_id'],'counter')
        self.assertTrue(any('没有执行仿真' in text for text in data['caveats']))
        self.assertNotIn('score',data)

    def test_context_rejects_forged_results_unknown_parts_and_other_course(self):
        context=self.context();context['document']['score']=100
        self.assertEqual(self.fx.ask(self.fx.student,'检查接线',lab_context=context).status_code,400)
        context=self.context();context['document']['components'][0]['type']='eval'
        self.assertEqual(self.fx.ask(self.fx.student,'检查接线',lab_context=context).status_code,400)
        self.assertEqual(self.fx.ask(self.fx.student,'检查接线',student_id=self.fx.other_id,lab_context=self.context()).status_code,403)
        denied=self.fx.call(self.fx.student,'POST',f'/api/v1/courses/{self.fx.course_id+999}/assistant/ask',{'question':'检查接线','lab_context':self.context()})
        self.assertEqual(denied.status_code,404)

    def test_course_knowledge_index_is_reused_and_changes_invalidate_it(self):
        with closing(connect(self.fx.path)) as db:
            chapter=db.execute('INSERT INTO chapter(course_id,title,position) VALUES(?,?,0)',(self.fx.course_id,'CPU')).lastrowid
            kid=db.execute("INSERT INTO knowledge_point(chapter_id,title,content,example,published) VALUES(?,?,?,'',1)",(chapter,'程序计数器','程序计数器 PC 保存下一条指令的地址。')).lastrowid
        with patch('backend.apis.assistant.qa_model.build_index',wraps=qa.build_index) as build, \
             patch('backend.apis.assistant.personal_snapshot',side_effect=AssertionError('knowledge query must not calculate personal statistics')):
            first=self.fx.ask(self.fx.student,'程序计数器是什么？')
            second=self.fx.ask(self.fx.student,'PC 是什么？')
            self.assertEqual(first.status_code,200,first.json)
            self.assertEqual(second.status_code,200,second.json)
            self.assertEqual(build.call_count,1)
            with closing(connect(self.fx.path)) as db:
                db.execute("UPDATE knowledge_point SET content='程序计数器 PC 新版说明。',content_revision=content_revision+1 WHERE id=?",(kid,))
            updated=self.fx.ask(self.fx.student,'PC 是什么？')
            self.assertEqual(build.call_count,2)
            self.assertIn('新版说明',updated.json['data']['answer'])
            with closing(connect(self.fx.path)) as db: db.execute('UPDATE knowledge_point SET published=0 WHERE id=?',(kid,))
            hidden=self.fx.ask(self.fx.student,'PC 是什么？')
            self.assertTrue(hidden.json['data']['matches'])
            self.assertEqual(hidden.json['data']['matches'][0]['source_type'],'platform_core')
            self.assertNotIn('新版说明',hidden.json['data']['answer'])

    def test_free_design_selected_chip_guides_the_answer_and_statistics_stay_private(self):
        context=self.context();context['lesson_id']='';context['selected_component_id']='counter'
        data=self.fx.ask(self.fx.student,'我不会接线，该怎么做？',lab_context=context).json['data']
        self.assertEqual(data['intent'],'lab_assistance')
        self.assertIn('74LS161',data['title'])
        own=self.fx.ask(self.fx.student,'我哪里薄弱？').json['data']
        self.fx.auth(self.fx.student,'STUDENT02')
        other=self.fx.ask(self.fx.student,'我哪里薄弱？').json['data']
        self.assertEqual(own['student_id'],self.fx.student_id)
        self.assertEqual(other['student_id'],self.fx.other_id)

    def test_account_throttle_remains_after_raising_shared_nat_capacity(self):
        with closing(connect(self.fx.path)) as db: db.execute('DELETE FROM rate_event')
        for _ in range(10):
            response=self.fx.call(self.fx.student,'POST','/api/v1/auth/login',{'student_no':'STUDENT01','password':'incorrect-password'})
            self.assertEqual(response.status_code,401,response.json)
        blocked=self.fx.call(self.fx.student,'POST','/api/v1/auth/login',{'student_no':'STUDENT01','password':'incorrect-password'})
        self.assertEqual(blocked.status_code,429)
        self.fx.auth(self.fx.student,'STUDENT02')

    def test_database_retains_full_durability(self):
        with closing(connect(self.fx.path)) as db:
            self.assertEqual(db.execute('PRAGMA journal_mode').fetchone()[0],'wal')
            self.assertEqual(db.execute('PRAGMA synchronous').fetchone()[0],2)

    def test_personal_attendance_projection_matches_the_existing_statistics(self):
        from backend.apis import analytics, assistant
        self.fx.close_one_task_with_one_present()
        with self.fx.app.app_context(),closing(connect(self.fx.path)) as db:
            for start,end in [('2026-11-01T00:00:00Z','2026-11-20T08:00:00.001Z'),('2026-10-01T00:00:00Z','2026-10-02T00:00:00Z')]:
                cutoff='2026-11-20T08:00:00.001Z'
                snapshot=analytics.facts(db,self.fx.course_id,start,end,cutoff,None)
                for student in [self.fx.student_id,self.fx.other_id]:
                    expected=analytics.interval_metrics(snapshot,start,end,student)
                    actual=assistant.student_attendance(db,self.fx.course_id,student,start,end,cutoff)
                    for key in ['expected_count','present_count','late_count','leave_count','absent_count','attendance_rate']:
                        self.assertEqual(actual[key],expected[key])
        with patch('backend.apis.assistant.personal_snapshot',side_effect=AssertionError('unrelated statistics must not be calculated')):
            for question in ['我考勤怎么样？','我的考试成绩如何？','我做了多少题？']:
                self.assertEqual(self.fx.ask(self.fx.student,question).status_code,200)


class ClassroomAssetTest(TestCase):
    def test_temporary_cleanup_retries_are_bounded_and_never_silence_persistent_locks(self):
        from scripts.verify_digital_lab import temporary_workspace
        target=str(Path(gettempdir())/'classroom-cleanup-fixture')
        cleanup=Mock(side_effect=[PermissionError('locked'),None])
        with patch('scripts.verify_digital_lab.TemporaryDirectory',return_value=SimpleNamespace(name=target,cleanup=cleanup)),patch('scripts.verify_digital_lab.time.sleep'),temporary_workspace('classroom-cleanup-'):
            pass
        self.assertEqual(cleanup.call_count,2)
        cleanup=Mock(side_effect=PermissionError('still locked'))
        with patch('scripts.verify_digital_lab.TemporaryDirectory',return_value=SimpleNamespace(name=target,cleanup=cleanup)),patch('scripts.verify_digital_lab.time.sleep'),self.assertRaises(PermissionError),temporary_workspace('classroom-cleanup-'):
            pass
        self.assertEqual(cleanup.call_count,20)

    def test_precompressed_assets_negotiate_encoding_cache_and_safe_paths(self):
        import gzip

        from backend.app import serve_frontend
        with TemporaryDirectory() as directory:
            root=Path(directory);assets=root/'frontend/dist/assets';assets.mkdir(parents=True)
            (assets.parent/'index.html').write_text('<html>fixture</html>',encoding='utf-8')
            source=b'console.log("classroom");';name='app-1234abcd.js'
            (assets/name).write_bytes(source);(assets/(name+'.gz')).write_bytes(gzip.compress(source))
            app=Flask('classroom-assets')
            with patch('backend.app.__file__',str(root/'backend/app.py')),patch.dict('os.environ',{'SERVE_DIST':'1'}):
                serve_frontend(app)
            client=app.test_client()
            compressed=client.get('/assets/'+name,headers={'Accept-Encoding':'gzip'})
            self.assertEqual(gzip.decompress(compressed.data),source)
            self.assertEqual(compressed.headers['Content-Encoding'],'gzip')
            self.assertIn('Accept-Encoding',compressed.headers['Vary'])
            self.assertIn('immutable',compressed.headers['Cache-Control'])
            compressed.close()
            identity=client.get('/assets/'+name,headers={'Accept-Encoding':'gzip;q=0'})
            self.assertEqual(identity.data,source)
            self.assertNotIn('Content-Encoding',identity.headers)
            self.assertEqual(identity.mimetype,'text/javascript')
            identity.close()
            self.assertEqual(client.get('/assets/../index.html').status_code,404)
