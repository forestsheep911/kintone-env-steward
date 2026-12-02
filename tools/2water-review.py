"""Append an independent review to an original 2water development trial."""

import argparse
import hashlib
import json
from pathlib import Path
import sys
from urllib.parse import urlsplit

SCRIPTS = Path(__file__).resolve().parents[1] / (
    "plugins/kintone-env-steward/skills/kintone-intake-operator/scripts"
)
sys.path.insert(0, str(SCRIPTS))
from intake_queue import (DEVELOPMENT, Kintone, PREFIX, QueueError, REVIEW, SOURCE,
                          delivery_origin, emit, now, positive_id, require, resolve_workspace, save_json)


OUTCOMES = {"passed": "通过", "failed": "未通过", "partial": "部分通过"}
REVIEW_ROOT = Path("outputs/kintone-env-steward/intake-review-cycle")


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def read_source(api, record_id):
    api.source()
    record = api.record(record_id)
    actor = api.login(SOURCE)[0]
    require(record["状态"] == REVIEW and record["acceptance_status"] == "待确认",
            "The original record must be waiting for formal acceptance")
    require((record["request_title"] or "").startswith("【虚构试跑】") and
            record["order_kind"] == "原始需求",
            "Review applies to original synthetic trials")
    require(any(user["code"] == actor for user in record["acceptance_owner"] or []),
            "The source account is not the acceptance owner")
    return record


def verify_space(api, record_id, delivery_url):
    url = urlsplit(delivery_url or "")
    origin = delivery_origin(delivery_url or "")
    require(url.path in {"/k", "/k/"} and
            not url.query and url.fragment.startswith("/space/"), "Expected the formal delivery Space link")
    space_id = positive_id(url.fragment.removeprefix("/space/"))
    space = api.space(space_id, origin)
    require(space["private"] and not space["guest"] and
            space["name"].endswith(f" [2water 617-{record_id}]"), "Unexpected development delivery Space")
    return origin, space_id


def bind_coverage(api, description, record, target, report, coverage_bytes):
    coverage = json.loads(coverage_bytes)
    require(coverage["record_key"] == report["record_key"] and coverage["source_revision"] == record["$revision"],
            "Review coverage belongs to a different order or source revision")
    require(coverage["review_result"] == report["result"], "The report disagrees with the checked review outcome")
    original_text = json.dumps([record["business_request"], record["acceptance_criteria"]],
                               ensure_ascii=False, separators=(",", ":")).encode()
    require(coverage["source_text_sha256"] == sha256(original_text), "The original criteria differ from the checked evidence")
    origin, space_id = target
    app_id, revision = positive_id(coverage["app"]), positive_id(coverage["app_revision"])
    app = api.request(origin, "app", {"id": app_id})
    require(app["appId"] == app_id and app["spaceId"] == space_id, "The reviewed App is outside the delivery Space")
    fields = api.request(origin, "app/form/fields", {"app": app_id})
    require(fields["revision"] == revision, "Published App revision changed after the review")
    description.update({"coverage_sha256": sha256(coverage_bytes), "reviewed_app": app_id,
                        "reviewed_app_revision": revision})


def describe(api, record_id, report, evidence_digest):
    record = read_source(api, record_id)
    require(set(report) == {"record_key", "url", "result", "notes", "checks"} and
            report["record_key"] == PREFIX + record_id and report["url"] == record["delivery_url"],
            "The independent review must identify this record and its current delivery")
    require(report["result"] in OUTCOMES and isinstance(report["notes"], str) and report["notes"].strip() and
            isinstance(report["checks"], list) and bool(report["checks"]),
            "Record the review result, notes and performed checks")
    require(delivery_origin(record["delivery_url"]) == delivery_origin(record["target_url"]),
            "Delivery URL points outside the order's authorized environment")
    target = verify_space(api, record_id, record["delivery_url"])
    prefix = "独立复验" + OUTCOMES[report["result"]] + "："
    return {
        "schema_version": "1.0",
        "id": record_id,
        "source_revision": record["$revision"],
        "delivery_url": record["delivery_url"],
        "evidence_sha256": evidence_digest,
        "previous_notes_sha256": sha256((record["delivery_notes"] or "").encode()),
        "append": prefix + report["notes"].strip(),
    }, record, target


