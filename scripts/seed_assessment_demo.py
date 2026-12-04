"""Append labelled assessment demo data through the real APIs; never replace course data.

Requires an explicit database and an existing teacher-owned course/student membership.
python scripts/seed_assessment_demo.py --db <preview.db> --course-id 15 --student-no 24200000
"""
from __future__ import annotations

import argparse
import json
import secrets
import sqlite3
import sys
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.seed_demo_week11 import ORIGIN, Api, stamp

PREFIX = '【演示】'
KNOWLEDGE = [
    ('数制与补码', 'n位补码范围为−2^(n−1)至2^(n−1)−1；8位补码范围为−128至127。'),
    ('组合逻辑与译码', '全加器的和为A异或B异或Cin；74LS138是3线至8线译码器，输出低有效。'),
    ('时序与寄存器', '74LS161在上升沿计数或并行装载；低有效清零端可异步清零。'),
    ('存储器与地址', '容量等于字数乘以字长；地址线选择字，数据线传送每个字中的位。'),
    ('CPU与指令周期', 'PC保存后续取指地址，IR保存当前指令，ALU执行算术与逻辑运算。'),
]

def choice(*texts):
    return [{'key': chr(65+i), 'text': text} for i, text in enumerate(texts)]

# type, stem, options, answer, explanation, knowledge index
QUESTIONS = [
    ('single', '8位补码可表示的十进制范围是？', choice('−128～127', '−127～127', '0～255', '−256～255'), 'A', '补码有一个符号位，范围为−2^7到2^7−1。', 0),
    ('single', '程序计数器PC的主要作用是？', choice('保存后续取指地址', '保存当前指令', '执行加法', '保存所有数据'), 'A', 'PC管理取指地址；当前指令保存在IR中。', 4),
    ('single', '74LS138的地址输入为3位时，最多可选择多少路输出？', choice('2路', '4路', '8路', '16路'), 'C', '3位二进制地址共有2^3=8种组合。', 1),
    ('multiple', '以下哪些属于组合逻辑电路？', choice('全加器', '译码器', '计数器', '数据选择器'), ['A', 'B', 'D'], '组合逻辑输出只依赖当前输入；计数器包含状态。', 1),
    ('multiple', 'CPU数据通路中常见的部件包括？', choice('ALU', '寄存器', '内部总线', '课程成绩表'), ['A', 'B', 'C'], 'ALU、寄存器与内部总线共同构成数据通路。', 4),
    ('multiple', 'RAM写入需要关注哪些控制条件？', choice('片选', '写使能', '地址和输入数据', '网页背景色'), ['A', 'B', 'C'], '有效片选、写使能、地址和数据共同确定写入行为。', 3),
    ('boolean', '寄存器具有保存状态的能力。', [], True, '寄存器由存储元件组成，能够保持数据。', 2),
    ('boolean', 'ROM与RAM都必须通过写操作才能读取原有内容。', [], False, '读取不要求先写入；ROM通常保存预先定义的数据。', 3),
    ('boolean', 'IR用于保存当前正在处理的指令。', [], True, 'IR是指令寄存器，PC与IR承担不同的作用。', 4),
    ('numeric', '具有10根地址线、每字8位的存储器共有多少个字？', [], 1024, '2^10=1024个可寻址字；每字8位。', 3),
    ('numeric', 'A=1、B=1、Cin=0时，全加器的进位输出Cout是多少？', [], 1, '1+1+0=二进制10，因此SUM=0、Cout=1。', 1),
    ('numeric', '4位无符号计数器从0开始，连续计数3个有效上升沿后的值是多少？', [], 3, '每个有效上升沿加1，三拍后为3。', 2),
    ('short', '简述PC与IR在取指阶段各自的作用。', [], 'PC给出取指地址，指令读入IR，随后PC按指令长度更新或装入转移地址。', '请区分地址与指令内容，简答由教师人工评分。', 4),
    ('short', '说明RAM容量、地址线数与数据线数之间的关系。', [], '字数由地址线的组合数决定，字长由数据线宽度决定，容量为字数乘字长。', '例如1024×8位需要10根地址线和8根数据线。', 3),
]
EXAM = [
    ('single', '某教学CPU先取指再译码，取指完成后保存当前指令的部件是？', choice('IR', 'PC', 'ALU', '地址译码器'), 'A', '当前指令由IR保存。', 4),
    ('multiple', '关于8位补码，正确的描述是？', choice('可表示−128', '可表示127', '可表示正128', '零只有一种编码'), ['A', 'B', 'D'], '8位补码范围−128至127，零只有一种编码。', 0),
    ('boolean', '当计数器的有效使能条件不满足时，时钟到来后可以保持原值。', [], True, '使能端控制是否允许计数，具体优先级依器件功能表。', 2),
    ('numeric', '某存储器有5根地址线，每个地址保存1字节，其容量是多少字节？', [], 32, '2^5×1=32字节。', 3),
]


