# SPEC-018 时序评测输入契约（罗浩铭 → 石佰合，TV-01 对齐）

本文锁定**教学模型的时序行为**并给出**可执行样例**，供石佰合的 worker / Logisim 向量适配对齐。
本轮不改 worker、不改评测后端、不改 APIC 字段结构；只明确口径、补可执行样例与回归。

## 0. 口径边界（先对齐，避免两套 CPU）

- **评测 CPU8** 的 `INSTR` 是**外部输入**：每个 step 由可信参考状态机给定指令字，逐步断言学生 `PC/ACC/IR/PHASE/Z/C/HALTED/ERROR`。学生的 PC 出错当拍即失败，且**不改变后续可信向量**。
- **课堂演示的 EXP-03**（`backend/engines/wiring.py` 的 `step()`）是**另一套口径**：内部 ROM 程序 `[LDI 3, ADDI 2, HALT]`，没有外部 `INSTR` 端口。禁止用演示状态机反推评测期望值，也禁止让评测复用该 ROM。
- 两份口径各司其职：演示用于课堂讲解，评测以黄金向量为准。本契约的唯一 oracle 是 `tests/fixtures/logisim/{reg8_seq,cpu8_seq}.txt`——它们由 `scripts/ci_grader_smoke.py` 用固定 JAR（SHA `6b368e89…`）实测通过。

## 1. 共同锁定的时序规则

| 项 | 锁定结论 | 依据 |
|---|---|---|
| 时钟端口 | 名称 `CLK`、1 位、**仅上升沿有效**；由引擎内部 `Clock` 元件提供。参考电路顶层的 `CLK` 引脚由 `strip_clock_pin()` 换成内部时钟源 | APIC §7、`models/grading.py:85` 禁 `CLK` 标签、`seed_demo_week11.py:711` |
| 端口位宽 | `INSTR[8]`、`D[8]`、`RESET(1)`、`EN(1)`；输出 `REG:Q[8]`，`CPU:PC[4]/ACC[8]/IR[8]/PHASE[2]/Z/C/HALTED/ERROR(1)` | `port_schemas` 见样例 JSON |
| `RESET` 行为 | 高有效、**同步采样**、优先级 `RESET > EN > D/INSTR`；`RESET=1` 时清零 `PC/ACC/IR/PHASE` 及控制位，忽略 `EN` 与数据 | `PRD §5/§7.1`、`wiring.py:_latch_sequential` |
| `EN` 行为 | `EN=0` 时保持所有时序状态、不取指（`PC/IR/PHASE` 不变）；`EN=1` 才推进 | `PRD §7.1` EN case、`cpu8_seq.txt` set2 |
| 输入设置 / 输出采样 | **输入先在 `CLK=0` 行稳定，`CLK=1` 行只变时钟**，传播稳定后采样输出。禁止在同一行同时改数据并采上升沿（引擎按列施加输入会早于数据更新采到边沿） | `reg8_seq.txt` 头注释、`APIC §7` |
| 连续 step 状态保留 | 一个 case 内的多个 step **共享时序状态**；向量层用 `<set>` 分组 + `seq` 递增表达，case 内不清零 | `engines/grading.py:write_vector_file`（`set=1,seq=step_no`） |
| case 间复位 | 每个 case 是**独立 sequence、新实例并从同步复位态开始**；不同 `<set>` 不共享状态 | `APIC §7`、`PRD §7.1`、`cpu8_seq.txt` 每组开头 `RESET=1` 两行 |
| 同向边沿补反向 | 两个同向边沿之间**必须显式插入反向边沿**，不隐式制造边沿；本样例的 `rising`/`falling` 已严格交替 | `models/grading.py:188`、`test_grading_worker.py:104` |
| `falling` 语义 | 下降沿**不锁存**，仅用于打断同向边沿、回到 `CLK=0` 稳定态；状态保持 | 黄金向量 CLK=0 行保持态、`PRD §5` |
| CPU 状态输出预期 | 每条指令 3 拍：`PHASE 1(取指锁存 IR/PC+1) → 2(译码/执行准备) → 0(写回 ACC/标志)`；`0xF0=HALT`、`0x70=非法`。JMP 在 EXECUTE 装载 PC；`PC` 错当拍失败且不改变后续可信 `INSTR` | `PRD §7.1` 逐拍表、`cpu8_seq.txt` |

