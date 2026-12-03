"""Course-scoped display snapshots. Students cannot publish or edit the teacher's circuit."""
import json

from flask import Blueprint, request

from backend.apis.circuit_projects import CATALOG, validate_document
from backend.models.lab_guidance import GUIDES
from backend.shared.api import ApiError, audit, body, non_negative_int, result, stamp
from backend.shared.auth import course_access, require_user
from backend.shared.db import get_db, write

bp=Blueprint('digital_presentation',__name__)


def invalid():
    raise ApiError(400,'VALIDATION_ERROR','展示快照格式不正确')


def validate_frame(frame):
    if not isinstance(frame,dict) or set(frame)!={'title','mode','lesson_id','step','document','tick','clock','values','memories'}:invalid()
    if not isinstance(frame['title'],str) or not 1<=len(frame['title'])<=80:invalid()
    if frame['mode'] not in ('lesson','free'):invalid()
    if frame['lesson_id'] not in ('',*GUIDES) or type(frame['step']) is not int or not 0<=frame['step']<100:invalid()
    validate_document(frame['document'])
    if type(frame['tick']) is not int or not 0<=frame['tick']<=10**9 or type(frame['clock']) is not int or frame['clock'] not in (0,1):invalid()
    pins={f"{c['id']}:{name}":c['params']['width'] if width=='width' else width for c in frame['document']['components'] for name,_direction,width in CATALOG[c['type']]['pins']}
    if not isinstance(frame['values'],dict) or set(frame['values'])!=set(pins):invalid()
    for pin,value in frame['values'].items():
        if not (type(value) is int and 0<=value<2**pins[pin] or isinstance(value,str) and value in ('X','Z')):invalid()
    memories=frame['memories'];ram_ids={c['id'] for c in frame['document']['components'] if c['type']=='RAM16X8'}
    if not isinstance(memories,dict) or set(memories)!=ram_ids:invalid()
    for words in memories.values():
        if not isinstance(words,list) or len(words)!=16 or any(type(v) is not int or not 0<=v<=255 for v in words):invalid()
    return frame


def serialize(row,after=None):
    if not row:return {'revision':0,'active':False,'frame':None}
    value={k:row[k] for k in ('revision','teacher_id','updated_at')};value['active']=bool(row['active'])
    if after==row['revision']:value['unchanged']=True
    else:value['frame']=json.loads(row['frame_json'])
    return value


@bp.after_request
def no_cache(response):
    response.headers['Cache-Control']='no-store'
    return response


@bp.get('/courses/<int:course_id>/digital-presentation')
def current(course_id):
    course_access(course_id)
    after=request.args.get('after_revision')
    if after is not None:
        try:after=int(after)
        except ValueError:invalid()
        if after<0:invalid()
    return result(serialize(get_db().execute('SELECT * FROM digital_presentation WHERE course_id=?',(course_id,)).fetchone(),after))


@bp.put('/courses/<int:course_id>/digital-presentation')
def publish(course_id):
    user=require_user();course_access(course_id,teacher=True)
    if request.content_length and request.content_length>256*1024:raise ApiError(413,'FILE_TOO_LARGE','展示快照不得超过256 KiB')
    data=body(('revision','active'),allowed=('frame',));revision=non_negative_int(data['revision'],'revision')
    if type(data['active']) is not bool:invalid()
    if data['active']:validate_frame(data.get('frame'))
    elif 'frame' in data:invalid()
    with write() as db:
        course_access(course_id,teacher=True)
        old=db.execute('SELECT * FROM digital_presentation WHERE course_id=?',(course_id,)).fetchone()
        if (old['revision'] if old else 0)!=revision:raise ApiError(409,'REVISION_CONFLICT','展示已在另一页面更新，请重新进入展示。')
        if not old and not data['active']:invalid()
        frame=json.dumps(data['frame'],ensure_ascii=False,separators=(',',':')) if data['active'] else old['frame_json']
        db.execute('INSERT INTO digital_presentation(course_id,teacher_id,revision,active,frame_json,updated_at) VALUES(?,?,?,?,?,?) '
                   'ON CONFLICT(course_id) DO UPDATE SET teacher_id=excluded.teacher_id,revision=excluded.revision,active=excluded.active,frame_json=excluded.frame_json,updated_at=excluded.updated_at',
                   (course_id,user['id'],revision+1,int(data['active']),frame,stamp()))
        if not old or bool(old['active'])!=data['active']:audit('digital_presentation.start' if data['active'] else 'digital_presentation.close','course',course_id)
        row=db.execute('SELECT * FROM digital_presentation WHERE course_id=?',(course_id,)).fetchone()
    return result(serialize(row))
