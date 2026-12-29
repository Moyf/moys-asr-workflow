import json
import unittest
from copy import deepcopy
from pathlib import Path

from maw.ai_task import create_ai_task, finish_ai_task, plan_ai_task

FIXTURE = json.loads((Path(__file__).parent / "fixtures/ai-task-cases.json").read_text(encoding="utf-8"))


class AiTaskTest(unittest.TestCase):
    def test_shared_contract(self):
        for case in FIXTURE["cases"]:
            with self.subTest(name=case["name"]):
                fields = {**FIXTURE["task"], **case["fields"]}
                candidates = case.get("candidates", [])
                before = deepcopy((fields, candidates))
                if "error" in case:
                    with self.assertRaisesRegex(ValueError, f"^{case['error']}$"):
                        plan_ai_task(fields, candidates)
                    if "candidates" not in case:
                        with self.assertRaisesRegex(ValueError, f"^{case['error']}$"):
                            create_ai_task(fields)
                    continue
                task = create_ai_task(fields)
                plan = plan_ai_task(task, candidates)
                self.assertEqual(plan, case["plan"])
                if "finishError" in case:
                    with self.assertRaisesRegex(ValueError, f"^{case['finishError']}$"):
                        finish_ai_task("batch", plan, case["appliedIds"])
                else:
                    self.assertEqual(finish_ai_task("batch", plan, case["appliedIds"]), case["receipt"])
                self.assertEqual(plan, case["plan"])
                self.assertEqual((fields, candidates), before)

    def test_minimal_copy_and_revalidation(self):
        fields = deepcopy(FIXTURE["task"])
        fields["prompt"] = "private"
        fields["targets"][0]["text"] = "字" * 4001
        task = create_ai_task(fields)
        fields["targets"][0].clear()
        self.assertEqual(task, {**FIXTURE["task"], "context": []})
        candidate = {"id": "x", "action": "replace_text", "target": task["targets"][0]}
        plan = plan_ai_task({**task, "acceptedIds": ["y"]}, [candidate])
        self.assertEqual(plan["acceptedIds"], ["x"])
        with self.assertRaisesRegex(ValueError, "^invalid_plan$"):
            finish_ai_task("batch", {**plan, "acceptedIds": ["y"]}, ["y"])
        with self.assertRaisesRegex(ValueError, "^invalid_id$"):
            finish_ai_task("", plan, [])
        with self.assertRaisesRegex(ValueError, "^duplicate_ref$"):
            plan_ai_task({**task, "context": task["targets"]}, [candidate])
