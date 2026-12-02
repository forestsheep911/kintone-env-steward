"""Publish one synthetic intake order to 2water App 617 from a verified preview."""

import argparse
import fcntl
import hashlib
import json
from pathlib import Path
import sys

SCRIPTS = Path(__file__).resolve().parents[1] / (
    "plugins/kintone-env-steward/skills/kintone-intake-operator/scripts"
)
sys.path.insert(0, str(SCRIPTS))
from intake_queue import (DEFAULT_DEVELOPMENT, DELIVERY_SECRETS, Kintone, QueueError, SOURCE, WAITING,
                          emit, missing_handoff, normalize, now, positive_id,
                          require, resolve_workspace, save_json)


DRAFT_FIELDS = {"request_title", "business_request", "acceptance_criteria"}
ROLES = ("request_owner", "acceptance_owner")
REVIEW_ROOT = Path("outputs/kintone-env-steward/intake-review-cycle")


def role_hash(actor):
    return hashlib.sha256(actor.encode()).hexdigest()


def find_title(api, title):
    query = f"request_title = {json.dumps(title, ensure_ascii=False)} limit 2"
    rows = api.request(SOURCE, "records", {"app": 617, "query": query})["records"]
    require(len(rows) <= 1, "More than one source record has this exact title")
    require(all(row["request_title"]["value"] == title for row in rows),
            "Title lookup returned a different title")
    return rows


def describe_order(api, draft, target_origin=DEFAULT_DEVELOPMENT):
    require(isinstance(draft, dict) and draft.keys() == DRAFT_FIELDS and
            all(isinstance(value, str) and value.strip() for value in draft.values()),
            "Provide a title, business request and acceptance criteria")
    title = draft["request_title"]
    require(title.startswith("【虚构试跑】") and title.removeprefix("【虚构试跑】").strip(),
            "Use a unique synthetic trial title starting with 【虚构试跑】")
    require(target_origin in DELIVERY_SECRETS, "Choose a known development target")
    api.source()
    form = api.request(SOURCE, "app/form/fields", {"app": 617})
    actor = api.login(SOURCE)[0]
    values = {**draft, "customer_name": "虚构客户", "target_url": target_origin + "/",
              "access_handoff": "已核验", "order_kind": "原始需求"}
    for code, value in values.items():
        definition = form["properties"][code]
        maximum = definition.get("maxLength")
        if maximum:
            require(len(value) <= int(maximum),
                    f"{code} exceeds its current field limit ({len(value)}/{maximum} characters)")
        options = definition.get("options")
        if options:
            require(value in options, f"{code} is not allowed by the current field options")
    for role in ROLES:
        require(form["properties"][role]["type"] == "USER_SELECT", "Source role field changed")
    api.request(target_origin, "apps", {"limit": 1})
    return {
        "schema_version": "1.0", "source_origin": SOURCE, "source_app": 617, "source_space": 16,
        "source_form_revision": form["revision"], "target_origin": target_origin,
        "record": values, "role_code_sha256": role_hash(actor),
    }, actor