## 2. 可执行样例位置（给石佰合直接用）

| 文件 | 内容 |
|---|---|
| `tests/fixtures/grading/timing_cases.json` | 由脚本生成的可执行样例：`port_schemas`、`clock_contract`、`correct.reg8`(4 例/4 组)、`correct.cpu8`(11 例/11 组)、`wrong_step_expectations`（中途错误变体 + 命中步） |
| `scripts/timing_vectors.py` | 唯一生成源：读黄金向量 → 转 APIC steps；`--check` 幂等自校验（组覆盖、边沿交替、错误变体命中步、rising 全输出断言） |
| `tests/fixtures/logisim/reg8_seq.txt` / `cpu8_seq.txt` | 逐步值的唯一 oracle（真实 JAR 实测） |
| `tests/test_timing_contract.py` | 7 项回归：组覆盖、全输出断言、边沿交替、中途 PC/寄存器/控制状态在**当拍**检出、逐步值回溯黄金向量、`INSTR` 外部输入 |

逐行映射规则（`to_steps()`）：黄金向量组内第 1 行 `clock_event=none`（输入稳定、断言初始态）；`CLK 0→1` 为 `rising`（断言上升沿后新状态）；`1→0` 为 `falling`（断言保持态）；每个 step 断言**全部输出位**。

生成 / 校验命令：

```bash
py -3.12 scripts/timing_vectors.py          # 重新生成 JSON
py -3.12 scripts/timing_vectors.py --check  # 只校验
py -3.12 -m unittest tests.test_timing_contract -v
```

## 3. 正确 / 错误样例说明

**正确样例**：`timing_cases.json` 的 `correct.cpu8` / `correct.reg8`，逐步值逐行来自黄金向量，每个 rising 步断言全部输出。CPU set1 是一条 22 步的复合序列：复位 → JMP(0x62) → LDI(0x13) → HALT(0xF0) → 停机后保持，中途 `PC/IR/PHASE/ACC/HALTED` 每拍都有断言。

**错误样例**：`wrong_step_expectations` 给出在**中途步**篡改输出的变体：

- CPU：第 6 步 `ACC +1`（本应 0→某值），`first_mismatch` 在第 6 步命中，早于序列末尾；
- REG：第 2 步 `Q +1`（装载值错），第 2 步命中。

回归另测了第 4 步 `PC+1`、第 4 步 `PHASE+1`，均**当拍**检出。目的：证明评测不能只看最终值——错误电路若中途 PC/寄存器/控制状态错，必须在出错那一拍就判失败。

> 注意：`wrong_step_expectations` 是给评测器做「逐步断言灵敏度」自测用的**篡改预期**，不是发给学生的答案。

## 4. 请石佰合确认 / 落地的 5 项（接口不变）

1. **`clock_event → CLK` 列映射**：取消 `engines/grading.py:write_vector_file()` 的 `UnsupportedClockEvent` 硬失败；`rising` 写 `CLK=1`、`falling`/`none` 写 `CLK=0`，列名 `CLK[1]`。用本样例的 `cpu8_seq.txt` 对照实测。
2. **采样拍对齐**：确认 `expected` 断言发生在施加边沿、传播稳定**之后**（与黄金向量行一致）；种子 `seed_demo_week11.py:CPU_CASES` 把断言放在 `falling` 行且只用 2 拍，与 `PRD §7.1`「断言在 rising 后、每条指令 3 拍」不符——建议以本样例为准，修种子数据（我可不改他人负责区，需在对齐后由你或组长处理）。
3. **case 间复位落地**：确认每个 `<set>` 是否等价于 Logisim 新实例并同步复位；若引擎不自动复位，需在适配层为每组开头插入 `RESET=1` 的复位边沿对。
4. **`falling` 判分含义**：确认下降沿不采样、仅打断同向边沿；本样例按此生成。
5. **TV-01 证据**：真实 JAR 跑通后，在 `specs/018-logisim-grading/tasks.md` 登记 JAR SHA、向量、原始输出与日志；我这边复核逐步预期与中途错误检出。

样例字段结构与 APIC §7 完全一致（`cases[].{label,visibility,group_code,steps[]}`、`steps[].{step_no,inputs,expected,clock_event}`），**无需新增或改名字段**。任何字段变更须先改 APIC/DBD/PRD 主文档，避免形成第二套接口。
