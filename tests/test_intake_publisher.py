import copy
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("publish", ROOT / "tools/2water-publish.py")
publisher = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(publisher)


class Source:
    def __init__(self):
        self.revision = "1"
        self.rows = []
        self.mode = "success"
        self.create_calls = 0

    def source(self):
        pass

    def login(self, origin):
        return "operator", "fake-password", "fake-header"

    def request(self, origin, endpoint, params=None, body=None, *, method=None):
        if origin in publisher.DELIVERY_SECRETS:
            assert endpoint == "apps" and body is None
            return {"apps": []}
        assert origin == publisher.SOURCE and (params or body)["app"] == 617
        if endpoint == "app/form/fields":
            properties = {code: {} for code in (*publisher.DRAFT_FIELDS, "customer_name",
                                                  "target_url", "access_handoff", "order_kind")}
            properties["acceptance_criteria"]["maxLength"] = "255"
            properties["access_handoff"]["options"] = {"已核验": {}}
            properties.update({role: {"type": "USER_SELECT"} for role in publisher.ROLES})
            return {"revision": self.revision, "properties": properties}
        if endpoint == "records":
            return {"records": copy.deepcopy(self.rows)}
        assert endpoint == "record"
        if method != "POST":
            assert body is None and params["id"] == "34"
            return {"record": copy.deepcopy(self.rows[0])}
        self.create_calls += 1
        if self.mode == "lost_with_no_record":
            raise publisher.QueueError("Request outcome unknown")
        self.rows.append({**body["record"], "$id": {"value": "34"}, "$revision": {"value": "1"},
                          "状态": {"value": publisher.WAITING}, "创建时间": {"value": "2026-12-02T01:00:00Z"}})
        if self.mode == "lost_after_create":
            raise publisher.QueueError("Response lost")
        return {"id": "34"}


class PublishTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.state = Path(folder.name)
        self.path = self.state / "preview.json"
        self.api = Source()
        self.draft = {"request_title": "【虚构试跑】例行检查", "business_request": "记录检查结果",
                      "acceptance_criteria": "保存并读回一条虚构记录"}

    def begin(self):
        return publisher.preview(self.api, self.draft, self.path)["sha256"]

    def test_default_preview_uses_china_development_environment(self):
        self.begin()
        saved = json.loads(self.path.read_text(encoding="utf-8"))
        self.assertEqual(saved["target_origin"], publisher.DEFAULT_DEVELOPMENT)
        self.assertEqual(saved["record"]["target_url"], publisher.DEFAULT_DEVELOPMENT + "/")

    def test_publish_preserves_explicit_known_target_from_preview(self):
        target = next(origin for origin in publisher.DELIVERY_SECRETS if origin != publisher.DEFAULT_DEVELOPMENT)
        digest = publisher.preview(self.api, self.draft, self.path, target)["sha256"]
        publisher.publish(self.api, self.path, digest, self.state)
        self.assertEqual(self.api.rows[0]["target_url"]["value"], target + "/")

    def test_reconciles_created_record_after_response_loss_and_does_not_repost(self):
        digest = self.begin()
        self.assertEqual(self.api.create_calls, 0)
        self.api.mode = "lost_after_create"
        result = publisher.publish(self.api, self.path, digest, self.state)
        self.assertEqual((result["id"], result["creation_response"]), ("34", "reconciled"))
        self.assertEqual(self.api.create_calls, 1)
        self.assertEqual(publisher.publish(self.api, self.path, digest, self.state)["creation_response"],
                         "already_present")
        self.assertEqual(self.api.create_calls, 1)
        stored = json.loads((self.state / "ticket-34/create-readback.json").read_text())
        self.assertEqual(stored, result)

    def test_unresolved_write_is_not_retried(self):
        digest = self.begin()
        self.api.mode = "lost_with_no_record"
        with self.assertRaisesRegex(publisher.QueueError, "outcome is unresolved"):
            publisher.publish(self.api, self.path, digest, self.state)
        with self.assertRaisesRegex(publisher.QueueError, "attempt is unresolved"):
            publisher.publish(self.api, self.path, digest, self.state)
        self.assertEqual(self.api.create_calls, 1)

    def test_rechecks_live_schema_and_does_not_post_when_preview_changed(self):
        digest = self.begin()
        self.path.write_text(self.path.read_text() + "\n")
        with self.assertRaisesRegex(publisher.QueueError, "digest"):
            publisher.publish(self.api, self.path, digest, self.state)
        self.path.unlink()
        digest = self.begin()
        self.api.revision = "2"
        with self.assertRaisesRegex(publisher.QueueError, "current source form"):
            publisher.publish(self.api, self.path, digest, self.state)
        self.assertEqual(self.api.create_calls, 0)

    def test_same_title_with_different_content_stops_publish(self):
        digest = self.begin()
        publisher.publish(self.api, self.path, digest, self.state)
        self.api.rows[0]["business_request"]["value"] = "其他要求"
        with self.assertRaisesRegex(publisher.QueueError, "fields do not match"):
            publisher.publish(self.api, self.path, digest, self.state)
        self.assertEqual(self.api.create_calls, 1)

    def test_preview_checks_length_before_writing_anything(self):
        self.draft["acceptance_criteria"] = "长" * 256
        with self.assertRaisesRegex(publisher.QueueError, r"acceptance_criteria exceeds.*256/255"):
            self.begin()
        self.assertFalse(self.path.exists())
        self.assertEqual(self.api.create_calls, 0)
