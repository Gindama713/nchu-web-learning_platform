"""Real browser assessment flow against an isolated demo course; no mocked answers or grading."""
import json
import os
import secrets
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.seed_assessment_demo import seed_assessment
from scripts.seed_demo_week11 import Api
from scripts.verify_digital_lab import free_port, stop_server, wait_ready
from tests.test_questions import QuestionApiBase


def check(channel, playwright, output):
    from playwright.sync_api import expect
    fixture = QuestionApiBase()
    fixture.setUp()
    fixture.app.config.pop('TEST_NOW')
    teacher_api, student_api = Api(fixture.app), Api(fixture.app, remote_addr='127.0.0.2')
    teacher_api.login('T006TEACH', fixture.password)
    student_api.login('T006STUD1', fixture.password)
    seeded = seed_assessment(teacher_api, student_api, fixture.course_id)
    replay = seed_assessment(teacher_api, student_api, fixture.course_id)
    assert replay == seeded
    assert teacher_api.call('GET', f'/courses/{fixture.course_id}/questions?page_size=100')['total'] == 18
    assert student_api.call('GET', f'/courses/{fixture.course_id}/questions?page_size=100')['total'] == 12
    assert len(student_api.call('GET', '/users/me/wrong-questions?page_size=100')['data']) == 4
    print(f'{channel}: demo seed and idempotence passed', flush=True)
    base = f'http://127.0.0.1:{free_port()}'
    env = {**os.environ, 'DATABASE_PATH': str(fixture.path), 'UPLOAD_ROOT': str(fixture.path.parent/'uploads'),
           'APP_ORIGIN': base, 'SECRET_KEY': secrets.token_hex(32), 'AUTO_CLEANUP': '0',
           'APP_ENV': 'development', 'SERVE_DIST': '1', 'PORT': base.rsplit(':', 1)[1], 'PYTHONUTF8': '1'}
    process = None
    try:
        with (output/f'{channel}-web.log').open('w', encoding='utf-8') as log:
            process = subprocess.Popen([sys.executable, '-B', '-m', 'backend.serve'], cwd=ROOT, env=env, stdout=log, stderr=log)
            wait_ready(base, process)
            browser = playwright.chromium.launch(channel=channel, headless=True)
            context = browser.new_context(viewport={'width': 1600, 'height': 1100})
            login = context.request.post(base+'/api/v1/auth/login', headers={'Origin': base}, data={'student_no': 'T006STUD1', 'password': fixture.password})
            assert login.status == 200
            page = context.new_page(); page.set_default_timeout(15000)
            errors, warnings, requests = [], [], []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.on('console', lambda message: warnings.append(message.text) if '[Vue warn]' in message.text else None)
            page.on('request', lambda request: requests.append(request.url))
            page.goto(base+'/#tab=exam', wait_until='networkidle')
            nav = page.get_by_role('navigation', name='测评功能', exact=True)
            papers = page.locator('.paper-bank').first
            expect(papers.locator('.rows > li')).to_have_count(4)
            expect(papers.get_by_role('img', name='试卷类型构成', exact=True)).to_be_visible()
            counts = papers.locator('.metric-chart').filter(has_text='试卷类型构成').locator('tbody tr td:last-child').all_text_contents()
            assert counts == ['2', '1', '1'], counts
            papers.locator('.metric-grid').screenshot(path=str(output/f'{channel}-paper-charts.png'))
            # Only visited sections load; entering the exam hub does not fetch wrong/recommendation lists.
            assert not any('/wrong-questions?' in url or '/recommendations' in url for url in requests)
            papers.locator('.rows button').filter(has_text='综合作业').click()
            form = papers.locator('.attempt-answer-form')
            expect(form.get_by_role('complementary', name='答题卡')).to_be_visible()
            form.get_by_role('radio', name='第 1 题作答 −128～127', exact=True).check()
            for text in ['全加器', '译码器', '数据选择器']:
                form.get_by_role('checkbox', name='第 2 题作答 '+text, exact=True).check()
            form.get_by_role('radio', name='第 3 题作答 正确', exact=True).check()
            form.get_by_role('spinbutton', name='第 4 题作答', exact=True).fill('1024')
            form.get_by_role('textbox', name='第 5 题作答', exact=True).fill('PC提供取指地址，IR保存当前指令。')
            expect(form.locator('.exam-answer-count')).to_have_text('已作答 5 / 5 题')
            form.get_by_role('button', name='标记复查', exact=True).first.click()
            expect(form.locator('.exam-answer-card button.marked')).to_have_count(1)
            form.get_by_role('button', name='跳转第 5 题，已作答', exact=True).click()
            form.screenshot(path=str(output/f'{channel}-answer-desktop.png'))
            nav.get_by_role('button', name='课程题库', exact=True).click()
            expect(page.locator('.question-bank .qb-total')).to_have_text('共 12 道题目')
            expect(page.get_by_role('img', name='难度分布', exact=True)).to_be_visible()
            assert page.locator('.question-bank .metric-chart').first.locator('tbody tr td:last-child').all_text_contents() == ['3', '3', '3', '3', '0']
            page.locator('.question-bank .qb-stats').screenshot(path=str(output/f'{channel}-question-charts.png'))
            nav.get_by_role('button', name='试卷与考试', exact=True).click()
            expect(form.get_by_role('textbox', name='第 5 题作答', exact=True)).to_have_value('PC提供取指地址，IR保存当前指令。')
            page.set_viewport_size({'width': 390, 'height': 844})
            overflow = page.evaluate('({width:innerWidth,scroll:document.documentElement.scrollWidth})')
            assert overflow['scroll'] <= overflow['width'], overflow
            form.screenshot(path=str(output/f'{channel}-answer-mobile.png'))
            form.get_by_role('checkbox', name='确认交卷，接受漏答0分且提交后不可修改', exact=True).check()
            form.get_by_role('button', name='提交整份答卷', exact=True).click()
            expect(papers.locator('.attempt-result')).to_contain_text('待人工评分')
            submitted = student_api.call('GET', f'/courses/{fixture.course_id}/attempts?paper_id={seeded["homework"]}')['data'][0]
            assert submitted['status'] == 'partial' and submitted['partial_score'] == 80
            # Independent teacher session grades the short answer through the actual interface.
            tc = browser.new_context(viewport={'width': 1600, 'height': 1100})
            r = tc.request.post(base+'/api/v1/auth/login', headers={'Origin': base}, data={'student_no': 'T006TEACH', 'password': fixture.password})
            assert r.status == 200
            tp = tc.new_page()
            tp.on('pageerror', lambda e: errors.append(str(e)))
            tp.on('console', lambda message: warnings.append(message.text) if '[Vue warn]' in message.text else None)
            tp.goto(base, wait_until='networkidle')
            tp.get_by_role('tab', name='测评与练习', exact=True).click()
            tp.get_by_role('navigation', name='测评功能').get_by_role('button', name='答卷记录', exact=True).click()
            history = tp.locator('.attempt-bank')
            history.get_by_role('button', name=f'答卷 #{submitted["id"]} · 待人工评分 · 学生 #{fixture.student_id}', exact=True).click()
            history.get_by_role('checkbox', name='批阅第 5 题', exact=True).check()
            history.get_by_role('spinbutton', name='第 5 题评分', exact=True).fill('18')
            history.get_by_role('textbox', name='第 5 题评语', exact=True).fill('作用区分正确，可补充PC更新过程。')
            history.get_by_role('button', name='保存本次批阅', exact=True).click()
            expect(history.locator('.attempt-summary')).to_contain_text('98 / 100')
            print(f'{channel}: student submission and teacher grading passed', flush=True)
            # Author a new question through the editor without modifying any seeded question/version.
            tp.get_by_role('navigation', name='测评功能').get_by_role('button', name='课程题库', exact=True).click()
            bank = tp.locator('.question-bank'); bank.get_by_role('button', name='新增题目', exact=True).click()
            editor = bank.locator('.question-editor')
            editor.get_by_label('题型', exact=True).select_option('boolean')
            editor.get_by_label('题干', exact=True).fill('【浏览器演示】寄存器可以保持数据。')
            editor.get_by_role('checkbox', name='【演示】时序与寄存器', exact=True).check()
            editor.get_by_role('button', name='保存新版本', exact=True).click()
            expect(bank).to_contain_text('新版本已保存')
            tc.close()
            page.set_viewport_size({'width': 1600, 'height': 1100})
            papers.get_by_role('button', name='重新加载此答卷', exact=True).click()
            expect(papers.locator('.attempt-summary')).to_contain_text('98 / 100')
            expect(papers.get_by_role('img', name='本卷逐题得分率', exact=True)).to_be_visible()
            rates = papers.locator('.metric-chart').filter(has_text='本卷逐题得分率').locator('tbody tr td:last-child').all_text_contents()
            assert rates == ['100', '100', '100', '100', '90'], rates
            nav.get_by_role('button', name='答卷记录', exact=True).click()
            expect(page.get_by_role('img', name='答卷评分状态', exact=True)).to_be_visible()
            assert '参考答案' not in papers.locator('.attempt-result').inner_text()
            protected = student_api.call('GET', f'/papers/{seeded["exam"]}')['data']
            assert all('answer' not in q and 'explanation' not in q for q in protected['items'])
            nav.get_by_role('button', name='练习与错题', exact=True).click()
            practice = page.locator('.practice-bank')
            practice.get_by_role('button', name='我的错题', exact=True).click()
            practice.locator('.rows button').filter(has_text='程序计数器PC').click()
            practice.get_by_role('radio', name='练习作答 保存后续取指地址', exact=True).check()
            practice.get_by_role('button', name='提交本次练习', exact=True).click()
            expect(practice.locator('.practice-result')).to_contain_text('正确')
            expect(practice.locator('.rows > li').filter(has_text='程序计数器PC')).to_contain_text('已掌握')
            expect(practice.get_by_role('img', name='错题掌握状态', exact=True)).to_be_visible()
            resolved = practice.locator('.metric-chart').filter(has_text='错题掌握状态').locator('tbody tr td:last-child').all_text_contents()
            assert resolved == ['1', '3'], resolved
            practice.screenshot(path=str(output/f'{channel}-wrong-resolved.png'))
            page.set_viewport_size({'width': 390, 'height': 844})
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
            practice.screenshot(path=str(output/f'{channel}-practice-mobile.png'))
            assert not errors, errors
            assert not warnings, warnings
            browser.close()
            return {'channel': channel, 'seed_replay_without_duplicates': True, 'public_questions': 12, 'papers': 4,
                    'five_answer_types': True, 'subtab_preserves_answers': True, 'manual_score': 98,
                    'teacher_authors_question': True, 'wrong_repractice_resolved': True, 'protected_answers_hidden': True,
                    'charts_match_api_facts': True,
                    'mobile_overflow': overflow, 'page_errors': errors, 'vue_warnings': warnings}
    finally:
        if process: stop_server(process)
        fixture.doCleanups()


def main():
    output = ROOT/'test-tmp/assessment-ui'; output.mkdir(parents=True, exist_ok=True)
    from playwright.sync_api import sync_playwright
    with sync_playwright() as p:
        results = []
        for channel in ['chrome', 'msedge']:
            results.append(check(channel, p, output))
            print(json.dumps(results[-1], ensure_ascii=False), flush=True)
    (output/'report.json').write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding='utf-8')


if __name__ == '__main__': main()
