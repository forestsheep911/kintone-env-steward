"""Match preserved 2water send receipts and independent reviews by source revision."""

import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
import sys

SCRIPTS = Path(__file__).resolve().parents[1] / (
    "plugins/kintone-env-steward/skills/kintone-intake-operator/scripts"
)
sys.path.insert(0, str(SCRIPTS))
from intake_queue import DELIVERY_SECRETS, PREFIX, QueueError, REVIEW, positive_id, resolve_workspace


EVIDENCE_ROOT = Path("outputs/kintone-env-steward")
OUTCOMES = {"passed": "通过", "failed": "未通过", "partial": "部分通过"}
SEND_RECEIPT = re.compile(r"intake-send-([1-9][0-9]*)-readback\.json")
WAIT_RECEIPT = re.compile(r"wait-reason-([1-9][0-9]*)\.readback\.json")


def revision(value):
    if isinstance(value, str) and re.fullmatch(r"[1-9][0-9]*", value):
        return int(value)
    return 0


def send_receipts(folder, record_key):
    for path in folder.glob("intake-send-*-readback.json"):
        name = SEND_RECEIPT.fullmatch(path.name)
        if name is None:
            continue
        receipt = json.loads(path.read_bytes())
        after = revision(receipt.get("revision"))
        if (receipt.get("record_key") == record_key and receipt.get("status") == REVIEW
                and "状态" in receipt.get("matched_fields", []) and after > int(name[1])):
            yield int(name[1]), after, receipt


def matching_json(root, relative, digest, scope):
    if not isinstance(relative, str) or not relative:
        return None
    path = (root / relative.replace("\\", "/")).resolve()
    if not path.is_relative_to(scope.resolve()) or not path.is_file():
        return None
    payload = path.read_bytes()
    if sha256(payload).hexdigest() != digest:
        return None
    parsed = json.loads(payload)
    return parsed if isinstance(parsed, dict) else None


def verified_pre_submit_review(workspace, maker_folder, record_key, before, after, receipt):
    checkpoint = receipt.get("pre_submit_readiness")
    if not isinstance(checkpoint, dict) or not checkpoint.get("parked_at"):
        return None
    evidence = checkpoint.get("evidence")
    if not isinstance(evidence, dict):
        return None
    readiness_digest = evidence.get("sha256")
    packet = matching_json(maker_folder.parent, evidence.get("path"), readiness_digest, maker_folder)
    if not packet or packet.get("record_key") != record_key or packet.get("parked_at") != checkpoint["parked_at"]:
        return None
    reviewed = revision(packet.get("source_revision"))
    delivery, origin, space = receipt.get("delivery_url"), packet.get("target_origin"), packet.get("target_space")
    if (not 0 < reviewed < before or not revision(space) or origin not in DELIVERY_SECRETS
            or delivery != f"{origin}/k/#/space/{space}"):
        return None
    report_digest = packet.get("report_sha256")
    report = matching_json(workspace, packet.get("independent_report"), report_digest, workspace)
    if (not report or report.get("record_key") != record_key or report.get("url") != delivery
            or revision(report.get("observed_source_revision")) != reviewed or report.get("result") != "passed"
            or not isinstance(report.get("notes"), str) or not report["notes"].strip()
            or not isinstance(report.get("checks"), list) or not report["checks"]):
        return None
    return {"source_revision": reviewed, "send_revision": after,
            "readiness_sha256": readiness_digest, "report_sha256": report_digest}


def wait_reason_updates(folder, record_key):
    updates = set()
    for path in folder.glob("wait-reason-*.readback.json"):
        name = WAIT_RECEIPT.fullmatch(path.name)
        if name is None:
            continue
        receipt = json.loads(path.read_bytes())
        before = int(name[1])
        if (receipt.get("record_key") != record_key or receipt.get("status") != REVIEW
                or revision(receipt.get("revision")) != before + 1):
            continue
        intent_path = path.with_name(f"wait-reason-{before}.intent.json")
        if not intent_path.is_file():
            continue
        intent = json.loads(intent_path.read_bytes())
        if intent.get("record_key") != record_key or revision(intent.get("revision")) != before:
            continue
        reference = intent.get("preview", {})
        preview_path = (folder.parent / reference.get("path", "").replace("\\", "/")).resolve()
        if not preview_path.is_relative_to(folder.resolve()) or not preview_path.is_file():
            continue
        payload = preview_path.read_bytes()
        if sha256(payload).hexdigest() != reference.get("sha256"):
            continue
        preview = json.loads(payload)
        if preview.get("record_key") == record_key and revision(preview.get("source_revision")) == before:
            updates.add(before)
    return updates


