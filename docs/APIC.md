# 中央处理器课程学习系统接口契约

## 自由电路作品（2026-12-02，SPEC-009 配套学习区）

以下路径均以 `/api/v1` 为前缀，使用统一会话、Origin、CSRF、`data/request_id` 和错误信封。作品仅属于当前用户，无课程成绩、提交或评测副作用。

| 方法与路径 | 输入 | 响应 |
|---|---|---|
| GET `/circuit-projects` | 无 | 当前用户最近更新的作品摘要数组，最多 30 项 |
| POST `/circuit-projects` | `{title,document}` | 201，作品详情，revision=1 |
| GET `/circuit-projects/{id}` | 无 | 自己的作品详情 |
| PUT `/circuit-projects/{id}` | `{title,document,revision}` | 更新详情，revision 加一；旧 revision 为 409 REVISION_CONFLICT |
| DELETE `/circuit-projects/{id}` | `{revision}` | `{deleted:true}`；版本冲突为 409 |

摘要为 `{id,title,revision,created_at,updated_at}`；详情增加 `document`。他人作品及不存在的作品统一 404。标题 trim 后 1—80 字，单账号 30 件，满额 409 PROJECT_LIMIT；请求体超过 256 KiB 为 413 FILE_TOO_LARGE。旧版本删除同样返回 409，禁止静默覆盖或删掉他人后续修改。

`document={schema_version:1,components:[{id,type,x,y,label,params}],wires:[{id,from,to}]}`。器件最多 128、导线最多 512；ID 仅 1—64 位 ASCII 字母/数字/下划线/连字符，各自唯一。坐标为 0—12000 有限数，名称最长 80 字。端口身份为 `component_id:port_name`，按前后端共享的 `frontend/js/digital-catalog.json` 校验类型、方向与位宽；只能 out→in、同宽、每个输入一个驱动源。未知字段/元件/端口/参数、重复 ID、多重驱动、越界输入值均 400 VALIDATION_ERROR。

SWITCH/CONST/LED 参数固定 `{width,value}`，width∈{1,2,3,4,8}，value 为该位宽内非负整数；ROM16X8/RAM16X8 参数固定 `{words:[16个0—255整数]}`，其余器件 params={}。布尔值不作为整数。只保存设计、输入和初始存储内容，不保存运行中的寄存器/RAM/波形，不接受用户脚本。操作入口与模型边界见 [数字电路实验室](DIGITAL_LAB.md)。

版本0.6，需求设计已完成团队评审；框架探针可运行，SPEC-005主体实现已接入001/公共迁移，受控真实API链通过本地及CI；其他业务按各模块记录区分设计和运行。接口统一前缀 /api/v1。模块编号、实验逻辑及判分以PRD为准，持久化以DBD为准。005实际验证及阻塞见[SPEC-005实施记录](SPEC-005_IMPLEMENTATION.md)。

## 1 公共协议

使用HTTPS及UTF-8 JSON；上传用multipart/form-data。成功响应为 data（对象/数组）和request_id；分页额外返回page、page_size、total。错误响应为error对象（code、message、details）和request_id，details只含可公开字段，不含堆栈、路径、密钥或隐藏测试。创建资源返回201，异步任务202，读取/更新200，删除204。ID均为正整数，时间为带Z的ISO 8601 UTC字符串，显示时转换到上海时区。分页page默认1、page_size默认20且最多100，列表只允许文档列出的筛选项。

鉴权采用服务端会话和HttpOnly/Secure/SameSite=Lax Cookie（仅README规定的本机HTTP开发关闭Secure），同源访问；所有写请求除首次注册/登录外携带X-CSRF-Token并验证Origin。注册/登录同样验证同源来源并限流。会话闲置2小时失效，登出/停用立即撤销。GET /auth/session返回本人身份和会话绑定csrf_token，不返回会话密钥。公开注册的role固定student。新增语义码STATE_MISMATCH、ACTION_NOT_UNDOABLE映射422，INDEX_UNAVAILABLE、SEARCH_LIMIT映射503；模块字段见各业务节，幂等细则见第11节。

下文S=学生，T=任课教师，A=管理员，L=已登录且有该课程访问权。T不是任意教师；S写入的user_id永远从会话取。所有按ID访问都验证对象和课程归属。不可见对象统一404；已知可见对象但无操作权限返回403。服务端不接收客户端分数、角色、文件路径、评测状态作为可信值。

| HTTP | 错误码 | 触发条件 |
|---|---|---|
| 400 | VALIDATION_ERROR | 类型、范围、未知写字段、格式或必需字段错误 |
| 401 | UNAUTHENTICATED | 未登录、会话失效、账号停用 |
| 403 | FORBIDDEN / CSRF_FAILED | 权限或CSRF不满足 |
| 404 | NOT_FOUND | 对象不存在或对当前用户不可见 |
| 409 | REVISION_CONFLICT / STATE_CONFLICT / IDEMPOTENCY_CONFLICT / DUPLICATE | 修订冲突、状态不允许、同键不同请求、唯一项冲突；RESOURCE_IN_USE、QUESTION_RESERVED、QUIZ_NOT_PUBLISHED、EVENT_CONFLICT也使用409 |
| 413 | FILE_TOO_LARGE | 上传超出类型限定 |
| 415 | UNSUPPORTED_MEDIA | 文件类型/内容不支持；PREVIEW_UNSUPPORTED同为415 |
| 422 | INVALID_CIRCUIT / INFEASIBLE_CONSTRAINTS / WIRING_INVALID / INVALID_SCORE / INVALID_ATTENDANCE_CODE | 电路、组卷、接线、人工评分或签到码语义无效 |
| 429 | RATE_LIMITED | 频率或个人活动任务超限，返回Retry-After秒数 |
| 503 | GRADER_UNAVAILABLE / QUEUE_FULL / DB_BUSY / MAINTENANCE | 服务未就绪、队列满、有限重试后数据库忙或维护模式拒绝普通写入 |
| 500 | INTERNAL_ERROR | 非预期服务错误，记录request_id供排查 |

通用查询日期from/to满足from≤to，最长366天；排序仅使用白名单字段。文本名称1—100字符，说明0—5000字符，富文本只保留允许标签/属性。所有列表与detail使用同一字段契约；生成/轮换的一次性secret字段明确例外。分页空结果为200 {data:[],page:请求page,page_size:有效page_size,total:0,request_id}，超出末页返回data:[]且total仍为实际数量；不使用推荐reason枚举。下表参数未标“?”的均为必需，id路径变量均为正整数。

### 1.1 当前框架探针（SPEC-019）

这两个只读接口无需登录，用于本地联调，不代表业务模块完成。成功响应沿用`{data,request_id}`；健康探针在未就绪时仍返回该结构与HTTP 503，便于部署检查读取各子状态。

| 方法与路径 | data返回 | 当前语义 |
|---|---|---|
| GET /health | `{web_ready,db_ready,engine_ready,worker_ready,grader_ready,status,maintenance,queued,running,worker_state,engine_check_at}` | db_ready核对迁移校验和；engine_ready要求固定JAR身份及300秒内真实自检；worker_ready要求45秒内有效心跳。仅全部就绪且非维护时200，否则503。不返回文件路径或密钥。 |
| GET /modules | `[{spec,name,group}]` | 返回公开模块导航目录，不含用户数据；当前页面统一标记“待实现”。 |

## 2 身份与课程接口 SPEC-001

| 方法与路径 | 入参 | data返回 | 权限与特例 |
|---|---|---|---|
| POST /auth/register | student_no:8—20位字母数字，name:1—50，password?:可选，显式设置须12—128字符；省略时默认等于学号 | user:{id,student_no,name,role} | 公开；重复账号409；role字段禁止传入 |
| POST /auth/login | student_no:4—20位字母数字（兼容演示教师 teacher），password | user及csrf_token，并设置Cookie | 公开；错误统一401；每账号/IP均限流 |
| GET /auth/session | 无 | user:{id,name,role},csrf_token,expires_at | 登录 |
| POST /auth/logout | 无 | 204 | 登录及CSRF |
| PATCH /users/me | name?，old_password?，new_password? | 本人user | 登录；改密必须旧密码并撤销其他会话 |
| GET /users | role?，q?，分页 | User列表（无密码哈希） | A |
| PATCH /users/{id} | role?:student/teacher/admin，active?:bool | User | A；角色/状态变更事务结束后必须至少保留一个active管理员（含并发降级），审计 |
| GET /courses | 分页 | Course列表 | 登录；只列成员/授课课程，A可查全部 |
| POST /courses | title,description?,teacher_id | Course:{id,title,description,teacher_id} | A |
| POST /courses/{id}/members | user_id，member_role:student/teacher | Membership | T/A；T不能授予teacher |
| DELETE /courses/{id}/members/{user_id} | 无 | 204 | T/A；保留历史成绩，撤销当前访问 |
| GET /courses/{id}/members | member_role?,q?,分页 | Membership含user_id/name/student_no/member_role/active | T/A；学生不获全班个人资料 |
| GET /users/lookup | student_no:完整学号 | {id,student_no,name,role,active} | T/A；精确查询、每分钟20次、留审计；供添加成员 |
| PATCH /courses/{id} | teacher_id,retain_previous_teacher:bool | Course | A；新负责人为active teacher，同事务建teacher成员；旧负责人留任须显式保留，否则停用其课程成员 |


course表示一个学期的一个教学班。teacher_id仅负责人属性；T权限必须同时满足user.active、user.role=teacher及course_member.active/member_role=teacher，不能以teacher_id单独放行。课程创建同事务创建负责人成员。A可管理课程和人员，但不自动拥有教师业务成绩改写权限。负责人移除/全局降级前先移交其负责课程，否则409；全局降级同事务停用不再合法的课程角色，会话即时重新鉴权。成员删除实际置active=false。

GET /auth/session的expires_at与服务端闲置超时一致。

## 3 教学管理接口 SPEC-002—005

| 方法与路径 | 入参 | data返回 | 权限/业务错误 |
|---|---|---|---|
| POST /courses/{id}/attendance-tasks | title,start_at,late_at,end_at,pattern? | AttendanceTask:{id,title,start_at,late_at,end_at,status,code_expires_at,code,has_gesture} | T；start≤late≤end且start<end；pattern为4—9个互不重复的0—8点，可选，不传则本次任务不开手势签到；code仅在本次创建响应一次返回，code_expires_at=end_at；任何响应都不返回gesture_hash |
| GET /courses/{id}/attendance-tasks | status?，分页 | 任务列表，每项含has_gesture与participants（发布时冻结的参与人数），所有角色均不含code/code_hash/gesture_hash/扫码令牌 | L |
| POST /attendance-tasks/{id}/check-ins | code:6位数字 或 pattern:4—9个0—8点（二选一） | AttendanceRecord:{id,status,checked_at,source} | S；code对应source=checkin，pattern对应gesture；任务未开手势422 GESTURE_NOT_ENABLED，图案错误422 INVALID_GESTURE，签到码错误422 INVALID_ATTENDANCE_CODE，两者同时传或都不传422 VALIDATION_ERROR；同人重复返回原记录；窗口外409；每分钟5次失败限流 |
| POST /attendance-tasks/{id}/close | 无 | Task及各状态人数 | T；重复关闭返回现态 |
| POST /attendance-tasks/{id}/rotate-code | 无 | {code,expires_at}及教师扫码内容 | T；只在开放窗口内轮换，一次返回明文，原码立即失效 |
| POST /attendance-tasks/{id}/leave-requests | reason:1—500 | Leave:{id,status:pending,reason} | S；同任务同学生仅1项有效申请 |
| PATCH /leave-requests/{id} | status:approved/rejected，note:1—500，restore_status?:present/late/absent | Leave | T；已经关闭时允许审计更正，不覆盖原审批记录 |
| GET /courses/{id}/attendance-records | task_id?，student_id?，分页 | 记录列表 | T全班/S本人；学生student_id仅允许本人 |
| POST /courses/{id}/resources | file，title，kind:slides/video/guide/question_bank，chapter_id? | ResourceVersion:{resource_id,version,id,title,kind,size,sha256} | T；文档20MiB，视频100MiB；question_bank强制teacher_only；导入见本节 |
| POST /resources/{id}/versions | file，change_note | 新ResourceVersion | T；原版本不覆盖 |
| GET /resources/{id}/versions | 分页 | ResourceVersion列表 | L；每个旧版本按资源当前可见性鉴权 |
| GET /courses/{id}/resources | q?，kind?，chapter_id?，分页 | 资源和最新版本 | L；学生排除teacher_only及question_bank |
| GET /resource-versions/{id}/content | intent:view/download，event_id:UUID；Range?请求头 | 二进制流；view为inline、download为attachment | L；按资源当前可见性鉴权；question_bank仅T且只允许download；记录事件规则见下文 |
| POST /courses/{id}/preparations | title,knowledge_ids:ID[],resource_version_ids:ID[],question_version_ids:ID[],quiz_ids:ID[],scheduled_at? | Preparation:{id,...入参,status:draft} | T；关联对象同课程 |
| POST /preparations/{id}/copy | title | 新Preparation（含quiz_ids） | T；复制关联，不修改源；不复制或自动发布试卷 |
| POST /preparations/{id}/publish | replaces_id? | Preparation及published_at | T；发布draft；若replaces_id指定同课程published旧备课，同事务将旧项置withdrawn并发布新项，生成通知 |
| POST /preparations/{id}/withdraw | reason:1—500 | Preparation(status=withdrawn,withdrawn_at) | T；重复撤回返回现态；历史关联保留 |
| GET /courses/{id}/preparations | 分页 | Preparation列表 | T全部/S仅已发布 |
| GET /notifications | unread?，分页 | {id,title,target_type,target_id,read_at}列表 | 登录，本人 |
| PATCH /notifications/{id} | read:true | 通知 | 本人 |
| GET /courses/{id}/chapters | 分页 | {id,title,position}列表及chapters_revision | L；position升序，学生仅含已发布知识点的章节 |
| POST /courses/{id}/chapters | title | Chapter:{id,title,position}及chapters_revision | T；追加到末尾，同事务递增课程chapters_revision |
| PATCH /chapters/{id} | title | Chapter | T；名称1—100字符，不改变排序 |
| PUT /courses/{id}/chapter-order | chapters_revision,chapter_ids:完整有序ID数组 | {chapters_revision,items:[{id,title,position}]} | T；数组须恰含本课全部章节且不重复；过期409，非法集合400；原子重排position=0至n−1 |
| POST /chapters/{id}/knowledge-points | title,content,example?,published:bool,is_foundational?:bool默认false | Knowledge:{id,chapter_id,title,content,example,published} | T |
| PATCH /knowledge-points/{id} | title?,content?,example?,published?,is_foundational? | Knowledge | T；变更触发索引版本更新 |
| GET /courses/{id}/knowledge-points | q?，chapter_id?，分页 | Knowledge列表 | L，学生只看已发布 |
| GET /knowledge-points/{id} | 无 | Knowledge及is_bookmarked、progress | L |
| POST /knowledge-points/{id}/images | multipart:file，PNG/JPEG≤5MiB | 201 {file_id,token,url} | T；先保存知识点；文件不可跨知识点引用 |
| GET /knowledge-points/{id}/images/{file_id} | 无 | 图片字节，private/no-store/nosniff | L；学生仅可读取已发布且正文/例题仍引用的本知识点图片，否则404 |
| PUT /knowledge-points/{id}/bookmark | bookmarked:bool | {bookmarked} | S；幂等 |
| PUT /knowledge-points/{id}/progress | completed:bool | {completed,updated_at} | S；该状态只代表学习进度自报 |
| GET /courses/{id}/leave-requests | task_id?,status?,分页 | Leave列表 | T班级/S本人；业务规则见第3节考勤审批；空结果见第1节分页 |
| PUT /leave-requests/{id} | reason | Leave | 本人S；pending可改、rejected可重提pending，保留审批历史；approved不可改；仅end_at前 |
| PATCH /attendance-records/{id} | status:present/late/leave/absent,reason | Record | T；更正写审计和本人通知，不伪造checked_at |
| POST /resources/{id}/question-imports | resource_version_id；Idempotency-Key | {import_id,question_version_ids,count} | T；仅question_bank；UTF-8 JSON数组，最多500题，每题为Question模型；全量校验后同事务创建，错误返回400及题目下标；禁止部分导入 |
| PATCH /resources/{id} | title?,visibility:students/teacher_only | Resource | T；question_bank不能设students；事务检查所有published备课引用；存在时409 RESOURCE_IN_USE及阻塞备课ID；先撤回所有引用备课或发布不再引用该资源的替代备课 |
| GET /preparations/{id} | 无 | Preparation含knowledge_ids/resource_version_ids/question_version_ids/quiz_ids及状态 | T全部/S已发布 |
| PATCH /preparations/{id} | title?,knowledge_ids?,resource_version_ids?,question_version_ids?,quiz_ids?,scheduled_at? | Preparation | T；仅draft；数组传入代表整体替换 |