def seed_assessment(api, student, course_id):
    chapters = api.call('GET', f'/courses/{course_id}/chapters?page_size=100')['data']
    chapter = next((x for x in chapters if x['title'] == PREFIX+'测评练习'), None)
    if chapter is None:
        chapter = api.call('POST', f'/courses/{course_id}/chapters', {'title': PREFIX+'测评练习'}, 201)['data']
    points = api.call('GET', f'/courses/{course_id}/knowledge-points?page_size=100')['data']
    tags = []
    for title, content in KNOWLEDGE:
        point = next((x for x in points if x['title'] == PREFIX+title), None)
        if point is None:
            point = api.call('POST', f"/chapters/{chapter['id']}/knowledge-points", {'title': PREFIX+title,
                'content': content, 'example': '用于本地课堂演示与练习，不代表正式考核。',
                'published': True, 'is_foundational': True}, 201)['data']
        tags.append(point['id'])
    existing = api.call('GET', f'/courses/{course_id}/questions?page_size=100')['data']
    questions = []
    for index, (kind, stem, options, answer, explanation, tag) in enumerate(QUESTIONS+EXAM):
        text = PREFIX+stem
        item = next((x for x in existing if x['stem'] == text), None)
        if item is None:
            item = api.call('POST', f'/courses/{course_id}/questions', {'type': kind, 'stem': text,
                'options': options, 'answer': answer, 'explanation': explanation, 'tolerance': 0,
                'difficulty': 'hard' if kind == 'short' else 'medium' if kind == 'multiple' else 'easy',
                'knowledge_ids': [tags[tag]], 'practice_available': index < 12}, 201)['data']
        questions.append(item)
    papers = api.call('GET', f'/courses/{course_id}/papers?page_size=100')['data']
    now = datetime.now(UTC)

    def paper(title, kind, indices, confidential=False, history=False):
        found = next((x for x in papers if x['title'] == PREFIX+title), None)
        if found:
            return api.call('GET', f"/papers/{found['id']}")['data']
        created = api.call('POST', f'/courses/{course_id}/papers', {'title': PREFIX+title, 'kind': kind,
            'confidential': confidential, 'items': [{'question_version_id': questions[i]['version_id'],
                'points': 100/len(indices)} for i in indices]}, 201)['data']
        end = datetime.now(UTC)+timedelta(seconds=6) if history else now+timedelta(days=7)
        api.call('POST', f"/papers/{created['id']}/publish", {'start_at': stamp(now-timedelta(minutes=10)),
            'end_at': stamp(end), 'review_at': stamp(end),
            **({'confidentiality_note': '独立创建的演示专用题，未公开且不与练习卷共用题目。'} if confidential else {})})
        return api.call('GET', f"/papers/{created['id']}")['data']

    result = {'course_id': course_id, 'knowledge': len(tags), 'questions': len(questions), 'public_questions': 12}
    result['homework'] = paper('综合作业 · 五种题型', 'homework', [0, 3, 6, 9, 12])['id']
    result['quiz'] = paper('随堂测 · 数字电路', 'quiz', [0, 3, 6, 9])['id']
    result['exam'] = paper('模拟考试 · CPU与存储器', 'exam', [14, 15, 16, 17], confidential=True)['id']
    history = paper('答卷回顾 · 已提交样例', 'homework', [0, 3, 6, 9, 12], history=True)
    attempts = student.call('GET', f"/courses/{course_id}/attempts?paper_id={history['id']}")['data']
    if not attempts:
        answers = [{'question_version_id': questions[i]['version_id'], 'value': value}
                   for i, value in [(0, 'B'), (3, ['A', 'B', 'D']), (6, True), (9, 1024), (12, 'PC提供取指地址，IR保存读出的当前指令。')]]
        attempt = student.call('POST', f"/papers/{history['id']}/attempts", {'answers': answers}, 201,
                               headers={'Idempotency-Key': str(uuid5(NAMESPACE_URL, f'demo-history:{course_id}:{history["id"]}'))})['data']
        api.call('PATCH', f"/attempts/{attempt['id']}/manual-scores", {'revision': attempt['revision'], 'items': [
            {'question_version_id': questions[12]['version_id'], 'score': 18, 'comment': '演示批阅：作用区分正确，可补充PC更新过程。'}]})
    # Wrong-question facts also use the normal authenticated practice endpoint.
    wrong_ids = {item['id'] for item in student.call('GET', '/users/me/wrong-questions?page_size=100')['data']}
    for index, answer in [(1, 'B'), (7, True), (10, 0)]:
        q = questions[index]
        if q['id'] in wrong_ids:
            continue
        student.call('POST', f"/questions/{q['id']}/practice-attempts", {'question_version_id': q['version_id'], 'answer': answer}, 201,
                     headers={'Idempotency-Key': str(uuid5(NAMESPACE_URL, f'demo-practice:{course_id}:{q["version_id"]}'))})
    remaining = (datetime.fromisoformat(history['end_at'])-datetime.now(UTC)).total_seconds()
    if 0 < remaining < 10:
        time.sleep(remaining+.1)
    result['history'] = history['id']
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--db', required=True, type=Path)
    parser.add_argument('--course-id', required=True, type=int)
    parser.add_argument('--student-no', required=True)
    parser.add_argument('--student-password')
    parser.add_argument('--teacher-no', default='teacher')
    parser.add_argument('--teacher-password', default='teacher')
    args = parser.parse_args()
    database = args.db.resolve(strict=True)
    backup = database.with_name(database.stem+'-before-assessment-'+datetime.now().strftime('%Y%m%d-%H%M%S%f')+'.db')
    with sqlite3.connect(database) as source, sqlite3.connect(backup) as target:
        source.backup(target)
    from backend.app import create_app
    app = create_app({'DATABASE_PATH': str(database), 'UPLOAD_ROOT': str(database.parent/'uploads'),
                      'APP_ORIGIN': ORIGIN, 'SECRET_KEY': secrets.token_hex(32), 'AUTO_CLEANUP': False})
    teacher, student = Api(app), Api(app, remote_addr='127.0.0.2')
    teacher.login(args.teacher_no, args.teacher_password)
    student.login(args.student_no, args.student_password or args.student_no)
    result = seed_assessment(teacher, student, args.course_id)
    print(json.dumps({**result, 'backup': str(backup)}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
