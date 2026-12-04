"""Real course authorization, snapshot validation and bounded revision reads."""
from contextlib import closing
from copy import deepcopy
from unittest import TestCase

from backend.shared.db import connect
from tests import test_assistant as fixture_module
from tests.test_circuit_projects import document


class DigitalPresentationTest(TestCase):
    def setUp(self):
        self.fx=fixture_module.AssistantTest();self.fx.setUp();self.addCleanup(self.fx.tearDown)
        self.fx.auth(self.fx.student,'STUDENT01')
        self.path=f'/api/v1/courses/{self.fx.course_id}/digital-presentation'
        self.frame={'title':'真实接线展示','mode':'free','lesson_id':'','step':0,'document':deepcopy(document()),
                    'tick':0,'clock':0,'values':{'a:OUT':1,'lamp:IN':1},'memories':{}}

    def publish(self,**extra):
        return self.fx.call(self.fx.teacher,'PUT',self.path,{'revision':0,'active':True,'frame':self.frame,**extra})

    def test_teacher_snapshot_student_reads_same_revision_and_can_never_publish(self):
        self.assertFalse(self.fx.student.get(self.path).json['data']['active'])
        response=self.publish();self.assertEqual(response.status_code,200,response.json)
        state=self.fx.student.get(self.path).json['data']
        self.assertEqual(state['frame'],self.frame);self.assertEqual(state['revision'],1)
        same=self.fx.student.get(self.path+'?after_revision=1')
        self.assertTrue(same.json['data']['unchanged']);self.assertNotIn('frame',same.json['data'])
        self.assertEqual(same.headers['Cache-Control'],'no-store')
        self.assertEqual(self.publish().status_code,409)
        self.assertEqual(self.fx.call(self.fx.student,'PUT',self.path,{'revision':1,'active':False}).status_code,403)
        closed=self.fx.call(self.fx.teacher,'PUT',self.path,{'revision':1,'active':False})
        self.assertEqual(closed.status_code,200,closed.json)
        self.assertFalse(self.fx.student.get(self.path+'?after_revision=1').json['data']['active'])
        with closing(connect(self.fx.path)) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM digital_presentation').fetchone()[0],1)
            self.assertEqual(db.execute('SELECT COUNT(*) FROM circuit_project').fetchone()[0],0)
            db.execute('DELETE FROM course_member WHERE course_id=? AND user_id=?',(self.fx.course_id,self.fx.student_id))
        self.assertEqual(self.fx.student.get(self.path).status_code,404)

    def test_invalid_snapshot_never_replaces_the_display(self):
        for key,value in [('values',{'a:OUT':2,'lamp:IN':1}),('clock',True),('document',{}),
                          ('values',{'a:OUT':1}),('memories',{'ghost':[0]*16}),('mode','unknown')]:
            original=self.frame;self.frame={**original,key:value}
            response=self.publish();self.frame=original
            self.assertEqual(response.status_code,400,(key,response.json))
        self.assertEqual(self.fx.student.get(self.path).json['data']['revision'],0)
        self.assertEqual(self.fx.student.get(self.path+'?after_revision=no').status_code,400)
        self.assertEqual(self.fx.app.test_client().get(self.path).status_code,401)

    def test_foundational_answer_without_course_material_has_explicit_source_and_no_time_window(self):
        data=self.fx.ask(self.fx.student,'程序计数器是什么？').json['data']
        self.assertEqual(data['intent'],'knowledge_qa');self.assertIsNone(data['window'])
        self.assertIn('下一条',data['answer'])
        self.assertEqual(data['matches'][0]['title'],'程序计数器 PC')
        self.assertEqual(data['facts'][0]['source'],'平台基础资料')
        self.assertFalse(self.fx.ask(self.fx.student,'火星旅游攻略是什么？').json['data']['matches'])