资源访问契约：content的intent必传，不猜测浏览器是否保存文件；服务端固定event_type映射view→view、download→download，不能由第二个写请求自行上报事件。前端每次明确打开预览/下载生成一个event_id，重试及视频/PDF Range分片复用同ID。授权通过且准备发送非空内容的200/206时首次记录事件；401/403/404/415/416、HEAD及304不计数。UQ(user_id,event_id)防重试/分片重复计数，复用ID但version或intent不同409 EVENT_CONFLICT；同ID同对象只记录一次并允许继续取分片。事件仅代表成功提供内容，不证明学生读完或保存完成；不做“使用时长”推断。view仅允许受支持的PDF、PNG/JPEG、视频类型，其他类型415 PREVIEW_UNSUPPORTED并提示显式download；不内联HTML/脚本/题库JSON。两种intent都经过同一业务权限检查及文件名清洗，不暴露存储路径。

备课随堂测关联：quiz_id等于paper.id，quiz_ids非重复ID数组，允许[]。draft可引用本课程kind=quiz的draft/published试卷；发布备课时关联测验必须published，否则409 QUIZ_NOT_PUBLISHED，不能因备课发布自动发布测验。关联只提供已有测验入口，测验试题、参与名单、窗口及讲评仍由SPEC-008负责。备课复制保留quiz_ids供教师修改；发布后关联冻结，换测验须复制并替代旧备课。学生备课详情的quiz_ids只含本人有参与权限的关联，另返回quizzes数组，每项为测验元数据{id,title,window_state,start_at,end_at}，无权关联项不返回；开始前不含题干，答案必须经原测验接口按讲评权限读取。所有关联同课程校验，不能绕过测验时间/答案保护规则。

Resource增加visibility，普通资源默认students，题库源文件永久teacher_only。备课status=draft/published/withdrawn，withdrawn终态且不能重新发布；copy可从任意状态创建新draft。撤回只取消学生可见性，历史关联、通知和审计不删除，旧通知点击返回404。替代关系replaces_id只能指向同课程published旧项且不能自指；并发替代以条件更新避免双重成功。收紧资源权限与备课发布/撤回使用同一数据库短写事务串行校验，所有旧文件版本立即按新权限鉴权；已下载到学生本机的内容无法追回。备课发布只允许students资源、已发布知识点和practice_available=true的客观题固定版本；学生仍不获得answer/explanation，提交练习后按规则显示。题库导入文件无独立公开URL；file_object仅存储，不是授权入口。所有下载先由所属业务对象判权，包括旧版本和备课跳转。

签到与请假：批准请假替换该人的有效考勤状态并留原值审计；pending不改变签到，批准后签到返回原leave记录。关闭时冻结名单未有有效记录者补absent；拒绝已批准请假属于更正，教师必须显式选择恢复状态，不猜测出勤。关闭后学生不能重提，教师可更正并通知。

GET /courses/{id}/chapters提供分页{id,title,position}，排序position升序并返回chapters_revision；权限L，学生只列含已发布知识点的章节，教师可看空章节。GET /resources/{id}/versions提供分页ResourceVersion，按当前资源权限鉴权。

签到码公开模型：AttendanceTask查询/关闭响应仅含id/course_id/title/start_at/late_at/end_at/status/code_expires_at，不含code或code_hash；创建响应额外含一次性code（6位字符串，保留前导0），轮换响应含code/expires_at/扫码内容，均Cache-Control: no-store。DBD只存哈希，不保存明文到日志、通知或幂等响应缓存。教师刷新或忘记码时通过轮换获得新码，原码立即失效；关闭后不得轮换。没有“找回旧码”界面或查询接口。R40按PRD SPEC-002 AC-05验收。旧码失败用尚未签到学生验证，已成功签到者重复请求仍返回原记录，不能据此判断码是否有效；错误明文不回显。

### 3.1 SPEC-005实现字段与接入

Knowledge列表、创建、更新和详情共享字段：`id,chapter_id,title,content,example,published,is_foundational,content_revision`；详情另有`is_bookmarked`及`progress:{completed,completed_at}`。未完成/无记录时`completed=false,completed_at=null`。`PUT progress`的`updated_at`为本次操作UTC时间，重复完成保留原`completed_at`。它是自报进度，不是掌握度或成绩。

正文/例题输入最长5000字符；保存时富文本仅保留p/br/b/strong/i/em/u/ul/ol/li/pre/code/blockquote/sub/sup/h2/h3标签，去除全部属性及其他标签，文本转义。公式可用sub/sup或文本；图片上传后以 `[[image:文件ID]]` 引用，仅允许本知识点的 knowledge_image 文件。详情另返回 content_html/example_html，由服务端将有效引用展开为受鉴权的同源图片；编辑仍使用原始 content/example。外部img、链接和主动内容不接受；旧数据无效引用显示占位。撤回发布或移除引用后学生不能继续读取图片。title仍按公共1—100字符约束。未知写字段、非JSON布尔状态、空PATCH拒绝400。

知识创建`content_revision=1`，持久字段实际变化时在同事务递增；相同值PATCH不递增。发布/下架、基础标记变更均纳入revision。011应每次从当前已发布集合及各知识revision派生语料版本；005不创建索引或返回旧索引。章节新增/重排递增`chapters_revision`，仅改名不改变排序revision。

005的knowledge_security适配层消费已从develop同步的001实现的`backend.shared.auth.require_user/check_csrf`；缺少依赖时保持503 MAINTENANCE，不提供默认用户。适配层核对APP_ORIGIN，并将共享ApiError转为005统一错误。实际会话超时、撤销、版本及CSRF算法仍由001负责。在业务事务取得锁后再调用require_user，防止请求鉴权后、写入前的会话撤销竞态；同时复核user.active/role及active member，teacher_id不能独立授权，管理员不自动获得教师编辑权限。

如组长选择显式注册`app.extensions['course_security']`，需实现`current_user_id()`、`verify_write_request()`及`verify_transaction(connection,user)`三个方法；缺少事务内会话复核拒绝503。此内部适配点已按develop f242d2b接入并通过受控真实API测试；不能把测试替身注册到运行应用。已接入但未登录401，模块迁移不存在/校验失败503。005不改001业务逻辑。

## 4 习题课堂接口 SPEC-006—008

Question写模型：type枚举single/multiple/boolean/numeric/short，stem非空，options为有序{key,text}数组（选择题2—8项），answer与学生value的类型按下表严格区分，tolerance为数值题非负容差默认0，explanation为文本，difficulty取easy/medium/hard，knowledge_ids非空ID数组，practice_available为布尔且默认false。学生读取版本始终删除answer/explanation，允许讲评后才返回。题目编辑产生版本，已发布试卷引用旧版本。

| type | 标准answer | 学生value | 校验与判分 |
|---|---|---|---|
| single | 一个选项key字符串 | 一个选项key字符串 | key必须存在，相同满分 |
| multiple | 非空、不重复key数组 | 不重复key数组，允许[]表示未答 | 每个key须存在；集合完全相同满分，否则0 |
| boolean | JSON布尔 | JSON布尔 | 不接受0/1或字符串 |
| numeric | 有限JSON数值 | 有限JSON数值 | abs(value-answer)≤tolerance满分；禁止NaN/Infinity |
| short | 1—5000字符参考文本 | 1—5000字符文本，去首尾空白 | 非空作答人工评分，不做字符串自动匹配 |

非选择题options必须[]，选择题key唯一且1—20字符；numeric之外tolerance必须0。提交省略题目、value=null、multiple=[]、short空白均标准化为未答，得0；标准answer不可为空。其他类型错误/未知key/重复key或题号400，整份提交拒绝且不产生部分答卷。分数/配分为非负有限JSON数值且最多两位小数，内部精确转换百分之一分；配分必须>0，不静默四舍五入请求值。

Attempt统一读模型：{id,paper_id,student_id,revision,status,score,partial_score,total_points,submitted_at,answers:[{question_version_id,value,answered,grading_status,score,max_score,comment,correct,answer?,explanation?}]}。revision初始0；status=partial/graded；grading_status=unanswered/pending/graded；pending的score、correct均null，客观题已评分correct为布尔（漏答false），简答correct始终null。score字段始终存在，部分批阅时null。学生只在允许讲评时获得标准answer/explanation，教师可读取；这里的学生value与标准answer不可混用。

manual-scores仅允许非空items，题号唯一、属于本卷且为已作答简答；每题0≤score≤max_score，comment为0—1000字符。整批先校验，类型/重复/精度错误全批400；分值超配分、非本卷或非可批简答全批422；均不更改revision；revision冲突409。成功同事务评分、汇总、审计并revision+1，返回完整Attempt；允许更正已批简答，保留前后分及操作者，不允许批改客观题或漏答0分。

C03a已接入整卷提交及答卷详情/分页查询；POST paper/quiz两个入口均返回201并使用第11节的同一paper_attempt作用域。成功快照保存完整JSON响应（含首次request_id）及状态码，与attempt/answer/审计同事务；重放不更新答卷或重新判分，当前状态另GET。省略/null/多选空数组/简答空白统一未答；答案条目和多选key排序，数值1与1.0相同，简答仅按本节规定去首尾空白，内部文本不改变。同键异paper_id亦409。UUID使用带连字符格式，大小写归一；到期新受理仍受每人每卷唯一约束。学生所有入口在实际review_at前去掉标准answer/explanation，讲评后仍复核question身份级保护；教师可见原冻结答案。C03b已接入manual-scores及学生作答/历史/结果、教师批阅/更正页面；C05a已接入quiz专用发布与列表，显式讲评/逐题统计留待C05b。

C03b复用006c表及BEGIN IMMEDIATE，事务内重新核对当前任课教师权限；不按学生是否仍在课内删除原名单或评分事实。revision须为非负JSON整数且可递增，负分/非有限数值/字符串/布尔/超精度/非法评语400；负分视为字段校验错误，超过本题原配分422。全部条目校验完成后才修改answer.score/comment/graded_by，汇总所有答案，pending存在则总分null，否则总分等于已定分；条件更新revision+1，追加attempt.manual_scores审计，记录前后分数/评语/操作者，任一点失败全部回滚。更正后的最新状态通过GET读取，原paper_attempt成功快照保持不变。页面在失败重试时保留原提交内容和键，冲突后禁用旧批阅并要求重载，不使用本机时间替代服务器窗口判断。

