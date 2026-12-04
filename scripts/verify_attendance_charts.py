"""Check attendance and learning charts against real responses on an existing preview."""
import argparse
import json
from collections import Counter
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def check(p, channel, base, teacher, output):
    browser=p.chromium.launch(channel=channel,headless=True)
    context=browser.new_context(viewport={'width':1600,'height':1100})
    number='teacher' if teacher else '24200000'
    response=context.request.post(base+'/api/v1/auth/login',headers={'Origin':base},data={'student_no':number,'password':number})
    assert response.status==200
    page=context.new_page();page.set_default_timeout(15000)
    errors=[];requests=[];records={};snapshots=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.on('request',lambda r:requests.append(r.url))
    def capture(r):
        if '/attendance-records?' in r.url and r.status==200:
            for row in r.json()['data']:records[row['id']]=row
        if '/analytics?' in r.url and r.status==200:snapshots.append(r.json()['data'])
    page.on('response',capture)
    page.goto(base+'/?v=attendance-charts',wait_until='networkidle')
    page.get_by_role('tab',name='考勤与学情',exact=True).click()
    panel=page.locator('.attendance-viz')
    expect(panel.locator('.metric-chart')).to_have_count(4)
    expect(page.locator('.att-summary')).not_to_contain_text('…')
    page.wait_for_timeout(400)
    counts=Counter(row['status'] for row in records.values())
    values=panel.locator('.metric-chart').filter(has_text='考勤记录构成').locator('tbody tr td:last-child').all_text_contents()
    assert list(map(int,values))==[counts[k] for k in ['present','late','leave','absent']],(values,counts)
    before=sum('/attendance-records?' in url for url in requests)
    panel.locator('summary').first.click();panel.locator('summary').first.click()
    assert sum('/attendance-records?' in url for url in requests)==before
    panel.screenshot(path=str(output/f'{channel}-{number}-attendance.png'))
    page.get_by_text('查看学情统计、预警与连线分析' if teacher else '查看我的学习统计',exact=True).click()
    bank=page.locator('.analytics-bank')
    for dimension in ['knowledge','attendance','scores','grading']:
        bank.get_by_label('统计维度',exact=True).select_option(dimension)
        bank.get_by_role('button',name='查询统计',exact=True).click()
        expect(bank.locator('.analytics-report')).to_be_visible(timeout=30000)
        expect(bank.locator('[role=alert]')).to_have_count(0)
        figures=bank.locator('.analytics-report .metric-chart')
        assert figures.count()>0
        assert snapshots and snapshots[-1]['dimension']==dimension
        if dimension=='knowledge':
            expected=[round(item['mastery']*100,8) for item in snapshots[-1]['metrics']['items'][:12] if isinstance(item.get('mastery'),(float,int))]
            actual=figures.filter(has_text='知识点掌握度对比').locator('tbody tr td:last-child').all_text_contents()
            assert len(expected)==len(actual)
            assert all(abs(a-float(b))<.000001 for a,b in zip(expected,actual))
            bank.locator('.analytics-report .metric-grid').screenshot(path=str(output/f'{channel}-{number}-knowledge.png'))
    page.set_viewport_size({'width':390,'height':844})
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
    panel.screenshot(path=str(output/f'{channel}-{number}-mobile.png'))
    assert not errors,errors
    browser.close()
    return {'channel':channel,'role':'teacher' if teacher else 'student','record_count':len(records),'status_counts_match_api':True,
            'charts_no_record_refetch':True,'analytics_dimensions':4,'mobile_width':390,'errors':errors}


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--base',default='http://127.0.0.1:8000');args=parser.parse_args()
    output=Path(__file__).resolve().parents[1]/'test-tmp/attendance-charts';output.mkdir(parents=True,exist_ok=True)
    results=[]
    with sync_playwright() as p:
        for channel in ['chrome','msedge']:
            for teacher in [True,False]:
                results.append(check(p,channel,args.base,teacher,output));print(json.dumps(results[-1]),flush=True)
    (output/'report.json').write_text(json.dumps(results,ensure_ascii=False,indent=2),encoding='utf-8')


if __name__=='__main__':main()
