import copy
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("review", ROOT / "tools/2water-review.py")
review = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(review)


class Source:
    def __init__(self):
        self.row = {
            "$id": "33", "$revision": "6", "状态": review.REVIEW, "acceptance_status": "待确认",
            "request_title": "【虚构试跑】展位安排", "order_kind": "原始需求",
            "delivery_url": review.DEVELOPMENT + "/k/#/space/51",
            "target_url": review.DEVELOPMENT + "/",
            "delivery_notes": "接单方已完成自测。\n",
            "acceptance_owner": [{"code": "reviewer"}],
        }
        self.requests = []
        self.lose_reply = False

    def source(self):
        pass

    def record(self, record_id):
        assert record_id == "33"
        return copy.deepcopy(self.row)

    def login(self, origin):
        assert origin == review.SOURCE
        return ("reviewer", "synthetic-password", "synthetic-header")

    def space(self, space_id, origin=review.DEVELOPMENT):
        assert space_id == "51"
        assert origin == review.DEVELOPMENT
        return {"name": "展位安排 [2water 617-33]", "private": True, "guest": False}

    def request(self, origin, endpoint, *, body):
        assert origin == review.SOURCE and endpoint == "record"
        assert body["app"] == 617 and body["id"] == "33"
        assert body["revision"] == self.row["$revision"]
        assert set(body["record"]) == {"delivery_notes"}
        self.requests.append(body)
        self.row["delivery_notes"] = body["record"]["delivery_notes"]["value"]
        self.row["$revision"] = str(int(self.row["$revision"]) + 1)
        if self.lose_reply:
            raise review.QueueError("Response lost")


class ReviewTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.folder = Path(temporary.name)
        self.report = self.folder / "report.json"
        self.preview = self.folder / "preview.json"
        self.api = Source()
        self.report.write_text(json.dumps({
            "record_key": review.PREFIX + "33",
            "url": self.api.row["delivery_url"],
            "result": "passed",
            "notes": "独立样本从原记录回读正确。",
            "checks": ["查对样本 ID"],
        }), encoding="utf-8")

    def make_preview(self):
        return review.preview(self.api, "33", self.report, self.preview)["sha256"]

    def test_lost_reply_is_reconciled_and_repeat_does_not_append(self):
        digest = self.make_preview()
        self.assertFalse(self.api.requests)
        self.api.lose_reply = True
        expected = self.api.row["delivery_notes"] + "\n\n独立复验通过：独立样本从原记录回读正确。"
        result = review.append_review(self.api, self.report, self.preview, digest)
        self.assertEqual((result["outcome"], result["revision"], result["acceptance_status"]),
                         ("reconciled", "7", "待确认"))
        self.assertEqual(self.api.row["delivery_notes"], expected)
        self.assertEqual(review.append_review(self.api, self.report, self.preview, digest)["outcome"],
                         "already_present")
        self.assertEqual(len(self.api.requests), 1)
        self.assertEqual(json.loads(self.preview.with_suffix(".readback.json").read_text()), result)

    def test_revision_drift_refuses_to_write(self):
        digest = self.make_preview()
        self.api.row.update({"$revision": "7", "delivery_notes": "后续有新回填"})
        with self.assertRaisesRegex(review.QueueError, "source record changed"):
            review.append_review(self.api, self.report, self.preview, digest)
        self.assertFalse(self.api.requests)

    def test_approval_change_must_not_be_overwritten(self):
        digest = self.make_preview()
        self.api.row["acceptance_status"] = "通过"
        with self.assertRaisesRegex(review.QueueError, "waiting for formal acceptance"):
            review.append_review(self.api, self.report, self.preview, digest)
        self.assertFalse(self.api.requests)

    def test_evidence_changed_after_preview_refuses_to_write(self):
        digest = self.make_preview()
        self.report.write_text(self.report.read_text() + "\n")
        with self.assertRaisesRegex(review.QueueError, "evidence changed"):
            review.append_review(self.api, self.report, self.preview, digest)
        self.assertFalse(self.api.requests)
