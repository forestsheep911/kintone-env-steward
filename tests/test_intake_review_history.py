from hashlib import sha256
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("review_history", ROOT / "tools/2water-review-history.py")
history = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(history)

KEY = history.PREFIX + "38"
DELIVERY = "https://example.test/k/#/space/3"


class ReviewHistoryTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.maker = self.base / "2water-queue/38"
        self.reviewer = self.base / "intake-review-cycle/ticket-38"
        self.maker.mkdir(parents=True)
        self.reviewer.mkdir(parents=True)

    def save(self, path, value):
        path.write_text(json.dumps(value), encoding="utf-8")

    def send(self, before, after, key=KEY, **extra):
        self.save(self.maker / f"intake-send-{before}-readback.json", {
            "record_key": key, "revision": str(after), "status": history.REVIEW,
            "matched_fields": ["状态"], **extra,
        })

    def review(self, name, before, result, *, after=None):
        report = self.reviewer / f"{name}-report.json"
        notes = f"检查结果 {before}"
        self.save(report, {
            "record_key": KEY, "url": DELIVERY, "result": result, "notes": notes, "checks": ["样本核对"],
        })
        self.save(self.reviewer / f"{name}-review-preview.json", {
            "id": "38", "source_revision": str(before), "delivery_url": DELIVERY,
            "evidence_sha256": sha256(report.read_bytes()).hexdigest(),
            "append": f"独立复验{history.OUTCOMES[result]}：{notes}",
        })
        self.save(self.reviewer / f"{name}-review-preview.readback.json", {
            "id": "38", "revision": str(after or before + 1), "status": history.REVIEW,
            "acceptance_status": "待确认", "delivery_url": DELIVERY, "review_note_verified": True,
        })
        return report

    def test_exact_reviews_keep_initial_failure_and_later_pass(self):
        self.send(10, 12)
        self.send(4, 6)
        self.send(2, 3, history.PREFIX + "39")
        self.review("first", 6, "failed")
        self.review("second", 12, "passed")
        order = history.read_order(self.base, "38")
        self.assertEqual(order["verified_send_revisions"], [6, 12])
        self.assertEqual(
            [(item["binding"], item["send_revision"], item["result"]) for item in order["reviews"]],
            [("exact_first_observed", 6, "failed"), ("exact_later_observed", 12, "passed")],
        )

    def test_gap_is_not_classified_as_first_pass_or_resubmission(self):
        self.send(4, 6)
        self.review("with-gap", 7, "partial")
        self.send(10, 11)
        self.review("before-any-preserved-send", 4, "passed")
        entries = history.read_order(self.base, "38")["reviews"]
        self.assertEqual(
            [(item["binding"], item["send_revision"], item["result"]) for item in entries],
            [("no_prior_verified_send", None, "passed"), ("intervening_updates", 6, "partial")],
        )

    def test_verified_review_report_can_use_a_historical_filename(self):
        self.send(4, 6)
        report = self.review("first", 6, "partial")
        report.rename(self.reviewer / "independent-first-review.json")
        entries = history.read_order(self.base, "38")["reviews"]
        self.assertEqual([(item["binding"], item["result"]) for item in entries],
                         [("exact_first_observed", "partial")])

    def test_tampered_report_and_unwritten_preview_are_excluded(self):
        self.send(4, 6)
        report = self.review("changed", 6, "passed")
        report.write_bytes(report.read_bytes() + b" ")
        self.review("unwritten", 7, "passed", after=7)
        self.review("no-receipt", 8, "passed")
        (self.reviewer / "no-receipt-review-preview.readback.json").unlink()
        self.assertEqual(history.read_order(self.base, "38")["reviews"], [])

    def test_pre_submit_review_requires_the_exact_receipt_checkpoint_and_original_report(self):
        origin = next(iter(history.DELIVERY_SECRETS))
        url = origin + "/k/#/space/3"
        parked = "2026-12-04T01:02:03+00:00"
        report = self.reviewer / "from-browser.json"
        self.save(report, {"record_key": KEY, "observed_source_revision": "3", "url": url,
                           "result": "passed", "notes": "普通岗位复验", "checks": ["核对明细"]})
        report_hash = sha256(report.read_bytes()).hexdigest()
        packet = self.maker / "ready.json"
        self.save(packet, {"record_key": KEY, "source_revision": "3", "target_origin": origin,
                           "target_space": "3", "parked_at": parked, "independent_report": report.relative_to(self.base).as_posix(),
                           "report_sha256": report_hash})
        digest = sha256(packet.read_bytes()).hexdigest()
        self.send(4, 6, delivery_url=url)
        self.assertEqual(history.read_order(self.base, "38")["pre_submit_reviews"], [])
        checkpoint = {"parked_at": parked, "evidence": {"path": "38/ready.json", "sha256": digest}}
        self.send(4, 6, delivery_url=url, pre_submit_readiness=checkpoint)
        history_before_change = history.read_order(self.base, "38")
        self.assertEqual(history_before_change["pre_submit_reviews"], [{
            "source_revision": 3, "send_revision": 6, "report_sha256": report_hash, "readiness_sha256": digest,
        }])
        self.assertEqual(history_before_change["reviews"], [])

        self.send(4, 6, delivery_url=origin + "/k/#/space/4", pre_submit_readiness=checkpoint)
        self.assertEqual(history.read_order(self.base, "38")["pre_submit_reviews"], [])
        self.send(4, 6, delivery_url=url, pre_submit_readiness={**checkpoint, "parked_at": "another checkpoint"})
        self.assertEqual(history.read_order(self.base, "38")["pre_submit_reviews"], [])
        self.send(4, 6, delivery_url=url, pre_submit_readiness=checkpoint)
        report.write_bytes(report.read_bytes() + b" ")
        self.assertEqual(history.read_order(self.base, "38")["pre_submit_reviews"], [])

    def test_wait_reason_receipt_explains_only_one_revision(self):
        self.send(4, 6)
        self.review("after-note", 7, "passed")
        self.review("after-unknown-change", 8, "partial")
        preview = self.maker / "wait-preview.json"
        self.save(preview, {"record_key": KEY, "source_revision": "6"})
        self.save(self.maker / "wait-reason-6.intent.json", {
            "record_key": KEY, "revision": "6",
            "preview": {"path": "38/wait-preview.json", "sha256": sha256(preview.read_bytes()).hexdigest()},
        })
        self.save(self.maker / "wait-reason-6.readback.json", {
            "record_key": KEY, "status": history.REVIEW, "revision": "7",
        })
        entries = history.read_order(self.base, "38")["reviews"]
        self.assertEqual([item["binding"] for item in entries],
                         ["first_observed_wait_reason_only", "intervening_updates"])
        preview.write_bytes(preview.read_bytes() + b" ")
        entries = history.read_order(self.base, "38")["reviews"]
        self.assertTrue(all(item["binding"] == "intervening_updates" for item in entries))
