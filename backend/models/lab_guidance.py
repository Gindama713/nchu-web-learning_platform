"""TF-IDF learning guidance plus certain topology facts; never executes client code."""
import hashlib
import json
import re
from pathlib import Path

from flask import current_app

from backend.apis.circuit_projects import CATALOG, validate_document
from backend.models import qa
from backend.shared.api import ApiError

GUIDES = json.loads((Path(__file__).resolve().parents[2] / 'frontend/js/digital-guidance.json').read_text(encoding='utf-8'))


def is_lab_question(question, context=None):
    return bool(re.search(r'74(?:LS)?(?:00|85|138|151|161|181|194)', question, re.IGNORECASE)
                or any(word in question for word in ('接线','连线','实验','高阻','灯不亮','不计数','移位','波形','单拍'))
                or context and any(word in question for word in ('当前','这个','这里','不亮','怎么做','怎么接')))


def validate_context(value):
    if value is None:
        return None
    if not isinstance(value,dict) or set(value)-{'lesson_id','document','selected_component_id'}:
        raise ApiError(400,'VALIDATION_ERROR','实验上下文字段不正确')
    lesson = value.get('lesson_id','')
    if not isinstance(lesson,str) or lesson and lesson not in GUIDES:
        raise ApiError(400,'VALIDATION_ERROR','未知实验')
    if 'document' in value:
        validate_document(value['document'])
    selected = value.get('selected_component_id')
    if selected is not None and (not isinstance(selected,str) or not any(c['id']==selected for c in value.get('document',{}).get('components',[]))):
        raise ApiError(400,'VALIDATION_ERROR','选中器件不在电路中')
    return value


def diagnostics(board):
    connected={w['to']:w['from'] for w in board['wires']}
    components={c['id']:c for c in board['components']}
    findings=[]
    for comp in board['components']:
        for name,direction,_width in CATALOG[comp['type']]['pins']:
            if direction=='in' and f"{comp['id']}:{name}" not in connected:
                findings.append({'component_id':comp['id'],'port':name,'message':f"{comp['label']}.{name} 未连接，输入为 Z。"})
        def static(pin, component_id=comp['id']):
            source=connected.get(f"{component_id}:{pin}",'').split(':')[0]
            driver=components.get(source,{})
            return driver.get('params',{}).get('value') if driver.get('type') in ('SWITCH','CONST') else None
        if comp['type'] in ('74LS161','74LS194') and static('CLR_n')==0:
            findings.append({'component_id':comp['id'],'port':'CLR_n','message':f"{comp['label']} 的 /CLR=0，当前保持异步清零。"})
        if comp['type']=='74LS161' and static('CLR_n')==1:
            if static('LOAD_n')==0:
                findings.append({'component_id':comp['id'],'port':'LOAD_n','message':'/LOAD=0 时下一上升沿装载 D，不是计数加一。'})
            elif static('LOAD_n')==1 and (static('ENP')==0 or static('ENT')==0):
                findings.append({'component_id':comp['id'],'port':'ENP','message':'计数使能未全部为 1，计数器保持。'})
        if comp['type']=='RAM16X8' and static('WE_n')==0:
            findings.append({'component_id':comp['id'],'port':'WE_n','message':'RAM 处于写模式，读输出 Z 是预期现象；写后将 /WE 置 1 再读回。'})
        if comp['type'] in ('RAM16X8','ROM16X8') and (static('CS_n')==1 or static('OE_n')==1):
            findings.append({'component_id':comp['id'],'port':'CS_n','message':'存储器片选或输出使能被禁止，读输出应为高阻 Z。'})
    return findings[:12]


def answer(question, context=None):
    rows=[{'id':n,'title':g['title'],'content':' '.join((g['keywords'],g['content'],*g['checks'])),'example':''}
          for n,g in enumerate(GUIDES.values(),1)]
    revision=hashlib.sha256(json.dumps(rows,ensure_ascii=False,sort_keys=True).encode()).hexdigest()
    cache=current_app.extensions['qa_cache']
    with cache.lock:
        index=cache.items.get('digital_lab')
        if index is None or index.revision!=revision:
            index=qa.build_index(revision,rows);cache.items['digital_lab']=index
    matches,_=index.search(question,3)
    ids=list(GUIDES)
    chosen=context.get('lesson_id') if context else None
    if not chosen and context and context.get('selected_component_id'):
        comp=next(c for c in context['document']['components'] if c['id']==context['selected_component_id'])
        chosen=next((key for key,guide in GUIDES.items() if comp['type'] in guide['types']),None)
    if not chosen and matches:
        chosen=ids[matches[0]['knowledge_id']-1]
    if not chosen:
        return {'intent':'clarify','title':'先确定实验目标','answer':'可以说明芯片型号、当前输入和看到的现象，或从实验工作台携带电路提问。',
                'facts':[],'caveats':[],'actions':[],'matches':[], 'suggestions':['74LS161 为什么不计数？','RAM 怎样写入再读回？','怎样自由摆放和接线？']}
    guide=GUIDES[chosen]
    findings=diagnostics(context['document']) if context and 'document' in context else []
    facts=[]
    if context and 'document' in context:
        board=context['document']
        facts=[{'label':'提问时器件数','value':len(board['components']),'source':'已校验的电路设计快照'},
               {'label':'提问时导线数','value':len(board['wires']),'source':'已校验的电路设计快照'}]
    sources=[{'title':guide['title'],'url':None}]
    for kind in guide['types']:
        url=CATALOG[kind].get('source')
        if url and not any(item['url']==url for item in sources):sources.append({'title':CATALOG[kind]['label'],'url':url})
    suggestions=['当前电路为什么没有输出？','这个实验的时钟和使能怎样设置？']
    return {'intent':'lab_assistance','title':guide['title'],'answer':guide['content'],
            'steps':guide['checks'],'diagnostics':findings,'references':sources,'facts':facts,
            'caveats':['这是数字功能与离散时钟模型；当前接线分析没有执行仿真，不能据此宣布实验通过或给出成绩。',
                       '设计快照是提问时的输入；没有快照时仅提供实验资料，不推测你的实际接线。'],
            'matches':[{'lesson_id':ids[m['knowledge_id']-1],'similarity':m['similarity']} for m in matches],
            'retrieval_algorithm':qa.ALGORITHM,'actions':[{'kind':'open_lab','label':'打开对应实验','payload':{'lesson_id':chosen}}],
            'suggestions':suggestions}