def preview(api, draft, path, target_origin=DEFAULT_DEVELOPMENT):
    description, _ = describe_order(api, draft, target_origin)
    require(not find_title(api, draft["request_title"]), "A record with this title already exists")
    require(not path.exists(), "Choose a new path for the preview")
    path.parent.mkdir(parents=True, exist_ok=True)
    save_json(path, description)
    return {"status": "previewed", "path": str(path), "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}


def verified_record(row, values, actor, *, expected_id=None):
    require(all(row.get(field, {}).get("value") == value for field, value in values.items()),
            "Existing source record fields do not match the preview")
    require(all([person["code"] for person in row[role]["value"]] == [actor] for role in ROLES),
            "Existing source record roles do not match the preview")
    verified = normalize(row)
    identifier = verified["$id"]
    require(expected_id is None or identifier == expected_id, "Created ID and source readback disagree")
    require(verified["状态"] == WAITING and not missing_handoff(verified),
            "Source record is not waiting with verified handoff")
    return {"id": identifier, "revision": verified["$revision"], "title": values["request_title"],
            "status": verified["状态"], "url": f"{SOURCE}/k/617/show#record={identifier}",
            "verified_at": now()}


def publish(api, saved_preview, digest, state):
    raw = saved_preview.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == digest, "Preview digest does not match")
    saved = json.loads(raw)
    values = saved["record"]
    description, actor = describe_order(api, {field: values[field] for field in DRAFT_FIELDS}, saved["target_origin"])
    require(description == saved, "Preview does not match the current source form and roles")
    title = values["request_title"]
    attempt_name = hashlib.sha256(title.encode()).hexdigest()
    attempts = state / "publisher-attempts"
    attempts.mkdir(parents=True, exist_ok=True)
    attempt = attempts / f"{attempt_name}.json"

    with (state / "publisher.lock").open("a") as lock:
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
        rows = find_title(api, title)
        if attempt.exists():
            require(json.loads(attempt.read_text(encoding="utf-8"))["preview_sha256"] == digest,
                    "A different preview already attempted this title")
        expected_id = None
        if not rows:
            require(not attempt.exists(), "A previous create attempt is unresolved. Check the original title before retrying")
            save_json(attempt, {"preview_sha256": digest, "title": title, "attempted_at": now()})
            request = {key: {"value": value} for key, value in values.items()}
            request.update({role: {"value": [{"code": actor}]} for role in ROLES})
            outcome = "created"
            try:
                result = api.request(SOURCE, "record", body={"app": 617, "record": request}, method="POST")
                expected_id = positive_id(str(result["id"]))
            except (QueueError, KeyError, TypeError):
                outcome = "reconciled"
            rows = find_title(api, title)
            require(rows, "Create outcome is unresolved. Check the original title before retrying")
        else:
            outcome = "already_present"
        result = verified_record(rows[0], values, actor, expected_id=expected_id)
        # Confirm the detail endpoint points to the same row before it is handed off.
        detail = api.request(SOURCE, "record", {"app": 617, "id": result["id"]})["record"]
        result = verified_record(detail, values, actor, expected_id=result["id"])
        result["creation_response"] = outcome
        folder = state / f"ticket-{result['id']}"
        folder.mkdir(exist_ok=True)
        if not (folder / "create-preview.json").exists():
            save_json(folder / "create-preview.json", saved)
        if not (folder / "create-readback.json").exists():
            save_json(folder / "create-readback.json", result)
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=Path, required=True)
    commands = parser.add_subparsers(dest="mode", required=True)
    build = commands.add_parser("preview")
    build.add_argument("draft", type=Path)
    build.add_argument("--out", type=Path, required=True)
    build.add_argument("--target-origin", choices=tuple(DELIVERY_SECRETS), default=DEFAULT_DEVELOPMENT)
    execute = commands.add_parser("publish")
    execute.add_argument("preview", type=Path)
    execute.add_argument("--sha256", required=True)
    args = parser.parse_args()
    api = Kintone()
    try:
        state = resolve_workspace(args.workspace) / REVIEW_ROOT
        if args.mode == "preview":
            out = args.out.expanduser().resolve()
            require(out.is_relative_to(state.resolve()), "Write the preview under the active intake review output")
            result = preview(api, json.loads(args.draft.read_text(encoding="utf-8")), out, args.target_origin)
        else:
            result = publish(api, args.preview, args.sha256, state)
        emit(result, api)
    except QueueError as error:
        emit({"error": str(error)}, api)
        sys.exit(1)
    except (KeyError, TypeError, ValueError, OSError):
        emit({"error": "Publisher input or kintone response is incomplete. Inspect the approved preview and source state."}, api)
        sys.exit(1)


if __name__ == "__main__":
    main()
