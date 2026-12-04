# SPEC-010C CP-4 实测记录（2026-12-01）

日期：2026-12-01。执行人：罗浩铭（AI 协助本地复核）。环境：Windows 11，Flask `127.0.0.1:5000` + Vite `127.0.0.1:5173`。主机未安装 Chrome/Chromium，本次使用两个独立 Edge profile 实例：教师 `Edg/158.0.4370.45`（CDP 9333）、学生 `Edg/158.0.4370.45`（CDP 9334）。因此这是双实例演示，不是 Chrome×Edge 双引擎验收。

代码版本：`origin/develop 606890c4b8e8d6ec6c35b861419f5785f62b5fc9` 上的 010C 修复已由组长核对；本地工作树 `c94e0236db2f2fa686df70ee2559ea1afc145e8e`。本目录仅新增证据，未提交。是否认定为「重点难点」由教师检查决定，本文只登记实测结果。

| 日期 | 执行人 | 输入/操作 | 预期 | 实际 | 结果 | 证据 |
|---|---|---|---|---|---|---|
| 2026-12-01 | 罗浩铭（AI 协助） | 教师 → 考勤与学情 → 连线统计 → 选择课程1 → 查询统计（日期留空，最近28天，结束日含当天） | 返回同一口径的应做人数、完成人数、完成率、提交次数及错误分布，并显示快照结果 | `应做人数 964；完成人数 4；完成率 0.41%；提交次数 10`；页面列出「连线统计错误分布」区块 | 通过（真实 UI） | [wiring-stats-snapshot.png](wiring-stats-snapshot.png) |
| 2026-12-01 | 罗浩铭（AI 协助） | 学生在独立 Edge 实例刷新后仍跟随同一 revision 1 演示会话 | 统计输入所依赖的演示/连线状态可由刷新恢复，不凭空换会话 | 学生页恢复 `第 1 步 · revision 1 · 进行中` | 通过（双实例） | [../spec-017/cp4-browsers/student-refresh-restore.png](../spec-017/cp4-browsers/student-refresh-restore.png) |

统计口径为 `wiring-analysis-v2` / `window_semantics=overlap`（实验时间窗与查询区间有交集即计入）。原始浏览器状态见 [../spec-007/cp4-browsers/facts.json](../spec-007/cp4-browsers/facts.json)。