| 方法与路径 | 入参 | 返回 | 权限/特例 |
|---|---|---|---|
| POST /courses/{id}/questions | Question写模型 | {id,version_id,...Question} | T |
| PATCH /questions/{id} | Question待更新字段 | 新题目版本 | T |
| GET /courses/{id}/questions | type?,difficulty?,knowledge_id?,分页 | Question列表（按权限脱敏） | L |
| POST /courses/{id}/papers | title,items:[{question_version_id,points>0}],kind:homework/exam/quiz,confidential?:bool | Paper:{id,title,kind,confidential,total_points,status:draft} | T；题目不得重复 |
| POST /papers/{id}/publish | start_at,end_at,review_at,confidentiality_note? | Paper及时间字段 | T；start<end≤review；发布后题目冻结 |
| GET /papers/{id} | 无 | Paper及脱敏items、start_at、end_at、review_at | L；学生仅已发布且可见 |
| POST /papers/{id}/attempts | answers:[{question_version_id,value}]；Idempotency-Key头 | Attempt（完整模型见上） | S；按服务器截止时间；status=partial时score=null并返回partial_score；全批完status=graded |
| GET /attempts/{id} | 无 | 完整Attempt（含revision及按权限脱敏的answers） | 本人/T；review_at前不暴露答案 |
| PATCH /attempts/{id}/manual-scores | revision,items:[{question_version_id,score,comment}] | 完整Attempt含revision | T；仅简答且分数不超配分，审计 |
| GET /users/me/wrong-questions | knowledge_id?，分页 | [{question_id,question_version_id,knowledge_ids,last_attempt_type,last_attempt_id,wrong_count,resolved,answer_visible}]；标准答案仅answer_visible=true时附加 | S |
| POST /questions/{id}/practice-attempts | question_version_id,answer；Idempotency-Key | {attempt_id,question_version_id,correct,score,explanation}（score正确100，否则0） | S；已发布练习题；不得获取未开放考试的答案 |
| POST /courses/{id}/demo-sessions | preset:gate/comb/sequential/alu/memory/cpu,experiment_version_id? | Demo:{id,preset,revision,state,active:true} | T；cpu/alu/sequential可关联已发布实验版本，preset与版本模式核对 |
| PUT /demo-sessions/{id}/state | revision,action:step/reset/pause/run，inputs? | Demo最新revision和寄存器/总线state | T；过期revision返回409 |
| GET /demo-sessions/{id} | after_revision? | Demo当前状态 | L；轮询每1秒，未变更也返回当前revision |
| POST /courses/{id}/quizzes | paper_id,start_at,end_at,confidentiality_note? | Quiz:{id=paper_id,paper_id,status} | T；仅draft quiz试卷，发布后开放 |
| POST /quizzes/{id}/attempts | answers；Idempotency-Key | Attempt | S；复用试卷判分规则，截止409 |
| GET /quizzes/{id}/statistics | 无 | QuizStatistics（下述逐题模型） | T；按有效答卷 |
| POST /quizzes/{id}/review | 无 | {review_published_at} | T；测验关闭后开放讲评 |
| GET /courses/{id}/papers | kind?,status?,分页 | Paper元数据列表 | T全部/S已发布且在参与名单；开始前不含题干 |
| GET /courses/{id}/quizzes | status?,分页 | kind=quiz的Paper元数据 | 同上，quiz_id就是paper_id |
| GET /courses/{id}/attempts | paper_id?,student_id?,status?,分页 | Attempt列表 | T班级/S本人；供历史和待批阅入口 |
| GET /courses/{id}/demo-sessions | active?,分页 | Demo列表 | L；学生可见本课预设演示，若关联实验须已发布 |
| POST /demo-sessions/{id}/close | revision | Demo(active=false) | T；关闭后不可推进，可新建 |

QuizStatistics={quiz_id,source_until,expected_count,submitted_count,missing_count,objective_correct_rate,questions:[{question_version_id,type,max_score,submitted_count,answered_count,unanswered_count,graded_count,pending_count,correct_count,correct_rate,mean_score,options:[{key,text,selected_count,selection_rate}]}]}。按冻结名单及唯一答卷统计，missing=expected−submitted；逐题unanswered=submitted−answered。客观题correct_rate=correct_count/submitted_count（漏答算错），零提交null；objective_correct_rate为所有客观题正确数/(提交数×客观题数)，无分母null；简答correct_count/correct_rate=null。graded_count包括漏答0分，pending_count仅待批简答；mean_score只用已定分，零已定分null。选择题options含每个选项含零计数，selection_rate=selected_count/submitted_count，零提交时null，多选比例和可>1；非选择题options=[]。题目按paper_item.position，选项按题目原顺序；教师专用响应可以看到题干选项，但不输出学生身份列表。
创建quiz复用paper发布的保密资格/并发占用校验，confidential=true时同样要求confidentiality_note；在同一事务中发布对应draft paper，写入start_at/end_at，review_at初始为null表示暂不开放解析，status按服务器时间计算；教师review后写入paper.review_at（响应review_published_at为其别名，不另存）。普通paper发布仍要求非空review_at≥end_at。测验关闭以end_at判断，客户端不能自行宣告已关闭。单选按key相等、多选按选项集合完全相等才得满分，多选不设漏选部分分；判断按布尔相等；数值按绝对误差≤tolerance；简答仅人工评分。题库学生列表仅包含practice_available=true的公开练习题，考试专用题不通过其他入口泄露。


整卷只支持homework/exam/quiz，单题练习的answer请求值沿用第4节学生value规则，返回score为0/100、correct为布尔；单题练习只支持公开客观题，不支持简答单题练习。试卷仅draft/published两种存储状态，响应window_state=upcoming/open/closed由时间计算。开始前只返回标题、配分总额和时间；start≤now<end才允许读题和提交；截止后仍可读已开放题目，review_at未到或为null不返回标准答案/解析。每人每卷只交一次；不同幂等键再次交卷409。漏题按0分记录（包括漏答简答），空数组允许交白卷；重复题号、非本卷版本号或题型值非法400，不能忽略多余答案。简答已作答未批时status=partial、score=null、partial_score为已定分之和；全定分时status=graded、score=partial_score。人工部分批阅维持partial，重复更新须提供attempt.revision防覆盖。

练习请求增加question_version_id，必须属于路径question且已开放；响应含该version_id，防止答题期间题目更新造成错判。错题wrong_count统计该question历次实际作答且错误的客观题记录，简答不自动进入客观错题本；last_attempt_id/type指最近一次错误来源，question_version_id指该来源版本；之后正确练习可将resolved置true，新错答再置false。answer_visible先检查question身份是否仍被保密卷保护；受保护时固定false，其他情况依据来源作答所属试卷review_at或公开练习资格派生，不能只检查题目当前最新版。错题记录需等允许讲评才能返回考试答案，公开题可用于明确不要求保密的测评，但不能因新建版本或改为不公开而恢复保密。paper新增confidential布尔，exam默认true、其他默认false；保密卷发布及组卷排除曾practice_available=true的question及其全部版本，也排除曾进入对学生开放试卷的question。公开题的改编须实质改变题干/条件/答案并新建question，教师在保密发布时提交1—1000字符confidentiality_note确认未公开且非简单复制；系统校验可追踪的公开历史，不能保证识别跨题目复制。题目若被仍受答案保护的已发布保密卷使用，禁止将其任何版本开放练习，亦禁止再发布引用同题目的其他试卷，返回409 QUESTION_RESERVED；保密卷发布也不得与仍受答案保护的已发布卷共享question。答案保护到实际允许讲评时刻为止：published且(review_at=null或now<review_at)即受保护，不能用end_at代替；因此保密测验截止而未讲评时，question身份的所有版本仍不得开放练习/用于其他卷。公开练习创建/更新/作答、备课题目发布、试卷/quiz发布均调用同一保护检查；学生题目列表和答案/解析读取也检查，若历史异常数据已开放则拒绝练习作答及解析读取（409 QUESTION_RESERVED），不得从错题本绕过。自动讲评以服务器now≥review_at为准，quiz显式review事务设review_at=now后才释放保护；所有发布/公开变更在同一短写事务复核，避免并发泄题。

演示preset为内置可信场景：gate为AND/OR/NOT/XOR真值；comb为多路选择/组合ALU；sequential为REG8；alu为ALU8；memory为ROM16X8读取；cpu为CPU-EDU-8固定程序执行。gate/comb/memory无实验关联也可用，禁止任意脚本。场景只读定义固定scene_version，demo_session固化版本和初态；state动作只允许该场景的白名单输入。CPU演示使用可信内置状态机和ROM，不调用学生.circ；circuit-only的EXP-04可关联CPU演示而不要求wiring panel。组合场景step仅重新传播，时序场景按PRD周期推进。教学演示不写学生实验成绩。

### 4.1 SPEC-006题库版本实现阶段（C02a）

当前实现本节三个questions端点及C02b的paper创建、普通发布、详情与分页列表；C03已接入作答/批阅，C04练习提交/错题见第4.3节。教师创建、PATCH和列表共享`id,version_id,version,type,stem,options,answer,explanation,difficulty,tolerance,knowledge_ids,practice_available`；id为稳定question身份，version_id为固定内容版本，version从1递增。列表只选未归档question的最新版本，按question.id升序；学生仅看practice_available=true版本并始终删除answer/explanation。题库列表不承担试卷讲评后的答案入口。

创建必传type/stem/options/answer/difficulty/knowledge_ids，其余按本节默认值；未知字段、空PATCH、重复或非法知识ID拒绝400。stem及选项text为1—5000字符，explanation为0—5000字符；知识标签必须非空且同课。每次有效PATCH以当前最新字段为基础合并并完整校验，在同一短写事务追加版本及知识关联，不更新旧行；公开版本置question.ever_public=1，后续私有版本不清除公开历史。简答不支持单题公开练习。

公共001提供会话/CSRF/Origin和事务内权限复核；005现已进入develop，题目标签必须指向真实同课知识点，标签不存在或跨课返回400且不写半份题目。若部署缺少005知识表，仍返回503 DEPENDENCY_UNAVAILABLE；模块迁移缺失/校验失败返回503 MAINTENANCE。开放练习及学生公开题读取通过question身份的统一保密检查；paper/paper_item缺失时503，有未到讲评的published保密卷时409 QUESTION_RESERVED，不按end_at提前释放。C02b已复用该检查完成普通发布；C04已接入练习/错题，C05及备课接入须继续复用。实现与证据见[SPEC-006实施记录](SPEC-006_IMPLEMENTATION.md)。

### 4.2 SPEC-006试卷实现阶段（C02b）

创建草稿只接受title/kind/items及可选confidential；items非空，条目只接受question_version_id/points，版本须属同课未归档题目，同question的两版也不能重复。points为有限JSON数值且正数、最多两位小数，每题和总分的百分之一分整数不得超出SQLite整数范围；禁止布尔、字符串、非有限值或静默舍入。items按请求顺序固定position，从1开始。创建返回完整教师详情，后续题库新增版本不改变本卷。

普通POST /papers/{id}/publish支持三种kind，必须提供有时区的start_at/end_at/review_at，精度最多毫秒，归一到UTC并满足start<end≤review；confidential=true必填1—1000字符说明。quiz经普通入口发布时也是定时讲评；C05专用quiz入口才允许review_at初始null和显式讲评。成功将同课当前active且全局active student名单、发布状态、时间、说明及审计同事务写入，返回教师详情含participant_count；重复发布409 STATE_CONFLICT，发布后不可修改。保密卷禁止与所有尚受保护的已发布卷共享question，普通卷禁止与尚受保护的保密卷共享question；曾公开版本/ever_public/任何已到start_at的published卷构成可追踪公开历史，保密发布409 QUESTION_PUBLIC。检查、冻结与题目公开写入共享BEGIN IMMEDIATE，不依赖异步标记。

列表接受kind/status/page/page_size，拒绝未知/重复参数，page_size≤100，按paper.id升序，返回元数据，不含items或答案。教师能查所有本课draft/published及冻结人数；学生必须当前仍有课程权限、在原冻结名单且published，转入者不补历史名单。详情开始前不含items；开始及截止后返回固定版本题干/选项/配分，review_at未到或null去掉answer/explanation，实际到讲评时才开放标准答案并再次检查身份级保密保护。详情条目含question_version_id、稳定id、version_id/version、position/points及题目读字段；学生不返回教师确认说明、冻结人数。所有paper响应no-store。C02b没有收卷或评分入口，不代表UC-02完整验收。

### 4.3 SPEC-006公开练习与错题实现阶段（C04）

POST /questions/{id}/practice-attempts仅当前同课学生可调用，严格接受question_version_id与answer及UUID Idempotency-Key。版本须属于路径题目、未归档且practice_available=true的客观版本，不要求它是最新版；私有/简答版本409 PRACTICE_UNAVAILABLE，版本不匹配404，类型/未知字段/非法key等400。复用五题型值校验和客观判分，有限数值按十进制容差、多选集合全等；空作答（null/多选[]）记0分和answered=false，不计实际错题。响应201含attempt_id、question_version_id、correct、score（0/100）、explanation。没有公开GET标准答案入口。

practice_attempt独立作用域复用第11节公共快照：版本与数值/多选等值规范化后比指纹，业务、错题状态、审计、首次201完整JSON字节同事务保存；24小时内原键原内容返回原字节，不增加错误次数，异题/异版本/异内容409 IDEMPOTENCY_CONFLICT。当前身份/课程权限、版本公开资格和question身份保护在重放前复核，异常已开放或带旧解析快照的受保护身份仍409 QUESTION_RESERVED。新键可创建新练习，失败不占成功键。

GET /users/me/wrong-questions仅学生本人，严格接受knowledge_id/page/page_size，page_size最多100；无student_id等代查参数，教师/管理员403。按wrong_question.id倒序，返回当前仍有学生成员权限课程内的错误来源版本，knowledge_id按该固定版本标签筛选；退出课程后隐藏，恢复成员后历史仍保留。表格约定字段外附题目只读字段id/version_id/version/type/stem/options/difficulty/tolerance/practice_available及can_practice，供无需猜ID的页面选择重练；id=question_id，version_id=question_version_id。last_attempt_type取paper/practice，last_attempt_id分别是attempt.id/practice_attempt.id，只指最近实际客观错误，不因正确重练替换错误来源。

