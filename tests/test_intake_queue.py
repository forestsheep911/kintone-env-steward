from concurrent.futures import ThreadPoolExecutor
import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from threading import Barrier
import unittest
from unittest.mock import patch


REPOSITORY = Path(__file__).resolve().parents[1]
WRAPPER = Path("tools/2water-queue.py")
PACKAGED_ENTRY = Path("plugins/kintone-env-steward/skills/kintone-intake-operator/scripts/intake_queue.py")
SCRIPT = REPOSITORY / PACKAGED_ENTRY
SPEC = importlib.util.spec_from_file_location("intake_queue", SCRIPT)
queue = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(queue)


class SnapshotTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.workspace = Path(folder.name).resolve()
        for marker in (WRAPPER, Path("docs/2water-queue.md")):
            path = self.workspace / marker
            path.parent.mkdir(parents=True, exist_ok=True)
            path.touch()
        self.stage_dir = self.workspace / queue.STATE_DIRECTORY / "58" / "snapshots"
        self.before = b'{"revision":"10","count":4}\n'
        self.after = b'{"revision":"11","count":5}\n'

    def test_cli_keeps_the_original_baseline_and_accepts_a_distinct_final_stage(self):
        argv = [sys.executable, str(SCRIPT), "snapshot", "--workspace", str(self.workspace), "--id", "58"]

        def run(stage, content):
            return subprocess.run([*argv, "--stage", stage], input=content, capture_output=True, timeout=6)

        first = run("source-before", self.before)
        self.assertEqual(first.returncode, 0, first.stderr)
        receipt = json.loads(first.stdout)
        self.assertEqual(receipt["status"], "saved")
        self.assertEqual(receipt["record_key"], f"{queue.PREFIX}58")
        self.assertEqual(receipt["path"], (self.stage_dir / "source-before.json").relative_to(self.workspace).as_posix())
        self.assertEqual(receipt["sha256"], hashlib.sha256(self.before).hexdigest())
        retry = run("source-before", self.before)
        self.assertEqual(retry.returncode, 0, retry.stderr)
        self.assertEqual(json.loads(retry.stdout)["status"], "already_saved")
        conflict = run("source-before", self.after)
        self.assertEqual(conflict.returncode, 1)
        self.assertIn("already exists with different content", json.loads(conflict.stdout)["error"])
        self.assertEqual(run("source-after", self.after).returncode, 0)
        self.assertEqual((self.stage_dir / "source-before.json").read_bytes(), self.before)
        self.assertEqual((self.stage_dir / "source-after.json").read_bytes(), self.after)
        self.assertEqual({path.name for path in self.stage_dir.iterdir()}, {"source-before.json", "source-after.json"})

    def test_different_concurrent_payloads_cannot_replace_each_other(self):
        start = Barrier(2)

        def save(content):
            start.wait(timeout=5)
            try:
                return queue.save_snapshot(self.workspace, "58", "import-initial", content)["status"]
            except queue.QueueError as error:
                return str(error)

        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(save, (self.before, self.after)))

        self.assertEqual(results.count("saved"), 1)
        self.assertIn("already exists with different content", next(result for result in results if result != "saved"))
        first = (self.before, self.after)[results.index("saved")]
        self.assertEqual((self.stage_dir / "import-initial.json").read_bytes(), first)

    def test_invalid_paths_and_payloads_do_not_create_stage_files(self):
        for id_, stage, payload in (
            ("../58", "source-before", self.before),
            ("58", "../source-before", self.before),
            ("58", "source-before", b"not JSON"),
            ("58", "source-before", b"null"),
        ):
            with self.subTest(id=id_, stage=stage, payload=payload):
                with self.assertRaises(queue.QueueError):
                    queue.save_snapshot(self.workspace, id_, stage, payload)
        self.assertFalse(self.stage_dir.exists())
        self.stage_dir.parent.mkdir(parents=True)
        elsewhere = self.workspace / "elsewhere"
        elsewhere.mkdir()
        self.stage_dir.symlink_to(elsewhere, target_is_directory=True)
        with self.assertRaisesRegex(queue.QueueError, "without redirects"):
            queue.save_snapshot(self.workspace, "58", "source-before", self.before)
        self.assertEqual(list(elsewhere.iterdir()), [])


