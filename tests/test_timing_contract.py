"""SPEC-018 时序评测输入契约回归（罗浩铭 ↔ 石佰合 TV-01 对齐）。

覆盖：
- 黄金向量 → APIC steps 的转换与组覆盖（发布前置）；
- 逐步断言能发现中途 PC / 寄存器 / 控制状态错误（不是只看最终值）；
- APIC 第7节 steps 契约：CLK 禁止、同向边沿插反向、expected 全输出位。
"""
import json
import unittest
from pathlib import Path

from backend.models.grading import template_for, validate_cases
from scripts.timing_vectors import (
    CPU_INPUTS,
    CPU_OUTPUTS,
    OUT,
    REG_INPUTS,
    REG_OUTPUTS,
    first_mismatch,
    mutate,
    parse_vector,
    to_steps,
)

FIXTURES = Path(__file__).resolve().parent / "fixtures"


class TimingContractTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.payload = json.loads(OUT.read_text(encoding="utf-8"))

    def test_golden_vectors_parse_into_all_scoring_groups(self):
        """REG8/CPU8 样例覆盖各自评分模板全组，教师套用后能发起验证。"""
        for kind, experiment in (("reg8", "EXP-02"), ("cpu8", "EXP-04")):
            groups, _ = template_for(experiment)
            cases = self.payload["correct"][kind]
            validate_cases(cases, groups, self.payload["port_schemas"][kind.upper()])
            self.assertEqual({c["group_code"] for c in cases}, set(groups), kind)

    def test_rising_steps_assert_every_output_bit(self):
        """不能把无关位默认套用到所有输出：每个 rising 逐步断言全部输出。"""
        for kind in ("reg8", "cpu8"):
            outputs = set(self.payload["port_schemas"][kind.upper()]["outputs"])
            for case in self.payload["correct"][kind]:
                rising = [s for s in case["steps"] if s["clock_event"] == "rising"]
                self.assertTrue(rising, f"{case['label']} 无 rising 步")
                for step in rising:
                    self.assertEqual(set(step["expected"]), outputs, case["label"])

    def test_clock_event_alternates_and_inputs_forbid_clk(self):
        """同向边沿必须插反向；inputs 禁止 CLK（保留标签）。"""
        for kind in ("reg8", "cpu8"):
            for case in self.payload["correct"][kind]:
                last = None
                for step in case["steps"]:
                    self.assertNotIn("CLK", {k.upper() for k in step["inputs"]})
                    event = step["clock_event"]
                    self.assertIn(event, ("none", "rising", "falling"))
                    if event != "none":
                        self.assertNotEqual(last, event, case["label"])
                        last = event

    def test_midstream_pc_error_is_detected_at_exact_step(self):
        """CPU 中途 PC 偏差必须在当拍被发现，而不是等到最终 ACC。"""
        case = self.payload["correct"]["cpu8"][0]
        mutated = mutate(case["steps"], 3, "PC", 1)
        hit = first_mismatch(case["steps"], mutated)
        self.assertEqual(hit, 4, "第 4 步 PC 被篡改应在当步命中")
        # 断言确实不是最后一步才暴露。
        self.assertLess(hit, len(case["steps"]))

    def test_midstream_register_and_control_error_detected(self):
        """REG 装载值与 CPU PHASE 控制状态偏差都能当拍检出。"""
        reg = self.payload["correct"]["reg8"][0]
        reg_wrong = mutate(reg["steps"], 1, "Q", 1)
        self.assertEqual(first_mismatch(reg["steps"], reg_wrong), 2)

        cpu = self.payload["correct"]["cpu8"][0]
        phase_wrong = mutate(cpu["steps"], 3, "PHASE", 1)
        self.assertEqual(first_mismatch(cpu["steps"], phase_wrong), 4)

    def test_expected_vectors_trace_back_to_golden_files(self):
        """生成的 steps 逐步值必须与黄金向量逐行一致（单一 oracle，不自造口径）。"""
        reg = parse_vector(FIXTURES / "logisim" / "reg8_seq.txt", REG_INPUTS, REG_OUTPUTS)
        cpu = parse_vector(FIXTURES / "logisim" / "cpu8_seq.txt", CPU_INPUTS, CPU_OUTPUTS)
        for golden, kind in ((reg, "reg8"), (cpu, "cpu8")):
            generated = self.payload["correct"][kind][:len(golden)]
            for (set_no, rows), case in zip(golden, generated):
                steps = to_steps(rows)
                self.assertEqual([s["expected"] for s in steps],
                                 [s["expected"] for s in case["steps"]],
                                 f"{kind} set{set_no} 逐步值与黄金向量不一致")

    def test_cpu_instr_is_external_input_not_demo_rom(self):
        """评测 CPU8 的 INSTR 是外部输入；不能在 steps.inputs 里缺失或被演示 ROM 取代。"""
        for case in self.payload["correct"]["cpu8"]:
            for step in case["steps"]:
                self.assertIn("INSTR", step["inputs"], case["label"])
        self.assertEqual(set(self.payload["port_schemas"]["CPU8"]["inputs"]), {"RESET", "EN", "INSTR"})


if __name__ == "__main__":
    unittest.main()