wrong_count从原answer（answered=1、客观、0分）和practice_attempt（answered=1、correct=0）逐事实统计，同题/同学生只有一条wrong_question；漏答和简答不入本。正确公开练习仅把已有条目标记resolved=true；新客观错答置false，历史不删除。来源为paper时仅实际review_at已到并仍在原名单才answer_visible=true；来源为practice时依据该固定版本公开资格。两者先复核全部版本同question的保密占用，受保护时固定false且删除answer/explanation；can_practice另由固定版本客观公开资格、未归档和同一保护检查派生。

学生页面提供公开练习/个人错题、固定版本作答、分页/已加载知识标签筛选及重练；丢响应锁住原内容并以原键重试，身份变化、权限/保护拒绝及读取失败清空旧结果。005真实知识标签已接入；003题库源文件/导入和004备课保护联测仍待原模块接齐。C05a/C05b专用quiz发布/列表、显式讲评/逐题统计已接入，实施与完整006验收状态见[SPEC-006实施记录](SPEC-006_IMPLEMENTATION.md)。

### 4.4 SPEC-008专用发布、统计与显式讲评（C05a/C05b）

POST /courses/{id}/quizzes返回201；只接受paper_id/start_at/end_at及可选confidentiality_note，在原发布短写事务中冻结同课有效学生名单、写原paper发布时间与review_at=null、保密复核及审计。跨课/不存在404，非quiz/非draft409，未知字段、非法ID、无时区/超毫秒时间或开始不早于截止400。返回id=paper_id、paper_id、status=upcoming/open/closed（按服务器时间派生）及原paper元数据。GET /courses/{id}/quizzes固定kind=quiz，接受status=draft/published/page/page_size，不接受kind或重复/未知参数；返回Paper元数据，status仍是存储状态、window_state是时间状态；学生仅已发布且原冻结名单内，开始前不含题干，解析仍经原paper/attempt读取。两个入口响应no-store。

quiz发布（包括普通paper发布quiz）复用公共notify，在发布事务向冻结名单写target_type=quiz、target_id=paper.id、event_key=quiz.published:{paper_id}，按(user_id,event_key)去重。通知读取不授予目标权限；重复发布409不多写通知，通知失败回滚名单/发布/审计。学生测验作答、历史与教师批阅复用006服务；页面倒计时仅为本机估计，服务器决定新请求窗口，原成功键截止后仍可重放。完整矩阵、依赖与恢复见[SPEC-008实施记录](SPEC-008_IMPLEMENTATION.md)。

C05b GET /quizzes/{id}/statistics为当前同课教师专用，拒绝查询参数；返回第4节固定QuizStatistics，名单、答卷、固定版本及最新批分在同一读事务中聚合，source_until为该次服务器读时刻，不创建analysis_run。draft没有冻结名单/答卷，允许返回零统计；非quiz409、未知对象或无课程权限404、同课学生403、失效会话401。漏答参与提交分母及已定分均分，pending不混均分；选择题全部选项含零计数，顺序固定，无学生身份列表。后续批分只影响新查询，此接口不提供010B不可变快照/CSV。

POST /quizzes/{id}/review接受空请求体或空JSON对象，拒绝业务字段、非对象、非法JSON及查询参数；复用公共CSRF/Origin及写事务内会话/同课教师复核。非quiz、draft或服务器now<end_at返回409；仅在原review_at=null时设服务器now，并同事务追加quiz.review审计，失败全部回滚。成功200返回{review_published_at}，等于原paper.review_at；重试/并发重试保留首次时刻及一份审计。普通paper发布quiz已设定的review_at保持不变，不能经此入口提前或延后定时讲评。所有响应no-store；学生原paper/attempt/错题读取按实际review_at及题目身份保护判断，讲评不会改分或改写原提交成功快照。

## 5 分析与智能接口 SPEC-010—016

| 方法与路径 | 入参 | 返回data | 权限及约束 |
|---|---|---|---|
| GET /courses/{id}/analytics | 二选一：dimension:attendance/knowledge/wiring/grading/resources/scores及from?,to?,student_id?,kind?,paper_id?,performance_paper_ids?；或仅analysis_run_id | {analysis_run_id,dimension,sample_size,metrics,series,algorithm_version,generated_at} | T班级/S本人；首次查询生成并保存不可变快照；按ID读取本人创建的同课程统计快照；无样本metrics相关值为null |
| GET /courses/{id}/analytics/export | analysis_run_id:正整数，format:csv | UTF-8 CSV文件 | T；仅导出本人创建的同课程统计快照，重新鉴权；单元格公式前缀转义，不重新读取事实表计算 |
| POST /courses/{id}/qa | question:1—500，top_k?:1—5默认3 | {matches:[{knowledge_id,excerpt,similarity}],found,reason,index_version,algorithm_version} | L；相似度0—1；无匹配为found=false；参数、reason枚举和排序见PRD第4.3节 |
| GET /courses/{id}/recommendations | limit?:1—20默认5 | {items:[{knowledge_id,question_version_id,reason,score,mastery,sample_size}],reason,source_until,algorithm_version} | S本人；完整算法及空结果枚举见PRD第4.3节 |
| POST /courses/{id}/generated-papers | title,kind:homework/exam/quiz,count:1—100,total_points:1—1000,knowledge_ids,difficulty_counts:{easy,medium,hard},seed?:整数,confidential?:bool（exam默认true，其余false） | {paper_id,selected_version_ids,coverage,seed,algorithm_version} | T；数量和不匹配400；无可行解422 |
| GET /courses/{id}/warnings | from?,to?,status?，分页 | [{id,student_id,reasons,sample_size,status,algorithm_version}] | T；按最新统计批次，数据不足注明 |
| PATCH /warnings/{id} | status:handled，note:1—500 | Warning | T |
| GET /courses/{id}/knowledge-graph | root_id? | {nodes:[{id,title,mastery?}],edges:[{source,target,type}],prerequisite_paths} | L，mastery仅本人或授权范围 |
| POST /courses/{id}/knowledge-edges | source_id,target_id,type:prerequisite/contains | Edge | T；自环、跨课、先修环422 |
| POST /courses/{id}/recognitions | image:PNG/JPEG≤5MiB且≤4096×4096 | {id,status,items:[{symbol,bbox,confidence,confidence_band,label,label_bbox,label_status}],requires_confirmation:true,algorithm_version,template_set_sha256} | L；不支持类型415；无法识别返回status=unrecognized |
| POST /recognitions/{id}/confirm | items:[{symbol,bbox,label?}] | {id,status:confirmed,confirmed_items,algorithm_version,template_set_sha256} | 原提交者；仅生成结构草稿，不执行任意文件 |
| POST /courses/{id}/warning-runs | from?,to?；Idempotency-Key | 201 {analysis_run_id,status:completed,source_until,sample_size,model_status,warning_count} | T；默认最近28天；同步限时计算，失败503不创建半批结果；算法见PRD第4.2节 |
| GET /courses/{id}/warning-runs | 分页 | 批次及model_status列表 | T |


### 5.1 统计维度与返回模型

analytics响应增加source_until、population_basis、warnings和unit；series统一为[{period_start,period_end,metrics}]，区间左闭右开。S限定本人，T默认班级；所有比率为0—1，小数均分保留两位，无分母为null。

统计快照契约：首次按筛选条件查询时，在同一数据库读快照中提取当前有权访问的输入，冻结解析后的from/to、实际对象集合、个人或班级范围、source_until及算法版本；读事务结束后计算，在短写事务中保存analysis_run的输入与完整结果，保存成功才返回200及analysis_run_id。不得只保存截止时间而在导出时重读已更正的事实值。空样本也保存合法快照；失败503不返回可供导出的ID，不写半份快照。保存前再次检查当前身份与课程访问权，已经失效时不交付结果。

前端保存本次analysis_run_id，导出只传该ID和format=csv；export不得同时传dimension/from/to/student_id等筛选项，混用400。刷新统计按新筛选查询生成新快照；若要恢复原页面，仅传analysis_run_id读取原结果，不能混用新筛选或静默重算。CSV的字段、分母、排序及展示精度按所引用快照的结果生成，并标明analysis_run_id、source_until、generated_at和algorithm_version；同快照在批分或考勤更正后仍与原页面一致，新查询才反映更正。

快照标识不是授权凭据。读取与导出均检查user.active、当前课程成员/教师关系、创建者及保存的数据范围；不存在、跨课程、非创建者、已清理或当前不可访问统一404，学生调用教师导出接口403。仅允许读取kind为六个统计维度的analysis_run，warning批次不能用于此接口。历史快照是只读统计证据，不回写成绩；保留至课程验收后90天，由管理员按数据治理规则清理。快照不可用时提示重新查询，不能用最新数据冒充原快照。
- attendance：expected_count,present_count,late_count,leave_count,absent_count,attendance_rate=(present+late)/expected,performance_correlation,paired_count；分母为区间内已关闭任务的冻结名单；新增candidate_count,missing_performance_count,selected_paper_ids,correlation_reason；相关算法见第5.4节。
- knowledge：answered_count,correct_count,mastery,completed_knowledge_count,published_knowledge_count,progress,items:[{knowledge_id,title,answered_count,correct_count,wrong_count,mastery}]；items覆盖全部当前已发布知识点，按knowledge_id升序；wrong_count=answered_count−correct_count，零样本mastery=null。进度计数使用同一读取快照中的集合K={本课当前published=true知识点ID}：published_knowledge_count=|K|，completed_knowledge_count=|K与本人completed=true记录的交集|，progress为两者之比，K空时null。历史下架知识点的记录保留但分子分母均排除，重新发布时仍按保留的完成状态计入；日期from/to仅筛选作答，不筛选完成进度或K，返回population_basis注明进度是当前快照。只计实际作答的客观题，漏答不混入掌握度，按每次practice_attempt及paper answer去重计数；同一答卷更正不生成第二样本。多标签按PRD口径。
- wiring：assigned_count,completed_student_count,completion_rate,attempt_count,error_counts；completed必须功能全过，错误同attempt/revision/code只计一次。
- grading：student_count,submission_count,effective_count,accepted_count,pass_rate,mean_score,score_bins,run_count,system_error_count,timeout_count,resource_limit_count；教学分布每学生/实验版本取有效成绩，run可靠性另外计算，不混分母；结果按suite_id分组。
- resources：resource_id,version_id,view_count,download_count,unique_users；intent=download只记download，intent=view只记view，同用户/event_id逻辑访问去重；列表浏览不计文件阅读；另返回items按资源分项。
- scores：kind:homework/exam/quiz（查询必需），paper_id?；expected_count,submitted_count,missing_count,graded_count,partial_count,mean_score,mean_percentage,score_bins；不同满分按百分比分箱[0,60)、[60,70)、[70,80)、[80,90)、[90,100]，原始均分仅同一paper有值；缺交不自动算0，pending不混入已批均分。
四人分工中010B承担scores，003承担resources；所有维度都支持同口径CSV。

C06 knowledge实施口径：`algorithm_version=knowledge-objective-v1`，`sample_size=answered_count`；总体按`(source,sample_id)`去重，source为practice或answer，分别使用practice_attempt.id与answer.id，避免两表数字ID碰撞。固定question_version的多标签在各点分别计入，同一样本不重复累计总体；总体保留本课区间内真实历史客观作答（包括已下架知识的作答），items只投影当前发布集合K。班级范围汇总本课历史作答，不因学生后来退出丢失历史事实；本人/教师选学生范围仅提取该学生输入。个人进度按上述K交集；教师未选学生时`completed_knowledge_count=null,progress=null`，`published_knowledge_count=|K|`，warnings提示选择学生查看个人进度，不将全班完成条数套入个人分母。series按上海周一00:00切分左闭右开区间，首尾裁剪到from/to，每段作答按事件时间计算，进度仍使用同一当前快照。此范围边界由本轮用户采用推荐方案确认，不代替团队评审。

C06已接入knowledge首次查询、同表完整输入/结果保存及按ID读取；只接受dimension/from/to/student_id，空值、重复参数、无关筛选和超范围ID均400。保存前再次复核会话、当前课程权限及指定学生的有效学生成员关系；计算/事实缺失/保存失败返回503 ANALYSIS_UNAVAILABLE，无半份快照或可用ID。读取只允许创建者及当前有权访问的保存范围，已撤权选定学生同样404；所有统计响应no-store。C07已补knowledge/scores教师CSV；学生仍403，重复导出参数及混筛选400。详见[SPEC-010B实施记录](SPEC-010B_IMPLEMENTATION.md)。

C07 scores实施口径：`algorithm_version=scores-frozen-participants-v1`；查询必须kind，仅另接受from/to/student_id/paper_id。paper_id必须为本课该类别的已发布卷；个人范围还须在原冻结名单，否则404。按paper.start_at左闭右开选择已发布卷，读取同一数据库快照中的冻结名单及source_until前attempt；不按提交/批阅日期重新筛任务。expected/submitted/missing/graded/partial的单位均为“学生×试卷”人卷次，历史退出不减全班分母，转入不补历史任务；个人输入只保存本人。partial不计最终均分，实际已批0分照常计入。mean_score仅实际集合包含一张卷且有已批成绩时有值（原分单位分，百分之一分转两位）；跨卷mean_score=null，mean_percentage按每份已批卷百分比等权平均、保留两位。sample_size=graded_count；score_bins固定有序`[{label,count}]`，label依次为`[0,60)`、`[60,70)`、`[70,80)`、`[80,90)`、`[90,100]`，按未舍入百分比分箱，100计最后箱；空样本计数0而均分null。metrics另含selected_paper_ids升序；series按上海周一分段并按同一paper.start_at口径。当前没有独立pending状态，partial_count即待批数。

C07新建knowledge/scores结果增加filters（与parameters_json一致的解析筛选及实际对象ID）供原页面标示；旧快照无该字段时仍按原保存结果读取，不补算。CSV采用UTF-8 BOM，先写ID/时间/算法/样本/口径/单位/警告/filters，再以overall和series输出全部标量及对象集合；knowledge_items按知识ID升序列原title/作答/正确/错题/mastery，scores另列overall_bin/series_bin及原有序分箱。数值直接序列化快照JSON精度、null为空，ratio/percent单位分别标注；页面比率以百分数两位显示。含逗号/引号/换行的单元格使用标准CSV引用，字符串公式前缀=、+、-、@（含前导空白）及首字符tab/CR/LF加单引号。读取与导出不重查事实，批分后旧ID的JSON和CSV保持原样。