def verified_reviews(folder, record_id):
    report_files = {}
    for path in folder.glob("*.json"):
        if path.is_file():
            payload = path.read_bytes()
            report_files[sha256(payload).hexdigest()] = payload

    for path in sorted(folder.glob("*review*.readback.json")):
        receipt = json.loads(path.read_bytes())
        if (receipt.get("id") != record_id or receipt.get("status") != REVIEW
                or receipt.get("acceptance_status") != "待确认"
                or receipt.get("review_note_verified") is not True):
            continue
        preview_path = path.with_name(path.name.removesuffix(".readback.json") + ".json")
        if not preview_path.is_file():
            continue
        preview = json.loads(preview_path.read_bytes())
        before, after = revision(preview.get("source_revision")), revision(receipt.get("revision"))
        digest = preview.get("evidence_sha256")
        delivery = receipt.get("delivery_url")
        if (preview.get("id") != record_id or not delivery or preview.get("delivery_url") != delivery
                or not 0 < before < after or digest not in report_files):
            continue
        report = json.loads(report_files[digest])
        result, notes = report.get("result"), report.get("notes")
        if (report.get("record_key") == PREFIX + record_id and report.get("url") == delivery
                and result in OUTCOMES and isinstance(notes, str) and notes.strip()
                and isinstance(report.get("checks"), list) and report["checks"]
                and preview.get("append") == f"独立复验{OUTCOMES[result]}：{notes.strip()}"):
            yield before, after, digest, result


def read_order(base, record_id, *, workspace=None):
    maker_folder = base / "2water-queue" / record_id
    record_key = PREFIX + record_id
    receipts = sorted(send_receipts(maker_folder, record_key), key=lambda item: (item[1], item[0]))
    sent = sorted({after for _, after, _ in receipts})
    pre_submit = []
    for before, after, receipt in receipts:
        review = verified_pre_submit_review(workspace or base, maker_folder, record_key, before, after, receipt)
        if review and review not in pre_submit:
            pre_submit.append(review)
    wait_updates = wait_reason_updates(maker_folder, record_key)
    folder = base / "intake-review-cycle" / f"ticket-{record_id}"
    reviews = []
    seen = set()
    for before, after, digest, result in sorted(verified_reviews(folder, record_id)):
        key = (before, digest)
        if key in seen:
            continue
        seen.add(key)
        send = max((item for item in sent if item <= before), default=None)
        binding = "no_prior_verified_send"
        if send == before:
            binding = "exact_first_observed" if send == sent[0] else "exact_later_observed"
        elif send is not None:
            binding = "intervening_updates"
            covered = sum(send <= item < before for item in wait_updates)
            if covered == before - send:
                binding = "first_observed_wait_reason_only" if send == sent[0] else "later_observed_wait_reason_only"
        reviews.append({
            "source_revision": before, "written_revision": after, "send_revision": send,
            "binding": binding, "result": result, "report_sha256": digest,
        })
    return {"id": record_id, "verified_send_revisions": sent, "pre_submit_reviews": pre_submit, "reviews": reviews}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", required=True, type=Path)
    parser.add_argument("--id", required=True, nargs="+", help="Native work order record IDs")
    args = parser.parse_args()
    try:
        workspace = resolve_workspace(args.workspace)
        base = workspace / EVIDENCE_ROOT
        if not base.is_dir():
            parser.error("The workspace does not contain queue evidence")
        ids = dict.fromkeys(positive_id(value) for value in args.id)
        result = {"schema_version": "1.0", "orders": [read_order(base, item, workspace=workspace) for item in ids]}
    except QueueError as error:
        parser.error(str(error))
    except (OSError, ValueError, TypeError, AttributeError):
        parser.error("A local receipt or review file does not contain readable evidence")
    print(json.dumps(result, ensure_ascii=True))


if __name__ == "__main__":
    main()
