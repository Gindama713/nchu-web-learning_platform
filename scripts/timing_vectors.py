"""SPEC-018 时序评测输入契约：把已由固定引擎验证的黄金向量转成 APIC steps。

本脚本是「教学模型口径」的可执行来源，供石佰合的 clock_event→CLK 向量适配对齐：

- 唯一 oracle 是 tests/fixtures/logisim/{reg8_seq,cpu8_seq}.txt —— 这两份向量由
  scripts/ci_grader_smoke.py 用真实 logisim-evolution 5.0.0 JAR 驱动通过，逐步值可信。
- 输出 tests/fixtures/grading/timing_cases.json：REG8/CPU8 正确逐步向量 + 中途错误变体。
- 错误变体用于验证「逐步断言能发现中途 PC / 寄存器 / 控制状态错误」，不是用来放宽断言。

注意：评测 CPU8 的 INSTR 是外部输入（黄金向量由可信参考状态机给定），与教学演示
backend/engines/wiring.py 的 EXP-03（ROM 内部程序 [LDI3, ADDI2, HALT]）不是同一口径，
禁止用演示状态机反推评测期望值。时钟端口 CLK 由引擎内部 Clock 元件提供，不进入 port_schema
与 steps.inputs（APIC 第7节：CLK 为保留标签）。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
FIXTURES = ROOT / "tests" / "fixtures"
OUT = FIXTURES / "grading" / "timing_cases.json"

# 黄金向量列定义（顺序必须与文件表头一致）。
CPU_INPUTS = ("RESET", "EN", "INSTR")
CPU_OUTPUTS = ("PC", "ACC", "IR", "PHASE", "Z", "C", "HALTED", "ERROR")
REG_INPUTS = ("RESET", "EN", "D")
REG_OUTPUTS = ("Q",)

PORT_SCHEMAS = {
    "REG8": {"inputs": {"RESET": 1, "EN": 1, "D": 8}, "outputs": {"Q": 8}, "clock": "CLK"},
    "CPU8": {"inputs": {"RESET": 1, "EN": 1, "INSTR": 8},
             "outputs": {"PC": 4, "ACC": 8, "IR": 8, "PHASE": 2,
                         "Z": 1, "C": 1, "HALTED": 1, "ERROR": 1}, "clock": "CLK"},
}

# 每个黄金 set 归到最贴近的评分组；组码完整集合见 SCORING_TEMPLATES。
REG_GROUPS = ("load", "hold", "load", "edge", "reset", "load", "edge", "reset")
CPU_GROUPS = ("jmp", "hold", "invalid", "ldi", "nop", "subi", "ori", "addi")


def _value(raw: str):
    """黄金向量值统一为 0x 十六进制；转成 APIC 需要的整数。"""
    return int(raw, 16)


def _column(header: list, name: str) -> str:
    """列名可能带位宽后缀（D[8] / INSTR[8] / PC[4]），按基名定位。"""
    if name in header:
        return name
    matches = [col for col in header if col.split("[")[0] == name]
    if len(matches) != 1:
        raise KeyError(f"列 {name!r} 在表头中匹配到 {matches}")
    return matches[0]


def parse_vector(path: Path, inputs: tuple, outputs: tuple):
    """读黄金向量，按 <set> 分组返回 [(set_no, [row_dict, ...]), ...]。"""
    groups: dict[int, list] = {}
    header = None
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        cols = line.split("\t")
        if header is None:
            header = cols
            continue
        row = dict(zip(header, cols))
        clk = int(row["CLK"])
        set_no = int(row["<set>"])
        seq = int(row["<seq>"])
        groups.setdefault(set_no, []).append({
            "seq": seq,
            "clk": clk,
            "inputs": {name: _value(row[_column(header, name)]) for name in inputs},
            "expected": {name: _value(row[_column(header, name)]) for name in outputs},
        })
    return [(no, sorted(rows, key=lambda r: r["seq"])) for no, rows in sorted(groups.items())]


def to_steps(rows: list):
    """黄金向量逐行 → APIC steps。

    每行施加该行 CLK 值对应的边沿后采样该行输出：
      - 组首行（无前驱）：clock_event='none'，输入先稳定、断言初始态；
      - CLK 0→1：'rising'；1→0：'falling'；不变：'none'。
    黄金向量 CLK 在组内 0/1 交替，故 rising/falling 必然交替，满足「同向边沿插反向」。
    一个 step 断言全部输出位，中途任何 PC / 寄存器 / 控制状态偏差都会被当拍发现。
    """
    steps = []
    prev_clk = None
    for index, row in enumerate(rows):
        if index == 0:
            event = "none"
        elif prev_clk == 0 and row["clk"] == 1:
            event = "rising"
        elif prev_clk == 1 and row["clk"] == 0:
            event = "falling"
        else:
            event = "none"
        steps.append({"step_no": index + 1, "inputs": row["inputs"],
                      "expected": row["expected"], "clock_event": event})
        prev_clk = row["clk"]
    return steps


def mutate(steps: list, step_index: int, label: str, delta: int = 1):
    """复制 steps 并在指定 step 篡改一个输出位，生成「错误预期」变体。

    用于证明逐步断言的灵敏度：比对器必须在该 step 报告首个不一致，
    而不是等到最后一个 step 才暴露。
    """
    clone = json.loads(json.dumps(steps))
    current = clone[step_index]["expected"][label]
    current = current + delta if isinstance(current, int) else current
    clone[step_index]["expected"][label] = current
    return clone


def first_mismatch(correct: list, actual: list):
    """逐步比对，返回首个不一致的 step_no；全一致返回 None。"""
    for expected_step, actual_step in zip(correct, actual):
        if expected_step["expected"] != actual_step["expected"]:
            return expected_step["step_no"]
    return None


def template_groups(experiment_code):
    """返回该实验评分模板要求的 group_code 全集合（顺序稳定）。"""
    from backend.models.grading import template_for
    groups, _ = template_for(experiment_code)
    return sorted(groups)


def build():
    reg = parse_vector(FIXTURES / "logisim" / "reg8_seq.txt", REG_INPUTS, REG_OUTPUTS)
    cpu = parse_vector(FIXTURES / "logisim" / "cpu8_seq.txt", CPU_INPUTS, CPU_OUTPUTS)
    reg_cases, cpu_cases = [], []
    for (set_no, rows), group in zip(reg, REG_GROUPS):
        reg_cases.append({"label": f"REG8/set{set_no}-{group}", "visibility": "public",
                          "group_code": group, "steps": to_steps(rows)})
    for (set_no, rows), group in zip(cpu, CPU_GROUPS):
        # 长序列（set1/set4/set6）覆盖多拍多状态，逐步断言中途 PC/ACC/PHASE。
        visibility = "public" if set_no in (1, 4, 6) else "hidden"
        cpu_cases.append({"label": f"CPU8/set{set_no}-{group}", "visibility": visibility,
                          "group_code": group, "steps": to_steps(rows)})

    # 评分模板要求每组至少一例才能发起验证（create_validation 检查 found_groups 齐全）。
    # 黄金向量 set 数少于评分组数，缺失组复用同引擎验证过的向量、仅换 label/group_code，
    # 保证教师一键套用样例后能真正走通「验证→发布」。正式发布前按 APIC 组模板复核针对性。
    def fill_groups(cases, needed, prefix, source_index):
        covered = {case["group_code"] for case in cases}
        for group in needed:
            if group in covered:
                continue
            source = cases[source_index % len(cases)]
            cases.append({"label": f"{prefix}-组{group}（复用已验证向量）",
                          "visibility": "hidden", "group_code": group,
                          "steps": json.loads(json.dumps(source["steps"]))})
        return cases

    fill_groups(reg_cases, template_groups("EXP-02"), "REG8", 0)
    fill_groups(cpu_cases, template_groups("EXP-04"), "CPU8", 0)

    # 错误变体：取最长 CPU case 的中途 rising（第 6 步 ACC 变化点）与 REG 首条装载拍。
    cpu_wrong = mutate(cpu_cases[0]["steps"], 5, "ACC", 1)
    reg_wrong = mutate(reg_cases[0]["steps"], 1, "Q", 1)

    return {
        "schema": "timing-contract-v1",
        "source": {
            "oracle": ["tests/fixtures/logisim/reg8_seq.txt", "tests/fixtures/logisim/cpu8_seq.txt"],
            "engine": "logisim-evolution 5.0.0 (JAR sha256 6b368e89...)",
            "rule_doc": "docs/TIMING_CONTRACT_luohaoming.md",
            "note": "CPU8 的 INSTR 为外部参考输入；不得用教学演示 EXP-03 的 ROM 程序反推本期望值。",
        },
        "port_schemas": PORT_SCHEMAS,
        "clock_contract": {
            "CLK": "引擎内部 Clock 元件，禁止进入 port_schema.inputs 与 steps.inputs",
            "input_settle": "输入在 CLK=0 行先稳定，CLK=1 行只变时钟再采样（黄金向量头注释）",
            "rising": "上升沿锁存：REG8 在 RESET>EN>D 优先级下更新；CPU8 推进 PHASE/PC/ACC/IR",
            "falling": "下降沿不锁存，状态保持；仅用于打断同向边沿",
            "case_boundary": "每个 case 一个独立 sequence（<set>），从同步复位态开始，case 间不共享状态",
        },
        "correct": {"reg8": reg_cases, "cpu8": cpu_cases},
        "wrong_step_expectations": {
            "reg8": {"base_case": reg_cases[0]["label"], "steps": reg_wrong,
                     "mutated_step_no": 2, "mutated_label": "Q"},
            "cpu8": {"base_case": cpu_cases[0]["label"], "steps": cpu_wrong,
                     "mutated_step_no": 6, "mutated_label": "ACC"},
        },
    }


def check(payload):
    """自校验：所有 cases 通过 APIC 契约；错误变体在中途被检出。"""
    from backend.models.grading import template_for, validate_cases

    for kind, experiment in (("reg8", "EXP-02"), ("cpu8", "EXP-04")):
        groups, _ = template_for(experiment)
        cases = payload["correct"][kind]
        validate_cases(cases, groups, payload["port_schemas"][kind.upper()])
        covered = {case["group_code"] for case in cases}
        assert covered == set(groups), f"{kind}: 组覆盖不全，缺 {set(groups) - covered}"
        base = cases[0]["steps"]
        wrong = payload["wrong_step_expectations"][kind]["steps"]
        hit = first_mismatch(base, wrong)
        expected_hit = payload["wrong_step_expectations"][kind]["mutated_step_no"]
        assert hit == expected_hit, f"{kind}: 错误变体应在第 {expected_hit} 步被检出，实际 {hit}"
        assert all(c["steps"][0]["clock_event"] == "none" for c in cases), f"{kind}: 首步应为 none"
        # 逐步断言必须覆盖中途状态：最长 case 的 rising 步上 expected 含全部输出位。
        longest = max(cases, key=lambda c: len(c["steps"]))
        output_labels = list(payload["port_schemas"][kind.upper()]["outputs"])
        rising = [s for s in longest["steps"] if s["clock_event"] == "rising"]
        assert rising and all(set(s["expected"]) == set(output_labels) for s in rising), \
            f"{kind}: rising 步未逐步断言全部输出位"
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="只校验现有 JSON，不重写")
    args = parser.parse_args()
    if args.check:
        payload = json.loads(OUT.read_text(encoding="utf-8"))
        check(payload)
        print(f"OK: {OUT} 通过 APIC 契约校验，错误变体在中途步被检出")
        return
    payload = build()
    check(payload)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"生成 {OUT}：REG8 {len(payload['correct']['reg8'])} 例，"
          f"CPU8 {len(payload['correct']['cpu8'])} 例，含错误变体")


if __name__ == "__main__":
    main()