010B页面使用以上统计与快照接口，用户操作见[README§8.5](../README.md)。CSV的knowledge_series_items还按原周序列顺序输出每周知识明细，不遗漏series中的items；页面显示总计知识明细及周汇总表。浏览器仅以当前用户ID/角色为本地存储键保存课程/快照ID，恢复重新鉴权；过滤条件或身份变更会废弃迟到响应，恢复/导出失败清除旧结果，不静默回退新统计。此说明不改变QA或推荐契约。

010D grading实施口径：`algorithm_version=grading-teaching-v1`；查询只接受`dimension/from/to/student_id`，按已发布circuit版本`start_at`左闭右开选任务，`sample_size=effective_count`。教学单元为`(student_id,experiment_version_id)`：按`(created_at,id)`倒序取首个具有effective_run的submission，effective_run为其id最大的accepted/wrong_answer/timeout/resource_limit/invalid_circuit run；queued/running/system_error不覆盖旧分。`pass_rate=accepted_count/effective_count`，`student_count`为有效成绩去重学生，`mean_score`按原始分（0—100）等权，`score_bins`固定`[0,60)`/`[60,70)`/`[70,80)`/`[80,90)`/`[90,100]`。`run_count/system_error_count/timeout_count/resource_limit_count`统计区间内全部run，独立于教学分母。`metrics.suites`按`suite_id`分组、字段同口径，只出现system_error的suite同样列出；suite层`submission_count`为在该suite产生过run的submission数。空样本计数0、比率与均分null并保存合法快照；CSV只序列化该快照。读取与导出复用analysis_run及统一404/403语义，详见[SPEC-010D实施记录](SPEC-010D_IMPLEMENTATION.md)。

### 5.2 问答与推荐

QA按当前已发布知识语料revision按需重建TF-IDF；重建失败返回503 INDEX_UNAVAILABLE，不返回旧内容；空语料found=false、matches=[]。推荐始终返回对象，items可为空，外层reason与source_until仍存在；确定算法及reason枚举见PRD第4.3节。

C11已接入recommend-v1及学生页面。推荐仅会话学生本人，单个limit为1—20/默认5；不接受user_id/student_id/客户端截止参数，重复或未知参数400。复用5.1现有客观事实提取，窗口为UTC毫秒的 `[source_until−28天,source_until)`，候选/完成状态取同一当前读快照；返回前重新授权并核验当前候选和练习资格，持续变化或计算/事实读取故障503 RECOMMENDATION_UNAVAILABLE。响应均no-store，不依赖看板API或持久化推荐缓存。练习从每题最新版本中过滤同课、未归档、开放客观、本点标签与现行保密保护，再取版本ID最小者；无则null。实际阅读/练习入口再次经005/006当前权限及保护检查。实现及证据见[SPEC-012实施记录](SPEC-012_IMPLEMENTATION.md)。

### 5.3 组卷与重放

组卷只返回草稿，不直接发布。请求采用二选一模型：首次传第5节字段及history_until?；重放仅传replay_of及新title，禁止同时覆盖约束/seed；响应含generation_snapshot_id。冻结候选最新版本（同question一份）、历史正确率/样本数、排序、约束、seed、算法版本；重放严格读取快照，不查新题库。配分用total_points*100整分，按选中顺序均分、余数给前若干题，每题至少1个百分之一分。不满足数量/配额/覆盖的确定矛盾422；搜索预算耗尽503 SEARCH_LIMIT，不能伪报无解。具体算法见PRD第4.2节；confidential同候选快照一起冻结。

C08已接入内部`paper-backtrack-v1`候选/求解/快照组件。历史指标按固定question_version的真实paper answer与practice_attempt合并，只计history_until前已作答、已评分客观事实；partial中的客观分有效，漏答/简答排除，n=0的正确率为null。seed为signed 64位JSON整数，省略时生成并保存；首次用NumPy PCG64生成并固化16位十六进制排序键。重算只使用快照，不重新生成键。参数类型、难度配额和题量不匹配、超过500候选为400；合法约束确定无解为422 INFEASIBLE_CONSTRAINTS。节点进入时计数，含根/剪枝/终点；恰在第100000节点穷尽为422，只有仍需访问下一节点才为503 SEARCH_LIMIT。

C09提供上述POST入口，成功201并增加status=draft、generation_snapshot_id、points_hundredths（按选题顺序的精确整数）、search_nodes及seed_text（原seed十进制字符串，供浏览器无损展示）。title须为1—100字；replay_of为本课程generation_snapshot ID，仅当前有效教师可用，跨课/不存在/撤权404，学生403，CSRF/Origin沿用001。重放只读取保存输入求解，不提取当前题库/历史、不调用RNG；每次成功新建同输入哈希快照和独立草稿，原卷不改。保存前在短写事务重新授权，检查全部候选版本同课、所选题未归档、公开历史与保密占用资格；只查询当前资格，不重新选题。资格变化409 QUESTION_PUBLIC/QUESTION_RESERVED/QUESTION_UNAVAILABLE，不静默替换原题。snapshot、draft、固定版本条目及paper.generate审计同一事务；失败整体回滚，无成功ID。普通及quiz发布继续走第4节原入口并再次检查当前资格，不自动发布。

GET /courses/{id}/analytics的from/to默认最近28天；事件按事件时间筛选，成绩及完成率按发布任务start_at选择任务、取source_until前结果。attendance细则见第5.4节。多实验样本为(student_id,experiment_version_id)，不等于自然人数。

预警model_status不足时仍可产生统计规则记录。警告批次生成读取一致数据快照，计算在写事务外完成，最后短事务保存全部快照/提示/幂等结果；同截止时间不是相同输入的保证，复现以保存快照为准。QA索引替换只在重建完成后原子更新revision，失败时不读旧索引。

### 5.4 考勤配对与识别验收

attendance-performance-v1的唯一计算定义及C01—C04见PRD第4.4节：同区间已关闭考勤任务按学生汇总，已评分homework/exam/quiz先换百分比再等权平均，按student_id配对Pearson。performance_paper_ids只允许attendance；kind/paper_id只允许scores；不适用参数400。source_until为服务器一致读取快照时间，to>source_until为400。班级未筛student_id时sample_size=candidate_count；教师student_id筛选只输出所选人的指标，相关性reason=personal_scope且不输出班级配对数，与学生范围一致。个人范围sample_size为本人有应到任务时1否则0，candidate_count/paired_count/missing_performance_count均null；班级范围指标始终存在。班级paired_count不足3优先insufficient_pairs，零方差zero_variance，否则ok；r无单位、[-1,1]、展示6位，rate为0—1、performance_mean_percentage为0—100；缺分母null。metrics另含performance_mean_percentage（按有效配对学生等权）及各排除计数；series也使用同一口径。warnings包含“相关性不代表因果，不自动扣分”。CSV与页面同一源快照，不输出学生无权查看的班级数据。

当前实现将 `performance_paper_ids` 作为重复查询参数传输，如 `?dimension=attendance&performance_paper_ids=12&performance_paper_ids=13`；空值、重复值或超过100项均400。测评表未迁移时，考勤成绩关联返回503 `DEPENDENCY_UNAVAILABLE`，不返回虚构的空统计。预警批次的 `reasons` 是带 `code`、`sample_size` 和证据值的对象数组；目前规则码为 `LOW_OBJECTIVE_RATE`、`RECENT_ATTENDANCE`、`RELATIVE_WEAK_CLUSTER`。预警列表分页顶层增加 `analysis_run_id`、`model_status`；尚无批次时分别为null、`no_run`，聚类样本不足时为`insufficient_data`，即使 `data=[]` 也保留状态。预警依赖客观作答及实验事实表，缺表同样返回503；`Idempotency-Key` 按原始查询参数判定重放，默认时间窗的重复请求不因服务器时钟推进而变成冲突。

识别算法recognition-template-v1、二值掩膜交并比、0.55识别下限及0.85低置信度分界、固定字典、bbox约束和F01—F05见PRD第4.5节。低置信度是recognized项的confidence_band=low，不另造数据库状态；零项unrecognized。POST confirm仅原提交者，空数组允许；symbol限NOT/AND/OR/XOR，label限固定字典，非法框/枚举400，重复确认409，越权404。确认只存结构草稿，不推断网表/成绩。模型中的算法版本与模板哈希由服务端生成，不允许请求覆盖。

当前模板与预处理冻结为 `recognition-template-v1`，SHA-256 为 `e5fad902074d5401cb207932a72b539cdf2647f3fffcd29b65b42fe0bd016a49`；PRD第4.5节的 F01—F05 已按 `recognition-fixtures-v2` 存入仓库并逐字节验哈希。`label_bbox` 是已识别标签的原图框，未知标签为null；模板相似度不是正确概率。上传保存图片所有权和哈希；确认仅更新 `recognition.confirmed_items_json`，不会写电路网表、实验状态或分数。固定输入的本地测试不能冒充其他环境或任意照片效果验收。

confirm的items数量不得超过本次识别的items数量；因此unrecognized的确认只能提交空数组，不能通过识别确认接口创建原本未检出的符号。

## 6 实验与连线接口 SPEC-009/017

ExperimentVersion读模型：id、experiment_id、version、title、objectives、knowledge_ids、instructions、submission_modes（wiring/circuit的非空子集）、panel（components及terminals，wiring模式必需）、rules、judge_profile_id（服务端派生；circuit草稿未配置时为null，已发布circuit版本必须非空，wiring-only版本为null）、published_at。端子字段id字符串、component_id字符串、name、direction枚举in/out、width整数1—8、required布尔。每版本发布后不可变，teacher可创建新版本。

Wire模型：id字符串、from_terminal、to_terminal；State模型：wires数组、inputs映射（所有SWITCH及面板存在的RESET/ENABLE源OUT端子ID到整数；SWITCH按位宽取值，RESET/ENABLE仅0或1，禁止CLOCK键）、registers映射、phase、tick。state整体由服务端按PRD第6.1节重放校验，不能单独更改registers/phase/tick；GET返回持久化的权威状态。

Action模型：seq正整数、type、payload、client_at。type为connect时payload为Wire，disconnect为wire_id，set_input为terminal_id/value，step/reset为无字段，undo/redo为target_seq；seq连续递增，client_at仅作提示，服务端received_at用于记录。一次请求新增动作不超过500，整个attempt不超过10000。

| 方法与路径 | 入参 | 返回 | 权限/特例 |
|---|---|---|---|
| GET /courses/{id}/experiments | 分页 | 实验及最新已发布版本 | L |
| POST /courses/{id}/experiments | code:EXP-01/EXP-02/EXP-03/EXP-04,title,description | {id,title} | T |
| POST /experiments/{id}/versions | title,objectives,knowledge_ids,instructions,submission_modes,panel?,rules；不接收judge_profile_id或其他服务端派生字段 | 新draft版本，judge_profile_id=null | T；wiring模式必须提供panel；检查panel/rules/schema；circuit草稿允许尚无评测配置 |
| POST /experiment-versions/{id}/publish | start_at,end_at,initial_test_suite_id?（circuit必需） | 已发布版本 | T；wiring模式需端子和规则完整，circuit模式需判分配置齐全且测试集验证通过；不支持的提交模式返回409 |
| GET /experiment-versions/{id} | 无 | 脱敏ExperimentVersion | L；学生不可见隐藏rules答案与测试集 |
| POST /experiment-versions/{id}/wiring-attempts | 无 | WiringAttempt:{id,revision:0,status:draft,state,latest_seq:0} | S；已发布、冻结参与名单且在窗口内；已有draft可返回原attempt，已submitted则201创建新attempt重做，旧记录不变 |
| GET /wiring-attempts/{id} | 无 | WiringAttempt、actions摘要、saved_at | 本人/T |
| PUT /wiring-attempts/{id} | revision,state,actions | {id,revision:旧值+1,latest_seq,saved_at} | 本人S；旧revision409；服务端重放结果须与state一致，否则422 STATE_MISMATCH；同批状态/动作原子保存 |
| POST /wiring-attempts/{id}/validate | revision | {valid,errors:[{code,terminal_ids,wire_ids,message}],revision} | 本人；数据冲突409，合法请求但错误连线返回200且valid=false |
| POST /wiring-attempts/{id}/submit | revision；Idempotency-Key | {id,status:submitted,snapshot_hash,submitted_at,validation,completed,functional_results} | 本人；结构验证失败422；结构合法时保存功能结果，completed表示功能是否全部通过；已提交不得编辑 |
| GET /wiring-attempts/{id}/actions | after_seq?:0起，page_size≤500 | {items,latest_seq,next_after_seq} | 本人/T；按seq读取 |
| GET /courses/{id}/wiring-attempts | experiment_version_id?,student_id?,status?,分页 | WiringAttempt列表含completed | T班级/S本人；业务规则见第6节连线模型；空结果见第1节分页 |
| GET /courses/{id}/experiment-versions | experiment_id?,status?,分页 | ExperimentVersion列表 | T全量/S已发布且在参与名单 |

错误定位code为TERMINAL_NOT_FOUND、WIDTH_MISMATCH、OUTPUT_CONFLICT、REQUIRED_OPEN、DUPLICATE_WIRE、SELF_CONNECTION、UNSTABLE_SIGNAL。运行和逐步预览在浏览器执行；持久化/最终校验通过上述接口，不为每一条导线建立网络请求。


运行配置与字段细则：ExperimentVersion写模型须包含submission_modes及适用模式所需的panel/rules，实验code通过Experiment继承；顶层评分模板由code固定，发布时校验模式组合。code属于Experiment，创建Experiment入参为code/title/description，版本通过experiment_id继承，不另设可变code。GET实验列表对教师返回draft及published摘要，学生只返回参与名单内published；ExperimentVersion响应另含start_at/end_at/participant_count。教师draft修改采用新建版本，不提供原地改已发布内容。