def preview(api, record_id, report_path, preview_path, coverage_path=None):
    payload = report_path.read_bytes()
    report = json.loads(payload)
    description, record, target = describe(api, record_id, report, sha256(payload))
    if coverage_path is not None:
        bind_coverage(api, description, record, target, report, coverage_path.read_bytes())
    require(not preview_path.exists(), "Choose a new path for the review preview")
    save_json(preview_path, description)
    return {"status": "previewed", "path": str(preview_path), "sha256": sha256(preview_path.read_bytes())}


def append_review(api, report_path, preview_path, expected_sha256, coverage_path=None):
    raw = preview_path.read_bytes()
    require(sha256(raw) == expected_sha256, "Review preview digest does not match")
    saved = json.loads(raw)
    record_id = positive_id(saved["id"])
    payload = report_path.read_bytes()
    require(sha256(payload) == saved["evidence_sha256"], "The independent review evidence changed")
    coverage_bytes = coverage_path.read_bytes() if coverage_path is not None else None
    require(saved.get("coverage_sha256") == (sha256(coverage_bytes) if coverage_bytes is not None else None),
            "The checked review coverage was added, removed, or changed")
    report = json.loads(payload)
    current, record, target = describe(api, record_id, report, sha256(payload))
    old_notes = record["delivery_notes"] or ""
    addition = current["append"]
    require(saved["append"] == addition and saved["delivery_url"] == current["delivery_url"],
            "The reviewed delivery or note changed")
    matched = f"\n\n{addition}\n\n" in f"\n\n{old_notes}\n\n"
    outcome = "already_present"
    if not matched:
        if coverage_bytes is not None:
            bind_coverage(api, current, record, target, report, coverage_bytes)
        require(current == saved, "The source record changed. Read it again and generate a new preview.")
        new_notes = old_notes + "\n\n" + addition if old_notes else addition
        outcome = "written"
        try:
            api.request(SOURCE, "record", body={"app": 617, "id": record_id,
                "revision": saved["source_revision"], "record": {"delivery_notes": {"value": new_notes}}})
        except QueueError:
            outcome = "reconciled"
        record = read_source(api, record_id)
        require(record["delivery_notes"] == new_notes and record["delivery_url"] == saved["delivery_url"],
                "The append was not verified. Inspect the original before retrying.")
    receipt = {"id": record_id, "revision": record["$revision"], "status": record["状态"],
               "acceptance_status": record["acceptance_status"], "delivery_url": record["delivery_url"],
               "review_note_verified": True, "outcome": outcome, "verified_at": now()}
    receipt_path = preview_path.with_suffix(".readback.json")
    if not receipt_path.exists():
        save_json(receipt_path, receipt)
    return receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", required=True, type=Path)
    parser.add_argument("--id", required=True)
    parser.add_argument("--report", required=True, type=Path)
    parser.add_argument("--preview", required=True, type=Path)
    parser.add_argument("--coverage", type=Path, help="Bind the output of check-review-coverage.mjs")
    parser.add_argument("--sha256", help="Append using the approved preview digest; omit for read-only preview")
    args = parser.parse_args()
    api = Kintone()
    try:
        record_id = positive_id(args.id)
        state = resolve_workspace(args.workspace) / REVIEW_ROOT / f"ticket-{record_id}"
        report_path, preview_path = args.report.resolve(), args.preview.resolve()
        coverage_path = args.coverage.resolve() if args.coverage is not None else None
        reserved_paths = {report_path, preview_path, preview_path.with_suffix(".readback.json")}
        require(report_path.parent == state and preview_path.parent == state and
                len(reserved_paths) == 3 and (coverage_path is None or
                    (coverage_path.parent == state and coverage_path not in reserved_paths)),
                "Keep the review inputs and preview in distinct files under this ticket's evidence directory")
        if args.sha256:
            require(json.loads(preview_path.read_text(encoding="utf-8"))["id"] == record_id,
                    "The saved preview belongs to another ticket")
            result = append_review(api, report_path, preview_path, args.sha256, coverage_path)
        else:
            result = preview(api, record_id, report_path, preview_path, coverage_path)
        emit(result, api)
    except QueueError as error:
        emit({"error": str(error)}, api)
        sys.exit(1)
    except (KeyError, TypeError, ValueError, AttributeError, OSError):
        emit({"error": "Independent review input or source response is incomplete"}, api)
        sys.exit(1)


if __name__ == "__main__":
    main()
