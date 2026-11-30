import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "tools/2water-queue.py"
SPEC = importlib.util.spec_from_file_location("intake_queue", SCRIPT)
queue = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(queue)


def record(id_, created="2026-11-26T00:00:00Z", **changes):
    row = {
        "$id": id_, "$revision": "1", "状态": queue.WAITING, "创建时间": created,
        "request_title": "设备报修", "business_request": "登记报修并结案",
        "acceptance_criteria": "报修、分配、结案各完成一次",
        "target_url": queue.DEVELOPMENT + "/k/#/space/36", "access_handoff": "已核验",
        "request_owner": [{"code": "operator"}], "acceptance_owner": [{"code": "operator"}],
        "执行者": [{"code": "operator"}], "acceptance_status": "待确认",
    }
    row.update(changes)
    return queue.normalize({key: {"value": value} for key, value in row.items()})


class Tenant:
    def __init__(self, *records):
        self.rows = {row["$id"]: row for row in records}
        self.writes = []
        self.lose_reply = False
        self.space_name = "开发测试"
        self.space_private = True

    def records(self):
        return [copy.deepcopy(row) for row in self.rows.values() if row["状态"] != queue.DONE]

    def record(self, id_):
        return copy.deepcopy(self.rows[id_])

    def space(self, id_):
        return {"id": id_, "name": self.space_name, "private": self.space_private, "guest": False,
                "app_creation": "ADMIN", "thread": "12"}

    def login(self, origin):
        return "operator", "fake-password", "fake-header"

    def request(self, origin, endpoint, params=None, body=None):
        if body is None:
            if (origin, endpoint) == (queue.DEVELOPMENT, "apps"):
                return {"apps": []}
            assert (origin, endpoint) == (queue.DEVELOPMENT, "app")
            return {"appId": params["id"], "spaceId": "36"}
        assert origin == queue.SOURCE
        row = self.rows[str(body["id"])]
        assert row["$revision"] == str(body["revision"])
        self.writes.append(body)
        if endpoint == "record/status":
            row["状态"] = next(action[2] for action in queue.ACTIONS.values() if action[0] == body["action"])
        else:
            row.update({key: field["value"] for key, field in body["record"].items()})
        row["$revision"] = str(int(row["$revision"]) + 1)
        if self.lose_reply:
            raise queue.QueueError("Lost reply after apply")
        return {"revision": row["$revision"]}


class IntakeQueueTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.state = Path(temporary.name)
        self.tenant = Tenant(record("9"), record("4", "2026-11-26T01:00:00Z"), record("2", target_url=None))
        self.worker = queue.Worker(self.tenant, self.state, lock_fd=0)

    def evidence(self, id_, name, payload):
        directory = self.state / id_
        directory.mkdir(exist_ok=True)
        data = json.dumps(payload).encode()
        (directory / name).write_bytes(data)
        return hashlib.sha256(data).hexdigest()

    def plan_args(self, id_="9", space="36", new_name=None):
        revision = self.tenant.record(id_)["$revision"]
        name = f"preview-{revision}.json"
        digest = self.evidence(id_, name, {
            "record_key": queue.PREFIX + id_, "source_revision": revision, "target_origin": queue.DEVELOPMENT,
            "target_space": space, "authorization": "recorded owner approval", "changes": ["new test app"],
            "verification": ["run acceptance"], "recovery": ["verify persisted App IDs"],
            "new_space_name": new_name,
        })
        return {"id": id_, "revision": revision, "space": space, "preview": name,
                "preview_sha256": digest, "new_space_name": new_name}

    def test_readonly_discovery_sort_pending_and_second_run(self):
        self.assertEqual([row["$id"] for row in queue.Worker(self.tenant, self.state).scan()["records"]], ["2", "9", "4"])
        self.assertFalse((self.state / "queue.json").exists())
        first = self.worker.scan()["records"]
        self.assertEqual([row["state"] for row in first], ["pending", "seen", "seen"])
        self.assertFalse(any(row["known"] for row in first))
        self.worker.defer({"id": "4", "revision": "1", "reason": "授权待核实"})
        second = queue.Worker(self.tenant, self.state, lock_fd=0).scan()["records"]
        self.assertTrue(all(row["known"] for row in second))
        self.assertEqual(len(json.loads((self.state / "queue.json").read_text())["tickets"]), 3)
        self.assertIn("授权待核实", second[2]["missing"])
        self.assertFalse(self.tenant.writes)

    def test_resumes_one_claim_across_runs_and_refuses_other_space(self):
        with self.assertRaisesRegex(queue.QueueError, "another Space"):
            self.worker.reserve(self.plan_args(space="37"))
        self.worker.reserve(self.plan_args())
        resumed = queue.Worker(self.tenant, self.state, lock_fd=0)
        self.assertEqual(resumed.scan()["active"], [queue.PREFIX + "9"])
        with self.assertRaisesRegex(queue.QueueError, "One record"):
            resumed.reserve(self.plan_args("4"))
        self.tenant.rows["9"]["$revision"] = "2"
        with self.assertRaisesRegex(queue.QueueError, "Source changed"):
            resumed.native({**self.plan_args(), "revision": "1", "action": "start"})
        self.assertFalse(self.tenant.writes)

    def test_lost_response_is_reconciled_without_repeating_start(self):
        self.worker.reserve(self.plan_args())
        self.tenant.lose_reply = True
        with self.assertRaisesRegex(queue.QueueError, "Lost reply"):
            self.worker.native({**self.plan_args(), "action": "start"})
        resumed = queue.Worker(self.tenant, self.state, lock_fd=0)
        self.assertEqual(self.tenant.record("9")["状态"], queue.MAKING)
        with self.assertRaisesRegex(queue.QueueError, "actual source status"):
            resumed.native({**self.plan_args(), "action": "start"})
        self.evidence("9", "recovered.json", {"actual_status": queue.MAKING})
        resumed.checked({"id": "9", "revision": "2", "step": "intake-start-1",
                         "result": "applied", "evidence": "recovered.json"})
        self.assertEqual(len(self.tenant.writes), 1)
        self.assertEqual(resumed.tickets[queue.PREFIX + "9"]["steps"]["intake-start-1"]["state"], "applied")

    def test_native_delivery_requires_real_url_and_customer_answer(self):
        self.worker.reserve(self.plan_args())
        self.worker.native({**self.plan_args(), "action": "start"})
        url = queue.DEVELOPMENT + "/k/901/"
        self.evidence("9", "acceptance.json", {"record_key": queue.PREFIX + "9", "url": url,
                                             "result": "passed", "checks": ["report to close"]})
        self.worker.native({**self.plan_args(), "action": "writeback", "url": url, "notes": "验收通过的交付入口",
                            "acceptance_evidence": "acceptance.json"})
        self.worker.native({**self.plan_args(), "action": "send"})
        with self.assertRaisesRegex(queue.QueueError, "no accepted customer response"):
            self.worker.native({**self.plan_args(), "action": "confirm"})
        self.tenant.rows["9"].update({"acceptance_status": "通过", "acceptance_feedback": "客户已确认", "$revision": "5"})
        result = self.worker.native({**self.plan_args(), "action": "confirm"})
        self.assertEqual(result["status"], queue.DONE)
        self.assertEqual(self.worker.active(), [])
        with self.assertRaisesRegex(queue.QueueError, "One record"):
            self.worker.reserve(self.plan_args("4"))
        self.assertEqual(len(self.tenant.writes), 4)

    def test_new_space_binds_only_after_private_space_readback(self):
        self.tenant.rows["9"]["target_url"] = queue.DEVELOPMENT + "/"
        name = "设备报修 [2water 617-9]"
        first = self.plan_args(space=None, new_name=name)
        self.worker.reserve(first)
        self.worker.native({**first, "action": "start"})
        plan = self.plan_args(space=None, new_name=name)
        self.worker.prepare({**plan, "step": "create-space"})
        resumed = queue.Worker(self.tenant, self.state, lock_fd=0)
        with self.assertRaisesRegex(queue.QueueError, "Reconcile"):
            resumed.prepare({**plan, "step": "create-space"})
        self.evidence("9", "space-readback.json", {"actual_space": "36"})
        checked = {"id": "9", "revision": "2", "step": "create-space",
                   "result": "applied", "evidence": "space-readback.json", "space": "36"}
        self.tenant.space_name = name
        self.tenant.space_private = False
        with self.assertRaisesRegex(queue.QueueError, "designated private Space"):
            resumed.checked(checked)
        self.tenant.space_private = True
        resumed.checked(checked)
        self.assertEqual(resumed.tickets[queue.PREFIX + "9"]["target"]["space"], "36")
        with self.assertRaisesRegex(queue.QueueError, "already bound"):
            resumed.prepare({**plan, "step": "create-space"})

    def test_separate_worker_process_cannot_overlap(self):
        code = (
            "import importlib.util, pathlib, sys; "
            "spec = importlib.util.spec_from_file_location('queue', sys.argv[1]); "
            "module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module); "
            "module.session(module.Kintone(), pathlib.Path(sys.argv[2]))"
        )
        argv = [sys.executable, "-c", code, str(SCRIPT), str(self.state)]
        with subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as first:
            self.assertEqual(json.loads(first.stdout.readline())["status"], "locked")
            second = subprocess.run(argv, input="", capture_output=True, text=True, check=True, timeout=5)
            self.assertEqual(json.loads(second.stdout)["status"], "busy")
            first.communicate('{"op":"exit"}\n', timeout=5)
        third = subprocess.run(argv, input="", capture_output=True, text=True, check=True, timeout=5)
        self.assertEqual(json.loads(third.stdout)["status"], "locked")


if __name__ == "__main__":
    unittest.main()