## 7 在线评测接口 SPEC-018

Submission公开模型：id、experiment_version_id、filename（清洗后的展示名）、file_sha256、file_size、created_at、latest_run、effective_run。Run公开模型：id、status、score（null或0—100）、passed_count、executed_count、total_count、public_cases、hidden_summary、engine_version、test_suite_version、started_at、finished_at、error_code。公开用例包含label/input/expected/actual/passed；隐藏用例只给汇总和故障类别。排队/运行中不得返回已有旧分数冒充当前结果。

| 方法与路径 | 入参 | 返回 | 权限/特例 |
|---|---|---|---|
| POST /experiment-versions/{id}/submissions | multipart:file（单个.circ≤2MiB）；Idempotency-Key必需 | 202 {submission_id,run_id,status:queued,status_url} | S；权限、大小、内容、端口预检先于入队；429/503明确可重试 |
| GET /submissions/{id} | 无 | Submission及latest_run、effective_run | 本人/T |
| GET /submissions/{id}/runs | 分页 | Run列表 | 本人/T；不泄漏原始沙箱日志 |
| GET /grading-runs/{id} | 无 | Run | 本人/T；建议客户端2秒轮询，终态停止 |
| GET /courses/{id}/submissions | experiment_id?,student_id?,status?，分页 | Submission列表 | T班级/S本人；业务规则见第7节评测模型；空结果见第1节分页 |
| POST /submissions/{id}/regrades | reason:1—500，test_suite_id?；Idempotency-Key | 202 {submission_id,run_id,status} | T；仅选本实验版本已发布且验证有效的suite主键；省略时选受理时active_suite_id；旧run不变 |
| GET /submissions/{id}/file | 无 | 原始.circ字节下载 | 本人/T；强制附件，不内联XML |
| POST /experiment-versions/{id}/test-suites | cases:[{label,visibility,group_code,steps}] | {id,version,status:draft,total_count} | T；学生不能访问；每组至少一例；返回scoring_groups；不接受weight/engine_version/limits覆盖 |
| PUT /experiment-versions/{id}/judge-profile | top_circuit,port_schema,allowed_components,engine_version,limits | JudgeProfile:{id,...入参} | T；仅含circuit模式的draft实验版本，首次创建、后续更新本版本唯一配置；仅wiring或已发布版本409；受管理员允许引擎/最大限额限制 |
| GET /experiment-versions/{id}/judge-profile | 无 | JudgeProfile或null | T；读取现存配置，包含canonical_sha256 |
| GET /experiment-versions/{id}/grading-template | 无 | {profile,cases,groups,note} | T；EXP-01/02/04公开可编辑范例，不替代教师补充边界用例 |
| POST /experiment-versions/{id}/reference-files | file（.circ），kind:correct/known_wrong | {file_id,sha256,kind} | T；与学生文件同样隔离校验，教师身份不绕过沙箱 |
| POST /test-suites/{id}/validations | reference_file_id,negative_file_id | 202 {validation_id,status:queued} | T；异步验证标准电路全过、已知错误电路至少一项失败 |
| GET /test-suite-validations/{id} | 无 | {id,status,reference_result,negative_result,error_code} | T；status=queued/running/passed/failed/system_error |
| POST /test-suites/{id}/publish | validation_id | {id,version,status:published} | T；只有与当前suite/profile/JAR/标准及反例文件全部哈希一致且passed的验证可发布；否则409 |
| GET /test-suites/{id} | 无 | 完整测试集 | T；隐藏数据仅教师管理面可见，不写公共日志 |
| GET /experiment-versions/{id}/test-suites | status?,分页 | suite版本、状态、scoring_groups、validation_id | T |
| PUT /experiment-versions/{id}/active-test-suite | test_suite_id,revision | {test_suite_id,revision:旧值+1} | T；同版本已发布且验证有效；事务校验，revision过期409 |
| GET /experiment-versions/{id}/reference-files | 分页 | {file_id,kind,sha256}列表 | T |

port_schema 为 {inputs:{标签:位宽},outputs:{标签:位宽},clock?:"CLK"}；数据端口1—8位、输入输出标签不重叠，clock是独立1位输入标签。clock参与配置哈希及上传预检，省略时保持旧无时钟配置的哈希兼容。steps为有序向量数组：step_no、inputs（数据输入标签→整型）、expected（输出标签→整型或明确允许的X/Z）、clock_event（none/rising/falling）。含边沿必须显式配置clock。每集最多128个case，每例最多1024步；每个case是独立sequence，时序例先初始化并同步复位，case内省略数据输入保持前值。inputs禁止CLK及clock标签；输入先稳定，再施加clock_event，传播稳定后采样。相同方向边沿连续出现必须插入反向边沿，不隐式制造边沿。组合ALU不复位，clock_event固定none。适配器在边沿前插入输出不计分的稳定行，边沿行断言期望；X输出转为引擎的显式无关值，不能默认应用于所有输出。不能让学生提供CLI参数。

测试集draft也作为一次完整快照保存；修改用例创建新draft版本，不允许复用旧验证报告。评分组及组内等权按PRD定义，使用group_code；组满分由固定实验模板生成，不接受客户端weight或组满分。每个group至少一个case，所有必需评分组齐全才可验证发布。教师验证任务与学生任务共用限额沙箱但分别持久化，不能拿教师标准答案当学生成绩。

幂等键为UUID格式字符串，作用域为用户+操作类型，保留24小时。请求指纹包含实验版本及文件SHA（重评包括目标测试集），同键同指纹返回原ID，同键不同指纹409；数据库唯一约束防并发竞态。频率/容量控制与入队在短事务中完成。上传字节安全落盘后写入submission与首个run，同事务提交；失败清理孤儿文件，不能返回一个丢失文件的任务。

公开终态码：ACCEPTED、WRONG_ANSWER、TIME_LIMIT、MEMORY_LIMIT、OUTPUT_LIMIT、CIRCUIT_LOAD_ERROR、ENGINE_UNAVAILABLE、ENGINE_CRASH、INCOMPLETE_RESULT、WORKER_LOST。TIME_LIMIT映射timeout；MEMORY_LIMIT/OUTPUT_LIMIT映射resource_limit；CIRCUIT_LOAD_ERROR映射invalid_circuit；最后四种为system_error、score=null。终态判定优先级见PRD第7.1节。预检失败无submission时仍返回request_id，供教师定位。


实验配置顺序固定为创建draft版本→PUT本版本judge-profile→创建测试集和参考文件→验证并发布测试集→发布实验版本。judge_profile_id按judge_profile.experiment_version_id的唯一关联派生，创建请求传入该字段即400，不能绑定其他版本的配置。circuit草稿无配置时可读取、创建测试集和上传参考文件，但发起测试集验证返回409 STATE_CONFLICT；配置后修改任一执行身份仍使旧验证失效。实验首次发布请求还需initial_test_suite_id（仅circuit模式），同事务确认配置存在且完整、suite已发布且完整验证身份匹配当前profile，否则409 STATE_CONFLICT且版本保持draft；成功后冻结配置并建立experiment_grading.active_suite_id。后续切换仅改独立绑定，不修改实验内容。入队事务锁定active_suite_id及profile/JAR/suite哈希到run；worker只能使用此快照。重评目标必须同experiment_version_id，不以端口相似允许跨实验；同时最多一个queued/running的run/submission，学生每实验活动上限和全局队列上限也适用于重评。管理员retry仅重试system_error，原suite/profile不变，整条重试链最多2次；教师重评可换suite，但相同suite的system_error再次执行必须retry_of引用原链并计该链上限，不得换接口绕过。

latest_run为该submission创建序号最大的run；effective_run为最大序号且处于accepted/wrong_answer/timeout/resource_limit/invalid_circuit的run，可能null。queued/running/system_error不覆盖既有有效结果。教学成绩取同学生/实验版本按(created_at,id)倒序首个具有effective_run的submission；报告同时展示最新提交待评情况，不伪装旧分为新结果。

## 8 运维接口及契约变更

GET /health返回第1节列出的分项健康及维护状态，任一必需单元不可用返回503，不返回路径或密钥。维护标记按数据库持久化，除health外API全部503；不提供业务写入例外。GET /admin/grading-runs支持status、分页，仅A；POST /admin/grading-runs/{id}/retry仅A、reason必需、产生新run、不改旧结果。GET /admin/audit-events仅A，按actor、action、日期分页。

接口破坏性修改先更新本契约、PRD验收与DBD，再评审开发；已发布实验/测试版本不原地改。前端、后端及测试负责人在同一PR记录兼容与迁移影响。系统运行中外部客户端不得调用worker内部领任务/续租逻辑，它不暴露为公网API。

## 9 跨模块参与名单与通知

考勤创建、试卷发布、实验版本发布分别冻结当时active学生名单。实验publish入参增加start_at,end_at（start<end），返回participant_count；学生仅名单内且start≤now<end可新建或提交实验记录。历史退课不改分母；新加入者只参与之后发布的任务。学生退出后失去当前课程访问，历史留存供教师审计。发布/撤回/替代备课、发布实验、测验提醒、请假审批/更正、考勤关闭后的迟到/缺勤均复用notification；同业务事件/接收人只生成一次。

补充通知不提供外部邮件/短信发送。课程创建若尚无学生，任务发布返回422 EMPTY_PARTICIPANTS，避免零人任务被视为完成；知识/资源可在无学生时准备。实验窗口结束后禁止新提交但教师重评及管理员系统故障重试仍允许，受相同活动任务/队列约束；学生同键成功重放按第11节优先处理。

## 10 契约检索

身份和课程授权见第2节；考勤、资源与备课见第3节；作答、测评、演示见第4节；分析与智能模型见第5节；实验和连线见第6节；评测身份与有效结果见第7节。公共协议见第1节，冻结名单与通知见第9节，幂等受理见第11节。本节仅提供索引，不另存覆盖业务定义的字段。

## 11 公共受理与幂等

幂等执行顺序：身份及当前对象授权→文件大小/基础语法→查键并比对指纹→已有成功请求重放→新请求才检查窗口、revision、活动数、频率及容量→业务事务和幂等记录一起提交。保留24小时；到期可重新受理但业务唯一约束仍有效。返回首次成功的状态码及响应快照，最新状态另GET；不会在重放时重新扣限额。UUID键作用域为(user_id,operation,key)，JSON键排序、答案按question_version_id排序，字符串不改语义。

| operation | 指纹（还含路径目标ID） |
|---|---|
| paper_attempt（含quiz别名） | paper_id + 规范化answers；两个入口使用相同operation |
| practice_attempt | question_id + question_version_id + answer |
| wiring_submit | attempt_id + revision |
| circuit_submit | experiment_version_id + 文件SHA；不含受理时选择的suite，重放不受当前suite切换影响 |
| circuit_regrade | submission_id + reason + 显式test_suite_id或固定标记active；首次解析出的实际suite存响应 |
| grader_retry | 原run_id + reason |
| question_import | resource_version_id + 文件SHA |
| warning_run | course_id + from/to（source_until由首次请求确定） |

admin retry也必须Idempotency-Key；同一请求失败4xx/503不保留成功键。启动/关闭这类天然幂等状态操作返回现态，revision写操作仍使用乐观锁。教学数据查询不能绕开对象所属模块直接读取原始file或隐藏test_case。

## 12 互测公开接口 SPEC-019

GET /help 与 GET /who 挂在站点根路径（不在 /api/v1 下），无需登录、无需 CSRF、不受 Origin 校验，供课堂互测方自动发现接口与账号。响应仍为 {data, request_id}，仅中文不转义为 \uXXXX，便于人工直接阅读。

GET /who 返回 class_name、group_no、group_name、project、leader{student_no,name}、members[{student_no,name,role}]、member_count、student_nos、accounts{teacher,student}。组信息唯一来源是 backend/shared/group.py，改名单只改该文件。

GET /help 返回 service、response_format、accounts、public_endpoints、guides、modules、counts。modules 由 Flask url_map 实时生成，按 blueprint 归入 SPEC 模块，路径中的路径转换器写作 {参数名}；路由增删不需要改文档，因此本契约只约束字段形状，不逐条复制接口清单。guides 固定包含统一响应格式、登录与 CSRF、课堂点到三段接入说明；点到部分覆盖建任务取码、学生签到、关闭统计、轮换码四步，其中点到码仅在创建与轮换的响应中各返回一次，服务端只存哈希。

开发服务器 vite 的 server 与 preview 代理已转发 /help、/who，互测方用被测系统页面同源地址即可取得 JSON。
## 13 专业组在线实验：74181 四位加减运算器 SPEC-019

计算机组成原理组本题要求用 74181 与 7400 求两个 4 位数的和与差。三个接口均为公开 GET、无副作用、不写库，不要求登录，便于课堂互测直接核对。

GET /alu74181/spec 返回芯片资料与两种运算的控制位配置：加法为 S3S2S1S0=1001、M=0、Cn̄=H（F = A plus B）；减法为 S3S2S1S0=0110、M=0、Cn̄=L（F = A minus B，芯片内部按 A + B̄ + 1 完成补码减法）。7400 只承担 ADD/SUB 到 S3–S0 与 Cn̄ 的控制译码，不参与数据通路。

GET /alu74181/table 一次返回 2×16×16 共 512 条全组合结果，前端拉取一次后本地索引，切操作数不再请求后端。每条形如 {op,a,b,s3s2s1s0,m,cn_bar,carry_in,operand_b,internal_sum,f,f_bits,f_hex,cn4,carry,borrow,zero,equal,decimal_result,expression}。

GET /alu74181/compute?a=&b=&op=add|sub 返回单次运算，a、b 必须是 0—15 的整数，op 只接受 add/sub，否则 400 VALIDATION_ERROR。

