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
from intake_queue import PREFIX, QueueError, REVIEW, positive_id, resolve_workspace


EVIDENCE_ROOT = Path("outputs/kintone-env-steward")
OUTCOMES = {"passed": "通过", "failed": "未通过", "partial": "部分通过"}
SEND_RECEIPT = re.compile(r"intake-send-([1-9][0-9]*)-readback\.json")
WAIT_RECEIPT = re.compile(r"wait-reason-([1-9][0-9]*)\.readback\.json")


def revision(value):
    if isinstance(value, str) and re.fullmatch(r"[1-9][0-9]*", value):
        return int(value)
    return 0


def send_revisions(folder, record_key):
    revisions = set()
    for path in folder.glob("intake-send-*-readback.json"):
        name = SEND_RECEIPT.fullmatch(path.name)
        if name is None:
            continue
        receipt = json.loads(path.read_bytes())
        after = revision(receipt.get("revision"))
        if (receipt.get("record_key") == record_key and receipt.get("status") == REVIEW
                and "状态" in receipt.get("matched_fields", []) and after > int(name[1])):
            revisions.add(after)
    return sorted(revisions)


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


def read_order(base, record_id):
    maker_folder = base / "2water-queue" / record_id
    record_key = PREFIX + record_id
    sent = send_revisions(maker_folder, record_key)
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
    return {"id": record_id, "verified_send_revisions": sent, "reviews": reviews}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", required=True, type=Path)
    parser.add_argument("--id", required=True, nargs="+", help="Native work order record IDs")
    args = parser.parse_args()
    try:
        base = resolve_workspace(args.workspace) / EVIDENCE_ROOT
        if not base.is_dir():
            parser.error("The workspace does not contain queue evidence")
        ids = dict.fromkeys(positive_id(value) for value in args.id)
        result = {"schema_version": "1.0", "orders": [read_order(base, item) for item in ids]}
    except QueueError as error:
        parser.error(str(error))
    except (OSError, ValueError, TypeError, AttributeError):
        parser.error("A local receipt or review file does not contain readable evidence")
    print(json.dumps(result, ensure_ascii=True))


if __name__ == "__main__":
    main()
