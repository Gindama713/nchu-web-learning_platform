# SPEC-017 CP-4 实测记录（2026-12-01）

日期：2026-12-01。执行人：罗浩铭（AI 协助本地复核）。环境：Windows 11，Flask `127.0.0.1:5000` + Vite `127.0.0.1:5173`。主机未安装 Chrome/Chromium，本次使用两个独立 Edge profile 实例：教师 `Edg/158.0.4370.45`（CDP 9333）、学生 `Edg/158.0.4370.45`（CDP 9334）。因此这是双实例演示，不是 Chrome×Edge 双引擎验收。

代码版本：`origin/develop 606890c4b8e8d6ec6c35b861419f5785f62b5fc9` 上的 017 修复已由组长核对；本地工作树 `c94e0236db2f2fa686df70ee2559ea1afc145e8e`。本目录仅新增证据，未提交。是否认定为「重点难点」由教师检查决定，本文只登记实测结果。

| 日期 | 执行人 | 输入/操作 | 预期 | 实际 | 结果 | 证据 |
|---|---|---|---|---|---|---|
| 2026-12-01 | 罗浩铭（AI 协助） | 学生页 `Page.reload()` → 重新选同一课程 → 等待自动跟随 | 刷新后仍恢复到同一进行中的会话，步骤与 revision 不变 | `第 1 步 · revision 1 · 进行中`，与刷新前一致 | 通过（真实 UI） | [student-refresh-restore.png](student-refresh-restore.png) |
| 2026-12-01 | 罗浩铭（AI 协助） | 教师标签A从 revision 1 单步到 revision 2；教师标签B保留旧 revision 1 并提交「单步」 | 旧 revision 应被拒绝并提示同步；服务端返回 409 `REVISION_CONFLICT` | UI 显示「演示已被推进（当前第 ? 步），正在同步最新状态」并同步到 revision 2；同会话旧 revision 1 的 HTTP 请求实测 `409 / REVISION_CONFLICT / current=2, provided=1` | 通过（UI + HTTP） | [revision-conflict.png](revision-conflict.png) |

说明：为保留旧 revision，教师标签B模拟后台标签（`document.hidden=true`）以停止 4 秒轮询；这是真实浏览器中的后台标签语义，不是伪造后端响应。逐步状态与原始冲突响应见 [facts.json](../spec-007/cp4-browsers/facts.json)。