口径约定：Cn+4 为低有效进位输出，加法结果溢出时该位为 0；减法走 A + B̄ + 1，A 大于等于 B 时最高位有进位、Cn+4 为 0，A 小于 B 时 Cn+4 为 1 表示借位。A=B 为开集电极输出，两数相等时有效。上述结果在 tests/test_alu74181.py 中与整数运算逐组比对，512 组全部一致。

### 13.1 SPEC-009 电路实验台（7485/74181）

电路实验台复用现有实验/评测事实表，不新增迁移。`spec`、`compute`、`table` 为纯计算公开接口，与 `/alu74181/*` 演示接口一致；`bootstrap` 逐表返回就绪状态与记录数，必须登录，避免匿名枚举业务表。空库或迁移未完成时，就绪项 `count=null`、`ready=false`，不把 SQL 原始错误返回客户端。

| 方法与路径 | 入参 | data返回 | 权限/错误 |
|---|---|---|---|
| GET /circuit-lab/spec | 无 | `{experiments:[7485/74181 定义],data_ready,missing,chips}`；定义含 pins/wires/cases/control_rows/outputs，前端只渲染不猜坐标 | 公开；只返回 missing 名称，不含各表记录数 |
| GET /circuit-lab/bootstrap | 无 | `{data_ready,missing,items:[{key,label,count,ready,hint}],total_items,ready_items}`；逐项覆盖 course/course_member/experiment/experiment_version/judge_profile/test_case/grading_run/resource | 登录用户；未登录 401；缺表时该项 count=null、ready=false |
| GET /circuit-lab/compute | chip=7485：a,b=0—15，i_lt/i_eq/i_gt=0/1 可选；chip=74181：a,b=0—15，op=add/sub | 7485 返回 a/b/级联输入、gt/eq/lt、relation、bits；74181 返回既有加减运算字段 | 公开；仅接受 ASCII 十进制，`--1`/`²`/`1_0`/超长整数/越界均 400 VALIDATION_ERROR；chip 只接受 7485/74181 |
| GET /circuit-lab/table | chip=7485 或 74181 | `{chip,count,rows}`；7485 为 16×16×2×2×2=2048 行，74181 为 2×16×16=512 行 | 公开；chip 非法 400 VALIDATION_ERROR |

`readiness()` 的就绪判定只看上述既有表是否有记录，不写成绩、不替代 SPEC-018 的真实引擎评测；`data_ready=false` 只解释“登录后看不到业务数据”，电路模拟与真值表仍可用。

## 14 第10周互测补充接口 SPEC-001/002

### 14.1 账号与名单

教师固定账号 teacher/teacher；学生用本人学号登录，初始密码等于学号。登录接口的账号校验放宽到 5—20 位（teacher 只有 7 位），注册仍要求 8—20 位。`user` 表新增 `class_name`，用于按班级分组展示成员与座位；课程成员列表 `GET /courses/{id}/members` 的每项追加 `class_name`，并按班级、用户 id 排序。

### 14.2 课堂座位

`class_seat(course_id, student_id, class_name, group_no, seat_no)` 保存课程内的座位安排，同一班级内「组号-座号」唯一；一个课程可容纳多个班，各班座位互不冲突。

创建点到任务时，按冻结参与人把座位复制进 `attendance_seat(task_id, student_id, group_no, seat_no)`，形成任务级快照；之后调整课程座位表不会改动已发布任务的历史布局。课程尚未排座时快照为空，界面退回名单列表。学生在空教室首次点空位时，`PUT /courses/{id}/me/seat` 会插入 `class_seat`，并为该课程已发布任务中本人尚无快照的行补 `attendance_seat`，不再返回“未排座”。

手势签到由教师创建任务时通过可选 `pattern` 指定，图案只存 `attendance_task.gesture_hash` 哈希；任务列表只返回 `has_gesture`，学生端不再提供自设图案的 `/auth/gesture` 端点。

`GET /attendance-tasks/{id}/seats` 返回 `{task, classes:[{class_name, seats:[{student_id,student_no,name,group_no,seat_no,status,checked_at}]}], unseated}`，`status` 取 present/late/leave/absent，尚无记录时为 pending。学生只能看本人记录的限制不变，该接口沿用任务的课程访问校验。

### 14.3 访问日志与导出

新增 `access_log` 表，每个请求记一条：时间、学号、姓名、角色、方法、路径、状态码、来源 IP、耗时。写入在响应阶段完成，失败不影响业务响应；导出接口自身不记录，避免自我膨胀。

| 接口 | 权限 | 说明 |
|---|---|---|
| GET /logs/access | T/A | 分页读访问日志，支持 from/to、student_no、path 前缀筛选 |
| GET /logs/access.csv | T/A | 导出 CSV，UTF-8 BOM，文件名 week10-server-log.csv |
| GET /logs/audit.csv | T/A | 导出关键操作审计（谁做了什么、变更前后），来自 audit_event |
| GET /logs/summary | T/A | 请求数、账号数、失败数与前十个高频路径 |

登录请求同样记录访问者：登录成功后在请求上下文写入当前用户，日志里能看到具体学号，而不是匿名请求。

### 14.4 学生自助换位

学生在座位图上调整自己的位置，两条路径：目标位置没人就直接坐过去，有人就发一条换位申请等对方答复。

规则：

- 一次只能挂一条 `pending` 申请，由 `seat_swap_request` 上的部分唯一索引 `UNIQUE(requester_id) WHERE status='pending'` 在库里兜住，应用层先返回 409 SWAP_PENDING_EXISTS；
- 申请有效期 15 分钟，`expires_at` 到点自动转 `expired`。每个端点入口先扫一遍过期数据，不依赖后台定时任务；
- 换位成功后同时改 `class_seat`（课程级排座）和该课程全部 `attendance_seat`（已生成任务快照），只改一处会让座位图停在旧位置；
- 对调用「一起 DELETE 再按对调坐标 INSERT」，绕开 `UNIQUE(course_id,class_name,group_no,seat_no)` 在中间态互撞；
- 答复前复核两边坐标，中途有人挪过就判 `SEAT_CHANGED` 并把这条申请转 `cancelled`。

`seat_swap_request(id,course_id,requester_id,target_id,from_group,from_seat,to_group,to_seat,status,created_at,expires_at,responded_at)`，`status` 取 pending/accepted/declined/expired/cancelled，保留 `from/to` 坐标是为了答复时能判断申请发出后座位有没有变。

| 接口 | 权限 | 说明 |
|---|---|---|
| PUT /courses/{id}/me/seat | S | 坐到空位，body `{group_no,seat_no}`；首次点空位即选座，插 `class_seat` 并补 `attendance_seat` 快照；目标有人返回 409 SEAT_TAKEN，越界 422 OUT_OF_RANGE |
| POST /courses/{id}/seat-swaps | S | 发起换位申请，body `{target_student_id}`，成功 201；与自己换 409 CANNOT_SWAP_SELF，对方未排座 404 TARGET_NOT_SEATED，已有 pending 409 SWAP_PENDING_EXISTS，对方正在申请自己 409 SWAP_ALREADY_ASKED |
| GET /courses/{id}/seat-swaps | S | 我发出的、发给我的各最近 10 条，附 `ttl_minutes` |
| GET /seat-swaps/incoming | S | 跨课程拉「等我答复」的申请，登录后弹窗用 |
| POST /courses/{id}/seat-swaps/{sid}/accept | S | 只有被申请人能答复；座位已变 409 SEAT_CHANGED，申请已结束 409 SWAP_NOT_PENDING |
| POST /courses/{id}/seat-swaps/{sid}/decline | S | 拒绝，同样只限被申请人 |
| DELETE /courses/{id}/seat-swaps/{sid} | S | 发起人撤回 |

教师与助教不走这条路径（403 FORBIDDEN），排座仍由教师端完成。换位结果双方都会收到 `notification`，`event_key` 分别为 `seat_swap:{id}` 与 `seat_swap_result:{id}:{status}`，重复写入不产生第二条。

## 15 课堂即时投票（第11周）

老师在**进行中的考勤任务**里出题（单选 / 多选 / 判断），该任务里已签到（present、late）的学生投票，老师看分布、对错与逐人明细。

### 15.1 数据模型

`poll(id,course_id,task_id,title,type,max_choices,anonymous,has_correct,status,created_by,created_at,closed_at)`，`type` 取 single/multiple/boolean；`poll_option(id,poll_id,ordinal,label,is_correct)`；`poll_ballot(id,poll_id,student_id,submitted_at)`，`UNIQUE(poll_id,student_id)`；`poll_choice(ballot_id,option_id)`，`PRIMARY KEY(ballot_id,option_id)`。

几条硬规则：

- **资格随任务走**：投票挂在 `attendance_task` 上，只有该任务里 `attendance_participant` 存在且 `attendance_record.status in ('present','late')` 的人能投。应投人数（`eligible`）只在读时算，不落库，签到补录后参与率自动纠正。
- **一人一票**：靠 `UNIQUE(poll_id,student_id)` 兜底，应用层先查一次给 `409 ALREADY_VOTED`，并发下由约束兜住。
- **判断题不另写一套**：`type=boolean` 时后端把选项固定成「正确 / 错误」两个并忽略客户端传来的 options，判分与统计复用同一份代码。
- **对错判定按集合相等**：所选 `option_id` 集合与正确集合完全一致才算对，多选漏选、多选都算错；未设正确答案（`has_correct=0`）时不给对错统计。
- **关闭是幂等的**：`POST /polls/{id}/close` 重复调用返回 200，`closed_at` 不变。任务一结算（`status != 'open'` 或超出 `end_at`），投票在读时即判为不可投，不依赖定时任务。

### 15.2 谁能看到什么

| 视角 | 看得到 | 看不到 |
|---|---|---|
| 学生 · 投票前 | 题目、选项、类型、是否匿名 | 分布、正确答案 |
| 学生 · 投票后 | 分布、参与人数、正确答案 | 别人的选择 |
| 老师 · 实名 | 分布、对错统计、逐人明细（姓名/学号/所选/对错/时间）、未投名单 | — |
| 老师 · 匿名 | 分布、对错统计、未投名单 | 逐人明细（`details` 恒为空数组） |

匿名投票仍然给「谁没投」——参与率要能追，但不泄露具体选项。

### 15.3 接口

| 接口 | 权限 | 说明 |
|---|---|---|
| POST /courses/{id}/polls | T | 发起投票。body `{task_id,title,type,options,max_choices,anonymous,correct_ordinals}`，成功 201 并返回投票详情；任务不存在 404，任务已结算 409 STATE_CONFLICT，选项少于 2 / 超过 8 / 重复 / 正确答案越界 422 |
| GET /courses/{id}/polls?status=open\|closed\|all | T/S | 分页列出，按 id 倒序；学生视角额外带 `my_option_ids`、`can_vote`、`reason` |
| GET /polls/{id} | T/S | 详情，含 `voted`/`eligible`/`options`；学生投过之后才附带 `counts` 与 `correct_option_ids` |
| POST /polls/{id}/ballots | S | 投票，body `{option_ids}`，成功 201 返回投完的详情。未签到 403 NOT_CHECKED_IN，重复 409 ALREADY_VOTED，已结束 409 POLL_CLOSED，空选 422 EMPTY_CHOICE，超上限 422 TOO_MANY_CHOICES，选项不属于本题 422 INVALID_OPTION，教师投票 403 |
| GET /polls/{id}/results | T/S | 分布 `counts[{option_id,ordinal,label,is_correct,count,ratio}]` + `voted`/`eligible` + `timeline[{at,count}]`（累计投票人数，折线图用，匿名也有但不含身份）+ 可选 `correct{answered,right,wrong,accuracy}`；老师额外拿到 `unvoted`、`details`。学生未投票访问 403 |
| POST /polls/{id}/close | T | 结束投票，幂等 |

### 15.4 前端形态

- 学生端是**浮层**（`.poll-modal`，z-index 65）：挂在页面根上，学生在任何页签都会在 5 秒内被弹到；签到面板（z-index 70）正开着时不会被盖住。点「稍后」的题目不再重复弹，后端回 `ALREADY_VOTED` / `POLL_CLOSED` 时把原因留在浮层里、按「知道了」才收。
- 老师端在「考勤与请假」卡片里：出题表单 + 投票列表 + 结果区（分布条、正确率、未投名单、逐人明细表）。盯着某一场结果时每 2 秒刷新一次，没人看结果时只按 3 个周期拉一次列表。
- 出题的正确答案是**选项左边的勾**（`button.poll-mark`，`aria-label="标记第 N 项为正确答案"`）：单选/判断题画成圆圈、多选画成方框，勾上变深绿 ✓，再点取消。单选与判断只保留最新勾的那一项，多选可勾多项。提交时换算成 `correct_ordinals`（1 起序号），一个都不勾就不发这个字段，后端按 `has_correct=0` 只统计分布。
- 老师端结果区有**两张图**（`frontend/js/poll-view.js` 里的 `donutSlices` / `cumulativeLine` 两个纯函数算好再画，不引图表库）：
  - **环形饼图**：各选项占比，颜色按选项序号取 `CHART_COLORS`，图例带「N 人 · x%」，中心显示已投人数。
  - **折线图**：`timeline` 换算的累计投票人数，横轴是提交时刻，能看出票是一股涌进来还是慢慢加；只有一个时间点时不画（退化成一个点没意义）。
- 学生端有**两个入口**：桌面浮层自动弹（5 秒轮询 `GET /courses/{id}/polls?status=open`），以及列表每一行的「投票」按钮——点了把这一场钉住交给浮层打开，之前点过的「稍后」作废，轮询不会把它顶掉。没签到时该位置换成「去签到」（原因 `NOT_CHECKED_IN`），点了滚到该签的任务并闪一下，因为后端 `can_vote=false` 时浮层不会弹。
- 未投名单默认只铺 12 个 chip，点「展开」才全给——160 人的课不能一次铺满。

## 16 教学助手（第12周新增，SPEC-020）