class CredentialSelectionTest(unittest.TestCase):
    def test_azure_profile_uses_explicit_value_or_default(self):
        secret = {"baseUrl": queue.SOURCE, "username": "synthetic", "password": "synthetic"}
        result = subprocess.CompletedProcess([], 0, stdout=json.dumps(json.dumps(secret)).encode())
        cases = (
            ({"AZURE_CONFIG_DIR": "/synthetic/profile"}, "/synthetic/profile"),
            ({}, str(Path.home() / ".azure-boccaro")),
        )
        for config, expected in cases:
            with self.subTest(config=config):
                with (
                    patch.dict(queue.os.environ, config, clear=True),
                    patch.object(queue.shutil, "which", return_value="az"),
                    patch.object(queue.subprocess, "run", return_value=result) as run,
                ):
                    queue.Kintone().login(queue.SOURCE)
                self.assertEqual(run.call_args.kwargs["env"]["AZURE_CONFIG_DIR"], expected)

    def test_directory_request_uses_only_the_bound_delivery_origin_and_exact_code(self):
        api = queue.Kintone()
        with patch.object(api, "_request", return_value={"users": []}) as request:
            self.assertEqual(api.lookup_user(queue.DEVELOPMENT, "test@example.com"), [])
            with self.assertRaisesRegex(queue.QueueError, "bound delivery environment"):
                api.lookup_user(queue.SOURCE, "test@example.com")
        request.assert_called_once_with(queue.DEVELOPMENT, "/v1", "users", {"codes[0]": "test@example.com"})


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
        self.space_reads = []

    def records(self):
        return [copy.deepcopy(row) for row in self.rows.values() if row["状态"] != queue.DONE]

    def record(self, id_):
        return copy.deepcopy(self.rows[id_])

    def source(self):
        pass

    def space(self, id_, origin=queue.DEVELOPMENT):
        self.space_reads.append((origin, id_))
        return {"id": id_, "name": self.space_name, "private": self.space_private, "guest": False,
                "app_creation": "ADMIN", "thread": "12"}

    def login(self, origin):
        return "operator", "fake-password", "fake-header"

    def redact(self, message):
        return message.replace("fake-password", "[redacted]")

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
        self.worker = queue.Worker(self.tenant, self.state, lock_fd=0, workspace=REPOSITORY)

    def evidence(self, id_, name, payload):
        directory = self.state / id_
        directory.mkdir(exist_ok=True)
        data = json.dumps(payload).encode()
        (directory / name).write_bytes(data)
        return hashlib.sha256(data).hexdigest()

    def plan_args(self, id_="9", space="36", new_name=None, target_origin=queue.DEVELOPMENT):
        revision = self.tenant.record(id_)["$revision"]
        name = f"preview-{revision}.json"
        digest = self.evidence(id_, name, {
            "record_key": queue.PREFIX + id_, "source_revision": revision, "target_origin": target_origin,
            "target_space": space, "authorization": "recorded owner approval", "changes": ["new test app"],
            "verification": ["run acceptance"], "recovery": ["verify persisted App IDs"],
            "new_space_name": new_name,
        })
        return {"id": id_, "revision": revision, "space": space, "preview": name,
                "preview_sha256": digest, "new_space_name": new_name}

    def test_new_target_reservation_and_delivery_bind_the_exact_origin(self):
        target = queue.DEFAULT_DEVELOPMENT
        path = "/k/#/space/36"
        self.tenant.rows["9"]["target_url"] = target + path
        order = self.worker.reserve(self.plan_args(target_origin=target))["ticket"]
        self.assertEqual(order["target"], {"origin": target, "space": "36"})
        self.worker.delivery_identity(target + path, order, space_only=True)
        with self.assertRaisesRegex(queue.QueueError, "authorized target"):
            self.worker.delivery_identity(queue.DEVELOPMENT + path, order, space_only=True)
        self.assertEqual(self.tenant.space_reads, [(target, "36"), (target, "36")])

    def test_review_access_checks_parked_delivery_without_claiming_or_writing(self):
        self.worker.reserve(self.plan_args())
        self.worker.tickets[queue.PREFIX + "9"]["state"] = "suspended"
        self.worker.save()
        reader = queue.Worker(self.tenant, self.state, workspace=REPOSITORY)
        access = {name: name == "recordViewable" for name in (
            "appEditable", "recordViewable", "recordAddable", "recordEditable", "recordDeletable",
            "recordImportable", "recordExportable",
        )}
        reviewer = {"type": "USER", "code": "target-reviewer"}
        original_request = self.tenant.request

        def read(origin, endpoint, params):
            self.assertEqual(origin, queue.DEVELOPMENT)
            if endpoint == "space/members":
                self.assertEqual(params, {"id": "36"})
                return {"members": [{"entity": reviewer, "isImplicit": False, "isAdmin": False}]}
            if endpoint == "app/acl":
                self.assertEqual(params, {"app": "33"})
                return {"revision": "4", "rights": [
                    {**access, "entity": reviewer},
                    {**access, "recordDeletable": True, "entity": {"type": "GROUP", "code": "everyone"}},
                ]}
            return original_request(origin, endpoint, params)

        queue_before = (self.state / "queue.json").read_bytes()
        with patch.object(self.tenant, "request", side_effect=read):
            checked = reader.review_access("9", "33", "target-reviewer")
            self.assertEqual(checked["reviewer"], {"space_membership": "direct", "space_admin": False})
            self.assertEqual(checked["app_rules"]["reviewer"], access)
            self.assertTrue(checked["app_rules"]["everyone"]["recordDeletable"])
            self.assertTrue(checked["browser_verification_required"])
            self.assertNotIn("target-reviewer", json.dumps(checked))
            self.assertEqual(reader.review_access("9", "33", None)["reviewer"]["space_membership"], "not_specified")
            self.assertEqual(reader.review_access("9", "33", "missing")["reviewer"]["space_membership"], "not_reported")
        self.assertEqual((self.state / "queue.json").read_bytes(), queue_before)
        self.assertIsNone(reader.selected)
        self.assertFalse(self.tenant.writes)

    def test_review_access_directory_check_keeps_account_status_separate_from_membership(self):
        self.worker.reserve(self.plan_args())
        cases = (
            ([{"code": "reviewer", "valid": True}], "enabled"),
            ([{"code": "reviewer", "valid": False}], "disabled"),
            ([], "not_found"),
            ([{"code": "another-user", "valid": True}], "unavailable"),
            (queue.QueueError("Directory request not permitted"), "unavailable"),
        )
        expected_responses = (
            {"appId": "33", "spaceId": "36"},
            {"members": []},
            {"revision": "4", "rights": []},
        )
        before = (self.state / "queue.json").read_bytes()
        for response, expected in cases:
            with self.subTest(expected=expected, response=response):
                with (
                    patch.object(self.tenant, "request", side_effect=expected_responses),
                    patch.object(self.tenant, "lookup_user", side_effect=[response], create=True) as lookup,
                ):
                    evidence = self.worker.review_access("9", "33", "reviewer", check_directory=True)
                lookup.assert_called_once_with(queue.DEVELOPMENT, "reviewer")
                self.assertEqual(evidence["reviewer"], {"directory_status": expected,
                                 "space_membership": "not_reported", "space_admin": None})
                self.assertNotIn("another-user", json.dumps(evidence))
        with self.assertRaisesRegex(queue.QueueError, "exact target login name"):
            self.worker.review_access("9", "33", None, check_directory=True)
        self.assertEqual((self.state / "queue.json").read_bytes(), before)

    def test_review_access_marks_same_name_source_owner_as_candidate(self):
        self.worker.reserve(self.plan_args())
        self.tenant.rows["9"]["acceptance_owner"] = [{"code": "source-reviewer"}]
        before = (self.state / "queue.json").read_bytes()
        responses = (
            {"appId": "33", "spaceId": "36"},
            {"members": [{"entity": {"type": "USER", "code": "source-reviewer"},
                          "isImplicit": False, "isAdmin": False}]},
            {"revision": "4", "rights": []},
        )
        with (
            patch.object(self.tenant, "request", side_effect=responses),
            patch.object(self.tenant, "lookup_user", return_value=[{"code": "source-reviewer", "valid": True}],
                         create=True) as lookup,
        ):
            result = self.worker.review_access("9", "33", None, source_owner_candidate=True)
        lookup.assert_called_once_with(queue.DEVELOPMENT, "source-reviewer")
        self.assertEqual(result["reviewer"], {"identity_basis": "source_owner_login_candidate",
                         "directory_status": "enabled", "space_membership": "direct", "space_admin": False})
        self.assertTrue(result["browser_verification_required"])
        self.assertNotIn("source-reviewer", json.dumps(result))
        self.assertFalse(self.tenant.writes)
        self.assertEqual((self.state / "queue.json").read_bytes(), before)

    def test_review_access_requires_one_source_owner_before_contacting_target(self):
        self.worker.reserve(self.plan_args())
        self.tenant.rows["9"]["acceptance_owner"] = [{"code": "first"}, {"code": "second"}]
        with patch.object(self.tenant, "space") as space:
            with self.assertRaisesRegex(queue.QueueError, "one acceptance owner"):
                self.worker.review_access("9", "33", None, source_owner_candidate=True)
        space.assert_not_called()

    def test_review_access_refuses_other_spaces_before_reading_members_or_rules(self):
        self.worker.reserve(self.plan_args())
        self.tenant.rows["9"]["target_url"] = queue.DEVELOPMENT + "/k/#/space/99"
        with self.assertRaisesRegex(queue.QueueError, "Source target URL points to another Space"):
            self.worker.review_access("9", "33", "target-reviewer")
        self.tenant.rows["9"]["target_url"] = queue.DEVELOPMENT + "/k/#/space/36"
        with patch.object(self.tenant, "request", return_value={"appId": "33", "spaceId": "99"}) as request:
            with self.assertRaisesRegex(queue.QueueError, "Delivery App does not belong"):
                self.worker.review_access("9", "33", "target-reviewer")
        request.assert_called_once_with(queue.DEVELOPMENT, "app", {"id": "33"})

    def test_readonly_discovery_sort_pending_and_second_run(self):
        first_pass = queue.Worker(self.tenant, self.state, workspace=REPOSITORY).scan()
        self.assertEqual([row["$id"] for row in first_pass["records"]], ["2", "9", "4"])
        self.assertEqual(first_pass["ready_waiting"], [queue.PREFIX + "9", queue.PREFIX + "4"])
        self.assertFalse((self.state / "queue.json").exists())
        first = self.worker.scan()["records"]
        self.assertEqual([row["state"] for row in first], ["pending", "seen", "seen"])
        self.assertFalse(any(row["known"] for row in first))
        self.worker.defer({"id": "4", "revision": "1", "reason": "授权待核实"})
        next_pass = queue.Worker(self.tenant, self.state, lock_fd=0, workspace=REPOSITORY).scan()
        self.assertEqual(next_pass["ready_waiting"], [queue.PREFIX + "9"])
        second = next_pass["records"]
        self.assertTrue(all(row["known"] for row in second))
        self.assertEqual(len(json.loads((self.state / "queue.json").read_text())["tickets"]), 3)
        self.assertIn("授权待核实", second[2]["missing"])
        self.assertFalse(self.tenant.writes)

    def test_ready_waiting_excludes_inflight_and_reserved_orders(self):
        self.worker.reserve(self.plan_args())
        self.tenant.rows["4"]["状态"] = queue.MAKING
        self.tenant.rows["17"] = record("17", acceptance_criteria="")
        scan = queue.Worker(self.tenant, self.state, workspace=REPOSITORY).scan()
        self.assertEqual(scan["active"], [queue.PREFIX + "9"])
        self.assertEqual(scan["ready_waiting"], [queue.PREFIX + "17"])
        self.assertFalse(self.tenant.writes)

    def test_scan_and_claim_preserve_legacy_suspension(self):
        self.worker.reserve(self.plan_args())
        key = queue.PREFIX + "9"
        self.tenant.rows["9"]["状态"] = queue.MAKING
        self.worker.tickets[key].update(state="suspended", source_status=queue.MAKING,
                                        suspension_reason="等待独立登录会话")
        self.worker.save()
        original = copy.deepcopy(self.worker.tickets[key])
        self.tenant.rows["9"]["$revision"] = "2"

        readonly = queue.Worker(self.tenant, self.state, workspace=REPOSITORY).scan()
        self.assertEqual(readonly["suspended"], [key])
        self.assertEqual(readonly["readiness_comment_checks"], [key])
        self.assertEqual(readonly["review_comment_checks"], [])
        self.assertEqual(next(row for row in readonly["records"] if row["key"] == key)["state"], "suspended")
        worker = queue.Worker(self.tenant, self.state, lock_fd=0, workspace=REPOSITORY)
        self.assertEqual(worker.scan()["suspended"], [key])
        self.assertEqual(worker.dispatch({"op": "status"})["suspended"], [key])
        self.assertEqual(json.loads((self.state / "queue.json").read_text())["tickets"][key], original)
        with self.assertRaisesRegex(queue.QueueError, "no eligible lifecycle state"):
            worker.reserve(self.plan_args())
        self.tenant.rows["9"]["状态"] = queue.WAITING
        self.assertNotIn(key, worker.scan()["ready_waiting"])
        self.assertNotIn(key, worker.scan()["readiness_comment_checks"])
        with self.assertRaisesRegex(queue.QueueError, "existing state"):
            worker.defer({"id": "9", "revision": "2", "reason": "其他人待办"})

    def test_scan_marks_parked_production_for_readiness_comments_at_unchanged_revision(self):
        self.start_ticket()
        self.park_ticket()
        key = queue.PREFIX + "9"
        original = (self.state / "queue.json").read_bytes()
        scanner = queue.Worker(self.tenant, self.state, workspace=REPOSITORY)
        result = scanner.scan()
        self.assertEqual(result["readiness_comment_checks"], [key])
        self.assertEqual(result["review_comment_checks"], [])
        self.assertEqual(result["active"], [])
        row = next(row for row in result["records"] if row["key"] == key)
        self.assertEqual(row["parked_at"], self.worker.tickets[key]["parking"]["parked_at"])

        reply = {"comments": [{"id": "10", "text": "已用验收账号打开本单 Space"}]}
        with patch.object(self.tenant, "request", return_value=reply) as request:
            self.assertEqual(scanner.dispatch({"op": "comments", "id": "9", "order": "desc"}), reply)
        request.assert_called_once_with(queue.SOURCE, "record/comments", {
            "app": 617, "record": "9", "order": "desc", "limit": 10, "offset": 0,
        })
        self.assertEqual((self.state / "queue.json").read_bytes(), original)

    def test_resumes_one_claim_across_runs_and_refuses_other_space(self):
        with self.assertRaisesRegex(queue.QueueError, "another Space"):
            self.worker.reserve(self.plan_args(space="37"))
        self.worker.reserve(self.plan_args())
        resumed = queue.Worker(self.tenant, self.state, lock_fd=0, workspace=REPOSITORY)
        self.assertEqual(resumed.scan()["active"], [queue.PREFIX + "9"])
        with self.assertRaisesRegex(queue.QueueError, "One record"):
            resumed.reserve(self.plan_args("4"))
        self.tenant.rows["9"]["$revision"] = "2"
        with self.assertRaisesRegex(queue.QueueError, "Source changed"):
            resumed.native({**self.plan_args(), "revision": "1", "action": "start"})
        self.assertFalse(self.tenant.writes)

    def test_linked_order_metadata_reaches_scan_and_read(self):
        self.tenant.rows["4"] = record("4", root_order_id="9", order_kind="新增需求")
        row = next(item for item in self.worker.scan()["records"] if item["$id"] == "4")
        self.assertEqual((row.get("root_order_id"), row.get("order_kind")), ("9", "新增需求"))
        linked = self.worker.dispatch({"op": "read", "id": "4"})
        self.assertEqual((linked.get("root_order_id"), linked.get("order_kind")), ("9", "新增需求"))

    def test_comment_read_accepts_latest_first_and_keeps_the_existing_order(self):
        with patch.object(self.tenant, "request", return_value={"comments": []}) as request:
            self.worker.dispatch({"op": "comments", "id": "9"})
            self.assertEqual(request.call_args.args[2]["order"], "asc")
            self.worker.dispatch({"op": "comments", "id": "9", "order": "desc", "offset": 10})
            self.assertEqual(request.call_args.args[2], {
                "app": 617, "record": "9", "order": "desc", "limit": 10, "offset": 10,
            })
            with self.assertRaisesRegex(queue.QueueError, "Comment order"):
                self.worker.dispatch({"op": "comments", "id": "9", "order": "invalid"})
            self.assertEqual(request.call_count, 2)

    def test_lost_response_is_reconciled_without_repeating_start(self):
        self.worker.reserve(self.plan_args())
        self.tenant.lose_reply = True
        with self.assertRaisesRegex(queue.QueueError, "Lost reply"):
            self.worker.native({**self.plan_args(), "action": "start"})
        resumed = queue.Worker(self.tenant, self.state, lock_fd=0, workspace=REPOSITORY)
        self.assertEqual(self.tenant.record("9")["状态"], queue.MAKING)
        with self.assertRaisesRegex(queue.QueueError, "actual source status"):
            resumed.native({**self.plan_args(), "action": "start"})
        self.evidence("9", "recovered.json", {"actual_status": queue.MAKING})
        resumed.checked({"id": "9", "revision": "2", "step": "intake-start-1",
                         "result": "applied", "evidence": "recovered.json"})
        self.assertEqual(len(self.tenant.writes), 1)
        self.assertEqual(resumed.tickets[queue.PREFIX + "9"]["steps"]["intake-start-1"]["state"], "applied")

    def start_ticket(self):
        self.worker.reserve(self.plan_args())
        self.worker.native({**self.plan_args(), "action": "start"})

    def park_ticket(self):
        return self.worker.dispatch({"op": "park", "id": "9", "revision": "2", "reason": "等待授权测试身份"})

    def readiness_args(self, **findings):
        revision = self.tenant.record("9")["$revision"]
        name = f"readiness-{revision}.json"
        current = json.loads((self.state / "queue.json").read_text())["tickets"][queue.PREFIX + "9"]
        self.evidence("9", name, {"record_key": queue.PREFIX + "9", "source_revision": revision,
                                 "target_origin": queue.DEVELOPMENT, "target_space": "36",
                                 "parked_at": current.get("parking", {}).get("parked_at"),
                                 "findings": "已核对测试身份和 Space", **findings})
        return {"op": "resume", "id": "9", "revision": revision, "readiness_evidence": name}

    def test_review_readiness_generates_resumable_evidence_only_for_current_trial(self):
        workspace = self.state.resolve()
        self.state = workspace / queue.STATE_DIRECTORY
        self.state.mkdir(parents=True)
        self.worker = queue.Worker(self.tenant, self.state, lock_fd=0, workspace=workspace)
        key = queue.PREFIX + "9"
        row = self.tenant.rows["9"]
        row.update(order_kind="原始需求", request_title="【虚构试跑】设备报修")
        self.start_ticket()
        self.tenant.space_name = "本单专用空间 [2water 617-9]"
        self.worker.tickets[key]["target"]["new_space_name"] = self.tenant.space_name
        parked = self.park_ticket()
        queue_before = (self.state / "queue.json").read_bytes()
        report = {"record_key": key, "observed_source_revision": "2",
                  "url": row["target_url"], "result": "passed", "notes": "两个岗位通过",
                  "checks": [{"label": "普通岗位验收", "evidence": "observations.json"}]}
        path = workspace / "independent.json"
        reviewer = queue.Worker(self.tenant, self.state, workspace=workspace)
        for changed in ({"observed_source_revision": "1"}, {"url": queue.DEVELOPMENT + "/k/#/space/37"},
                        {"result": "failed"}, {"record_key": queue.PREFIX + "4"}):
            with self.subTest(changed=changed):
                path.write_text(json.dumps({**report, **changed}), encoding="utf-8")
                with self.assertRaisesRegex(queue.QueueError, "current source order, revision and delivery Space"):
                    reviewer.review_readiness("9", path)
        path.write_text(json.dumps(report), encoding="utf-8")
        self.assertFalse((self.state / "9" / "snapshots").exists())
        row["$revision"] = "3"
        with self.assertRaisesRegex(queue.QueueError, "parked checkpoint must match"):
            reviewer.review_readiness("9", path)
        row["$revision"] = "2"
        self.tenant.space_private = False
        with self.assertRaisesRegex(queue.QueueError, "designated private Space"):
            reviewer.review_readiness("9", path)
        self.tenant.space_private = True

        receipt = reviewer.review_readiness("9", Path(path.name))
        self.assertEqual(receipt["status"], "saved")
        self.assertEqual(reviewer.review_readiness("9", path)["status"], "already_saved")
        packet = json.loads((workspace / receipt["path"]).read_bytes())
        self.assertEqual(packet["parked_at"], parked["parking"]["parked_at"])
        self.assertEqual((packet["independent_report"], packet["report_sha256"]),
                         (path.name, hashlib.sha256(path.read_bytes()).hexdigest()))
        self.assertEqual((self.state / "queue.json").read_bytes(), queue_before)
        self.assertEqual(len(self.tenant.writes), 1)
        maker = queue.Worker(self.tenant, self.state, lock_fd=0, workspace=workspace)
        resumed = maker.dispatch({"op": "resume", "id": "9", "revision": receipt["revision"],
                                  "readiness_evidence": receipt["readiness_evidence"]})
        self.assertEqual(resumed["state"], "active")
        self.evidence("9", "acceptance.json", report)
        maker.native({**self.plan_args(), "action": "writeback", "url": report["url"], "notes": "复验通过",
                      "acceptance_evidence": "acceptance.json"})
        sent = maker.native({**self.plan_args(), "action": "send"})
        maker.park({"id": "9", "revision": sent["revision"], "reason": "等待验收"})
        send_receipt = json.loads((self.state / "9/intake-send-3-readback.json").read_bytes())
        self.assertEqual(send_receipt["delivery_url"], report["url"])
        self.assertEqual(send_receipt["pre_submit_readiness"], {
            "parked_at": packet["parked_at"],
            "evidence": {"path": f"9/{receipt['readiness_evidence']}", "sha256": receipt["sha256"]},
        })
        self.assertNotIn("readiness", maker.tickets[key]["parking"])

    def test_park_preserves_progress_and_releases_slot_only_for_later_runs(self):
        self.start_ticket()
        key = queue.PREFIX + "9"
        before = copy.deepcopy(self.worker.tickets[key])
        path = self.state / "queue.json"
        self.assertEqual(json.loads(path.read_text())["schema_version"], "1.0")
        parked = self.park_ticket()
        self.assertEqual(json.loads(path.read_text())["schema_version"], "2.0")
        self.assertEqual(parked["state"], "parked")
        self.assertEqual(parked["parking"]["reason"], "等待授权测试身份")
        self.assertTrue(parked["parking"]["parked_at"])
        for field in ("steps", "preview", "target", "revision", "source_status"):
            self.assertEqual(parked[field], before[field], field)
        self.assertEqual(self.worker.active(), [])
        with self.assertRaisesRegex(queue.QueueError, "One record"):
            self.worker.reserve(self.plan_args("4"))

        next_worker = queue.Worker(self.tenant, self.state, lock_fd=0, workspace=REPOSITORY)
        self.tenant.rows["9"]["$revision"] = "3"
        scan = next_worker.scan()
        self.assertEqual(scan["parked"], [key])
        self.assertEqual(next_worker.dispatch({"op": "status"})["parked"], [key])
        row = next(row for row in scan["records"] if row["key"] == key)
        self.assertEqual((row["state"], row["$revision"]), ("parked", "3"))
        self.assertEqual(row["parked_at"], parked["parking"]["parked_at"])
        self.assertEqual(next_worker.tickets[key], parked)
        with self.assertRaisesRegex(queue.QueueError, "eligible lifecycle"):
            next_worker.reserve(self.plan_args())
        with self.assertRaisesRegex(queue.QueueError, "active ticket"):
            next_worker.native({**self.plan_args(), "action": "note", "notes": "不能更新挂起工单"})
        next_worker.reserve(self.plan_args("4"))
        with self.assertRaisesRegex(queue.QueueError, "One record"):
            next_worker.dispatch(self.readiness_args())
        self.assertEqual(len(self.tenant.writes), 1)

    def test_park_and_resume_before_space_is_created(self):
        key = queue.PREFIX + "9"
        name = "本单专用空间 [2water 617-9]"
        self.tenant.rows["9"]["target_url"] = queue.DEVELOPMENT + "/"
        plan = self.plan_args(space=None, new_name=name)
        self.worker.reserve(plan)
        self.worker.native({**plan, "action": "start"})
        self.worker.prepare({**self.plan_args(space=None, new_name=name), "step": "create-space"})

        with self.assertRaisesRegex(queue.QueueError, "Reconcile the outstanding"):
            self.park_ticket()
        self.evidence("9", "space-absent.json", {"observed": "Space creation did not occur"})
        self.worker.checked({"id": "9", "revision": "2", "step": "create-space",
                             "result": "absent", "evidence": "space-absent.json"})
        self.tenant.rows["9"]["状态"] = queue.REVIEW
        with self.assertRaisesRegex(queue.QueueError, "verified delivery Space"):
            self.park_ticket()
        self.tenant.rows["9"]["状态"] = queue.MAKING
        parked = self.park_ticket()
        self.assertIsNone(parked["target"]["space"])
        self.assertEqual(parked["steps"]["create-space"]["state"], "absent")

        next_worker = queue.Worker(self.tenant, self.state, lock_fd=0, workspace=REPOSITORY)
        with self.assertRaisesRegex(queue.QueueError, "this parking event"):
            next_worker.dispatch(self.readiness_args(target_space=None, new_space_name="另一空间"))
        resume = self.readiness_args(target_space=None, new_space_name=name,
                                     findings="目标门户已登录，已核对同名空间没有创建")
        ready_file = self.state / "9" / resume["readiness_evidence"]
        ready = json.loads(ready_file.read_text())
        ready.pop("target_space")
        self.evidence("9", resume["readiness_evidence"], ready)
        with self.assertRaisesRegex(queue.QueueError, "this parking event"):
            next_worker.dispatch(resume)
        ready["target_space"] = None
        self.evidence("9", resume["readiness_evidence"], ready)
        self.assertEqual(next_worker.dispatch(resume)["state"], "active")
        self.assertIsNone(next_worker.tickets[key]["target"]["space"])
        self.assertEqual(next_worker.tickets[key]["steps"]["create-space"]["state"], "absent")
        with self.assertRaisesRegex(queue.QueueError, "fresh preview"):
            next_worker.prepare({**self.plan_args(space=None, new_name=name), "step": "create-space"})
        self.tenant.rows["9"]["$revision"] = "3"
        next_worker.prepare({**self.plan_args(space=None, new_name=name), "step": "create-space"})
        self.tenant.space_name = name
        self.evidence("9", "space-readback.json", {"actual_space": "36"})
        next_worker.checked({"id": "9", "revision": "3", "step": "create-space",
                             "result": "applied", "evidence": "space-readback.json", "space": "36"})
        self.assertEqual(next_worker.tickets[key]["target"]["space"], "36")
        self.assertEqual(len(self.tenant.writes), 1)

    def test_scan_flags_native_return_for_rework_without_resuming(self):
        self.start_ticket()
        key = queue.PREFIX + "9"
        row = self.tenant.rows["9"]
        row.update({"状态": queue.REVIEW, "$revision": "6"})
        self.worker.park({"id": "9", "revision": "6", "reason": "等待提交方确认"})
        saved = (self.state / "queue.json").read_bytes()
        scanner = queue.Worker(self.tenant, self.state, workspace=REPOSITORY)
        self.assertEqual(scanner.scan()["review_comment_checks"], [key])
        row["$revision"] = "7"
        scan = scanner.scan()
        self.assertEqual(scan["returned_for_rework"], [])
        self.assertEqual(scan["review_comment_checks"], [key])

        row.update({"状态": queue.MAKING, "$revision": "9", "acceptance_status": "需补充"})
        self.assertEqual(scanner.scan()["returned_for_rework"], [])
        row["acceptance_feedback"] = "请修复筛选后重新送验"
        scan = scanner.scan()
        self.assertEqual(scan["returned_for_rework"], [key])
        self.assertEqual(scan["review_comment_checks"], [])
        self.assertEqual(scan["parked"], [key])
        self.assertEqual(scan["active"], [])
        self.assertEqual((self.state / "queue.json").read_bytes(), saved)
        self.assertEqual(len(self.tenant.writes), 1)

    def test_legacy_native_return_reconciles_the_original_space_before_resume(self):
        self.start_ticket()
        key = queue.PREFIX + "9"
        ticket = self.worker.tickets[key]
        ticket.update(state="suspended", source_status=queue.REVIEW, revision="6",
                      suspension_reason="等待正式验收")
        self.worker.save()
        path = self.state / "queue.json"
        old_state = path.read_bytes()
        old_steps = copy.deepcopy(ticket["steps"])
        row = self.tenant.rows["9"]
        row.update({"状态": queue.MAKING, "$revision": "6", "acceptance_status": "需补充",
                    "acceptance_feedback": "修正默认筛选", "delivery_url": queue.DEVELOPMENT + "/k/#/space/37"})
        reader = queue.Worker(self.tenant, self.state, workspace=REPOSITORY)
        self.assertEqual(reader.scan()["returned_for_rework"], [])
        row["$revision"] = "7"
        self.assertEqual(reader.scan()["returned_for_rework"], [key])
        self.assertEqual(reader.scan()["suspended"], [key])
        self.assertEqual(path.read_bytes(), old_state)

        request = {"op": "reconcile-legacy-return", "id": "9", "revision": "7"}
        with self.assertRaisesRegex(queue.QueueError, "worker lock"):
            reader.dispatch(request)
        worker = queue.Worker(self.tenant, self.state, lock_fd=0, workspace=REPOSITORY)
        with self.assertRaisesRegex(queue.QueueError, "another Space"):
            worker.dispatch(request)
        self.assertEqual(path.read_bytes(), old_state)
        row["delivery_url"] = queue.DEVELOPMENT + "/k/#/space/36"
        parked = worker.dispatch(request)
        self.assertEqual(parked["parking"]["reason"], "等待正式验收")
        self.assertEqual((parked["state"], parked["source_status"], parked["revision"]), ("parked", queue.REVIEW, "6"))
        self.assertEqual(worker.scan()["returned_for_rework"], [key])
        self.assertEqual(worker.active(), [])
        resumed = worker.dispatch(self.readiness_args(findings="已核对 #9 原生退回、修订 7、原交付 Space 36"))
        self.assertEqual((resumed["state"], resumed["revision"], resumed["steps"]), ("active", "7", old_steps))
        self.assertEqual(json.loads(path.read_text())["schema_version"], "2.0")
        self.assertEqual(len(self.tenant.writes), 1)

    def test_resume_refuses_readiness_from_a_previous_parking_event(self):
        self.start_ticket()
        with patch.object(queue, "now", return_value="2026-11-26T10:00:00+00:00"):
            self.park_ticket()
        saved = self.readiness_args()
        resumed = queue.Worker(self.tenant, self.state, lock_fd=0, workspace=REPOSITORY)
        resumed.dispatch(saved)
        with patch.object(queue, "now", return_value="2026-11-26T11:00:00+00:00"):
            resumed.dispatch({"op": "park", "id": "9", "revision": "2", "reason": "等待另一项授权"})
        next_worker = queue.Worker(self.tenant, self.state, lock_fd=0, workspace=REPOSITORY)
        with self.assertRaisesRegex(queue.QueueError, "this parking event"):
            next_worker.dispatch(saved)
        self.assertEqual(next_worker.dispatch(self.readiness_args())["state"], "active")

    def test_wait_reason_is_idempotent_and_clears_after_resume(self):
        self.start_ticket()
        self.park_ticket()
        self.tenant.rows["9"][queue.WAIT_REASON] = ""
        self.tenant.lose_reply = True
        with self.assertRaisesRegex(queue.QueueError, "Lost reply"):
            self.worker.dispatch({"op": "publish-wait-reason", **self.plan_args()})
        self.assertEqual(self.tenant.record("9")[queue.WAIT_REASON], "等待授权测试身份")
        self.tenant.lose_reply = False
        result = self.worker.dispatch({"op": "publish-wait-reason", **self.plan_args()})
        self.assertFalse(result["changed"])
        self.assertEqual(len(self.tenant.writes), 2)
        self.assertEqual(self.worker.tickets[queue.PREFIX + "9"]["revision"], result["revision"])
        self.assertTrue((self.state / "9" / f"wait-reason-observed-{result['revision']}.json").exists())
        self.worker.dispatch(self.readiness_args())
        result = self.worker.dispatch({"op": "publish-wait-reason", **self.plan_args()})
        self.assertTrue(result["changed"])
        self.assertEqual(self.tenant.record("9")[queue.WAIT_REASON], "")
        self.assertEqual(self.tenant.record("9")["状态"], queue.MAKING)
        self.assertEqual(self.worker.tickets[queue.PREFIX + "9"]["state"], "active")

    def test_wait_reason_refuses_unavailable_field_and_credential_material(self):
        self.start_ticket()
        self.worker.park({"id": "9", "revision": "2", "reason": "等待 fake-password"})
        with self.assertRaisesRegex(queue.QueueError, "field is not available"):
            self.worker.dispatch({"op": "publish-wait-reason", **self.plan_args()})
        self.tenant.rows["9"][queue.WAIT_REASON] = ""
        with self.assertRaisesRegex(queue.QueueError, "credential material"):
            self.worker.dispatch({"op": "publish-wait-reason", **self.plan_args()})
        self.assertEqual(len(self.tenant.writes), 1)

    def test_wait_reason_publishes_legacy_suspension_without_moving_the_ticket(self):
        self.start_ticket()
        key = queue.PREFIX + "9"
        ticket = self.worker.tickets[key]
        ticket.update(state="suspended", suspension_reason="等待验收账号访问已交付空间")
        row = self.tenant.rows["9"]
        row[queue.WAIT_REASON] = ""

        result = self.worker.dispatch({"op": "publish-wait-reason", **self.plan_args()})
        self.assertTrue(result["changed"])
        self.assertEqual(self.tenant.writes[-1]["record"], {
            queue.WAIT_REASON: {"value": ticket["suspension_reason"]},
        })
        self.assertEqual(row["状态"], queue.MAKING)
        self.assertEqual(ticket["state"], "suspended")
        self.assertNotIn("parking", ticket)
        self.assertEqual(ticket["revision"], result["revision"])

        result = self.worker.dispatch({"op": "publish-wait-reason", **self.plan_args()})
        self.assertFalse(result["changed"])
        self.assertEqual(len(self.tenant.writes), 2)

    def test_wait_reason_rejects_stale_or_empty_legacy_suspension(self):
        self.start_ticket()
        ticket = self.worker.tickets[queue.PREFIX + "9"]
        ticket.update(state="suspended", suspension_reason="")
        row = self.tenant.rows["9"]
        row[queue.WAIT_REASON] = ""

        with self.assertRaisesRegex(queue.QueueError, "recorded suspension reason"):
            self.worker.dispatch({"op": "publish-wait-reason", **self.plan_args()})

        ticket["suspension_reason"] = "等待验收账号访问"
        row.update({"状态": queue.REVIEW, "$revision": "3"})
        with self.assertRaisesRegex(queue.QueueError, "Native status changed since suspension"):
            self.worker.dispatch({"op": "publish-wait-reason", **self.plan_args()})
        self.assertEqual(len(self.tenant.writes), 1)

    def test_park_checks_the_space_for_a_record_detail_url(self):
        self.start_ticket()
        self.tenant.rows["9"]["target_url"] = f"{queue.DEVELOPMENT}/k/902/show#record=1"
        with patch.object(self.tenant, "request", return_value={"appId": "902", "spaceId": "37"}):
            with self.assertRaisesRegex(queue.QueueError, "does not belong"):
                self.park_ticket()
        self.assertEqual(self.worker.active(), [queue.PREFIX + "9"])

    def test_park_refuses_unresolved_writes_or_readonly_worker(self):
        self.start_ticket()
        self.worker.prepare({**self.plan_args(), "step": "configure-form"})
        with self.assertRaisesRegex(queue.QueueError, "Reconcile the outstanding operation"):
            self.park_ticket()
        self.worker.tickets[queue.PREFIX + "9"]["steps"]["configure-form"]["state"] = "readback-required"
        with self.assertRaisesRegex(queue.QueueError, "Reconcile the outstanding operation"):
            self.park_ticket()
        readonly = queue.Worker(self.tenant, self.state, workspace=REPOSITORY)
        with self.assertRaisesRegex(queue.QueueError, "worker lock"):
            readonly.dispatch({"op": "park", "id": "9", "revision": "2", "reason": "等待材料"})
        with self.assertRaisesRegex(queue.QueueError, "worker lock"):
            readonly.dispatch(self.readiness_args())
        self.assertEqual(self.worker.active(), [queue.PREFIX + "9"])

    def test_park_needs_active_native_work_and_matching_space(self):
        args = self.plan_args()
        self.worker.reserve(args)
        with self.assertRaisesRegex(queue.QueueError, "Only park a ticket"):
            self.worker.dispatch({"op": "park", "id": "9", "revision": "1", "reason": "等待材料"})
        self.worker.native({**args, "action": "start"})
        self.tenant.rows["9"]["target_url"] = queue.DEVELOPMENT + "/k/#/space/37"
        with self.assertRaisesRegex(queue.QueueError, "refers to another Space"):
            self.park_ticket()
        self.assertEqual(self.worker.parked(), [])

    def test_resume_verifies_current_bound_evidence_and_retains_write_gates(self):
        self.start_ticket()
        parked = copy.deepcopy(self.park_ticket())
        next_worker = queue.Worker(self.tenant, self.state, lock_fd=0, workspace=REPOSITORY)
        self.tenant.rows["9"]["$revision"] = "3"
        args = self.readiness_args()
        with self.assertRaisesRegex(queue.QueueError, "Source changed"):
            next_worker.dispatch({**args, "revision": "2"})
        with self.assertRaisesRegex(queue.QueueError, "readiness findings"):
            next_worker.dispatch(self.readiness_args(target_space="37"))
        with self.assertRaisesRegex(queue.QueueError, "readiness findings"):
            next_worker.dispatch(self.readiness_args(findings="  "))
        self.tenant.rows["9"]["target_url"] = queue.DEVELOPMENT + "/k/#/space/37"
        with self.assertRaisesRegex(queue.QueueError, "target URL changed"):
            next_worker.dispatch(self.readiness_args())
        self.tenant.rows["9"]["target_url"] = parked["parking"]["target_url"]
        resumed = next_worker.dispatch(self.readiness_args())
        self.assertEqual(resumed["state"], "active")
        self.assertEqual(resumed["revision"], "3")
        self.assertEqual(resumed["steps"], parked["steps"])
        self.assertEqual(resumed["preview"], parked["preview"])
        self.assertEqual(resumed["parking"]["readiness"]["path"], "9/readiness-3.json")
        self.assertEqual(resumed["parking"]["parked_at"], parked["parking"]["parked_at"])
        with self.assertRaisesRegex(queue.QueueError, "Preview content changed"):
            next_worker.prepare({**self.plan_args(), "step": "configure-form", "preview_sha256": "bad"})
        self.assertEqual(len(self.tenant.writes), 1)

    def test_resume_reconciles_external_delivery_without_reclaiming_slot(self):
        self.start_ticket()
        self.park_ticket()
        next_worker = queue.Worker(self.tenant, self.state, lock_fd=0, workspace=REPOSITORY)
        self.tenant.rows["9"].update({"状态": queue.DONE, "$revision": "5", "acceptance_status": "通过",
                                      "delivery_url": queue.DEVELOPMENT + "/k/901/"})
        self.assertEqual(next_worker.scan()["parked"], [queue.PREFIX + "9"])
        with self.assertRaisesRegex(queue.QueueError, "was not confirmed"):
            next_worker.dispatch(self.readiness_args())
        self.tenant.rows["9"]["acceptance_feedback"] = "已核实客户验收"
        self.tenant.rows["9"]["delivery_url"] = queue.DEVELOPMENT + "/k/#/space/37"
        with self.assertRaisesRegex(queue.QueueError, "another Space"):
            next_worker.dispatch(self.readiness_args())
        self.tenant.rows["9"]["delivery_url"] = queue.DEVELOPMENT + "/k/901/"
        done = next_worker.dispatch(self.readiness_args())
        self.assertEqual(done["state"], "done")
        self.assertEqual((next_worker.active(), next_worker.parked()), ([], []))
        with self.assertRaisesRegex(queue.QueueError, "One record"):
            next_worker.reserve(self.plan_args("4"))
        self.assertEqual(len(self.tenant.writes), 1)

    def test_native_delivery_requires_real_url_and_customer_answer(self):
        self.worker.reserve(self.plan_args())
        self.worker.native({**self.plan_args(), "action": "start"})
        url = queue.DEVELOPMENT + "/k/#/space/36"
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

    def test_blank_criteria_allows_start_but_blocks_writeback_and_send(self):
        self.tenant.rows["9"]["acceptance_criteria"] = ""
        self.worker.reserve(self.plan_args())
        self.worker.native({**self.plan_args(), "action": "start"})
        url = queue.DEVELOPMENT + "/k/#/space/36"
        with self.assertRaisesRegex(queue.QueueError, "confirmed acceptance criteria"):
            self.worker.native({**self.plan_args(), "action": "writeback", "url": url, "notes": "送验"})
        self.tenant.rows["9"]["delivery_url"] = url
        with self.assertRaisesRegex(queue.QueueError, "prerequisites"):
            self.worker.native({**self.plan_args(), "action": "send"})
        self.assertEqual(len(self.tenant.writes), 1)

    def test_trial_note_binds_space_without_setting_formal_delivery(self):
        self.worker.reserve(self.plan_args())
        self.worker.native({**self.plan_args(), "action": "start"})
        message = {**self.plan_args(), "action": "note", "notes": "实测报修通过，待补验收角色。"}
        with self.assertRaisesRegex(queue.QueueError, "another Space"):
            self.worker.native({**message, "url": queue.DEVELOPMENT + "/k/#/space/37"})
        url = queue.DEVELOPMENT + "/k/#/space/36"
        self.worker.native({**message, "url": url})
        record_ = self.tenant.record("9")
        self.assertIsNone(record_["delivery_url"])
        self.assertEqual(record_["delivery_notes"], f"试用入口（制作中） {url}\n{message['notes']}")

    def test_configuration_and_trial_space_notes_show_different_milestones(self):
        self.worker.reserve(self.plan_args())
        self.worker.native({**self.plan_args(), "action": "start"})
        url = queue.DEVELOPMENT + "/k/#/space/36"
        configured = {**self.plan_args(), "action": "note", "entry_kind": "workspace", "notes": "空间已建，正在配置表单。"}
        with self.assertRaisesRegex(queue.QueueError, "requires a Space URL"):
            self.worker.native(configured)
        with self.assertRaisesRegex(queue.QueueError, "workspace or trial"):
            self.worker.native({**configured, "entry_kind": "unknown", "url": url})
        self.worker.native({**configured, "url": url})
        self.assertEqual(self.tenant.record("9")["delivery_notes"], f"制作空间（配置中） {url}\n{configured['notes']}")

        trial = {**self.plan_args(), "action": "note", "entry_kind": "trial", "notes": "已实测试用流程。"}
        with self.assertRaisesRegex(queue.QueueError, "another Space"):
            self.worker.native({**trial, "url": queue.DEVELOPMENT + "/k/#/space/37"})
        self.worker.native({**trial, "url": url})
        observed = self.tenant.record("9")
        self.assertEqual(observed["delivery_notes"],
                         f"制作空间（配置中） {url}\n{configured['notes']}\n\n试用入口（制作中） {url}\n{trial['notes']}")
        self.assertIsNone(observed["delivery_url"])

    def test_only_linked_follow_up_can_keep_original_accepted_app_url(self):
        self.worker.reserve(self.plan_args())
        self.worker.native({**self.plan_args(), "action": "start"})
        url = queue.DEVELOPMENT + "/k/901/"
        self.evidence("9", "acceptance.json", {"record_key": queue.PREFIX + "9", "url": url,
                                             "result": "passed", "checks": ["report to close"]})
        message = {**self.plan_args(), "action": "writeback", "url": url,
                   "notes": "保留原交付入口", "acceptance_evidence": "acceptance.json"}
        with self.assertRaisesRegex(queue.QueueError, "authorized Space URL"):
            self.worker.native(message)
        self.tenant.rows["9"]["root_order_id"] = "4"
        self.tenant.rows["4"].update({"状态": queue.DONE, "delivery_url": queue.DEVELOPMENT + "/k/902/"})
        with self.assertRaisesRegex(queue.QueueError, "original accepted App URL"):
            self.worker.native(message)
        self.tenant.rows["4"]["delivery_url"] = url
        self.worker.native(message)
        self.assertEqual(self.tenant.record("9")["delivery_url"], url)

    def test_new_space_binds_only_after_private_space_readback(self):
        self.tenant.rows["9"]["target_url"] = queue.DEVELOPMENT + "/"
        name = "设备报修 [2water 617-9]"
        first = self.plan_args(space=None, new_name=name)
        self.worker.reserve(first)
        self.worker.native({**first, "action": "start"})
        plan = self.plan_args(space=None, new_name=name)
        self.worker.prepare({**plan, "step": "create-space"})
        resumed = queue.Worker(self.tenant, self.state, lock_fd=0, workspace=REPOSITORY)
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
            "module.session(module.Kintone(), pathlib.Path(sys.argv[2]), workspace=pathlib.Path(sys.argv[3]))"
        )
        argv = [sys.executable, "-c", code, str(SCRIPT), str(self.state), str(REPOSITORY)]
        with subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as first:
            self.assertEqual(json.loads(first.stdout.readline())["status"], "locked")
            second = subprocess.run(argv, input="", capture_output=True, text=True, check=True, timeout=5)
            self.assertEqual(json.loads(second.stdout)["status"], "busy")
            first.communicate('{"op":"exit"}\n', timeout=5)
        third = subprocess.run(argv, input="", capture_output=True, text=True, check=True, timeout=5)
        self.assertEqual(json.loads(third.stdout)["status"], "locked")

    def test_installed_entry_and_repository_wrapper_share_lock_and_state(self):
        workspace = self.state / "canonical"
        (workspace / "tools").mkdir(parents=True)
        (workspace / "docs").mkdir()
        default_script = workspace / WRAPPER
        default_script.write_bytes((REPOSITORY / WRAPPER).read_bytes())
        bundled_script = workspace / PACKAGED_ENTRY
        bundled_script.parent.mkdir(parents=True)
        bundled_script.write_bytes(SCRIPT.read_bytes())
        installed_script = self.state / "installed" / SCRIPT.name
        installed_script.parent.mkdir()
        installed_script.write_bytes(SCRIPT.read_bytes())
        (workspace / "docs/2water-queue.md").touch()
        alias = self.state / "alias"
        alias.symlink_to(workspace, target_is_directory=True)
        queue_state = workspace / queue.STATE_DIRECTORY
        queue_state.mkdir(parents=True)
        state_file = queue_state / "queue.json"
        self.worker.reserve(self.plan_args())
        existing = json.loads((self.state / "queue.json").read_text())
        existing["schema_version"] = "2.0"
        parked = [queue.PREFIX + "10"]
        existing["tickets"][parked[0]] = {
            "state": "parked",
            "parking": {"reason": "等待原单的普通账号验收"},
        }
        initial = json.dumps(existing)
        active = [queue.PREFIX + "9"]
        state_file.write_text(initial)
        explicit = [sys.executable, str(installed_script), "worker", "--workspace", str(alias)]
        default = [sys.executable, str(default_script), "worker"]
        with subprocess.Popen(explicit, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as first:
            started = json.loads(first.stdout.readline())
            self.assertEqual(started["status"], "locked")
            self.assertEqual(started["active"], active)
            second = subprocess.run(default, input="", capture_output=True, text=True, check=True, timeout=5)
            self.assertEqual(json.loads(second.stdout)["status"], "busy")
            first.communicate('{"op":"exit"}\n', timeout=5)
        status = subprocess.run(default, input='{"op":"status"}\n', capture_output=True, text=True,
                                check=True, timeout=5)
        readback = json.loads(status.stdout.splitlines()[1])["result"]
        self.assertEqual(readback["active"], active)
        self.assertEqual(readback["parked"], parked)
        self.assertEqual(state_file.read_text(), initial)

    def test_packaged_entry_requires_workspace_before_creating_state(self):
        result = subprocess.run([sys.executable, str(SCRIPT), "worker"], cwd=self.state,
                                input="", capture_output=True, text=True, timeout=5)
        self.assertEqual(result.returncode, 2)
        self.assertIn("--workspace", result.stderr)
        self.assertEqual(list(self.state.iterdir()), [])

    def test_rejects_missing_workspace_markers_without_creating_state(self):
        result = subprocess.run([sys.executable, str(SCRIPT), "worker", "--workspace", str(self.state)],
                                input="", capture_output=True, text=True, timeout=5)
        self.assertEqual(result.returncode, 1)
        self.assertIn("existing 2water queue checkout", json.loads(result.stdout)["error"])
        self.assertFalse((self.state / queue.STATE_DIRECTORY).exists())

    def test_deployer_uses_canonical_workspace_for_binding_script_and_child(self):
        workspace = (self.state / "canonical").resolve()
        workspace.mkdir()
        alias = self.state / "alias"
        alias.symlink_to(workspace, target_is_directory=True)
        (workspace / "bindings.json").write_text(json.dumps({
            "origin": queue.DEVELOPMENT, "environment_id": "customer-source",
            "systems": {"demo": {"space_id": "36"}},
        }))
        worker = queue.Worker(self.tenant, self.state, lock_fd=0, workspace=workspace)
        worker.reserve(self.plan_args())
        tool = "deploy-subsystems-development.mjs"
        argv = [tool, "preview", "--origin", queue.DEVELOPMENT, "--environment", "customer-source",
                "--workspace", str(alias), "--bindings", "bindings.json", "--system", "demo"]
        with patch.object(self.tenant, "redact", side_effect=lambda output: output, create=True), \
                patch.object(queue.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, "", "")) as run:
            worker.dispatch({"op": "inspect", "id": "9", "argv": argv})
            command = run.call_args.args[0]
            self.assertEqual(command[1], str(workspace / "tools" / tool))
            self.assertEqual(command[command.index("--workspace") + 1], str(workspace))
            self.assertEqual(run.call_args.kwargs["cwd"], workspace)
            self.assertEqual(run.call_args.kwargs["pass_fds"], (0,))
        self.assertFalse(self.tenant.writes)


if __name__ == "__main__":
    unittest.main()
