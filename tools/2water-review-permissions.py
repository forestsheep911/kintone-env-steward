"""Compare declared record and field access using ordinary Kintone trial identities."""

import argparse
import json
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit

SCRIPTS = Path(__file__).resolve().parents[1] / (
    "plugins/kintone-env-steward/skills/kintone-intake-operator/scripts"
)
sys.path.insert(0, str(SCRIPTS))
from intake_queue import (Kintone, KintoneHTTPError, MAKING, PREFIX, QueueError, STATE_DIRECTORY, Worker,
                          delivery_origin, emit, load_login_reference, now, positive_id, require,
                          require_reconciled, resolve_workspace)


RIGHTS = {"viewable", "editable", "deletable"}
FIELD_RIGHTS = {"viewable", "editable"}


def valid_rights(value, keys=RIGHTS):
    return isinstance(value, dict) and value.keys() == keys and all(type(item) is bool for item in value.values())


def check_plan(plan):
    require(isinstance(plan, dict) and plan.keys() == {"schema_version", "order_id", "app_id", "roles"}
            and plan["schema_version"] == "1.0", "Expected a record permission review plan v1.0")
    order_id, app_id = positive_id(plan["order_id"]), positive_id(plan["app_id"])
    roles = plan["roles"]
    require(isinstance(roles, dict) and roles, "Declare at least one ordinary trial role")
    users, samples = set(), set()
    for label, role in roles.items():
        require(re.fullmatch(r"[a-z][a-z0-9_]*", label) and isinstance(role, dict)
                and role.keys() == {"login", "records"}, "Invalid role or unknown role settings")
        login, records = role["login"], role["records"]
        require(isinstance(login, str) and re.fullmatch(f"ticket{order_id}-[a-z0-9-]+", login) and login not in users,
                "Each role needs its own target login for this trial")
        require(isinstance(records, dict) and records, "Add at least one sample and expected rights for each role")
        users.add(login)
        for record_id, rights in records.items():
            samples.add(positive_id(record_id))
            require(isinstance(rights, dict) and valid_rights({key: value for key, value in rights.items() if key != "fields"}),
                    "Expected three explicit boolean rights for each record")
            if "fields" in rights:
                fields = rights["fields"]
                require(isinstance(fields, dict) and fields and all(
                    re.fullmatch(r"[^\x00-\x1f\x7f]{1,128}", code) and valid_rights(value, FIELD_RIGHTS)
                    for code, value in fields.items()), "Expected explicit view and edit rights for each named field")
    require(len(samples) <= 100, "The plan may compare at most 100 distinct sample records")
    return order_id, app_id, roles, samples


def parked_target(api, workspace, order_id, record):
    require(workspace is not None and record["状态"] == MAKING,
            "Provide the queue workspace for a parked trial before formal delivery")
    workspace = resolve_workspace(workspace)
    worker = Worker(api, workspace / STATE_DIRECTORY, workspace=workspace)
    ticket = worker.tickets.get(PREFIX + order_id)
    require(ticket and ticket["state"] == "parked" and ticket["source_status"] == MAKING
            and ticket["revision"] == record["$revision"]
            and ticket["parking"]["target_url"] == record["target_url"],
            "The parked checkpoint must match the current source order and target")
    require_reconciled(ticket)
    target = ticket["target"]
    space_id = positive_id(target["space"])
    require((target.get("new_space_name") or "").endswith(f" [2water 617-{order_id}]"),
            "The parked checkpoint must bind this trial's private Space")
    parked_at = ticket["parking"]["parked_at"]
    require(isinstance(parked_at, str) and parked_at.strip(), "The parked checkpoint has no timestamp")
    worker.verify_parking_target(record, ticket)
    return target["origin"], space_id, parked_at


def checked_target(api, order_id, app_id, *, workspace=None):
    api.source()
    record = api.record(order_id)
    require(record["order_kind"] == "原始需求" and (record["request_title"] or "").startswith("【虚构试跑】"),
            "This review applies to original synthetic trials")
    delivery = record["delivery_url"] or ""
    parked_at = None
    if delivery:
        origin = delivery_origin(delivery)
        url = urlsplit(delivery)
        match = re.fullmatch(r"/space/([1-9][0-9]*)", url.fragment)
        require(match and url.path in {"/k", "/k/"} and not url.query and origin == delivery_origin(record["target_url"]),
                "The original order must have a formal Space link in its authorized delivery environment")
        space_id = match[1]
        space = api.space(space_id, origin)
        require(space["private"] and not space["guest"] and space["name"].endswith(f" [2water 617-{order_id}]"),
                "Unexpected private development Space")
    else:
        origin, space_id, parked_at = parked_target(api, workspace, order_id, record)
    app = api.request(origin, "app", {"id": app_id})
    require(app["appId"] == app_id and app["spaceId"] == space_id, "The App is outside the trial's delivery Space")
    return record, origin, space_id, parked_at


def sample_revisions(api, origin, app_id, records):
    ids = ", ".join(sorted(records, key=int))
    params = {"app": app_id, "query": f"$id in ({ids}) order by $id asc limit 100",
              "fields[0]": "$id", "fields[1]": "$revision"}
    result = api.request(origin, "records", params)["records"]
    revisions = {positive_id(row["$id"]["value"]): positive_id(row["$revision"]["value"]) for row in result}
    require(len(revisions) == len(result) and revisions.keys() <= records, "Unexpected sample IDs in the record list")
    return revisions