老师在课上要「问一句就拿到班级情况」，学生要「问一句就知道自己哪里弱」。本节是一个**只读**接口：它不新建业务表、不写 `analysis_run`、不改成绩，只把已有统计与检索结果组织成一段带出处的回答。

### 16.1 接口

| 接口 | 权限 | 说明 |
|---|---|---|
| POST /courses/{id}/assistant/ask | T/S | body `{question, student_id?, from?, to?, lab_context?}`。`question` 1—200 字符；`student_id` 只有教师可传，且必须为本课在读学生。`from/to` 必须成对、带时区、采用半开区间、跨度不超过366天且结束不晚于现在，优先于问题中的时间。成功 200；非法范围/字段 400；学生传 `student_id` 403；非本课成员或参数指定学生不属于本课 404。上下文与请求大小见16.5 |

响应 `data`：

| 字段 | 说明 |
|---|---|
| role / intent | 提问者角色；命中的意图（见 16.2） |
| title / answer | 一句话结论 + 2—4 句解释，全部由模板和真实数字拼成，不含自由生成文本 |
| facts[] | `{label,value,unit,note?,source}`。`source` 取 `010A / 010B / 011 / 014`，界面按它标出处 |
| caveats[] | 数据源不可用或样本不足时的明确说明；有该字段就表示这部分没算 |
| matches[] | 仅知识问答：`{knowledge_id,title,excerpt,similarity}`，top 3，`similarity` 6 位小数 |
| actions[] | `{kind,label,payload}`，`kind` 取 `navigate`（切页签）、`practice`（去练习）、`warning_run`（生成预警批次）、`ask`（澄清追问）、`open_lab`（打开指定实验）；助手只给按钮，执行仍走原接口 |
| charts[] | 可选图表数据，0—2 张，见 16.4。没有可画的数据时是空数组，界面不画空占位 |
| suggestions[] | 当前角色的追问建议 |
| algorithm_version / window / source_until | `assistant-rules-v4`；window 含 `from/to/days/label/explicit`。默认最近28天，支持本周/这周、本月/这个月、最近N天（1—366）、`YYYY-MM-DD至YYYY-MM-DD`；自然日按上海时间，日期结束日包含全天并截到现在。本周从周一零点起。未指定范围的最近点名查询仅针对最新已结算任务，window 的 from/to/days 为 null；事实截止时刻为 source_until |

教师问题中的完整学号未匹配到本课程有效学生时，返回 `intent=clarify`、标题“未找到该学生”，facts/charts 为空，不回退班级统计。重名选人动作的 payload 附原 from/to，前端选择后继续使用原区间。未支持的“昨天/上周”等时间表达返回400并提示可用格式，不静默改成28天。

### 16.2 意图与口径

分类不再是「第一个关键词决定一切」，而是**打分制**：每个意图维护一组口语/同义词，命中的最长词得分最高，再加维度权重（具体维度 +1，「谁没到/缺勤名单」+2，「怎么样/情况/如何」这类泛词 0），同分按表中顺序。这样「这周考勤怎么样」不会被「怎么样」抢成学情概览，「考得不好」也会压过「考得」。

| 角色 | 意图 | 典型说法（词表的一部分，不是全部） | 取数口径 |
|---|---|---|---|
| 教师 | session_absence | 谁没到、谁没来、哪些人缺席了、缺勤名单给我、几个人没来、点名 | 最近一次已关闭考勤任务：应到/缺勤/请假人数 + 缺勤名单（前 10 人，注明总数） |
| 教师 | student_attendance | 莫涛到了吗、24201501 考勤、董文静来了吗、他签到情况 | 该生近 28 天已关闭任务的逐次状态（最近 5 次）+ 出勤/迟到/请假/缺勤计数 |
| 教师 | student_profile | 莫涛成绩怎么样、董文静学得怎么样、莫涛哪里弱、他考得怎么样 | 该生考勤 + 已评分成绩（最近 3 次）+ 客观题掌握度 + 预警原因 |
| 教师 | at_risk | 谁有风险、哪些人跟不上、需要重点关注谁、谁掉队了 | 014 同口径事实，实时计算不落批次；列出前 5 名与规则原因，样本不足时说明已降级 |
| 教师 | weak_knowledge | 哪个知识点最薄弱、学生哪里不会、哪章错得多、哪块最难、掌握得最差的是什么 | 010B：仅统计 `answered_count>0` 的知识点，按掌握度升序，最多 3 个 |
| 教师 | attendance | 班里出勤率多少、有多少人没来上课、签到情况如何、这节课来了多少人 | 010A：已关闭考勤任务的冻结参与人，出勤含迟到 |
| 教师 | class_scores | 这次考试平均分多少、班级成绩怎么样、作业考得如何、及格率 | 010B：按考试/作业/随堂测给平均百分比与已批/应交；已批 0 时明说「还没有已评分答卷」，不输出 null% |
| 教师 | advice | 下节课讲啥、备课建议、重点讲哪块、怎么教比较好 | 010B 最弱 2 个知识点 + 014 命中人数，拼成课堂优先级 |
| 教师 | class_overview | 这周学情怎么样、班级整体情况、最近表现如何、总结一下 | 010A 到勤率 + 010B 掌握度 + 014 命中人数 |
| 教师 | knowledge_qa | 程序计数器是什么、ALU 的作用、为什么要用补码 | 011 TF-IDF（字符 1—3gram、阈值 0.10）top 3 |
| 教师 | clarify | 以上都不命中，且不像知识问句（无「是什么/为什么/原理/区别」等） | 不猜，返回 4 个候选问题（`actions.kind=ask`，点了直接发问） |
| 学生 | my_attendance | 我考勤怎么样、我来过几次、我缺课了吗、我请过假吗 | 010A 个人范围（`subject=本人`） |
| 学生 | my_scores | 我成绩怎么样、我考了多少分、作业得了多少、我及格了吗 | 010B 分类成绩：按考试/作业/随堂测列出已评分卷的百分比（最近 5 次），另给待批、缺交份数；不展示原始分，避免不同卷分值不可比 |
| 学生 | my_attempts | 我做了多少题、正确率多少、我错了几道、刷题情况 | 010B 作答事件：练习 + 已交试卷的逐题对错（最近 5 条）、做题总数、正确率、错得最多的知识点 |
| 学生 | my_progress | 我哪里薄弱、我学到哪了、我还差多少、我哪里考得不好 | 010B 个人样本 + 010A 个人到勤率；只有掌握度低于 60% 才称「最薄弱」，否则明说没有明显薄弱项 |
| 学生 | next_practice | 下一步练什么、推荐我学什么、该复习啥、先练什么 | 010B 个人掌握度低于 60% 的知识点，给「去练习」动作 |
| 学生 | knowledge_qa | PC 是什么、为什么要用补码、ALU 的作用 | 011 top 3，未命中明确说没有 |
| 学生 | clarify | 以上都不命中且不像知识问句 | 4 个候选问题（`actions.kind=ask`） |

**姓名/学号匹配**：按注册规则支持 8—20 位字母或数字的完整学号，优先于姓名。姓名在同一文本位置优先匹配最长名称（「王伟民」不误命中「王伟」），不同位置明确提到的学生均保留。若匹配多位学生（含重名），返回 `clarify`、空 facts/charts 和最多 5 个带学号的 `ask` 候选，不任取一人或退回班级统计。候选问题带唯一学号，再次查询仍校验当前课程成员资格。点名某个学生或通过指代查询「没签到」时返回该生考勤，而不是全班缺勤名单。学生视角仍只查本人。

**多轮指代**：教师请求可带 `student_id`，只有问题里出现「他/她/该生/这个学生/这位同学/刚才那位/这名学生/那名学生/那位同学/此人」时才生效。前后端使用同一组词；班级问题不继承学生。命中后返回 `student:{id,name,student_no}`，前端显示目标并提供清除；需要澄清时清除旧目标，避免把「他/她」接到上一个人。学生永远不能传 `student_id`（403）。

**问法回归**：`tests/test_assistant_phrasings.py` 固定约 130 条口语说法（每个意图 6—12 条），任何分类规则改动都必须让这组测试保持全绿；新增意图或高频说法先加进用例再改词表。

指代识别排除「其他/他人/他们/她们」中的「他/她」，这些泛指不会继承上一位学生。图表入口只接受有限数字，null/缺失/非数字不转为零；真实数值 0 仍保留。

### 16.3 硬规则

- **不编数字**：任一数据源抛 `503` 时只在该项降级并写入 `caveats`，其余部分照常回答；空样本返回 `value=null` 和「算不出来」，不填 0。
- **不越权**：学生忽略任何 `student_id`（直接 403），只按会话身份取数；教师传的 `student_id` 必须在本课在读名单内。
- **不落库**：接口只读。反复提问不产生 `analysis_run`、不写审计业务表，课堂并发提问不会和考勤/投票抢写锁。
- **动作不绕过校验**：`warning_run` 只是让前端调用原 `POST /courses/{id}/warning-runs`（带幂等键），助手本身没有写权限。
- **不是大模型**：`algorithm_version=assistant-rules-v4`，意图靠固定关键词表，回答靠模板拼接。相似度、掌握度、到勤率都不是概率或预测。

### 16.4 图表协议（charts[]）

后端只给**结构化数字 + 语义色键**，不给颜色值、不生成 SVG；几何与配色在 `frontend/js/charts.js`，与统计页共用同一份渲染函数，换主题不会出现「统计页绿、助手页蓝」。

| kind | 字段 | 画法 |
|---|---|---|
| `donut` | `title,unit,total,slices[]{label,value,colorKey}` | 状态构成。`total` 是正值之和；0 值项保留在图例（「没有迟到」本身是结论），但不出扇区 |
| `bar` | `title,unit,max,items[]{label,value,colorKey,note}` | 横向条形，适合中文知识点名。`unit=percent` 按 `max`（默认 100）归一，其余按最大值归一 |
| `line` | `title,unit,max,points[]{label,value}` | 按周趋势。`unit=ratio,max=1`；少于 2 个点不返回 |

`colorKey` 取值：`present / late / leave / absent`（考勤四态）、`ok / warn / danger`（掌握度 ≥80 / 60—80 / <60）、`accent`（中性比较）。前端遇未知键回退主题色。

三条硬约束：

1. **数字同源**：图表与 `facts` 来自同一次取数（`class_snapshot` 把考勤快照一起返回，不许为画图重读库），所以圆心人数一定等于「应到人次」。
2. **空就不给**：`total=0`、条形 0 项、折线 <2 点 → 该图不返回，界面不画空白框。
3. **每答最多 2 张**（`assistant_charts.MAX_CHARTS`），按调用方给的优先级截断，避免回答变成仪表盘。

各意图的图表：`class_overview` 到勤环形 + 按周折线；`attendance` / `my_attendance` / `student_attendance` 到勤环形；`session_absence` 本次到课构成；`weak_knowledge` / `advice` / `my_progress` / `next_practice` 掌握度条形；`at_risk` 命中原因条形（一人可多条，不画环形以免总数被误读）；`class_scores` 各类平均分条形；`my_scores` 已评分百分比条形；`my_attempts` 对错环形 + 错题知识点条形；`knowledge_qa`、`clarify` 不出图。

### 16.5 实验学习上下文（v4）

可选 `lab_context={lesson_id?,document?,selected_component_id?}`。`lesson_id` 为实验目录中的12个标识之一，空串表示自由搭建；`document` 使用作品接口的 schema v1，最多128器件/512导线，逐项检查类型、位宽、单驱动、端口和存储内容。选中器件必须属于该文档。未知字段、客户端附加的成绩/仿真结果均400。整个请求最多256 KiB，超出413；其他鉴权、Origin、CSRF与时间范围约束沿用16.1。

`intent=lab_assistance` 可附 `steps[]`、`diagnostics[]{component_id,port,message}`、`references[]{title,url?}`、`retrieval_algorithm=qa-tfidf-v1`；`open_lab` 动作 payload 为 `{lesson_id}`，仅打开对应实验。无足够匹配时 `intent=clarify`。原理与步骤来自共享实验指导；器件资料引用现有 TI 数据手册，RAM/CPU 明确为教学模型。诊断仅报告提问快照中确定的悬空端口和直接控制输入，不执行电路、不读取他人作品、不返回成绩。

已发布知识检索每次先检查当前语料，按 SHA-256 内容版本复用现有不可变 TF-IDF 索引；变更/撤回后不使用旧内容。缓存只存课程语料索引，不存个人答案。前端问答由用户触发，切课/卸载取消请求；实验入口只消费一次，返回助手不会自动重复提问。
基础概念补充（2026-12-03）：本课已发布语料无匹配时，PC、IR、ALU、RAM/ROM、寄存器和CPU概念可检索平台基础资料；`matches`增加`source_type=platform_core,source=平台基础资料`，内部负数knowledge_id不代表本课知识点。课程权限先行校验，不读未发布语料；事实来源明确区分011与平台资料。纯知识/实验指导的`window=null`，统计仍使用原时间口径。

## 数字电路课堂展示补充（2026-12-03）

`GET /api/v1/courses/{course_id}/digital-presentation`：仅本课成员读取，返回`revision,active,teacher_id,updated_at,frame`；无展示时`revision=0,active=false,frame=null`。可传`after_revision`，相同时返回`unchanged=true`并省略frame。响应`Cache-Control: no-store`。

`PUT /api/v1/courses/{course_id}/digital-presentation`：本课教师、同源和CSRF校验。请求`{revision,active,frame?}`，开启/更新需frame，结束禁止frame。revision冲突409；非法快照400；最大256KiB。frame字段：`title,mode(lesson|free),lesson_id,step,document,tick,clock,values,memories`；document复用作品schema v1，values完整覆盖合法端口且符合位宽，memories仅包含每颗RAM的16个运行字节。服务端存展示快照，不执行客户端代码，不作为成绩。每课仅一条最新帧，开始/结束审计，普通帧不逐条审计。
