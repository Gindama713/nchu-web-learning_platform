# SPEC-004 CP-4 实测记录（2026-12-01）

日期：2026-12-01。执行人：罗浩铭（AI 协助本地复核）。环境：Windows 11，Flask `127.0.0.1:5000` + Vite `127.0.0.1:5173`。主机未安装 Chrome/Chromium，本次使用两个独立 Edge profile 实例：教师 `Edg/158.0.4370.45`（CDP 9333）、学生 `Edg/158.0.4370.45`（CDP 9334）。因此这是双实例演示，不是 Chrome×Edge 双引擎验收。

代码版本：`origin/develop 606890c4b8e8d6ec6c35b861419f5785f62b5fc9` 上的 004 修复已由组长核对；本地工作树 `c94e0236db2f2fa686df70ee2559ea1afc145e8e`。本目录仅新增证据，未提交。是否认定为「重点难点」由教师检查决定，本文只登记实测结果。

| 日期 | 执行人 | 输入/操作 | 预期 | 实际 | 结果 | 证据 |
|---|---|---|---|---|---|---|
| 2026-12-01 | 罗浩铭（AI 协助） | 教师登录 → 教学内容 → 备课单元，查看同课程已发布/已撤回单元及复制入口 | 备课单元模块可见，已发布与撤回状态不同，保留复制入口且不依赖原生 `window.prompt` | 页面显示「备课单元」、课程与任课教师字段、新建草稿表单；列表中可见「HTTP验收-备课单元 · 已撤回」及「复制」按钮，另有已发布版本条目 | 通过（真实 UI） | [preparation-published.png](preparation-published.png) |
| 2026-12-01 | 罗浩铭（AI 协助） | 由该教师课程继续进入实验与演示，教师单步、学生独立实例跟随 | 备课发布后的课程上下文可用于后续演示联动 | 学生页与教师页同时显示 `第 1 步 · revision 1 · 进行中` | 通过（双实例） | [../spec-007/cp4-browsers/student-follow.png](../spec-007/cp4-browsers/student-follow.png) |

汇报口径提醒：本轮证据不涉及 015；先修图谱入口是 `knowledge-graph-view.js`，`graph-view.js` 不在主干也未挂载，汇报时不要写反。完整浏览器状态与冲突响应见 [../spec-007/cp4-browsers/facts.json](../spec-007/cp4-browsers/facts.json)。