def baseline(api, origin, app_id, records, *, check_fields=False):
    app_acl = api.request(origin, "app/acl", {"app": app_id})
    record_acl = api.request(origin, "record/acl", {"app": app_id})
    revision = positive_id(app_acl["revision"])
    require(record_acl["revision"] == revision, "App and record rules must be read at the same published revision")
    if check_fields:
        field_acl = api.request(origin, "field/acl", {"app": app_id})
        require(field_acl["revision"] == revision, "Field rules must be read at the same published revision")
    samples = sample_revisions(api, origin, app_id, records)
    require(samples.keys() == records, "Each declared sample must exist in the bound App")
    return revision, samples


def ordinary_login(origin, user):
    api = Kintone()
    login = load_login_reference(origin, "kintone-" + user)
    require(login[0] == user, "The target credential does not belong to the declared trial role")
    api.credentials[origin] = login
    return api


def inspect_role(api, origin, app_id, expected, revisions):
    records = set(expected)
    assessed = api.request(origin, "records/acl/evaluate", {
        "app": app_id, **{f"ids[{index}]": key for index, key in enumerate(sorted(records, key=int))}
    })["rights"]
    assessments = {row["id"]: row for row in assessed}
    require(len(assessments) == len(assessed) and assessments.keys() == records
            and all(valid_rights(row["record"]) for row in assessed),
            "Record permissions response did not contain the full role matrix")
    listed = sample_revisions(api, origin, app_id, records)
    result = {}
    for record_id, expected_rights in expected.items():
        evaluated = assessments[record_id]
        row = {}
        direct_revision = None
        try:
            row = api.request(origin, "record", {"app": app_id, "id": record_id})["record"]
            require(row["$id"]["value"] == record_id, "Direct read returned a different sample")
            direct_revision = positive_id(row["$revision"]["value"])
            status = 200
        except KintoneHTTPError as error:
            if error.status != 403:
                raise
            status = 403
        revision = revisions[record_id]
        read_allowed = direct_revision == revision and listed.get(record_id) == revision
        read_denied = status == 403 and record_id not in listed
        matched = (evaluated["record"] == {key: expected_rights[key] for key in RIGHTS}
                   and (read_allowed if expected_rights["viewable"] else read_denied))
        entry = {"rights": evaluated["record"], "listed": record_id in listed, "direct_http": status}
        if "fields" in expected_rights:
            expected_fields = expected_rights["fields"]
            field_rights = evaluated.get("fields")
            require(isinstance(field_rights, dict) and all(valid_rights(field_rights.get(code), FIELD_RIGHTS)
                    for code in expected_fields), "Field permissions response did not contain every declared field")
            entry["fields"] = {code: {"rights": field_rights[code], "present_in_detail": code in row}
                               for code in expected_fields}
            matched = matched and all(
                entry["fields"][code] == {"rights": field, "present_in_detail": field["viewable"]}
                for code, field in expected_fields.items()
            )
        result[record_id] = {**entry, "matches_expected": matched}
    return result


def review(api, plan, resolve_role=ordinary_login, *, workspace=None):
    order_id, app_id, roles, records = check_plan(plan)
    source, origin, space_id, parked_at = checked_target(api, order_id, app_id, workspace=workspace)
    check_fields = any("fields" in rights for role in roles.values() for rights in role["records"].values())
    revisions = baseline(api, origin, app_id, records, check_fields=check_fields)
    observed = {}
    for label, role in roles.items():
        ordinary = resolve_role(origin, role["login"])
        observed[label] = inspect_role(ordinary, origin, app_id, role["records"], revisions[1])
    require(baseline(api, origin, app_id, records, check_fields=check_fields) == revisions,
            "Published settings or samples changed during the review")
    after = api.record(order_id)
    require(after["$revision"] == source["$revision"] and after["delivery_url"] == source["delivery_url"],
            "The source order or delivery changed during the review")
    if parked_at is not None:
        require(parked_target(api, workspace, order_id, after) == (origin, space_id, parked_at),
                "The parked delivery changed during the review")
    return {
        "schema_version": "1.0", "observed_at": now(), "record_key": PREFIX + order_id,
        "source_revision": source["$revision"], "source_status": source["状态"],
        **({"parked_at": parked_at} if parked_at is not None else {}),
        "target": {"origin": origin, "space": space_id, "app": app_id, "revision": revisions[0]},
        "sample_revisions": revisions[1], "roles": observed,
        "result": "passed" if all(item["matches_expected"] for cases in observed.values() for item in cases.values()) else "failed",
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("plan", type=Path)
    parser.add_argument("--workspace", type=Path, help="Queue checkout for a parked trial before formal delivery")
    args = parser.parse_args()
    api = Kintone()
    try:
        result = review(api, json.loads(args.plan.read_bytes()), workspace=args.workspace)
        emit(result, api)
        return int(result["result"] != "passed")
    except QueueError as error:
        emit({"error": str(error)}, api)
    except (OSError, ValueError, TypeError, KeyError):
        emit({"error": "The plan or Kintone response is incomplete"}, api)
    return 1


if __name__ == "__main__":
    sys.exit(main())
