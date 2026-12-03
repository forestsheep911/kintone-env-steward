"""Project-local queue for 2water App 617. The default command only reads Kintone."""

import argparse
import base64
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request


STATE_DIRECTORY = Path("outputs/kintone-env-steward/2water-queue")
SOURCE = "https://2water.cybozu.com"
DEVELOPMENT = "https://ndxlpzp2vhiq.cybozu.com"
DEFAULT_DEVELOPMENT = "https://jarvisneighborwhocanlendahand.cybozu.cn"
VAULT = "kv-boccaro-shared-e9219"
DELIVERY_SECRETS = {
    DEVELOPMENT: "kintone-steward-dev-login",
    DEFAULT_DEVELOPMENT: "kintone-steward-cn-dev-login",
}
SECRETS = {SOURCE: "kintone-2water-login", **DELIVERY_SECRETS}
PREFIX = "2water.cybozu.com/617/"
WAITING, MAKING, REVIEW, DONE = "待交接", "制作中", "待验收", "已交付"
WAIT_REASON = "queue_wait_reason"
FIELDS = (
    "$id", "$revision", "状态", "创建时间", "创建人", "执行者", "request_title",
    "business_request", "acceptance_criteria", "target_url", "access_handoff",
    "request_owner", "acceptance_owner", "delivery_url", "delivery_notes",
    "acceptance_status", "acceptance_feedback", "root_order_id", "order_kind",
)
ACTIONS = {
    "start": ("开始制作", WAITING, MAKING, "request_owner"),
    "send": ("提交验收", MAKING, REVIEW, "acceptance_owner"),
    "confirm": ("确认交付", REVIEW, DONE, None),
}
DEPLOYERS = {
    "deploy-subsystems-development.mjs": ({"preview", "verify", "recovery-preview"}, {"execute", "recovery-execute"}),
    "deploy-subsystem-examples.mjs": ({"seed-preview", "seed-verify"}, {"seed-execute"}),
}


class QueueError(Exception):
    pass


class KintoneHTTPError(QueueError):
    def __init__(self, method, endpoint, status):
        self.status = status
        super().__init__(f"Kintone {method} {endpoint} returned HTTP {status}")


def require(condition, message):
    if not condition:
        raise QueueError(message)


def resolve_workspace(path):
    workspace = Path(path).expanduser().resolve()
    require(workspace.is_dir() and (workspace / "tools/2water-queue.py").is_file() and
            (workspace / "docs/2water-queue.md").is_file(),
            "Workspace must be an existing 2water queue checkout")
    return workspace


def now():
    return datetime.now(timezone.utc).isoformat()


def positive_id(value):
    require(isinstance(value, str) and re.fullmatch(r"[1-9][0-9]*", value), "Invalid ID or revision")
    return value


def https_url(value):
    url = urlsplit(value)
    require(url.scheme == "https" and url.netloc == url.hostname, "Expected plain HTTPS URL")
    return url


def delivery_origin(value):
    url = https_url(value)
    origin = f"{url.scheme}://{url.netloc}"
    require(origin in DELIVERY_SECRETS, "Target is outside the known development environments")
    return origin


def _write_durable(path, content, *, replace):
    with tempfile.NamedTemporaryFile(mode="wb", dir=path.parent, delete=False) as file:
        temp = Path(file.name)
        try:
            file.write(content)
            file.flush()
            os.fsync(file.fileno())
            if replace:
                os.replace(temp, path)
            else:
                os.link(temp, path)
            directory = os.open(path.parent, os.O_RDONLY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
        finally:
            temp.unlink(missing_ok=True)


def save_json(path, value):
    _write_durable(path, json.dumps(value, ensure_ascii=False, indent=2).encode("utf-8"), replace=True)


def save_snapshot(workspace, record_id, stage, content):
    record_id = positive_id(record_id)
    require(isinstance(stage, str) and re.fullmatch(r"[a-z][a-z0-9-]{0,79}", stage),
            "Snapshot stage must be a single lowercase name, for example source-before")
    try:
        payload = json.loads(content)
    except (UnicodeError, ValueError) as error:
        raise QueueError("Provide valid JSON on standard input") from error
    require(isinstance(payload, (dict, list)), "Snapshot input must be a JSON object or array")

    directory = workspace / STATE_DIRECTORY / record_id / "snapshots"
    require(directory.resolve() == directory, "Snapshot directory must be inside the queue checkout without redirects")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = directory / f"{stage}.json"
    require(not path.is_symlink(), "Snapshot path must be a regular file within its stage directory")
    try:
        _write_durable(path, content, replace=False)
        status = "saved"
    except FileExistsError:
        require(path.is_file() and not path.is_symlink() and path.read_bytes() == content,
                "Snapshot already exists with different content. Use a new stage name for another observation")
        status = "already_saved"
    return {
        "record_key": PREFIX + record_id, "stage": stage, "status": status,
        "path": path.relative_to(workspace).as_posix(), "sha256": hashlib.sha256(content).hexdigest(),
    }


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def load_login_reference(origin, ref):
    require(origin in SECRETS, "Credential reference missing for this target")
    try:
        az = shutil.which("az") or "/opt/homebrew/bin/az"
        env = dict(os.environ)
        env.setdefault("AZURE_CONFIG_DIR", str(Path.home() / ".azure-boccaro"))
        result = subprocess.run(
            [az, "keyvault", "secret", "show", "--vault-name", VAULT, "--name", ref,
             "--query", "value", "--output", "json", "--only-show-errors"],
            env=env, capture_output=True, check=True, timeout=45,
        )
        value = json.loads(json.loads(result.stdout))
        user, password = value["username"], value["password"]
        require(value["baseUrl"] == origin and isinstance(user, str) and
                isinstance(password, str) and user and password and ":" not in user,
                "Credential target or format mismatch")
        return user, password, base64.b64encode(f"{user}:{password}".encode()).decode()
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError, QueueError):
        raise QueueError(f"Cannot load target-bound Key Vault reference {ref}") from None


class Kintone:
    def __init__(self):
        self.credentials = {}
        self.next_request = 0
        self.opener = build_opener(NoRedirect)

    def login(self, origin):
        require(origin in SECRETS, "Credential reference missing for this target")
        if origin not in self.credentials:
            self.credentials[origin] = load_login_reference(origin, SECRETS[origin])
        return self.credentials[origin]

    def redact(self, message):
        for login in self.credentials.values():
            for value in sorted(login[1:], key=len, reverse=True):
                message = message.replace(value, "[redacted]")
        return message

    def request(self, origin, endpoint, params=None, body=None, *, method=None):
        return self._request(origin, "/k/v1", endpoint, params, body, method=method)

    def lookup_user(self, origin, code):
        return self.lookup_users(origin, [code])

    def lookup_users(self, origin, codes):
        require(origin in DELIVERY_SECRETS, "User lookup requires the bound delivery environment")
        require(0 < len(codes) <= 100, "Lookup requires one to 100 exact user codes")
        params = {f"codes[{index}]": code for index, code in enumerate(codes)}
        return self._request(origin, "/v1", "users", params)["users"]

    def _request(self, origin, namespace, endpoint, params=None, body=None, *, method=None):
        path = f"{origin}{namespace}/{endpoint}.json"
        if params:
            path += "?" + urlencode(params)
        headers = {"X-Cybozu-Authorization": self.login(origin)[2], "Accept": "application/json"}
        if body is not None:
            headers["Content-Type"] = "application/json"
        request = Request(
            path, method=method or ("GET" if body is None else "PUT"),
            headers=headers,
            data=None if body is None else json.dumps(body).encode(),
        )
        time.sleep(max(0, self.next_request - time.monotonic()))
        self.next_request = time.monotonic() + 1
        try:
            with self.opener.open(request, timeout=25) as response:
                require(not response.headers.get("X-Cybozu-Warning"), "Kintone reported incomplete results")
                return json.load(response)
        except HTTPError as error:
            raise KintoneHTTPError(request.method, endpoint, error.code) from None
        except (URLError, TimeoutError, ValueError):
            raise QueueError(f"Kintone {request.method} {endpoint} did not return usable evidence") from None

    def source(self):
        app = self.request(SOURCE, "app", {"id": 617})
        require(str(app["appId"]) == "617" and str(app["spaceId"]) == "16", "Intake app or Space changed")

    def records(self):
        self.source()
        last = "0"
        collected = []
        while True:
            query = f'状态 in ("{WAITING}", "{MAKING}", "{REVIEW}") and $id > {last} order by $id asc limit 100'
            params = [("app", 617), ("query", query)]
            params.extend((f"fields[{index}]", field) for index, field in enumerate(FIELDS))
            page = self.request(SOURCE, "records", params)["records"]
            for row in page:
                record = normalize(row)
                require(int(record["$id"]) > int(last), "Unexpected source pagination order")
                collected.append(record)
                last = record["$id"]
            if len(page) < 100:
                return collected

    def record(self, record_id):
        result = self.request(SOURCE, "record", {"app": 617, "id": positive_id(record_id)})
        record = normalize(result["record"])
        require(record["$id"] == record_id, "Unexpected source record identity")
        return record

    def space(self, space, origin=DEVELOPMENT):
        require(origin in DELIVERY_SECRETS, "Space read requires a known development environment")
        result = self.request(origin, "space", {"id": positive_id(space)})
        require(str(result["id"]) == space, "Unexpected delivery Space identity")
        return {"id": space, "name": result["name"], "private": result["isPrivate"],
                "guest": result["isGuest"], "thread": result["defaultThread"],
                "app_creation": result["permissions"]["createApp"]}


def normalize(row):
    record = {key: row.get(key, {}).get("value") for key in FIELDS}
    if WAIT_REASON in row:
        record[WAIT_REASON] = row[WAIT_REASON]["value"]
    positive_id(record["$id"])
    positive_id(record["$revision"])
    require(record["状态"] in (WAITING, MAKING, REVIEW, DONE), "Unknown or unreadable intake status")
    created = datetime.fromisoformat(record["创建时间"].replace("Z", "+00:00"))
    require(created.tzinfo is not None, "Missing source creation time zone")
    record["创建时间"] = created.astimezone(timezone.utc).isoformat()
    return record


def missing_handoff(record):
    required = {
        "request_title": "需求标题", "business_request": "业务需求",
        "target_url": "目标环境地址", "request_owner": "制作负责人", "acceptance_owner": "验收跟进人",
    }
    missing = [label for field, label in required.items() if not record[field] or
               (isinstance(record[field], str) and not record[field].strip())]
    if record["access_handoff"] != "已核验":
        missing.append("凭证交接已核验")
    if record["target_url"]:
        try:
            target = https_url(record["target_url"])
            if f"{target.scheme}://{target.netloc}" not in DELIVERY_SECRETS:
                missing.append("指定环境的独立凭据引用及已验证写入路径")
        except (ValueError, QueueError):
            missing.append("有效的 HTTPS 目标环境地址")
    return missing


def require_reconciled(ticket):
    require(not any(step["state"] in {"intent", "readback-required"} for step in ticket["steps"].values()),
            "Reconcile the outstanding operation against real state before continuing")


def has_native_return(ticket, record):
    return (ticket is not None and ticket["state"] in {"parked", "suspended"}
            and ticket["source_status"] == REVIEW and record["状态"] == MAKING
            and int(record["$revision"]) > int(ticket["revision"])
            and record["acceptance_status"] == "需补充" and bool((record["acceptance_feedback"] or "").strip()))


class Worker:
    def __init__(self, api, state, lock_fd=None, *, workspace):
        self.api, self.state, self.lock_fd = api, state, lock_fd
        self.workspace = workspace
        self.selected = None
        path = state / "queue.json"
        self.data = json.loads(path.read_text()) if path.exists() else {"schema_version": "1.0", "tickets": {}}
        require(self.data["schema_version"] in {"1.0", "2.0"}, "Unknown queue state version")
        self.tickets = self.data["tickets"]
        require(self.data["schema_version"] == "2.0" or not self.parked(),
                "Parking requires queue state version 2.0")
        require(len(self.active()) <= 1, "Multiple active local tickets require reconciliation")

    def save(self):
        require(self.lock_fd is not None, "Queue state requires the worker lock")
        save_json(self.state / "queue.json", self.data)

    def active(self):
        return [key for key, ticket in self.tickets.items() if ticket["state"] == "active"]

    def parked(self):
        return [key for key, ticket in self.tickets.items() if ticket["state"] == "parked"]

    def suspended(self):
        return [key for key, ticket in self.tickets.items() if ticket["state"] == "suspended"]

    def scan(self):
        rows = []
        ready_waiting = []
        returned_for_rework = []
        review_comment_checks = []
        readiness_comment_checks = []
        records = sorted(self.api.records(), key=lambda record: (record["创建时间"], int(record["$id"])))
        for record in records:
            key = PREFIX + record["$id"]
            old = self.tickets.get(key)
            missing = missing_handoff(record)
            if old and old["revision"] == record["$revision"] and old["state"] == "pending":
                missing = list(dict.fromkeys(missing + old["missing"]))
            state = old["state"] if old and old["state"] in {"active", "parked", "suspended", "done"} else ("pending" if missing else "seen")
            if record["状态"] == WAITING and state == "seen":
                ready_waiting.append(key)
            if state in {"parked", "suspended"} and old["source_status"] == record["状态"]:
                if record["状态"] == MAKING:
                    readiness_comment_checks.append(key)
                elif record["状态"] == REVIEW:
                    review_comment_checks.append(key)
            if has_native_return(old, record):
                returned_for_rework.append(key)
            if self.lock_fd is not None and state not in {"parked", "suspended"}:
                self.tickets[key] = {**(old or {}), "state": state, "revision": record["$revision"],
                                     "source_status": record["状态"], "created_at": record["创建时间"],
                                     "missing": missing, "steps": (old or {}).get("steps", {})}
            row = {"key": key, "known": old is not None, "state": state, "missing": missing,
                   **{field: record[field] for field in FIELDS
                      if field not in {"创建人", "执行者", "request_owner", "acceptance_owner"}}}
            if state == "parked":
                row["parked_at"] = old["parking"]["parked_at"]
            rows.append(row)
        if self.lock_fd is not None:
            self.save()
        return {"source": f"{SOURCE}/k/617/", "active": self.active(), "parked": self.parked(),
                "suspended": self.suspended(), "ready_waiting": ready_waiting,
                "returned_for_rework": returned_for_rework, "review_comment_checks": review_comment_checks,
                "readiness_comment_checks": readiness_comment_checks,
                "records": rows}

    def evidence(self, record_id, name):
        directory = self.state / positive_id(record_id)
        path = (directory / name).resolve()
        require(path.is_relative_to(directory.resolve()) and path.is_file(), "Missing or out-of-scope evidence file")
        content = path.read_bytes()
        digest = hashlib.sha256(content).hexdigest()
        return {"path": str(path.relative_to(self.state.resolve())), "sha256": digest}, content

    def preview(self, message, record, target):
        evidence, content = self.evidence(record["$id"], message["preview"])
        plan = json.loads(content)
        require(plan.get("record_key") == PREFIX + record["$id"] and
                plan.get("source_revision") == record["$revision"] and
                plan.get("target_origin") == target["origin"] == delivery_origin(record["target_url"]) and
                "target_space" in plan and
                plan["target_space"] == target["space"] and
                (target["space"] is not None or plan.get("new_space_name") == target["new_space_name"]),
                "Preview must match current record revision, target and Space")
        require(all(plan.get(field) for field in ("authorization", "changes", "verification", "recovery")),
                "Preview must include authorization, changes, verification and recovery")
        return evidence

    def fresh(self, message):
        record = self.api.record(message["id"])
        require(record["$revision"] == positive_id(message["revision"]), "Source changed; read again")
        return record

    def reserve(self, message):
        record = self.fresh(message)
        key = PREFIX + record["$id"]
        require(self.selected in (None, key) and not self.active(), "One record per run; continue the active record")
        require(record["状态"] in {WAITING, MAKING, REVIEW} and
                self.tickets.get(key, {}).get("state") not in {"parked", "suspended", "done"}, "Record has no eligible lifecycle state")
        require(not missing_handoff(record), "Handoff is incomplete")
        fragment = urlsplit(record["target_url"]).fragment
        declared = re.match(r"^/?space/([1-9][0-9]*)(?:/|$)", fragment)
        target_app = re.fullmatch(r"/k/([1-9][0-9]*)/?", urlsplit(record["target_url"]).path)
        space_id = message.get("space")
        origin = delivery_origin(record["target_url"])
        target = {"origin": origin, "space": space_id}
        if space_id is None:
            name = message["new_space_name"]
            require(not (declared or target_app) and name.endswith(f" [2water 617-{record['$id']}]"),
                    "Use the authorized new Space scope with the stable source ticket suffix")
            target["new_space_name"] = name
            self.api.request(origin, "apps", {"limit": 1})
            space = None
        else:
            space = self.api.space(space_id, origin)
        require(not declared or declared[1] == space_id, "Target URL refers to another Space")
        if target_app:
            existing = self.api.request(origin, "app", {"id": target_app[1]})
            require(str(existing["appId"]) == target_app[1] and str(existing["spaceId"]) == space_id,
                    "The target URL App does not belong to the declared Space")
        evidence = self.preview(message, record, target)
        self.tickets[key] = {"state": "active", "revision": record["$revision"],
                             "source_status": record["状态"], "created_at": record["创建时间"],
                             "target": target,
                             "preview": evidence, "steps": {}, "missing": []}
        self.selected = key
        self.save()
        return {"key": key, "target_space": space, "ticket": self.tickets[key]}

    def verify_parking_target(self, record, ticket, *, allow_unbound=False):
        target = ticket["target"]
        origin = target["origin"]
        require(delivery_origin(record["target_url"] or "") == origin, "Source target URL is outside the bound environment")
        url = https_url(record["target_url"])
        declared = re.fullmatch(r"/?space/([1-9][0-9]*)/?", url.fragment) if url.path in {"/k", "/k/"} else None
        app = re.fullmatch(r"/k/(?:m/)?([1-9][0-9]*)(?:/?|/show)", url.path)
        require(declared or app or (url.path in {"", "/", "/k", "/k/"} and not url.fragment),
                "Use a tenant, Space or App URL to verify the bound target")
        if target["space"] is None:
            name = target.get("new_space_name") or ""
            creation = ticket["steps"].get("create-space")
            require(allow_unbound and record["状态"] == MAKING and not record.get("delivery_url")
                    and not (declared or app)
                    and name.endswith(f" [2water 617-{record['$id']}]")
                    and (creation is None or creation["state"] == "absent"),
                    "A verified delivery Space must be bound or its planned creation must be reconciled as absent")
            return
        require(not declared or declared[1] == target["space"], "Source target URL refers to another Space")
        if app:
            self.delivery_identity(f"{origin}/k/{app[1]}/", ticket)
        space = self.api.space(target["space"], origin)
        if name := target.get("new_space_name"):
            require(space["name"] == name and space["private"] and not space["guest"] and
                    space["app_creation"] == "ADMIN" and space["thread"],
                    "Readback does not match the designated private Space")

    def parked_trial_target(self, record):
        record_id = record["$id"]
        ticket = self.tickets.get(PREFIX + record_id)
        require(record["状态"] == MAKING and not record["delivery_url"] and ticket
                and ticket["state"] == "parked" and ticket["source_status"] == MAKING
                and ticket["revision"] == record["$revision"]
                and ticket["parking"]["target_url"] == record["target_url"],
                "The parked checkpoint must match the current source order and target before formal delivery")
        require_reconciled(ticket)
        target = ticket["target"]
        space_id = positive_id(target["space"])
        require((target.get("new_space_name") or "").endswith(f" [2water 617-{record_id}]"),
                "The parked checkpoint must bind this trial's private Space")
        parked_at = ticket["parking"]["parked_at"]
        require(isinstance(parked_at, str) and parked_at.strip(), "The parked checkpoint has no timestamp")
        self.verify_parking_target(record, ticket)
        return target["origin"], space_id, parked_at

    def review_readiness(self, record_id, report_path):
        record_id = positive_id(record_id)
        self.api.source()
        record = self.api.record(record_id)
        require(record["order_kind"] == "原始需求" and (record["request_title"] or "").startswith("【虚构试跑】"),
                "This review applies to original synthetic trials")
        origin, space, parked_at = self.parked_trial_target(record)
        report_path = (self.workspace / report_path).resolve()
        require(report_path.is_relative_to(self.workspace) and report_path.is_file(),
                "Provide an independent review report within the queue workspace")
        content = report_path.read_bytes()
        try:
            report = json.loads(content)
        except (UnicodeError, ValueError) as error:
            raise QueueError("Provide a valid independent review report in JSON") from error
        revision = record["$revision"]
        require(isinstance(report, dict) and report.get("record_key") == PREFIX + record_id
                and report.get("observed_source_revision") == revision
                and report.get("url") == f"{origin}/k/#/space/{space}"
                and report.get("result") == "passed"
                and isinstance(report.get("notes"), str) and report["notes"].strip()
                and isinstance(report.get("checks"), list) and report["checks"],
                "Provide passed findings for the current source order, revision and delivery Space")
        self.fresh({"id": record_id, "revision": revision})
        packet = {
            "record_key": PREFIX + record_id, "source_revision": revision,
            "target_origin": origin, "target_space": space, "parked_at": parked_at,
            "findings": report["notes"], "independent_report": report_path.relative_to(self.workspace).as_posix(),
            "report_sha256": hashlib.sha256(content).hexdigest(),
        }
        data = json.dumps(packet, ensure_ascii=False, indent=2).encode("utf-8")
        digest = hashlib.sha256(data).hexdigest()
        stage = f"review-readiness-r{revision}-{digest[:16]}"
        receipt = save_snapshot(self.workspace, record_id, stage, data)
        return {**receipt, "revision": revision, "parked_at": parked_at,
                "readiness_evidence": f"snapshots/{stage}.json"}

    def park(self, message):
        require(self.lock_fd is not None, "Parking requires the worker lock")
        ticket = self.current(message)
        record = self.fresh(message)
        require(record["状态"] in {MAKING, REVIEW}, "Only park a ticket in 制作中 or 待验收")
        require_reconciled(ticket)
        reason = message["reason"].strip()
        require(0 < len(reason) <= 500, "Provide a concise reason for parking")
        self.verify_parking_target(record, ticket, allow_unbound=True)
        ticket.update(state="parked", revision=record["$revision"], source_status=record["状态"],
                      parking={"reason": reason, "parked_at": now(), "target_url": record["target_url"]})
        self.data["schema_version"] = "2.0"
        self.save()
        return ticket

    def reconcile_legacy_return(self, message):
        require(self.lock_fd is not None, "Reconciling a legacy return requires the worker lock")
        key = PREFIX + positive_id(message["id"])
        require(self.selected in (None, key) and not self.active(), "One record per run; continue the active record")
        ticket = self.tickets.get(key)
        require(ticket and ticket["state"] == "suspended", "Select a legacy suspended ticket")
        record = self.fresh(message)
        require(has_native_return(ticket, record), "The original review has no verified native return")
        require_reconciled(ticket)
        reason = (ticket.get("suspension_reason") or "").strip()
        require(0 < len(reason) <= 500, "A recorded suspension reason is required")
        self.verify_parking_target(record, ticket)
        self.delivery_identity(record["delivery_url"], ticket)
        # Bind the recovery to a new checkpoint without inventing the legacy suspension time.
        ticket.update(state="parked", parking={
            "reason": reason, "parked_at": now(), "target_url": record["target_url"],
        })
        self.data["schema_version"] = "2.0"
        self.selected = key
        self.save()
        return ticket

    def resume(self, message):
        require(self.lock_fd is not None, "Resuming requires the worker lock")
        key = PREFIX + positive_id(message["id"])
        require(self.selected in (None, key) and not self.active(), "One record per run; continue the active record")
        ticket = self.tickets.get(key)
        require(ticket and ticket["state"] == "parked", "Select a parked ticket to resume")
        record = self.fresh(message)
        require(record["状态"] in {MAKING, REVIEW, DONE}, "Parked ticket has no eligible source status")
        require_reconciled(ticket)
        require(record["target_url"] == ticket["parking"]["target_url"], "Source target URL changed while parked")
        self.verify_parking_target(record, ticket, allow_unbound=True)
        evidence, content = self.evidence(record["$id"], message["readiness_evidence"])
        report = json.loads(content)
        require(isinstance(report, dict) and report.get("record_key") == key and
                report.get("source_revision") == record["$revision"] and
                report.get("target_origin") == ticket["target"]["origin"] and
                "target_space" in report and report["target_space"] == ticket["target"]["space"] and
                (ticket["target"]["space"] is not None or
                 report.get("new_space_name") == ticket["target"]["new_space_name"]) and
                report.get("parked_at") == ticket["parking"]["parked_at"] and
                isinstance(report.get("findings"), str) and report["findings"].strip(),
                "Provide readiness findings bound to this parking event, current revision and delivery Space")
        if record["状态"] == DONE:
            self.verify_confirmed_delivery(record, ticket)
        else:
            require(not missing_handoff(record), "Handoff changed; reconcile before resuming")
        ticket.update(state="done" if record["状态"] == DONE else "active",
                      revision=record["$revision"], source_status=record["状态"])
        ticket["parking"].update(resumed_at=now(), readiness=evidence)
        self.selected = key
        self.save()
        return ticket

    def defer(self, message):
        record = self.fresh(message)
        key = PREFIX + record["$id"]
        require(record["状态"] == WAITING and self.tickets.get(key, {}).get("state") not in {"active", "parked", "suspended", "done"},
                "Keep active, parked, suspended or completed records in their existing state")
        reason = message["reason"].strip()
        require(0 < len(reason) <= 500, "Provide a concise missing handoff reason")
        self.tickets[key] = {"state": "pending", "revision": record["$revision"],
                             "source_status": record["状态"], "created_at": record["创建时间"],
                             "steps": {}, "missing": list(dict.fromkeys(missing_handoff(record) + [reason]))}
        self.save()
        return self.tickets[key]

    def publish_wait_reason(self, message):
        require(self.lock_fd is not None, "Publishing a wait reason requires the worker lock")
        record_id = positive_id(message["id"])
        key = PREFIX + record_id
        ticket = self.tickets.get(key)
        state = ticket["state"] if ticket else None
        require(self.selected in (None, key) and
                (state == "suspended" or (state in {"parked", "active"} and ticket.get("parking"))),
                "Select this session's parked, suspended or resumed ticket")
        record = self.fresh(message)
        require(record["状态"] in {MAKING, REVIEW} and WAIT_REASON in record,
                "Wait reason field is not available on this native ticket")
        if state == "suspended":
            require(record["状态"] == ticket["source_status"],
                    "Native status changed since suspension; reconcile before publishing")
            reason = (ticket.get("suspension_reason") or "").strip()
            require(0 < len(reason) <= 500, "A recorded suspension reason is required")
        elif state == "parked":
            reason = ticket["parking"]["reason"]
        else:
            require(ticket["parking"].get("resumed_at"), "Only clear the field after an actual resume")
            reason = ""
        require_reconciled(ticket)
        self.verify_parking_target(record, ticket, allow_unbound=state != "suspended")
        actor = self.api.login(SOURCE)[0]
        require(any(person["code"] == actor for person in record["执行者"] or []),
                "The intake account is not the native current assignee")
        require(self.api.redact(reason) == reason, "Wait reason contains credential material")
        revision = record["$revision"]
        self.selected = key
        if (record[WAIT_REASON] or "") == reason:
            if ticket["revision"] != revision:
                save_json(self.state / record_id / f"wait-reason-observed-{revision}.json", {
                    "record_key": key, "revision": revision, "status": record["状态"], "verified_at": now(),
                })
                ticket["revision"] = revision
                self.save()
            return {"id": record_id, "revision": revision, "changed": False}
        evidence = self.preview(message, record, ticket["target"])
        require(evidence["sha256"] == message["preview_sha256"], "Preview content changed")
        base = self.state / record_id / f"wait-reason-{revision}"
        save_json(base.with_suffix(".intent.json"), {"record_key": key, "revision": revision, "preview": evidence})
        updated = self.api.request(SOURCE, "record", body={
            "app": 617, "id": int(record_id), "revision": int(revision), "record": {WAIT_REASON: {"value": reason}},
        })
        after = self.api.record(record_id)
        require(after["$revision"] == str(updated["revision"]) and after["状态"] == record["状态"] and
                (after[WAIT_REASON] or "") == reason, "Wait reason update needs reconciliation")
        save_json(base.with_suffix(".readback.json"), {"record_key": key, "revision": after["$revision"],
                  "status": after["状态"], "verified_at": now()})
        ticket["revision"] = after["$revision"]
        self.save()
        return {"id": record_id, "revision": after["$revision"], "changed": True}

    def current(self, message):
        key = PREFIX + positive_id(message["id"])
        require(self.selected in (None, key) and self.active() == [key], "Select the recorded active ticket")
        self.selected = key
        return self.tickets[key]

    def intent(self, message, record, ticket, name):
        require(not missing_handoff(record), "Handoff changed; reconcile before writing")
        require(record["状态"] != DONE, "The source record is already delivered")
        require_reconciled(ticket)
        prior = ticket["steps"].get(name)
        require(prior is None or prior["state"] == "absent", "Step already exists; inspect its persisted result")
        target = ticket["target"]
        evidence = self.preview(message, record, target)
        if target["space"] is None:
            require(name == "create-space" or name.startswith(("intake-start-", "intake-note-")),
                    "Bind and verify the new Space before dependent writes")
        else:
            self.api.space(target["space"], target["origin"])
        require(evidence["sha256"] == message["preview_sha256"], "Preview content changed")
        if prior:
            require(evidence["sha256"] != prior["preview"]["sha256"], "A retry needs a fresh preview")
            ticket["steps"][f"{name}@{prior['started_at']}"] = prior
        step = {"state": "intent", "started_at": now(), "preview": evidence}
        ticket["steps"][name] = step
        self.save()
        return step

    def checked(self, message):
        ticket = self.current(message)
        record = self.fresh(message)
        step = ticket["steps"][message["step"]]
        require(step["state"] in {"intent", "readback-required"}, "Step already reconciled")
        require(message["result"] in {"applied", "absent"}, "Record actual application or proven absence")
        evidence, _ = self.evidence(record["$id"], message["evidence"])
        if message["step"] == "create-space" and message["result"] == "applied":
            origin = ticket["target"]["origin"]
            require(delivery_origin(record["target_url"]) == origin, "Source target URL is outside the bound environment")
            space = self.api.space(message["space"], origin)
            require(space["name"] == ticket["target"]["new_space_name"] and space["private"] and
                    not space["guest"] and space["app_creation"] == "ADMIN" and space["thread"],
                    "Readback does not match the designated private Space")
            ticket["target"]["space"] = space["id"]
        step.update(state=message["result"], evidence=evidence)
        ticket.update(revision=record["$revision"], source_status=record["状态"])
        self.save()
        return step

    def prepare(self, message):
        ticket = self.current(message)
        record = self.fresh(message)
        name = message["step"]
        require(record["状态"] == MAKING and
                (name == "create-space" or re.fullmatch(r"(configure|acceptance)-[a-zA-Z0-9_-]+", name)),
                "Use a scoped native operation during 制作中")
        require(name != "create-space" or ticket["target"]["space"] is None,
                "An actual Space is already bound")
        return self.intent(message, record, ticket, name)

    def run_tool(self, message, write=False):
        ticket = self.current(message)
        origin = ticket["target"]["origin"]
        require(origin in DELIVERY_SECRETS, "Deployer requires a known development environment")
        argv = message["argv"]
        require(isinstance(argv, list) and len(argv) >= 2 and all(isinstance(value, str) for value in argv),
                "Provide a tool name, mode and literal CLI arguments")
        tool, mode = argv[:2]
        require(tool in DEPLOYERS and mode in DEPLOYERS[tool][int(write)], "Unsupported deployer or mode")
        require(len(argv) % 2 == 0, "Expected named deployer arguments")
        options = dict(zip(argv[2::2], argv[3::2]))
        require(len(options) * 2 == len(argv) - 2 and options["--origin"] == origin and
                options["--environment"] == "customer-source" and
                Path(options["--workspace"]).expanduser().resolve() == self.workspace,
                "Deployer must use the queue project and exact delivery environment")
        binding = json.loads((self.workspace / options["--bindings"]).read_text())
        require(binding["origin"] == origin and binding["environment_id"] == "customer-source" and
                str(binding["systems"][options["--system"]]["space_id"]) == ticket["target"]["space"],
                "Deployer binding must match the reserved delivery Space")
        user, password, _ = self.api.login(origin)
        env = {key: value for key, value in os.environ.items()
               if not key.startswith(("KINTONE_", "STEWARD_DEV_"))}
        env.update(KINTONE_BASE_URL=origin, STEWARD_DEV_USERNAME=user, STEWARD_DEV_PASSWORD=password)
        if write:
            record = self.fresh(message)
            require(record["状态"] == MAKING, "Source must be in 制作中 for deployment")
            name = message["step"]
            require(re.fullmatch(r"deploy-[a-zA-Z0-9_-]+", name), "Provide a durable deployment step name")
            step = self.intent(message, record, ticket, name)
        node = shutil.which("node") or "/opt/homebrew/bin/node"
        options["--workspace"] = str(self.workspace)
        child_options = [part for pair in options.items() for part in pair]
        try:
            result = subprocess.run([node, str(self.workspace / "tools" / tool), mode, *child_options],
                                    cwd=self.workspace, env=env,
                                    capture_output=True, text=True, pass_fds=(self.lock_fd,))
        except OSError:
            raise QueueError("Could not run project deployer; reconcile any recorded intent") from None
        if write:
            step.update(state="readback-required", result=result.returncode)
            self.save()
        return {"returncode": result.returncode, "stdout": self.api.redact(result.stdout),
                "stderr": self.api.redact(result.stderr)}

    def native(self, message):
        ticket = self.current(message)
        record = self.fresh(message)
        action = message["action"]
        user = self.api.login(SOURCE)[0]
        require(any(person["code"] == user for person in record["执行者"] or []),
                "The intake account is not the native current assignee")
        params = {"app": 617, "id": int(record["$id"]), "revision": int(record["$revision"])}
        expected = {}
        if action == "writeback":
            require(record["状态"] == MAKING, "Delivery fields can only be filled during 制作中")
            expected = self.delivery_fields(message, record, ticket)
            endpoint = "record"
            params["record"] = {key: {"value": value} for key, value in expected.items()}
        elif action == "note":
            notes = message["notes"]
            require(record["状态"] == MAKING and notes.strip(), "Provide a current 制作中 progress note")
            require("entry_kind" not in message or "url" in message, "An entry kind requires a Space URL")
            if "url" in message:
                entry_kind = message.get("entry_kind", "trial")
                require(entry_kind in ("workspace", "trial"), "Choose workspace or trial for the Space entry")
                self.delivery_identity(message["url"], ticket, space_only=True)
                label = "制作空间（配置中）" if entry_kind == "workspace" else "试用入口（制作中）"
                notes = f"{label} {message['url']}\n{notes}"
            original = record["delivery_notes"] or ""
            require(notes not in original, "Progress note already present")
            expected = {"delivery_notes": "\n\n".join(part for part in (original, notes) if part)}
            endpoint = "record"
            params["record"] = {key: {"value": value} for key, value in expected.items()}
        elif action == "record-acceptance":
            require(record["状态"] == REVIEW and record["acceptance_status"] == "待确认",
                    "Only record a new confirmation while the native review is pending")
            _, content = self.evidence(record["$id"], message["confirmation_evidence"])
            confirmation = json.loads(content)
            require(confirmation.get("record_key") == PREFIX + record["$id"] and
                    confirmation.get("url") == record["delivery_url"] and confirmation.get("source_reference") and
                    confirmation.get("confirmed_by") and confirmation.get("confirmed_at") and confirmation.get("method"),
                    "A traceable customer confirmation is required")
            self.delivery_identity(record["delivery_url"], ticket)
            feedback = f'{confirmation["confirmed_at"]} {confirmation["confirmed_by"]}，{confirmation["method"]}'
            expected = {"acceptance_status": "通过", "acceptance_feedback": feedback}
            endpoint = "record"
            params["record"] = {key: {"value": value} for key, value in expected.items()}
        else:
            title, before, after, owner = ACTIONS[action]
            require(record["状态"] == before, "Native action does not match actual source status")
            if action == "send":
                require((record["acceptance_criteria"] or "").strip() and
                        record["delivery_url"] and record["acceptance_status"] == "待确认" and
                        not record["acceptance_feedback"], "Native 提交验收 prerequisites are missing")
                self.delivery_identity(record["delivery_url"], ticket)
            if action == "confirm":
                require(record["acceptance_status"] == "通过" and record["acceptance_feedback"],
                        "Record has no accepted customer response with confirmation evidence")
                self.delivery_identity(record["delivery_url"], ticket)
            if owner:
                choices = [person["code"] for person in record[owner] or []]
                assignee = message.get("assignee") or (choices[0] if len(choices) == 1 else None)
                require(assignee in choices, "Choose the authorized native next assignee")
                params["assignee"] = assignee
            endpoint = "record/status"
            params["action"] = title
            expected = {"状态": after}
        name = f"intake-{action}-{record['$revision']}"
        step = self.intent(message, record, ticket, name)
        result = self.api.request(SOURCE, endpoint, body=params)
        after = self.api.record(record["$id"])
        require(after["$revision"] == str(result["revision"]) and
                all(after[key] == value for key, value in expected.items()), "Intake write needs reconciliation")
        evidence_path = self.state / record["$id"] / f"{name}-readback.json"
        receipt = {"record_key": PREFIX + record["$id"], "revision": after["$revision"],
                   "status": after["状态"], "matched_fields": list(expected), "verified_at": now()}
        if action == "send" and after["delivery_url"] == record["delivery_url"]:
            receipt["delivery_url"] = after["delivery_url"]
            parking = ticket.get("parking", {})
            if parking.get("resumed_at") and parking.get("readiness"):
                receipt["pre_submit_readiness"] = {"evidence": parking["readiness"], "parked_at": parking["parked_at"]}
        save_json(evidence_path, receipt)
        evidence, _ = self.evidence(record["$id"], evidence_path.name)
        step.update(state="applied", evidence=evidence)
        ticket.update(revision=after["$revision"], source_status=after["状态"])
        if after["状态"] == DONE:
            ticket["state"] = "done"
        self.save()
        return {"id": after["$id"], "revision": after["$revision"], "status": after["状态"]}

    def delivery_identity(self, value, ticket, *, space_only=False):
        target = https_url(value)
        origin = ticket["target"]["origin"]
        require(origin in DELIVERY_SECRETS and target.netloc == urlsplit(origin).netloc,
                "Delivery URL points outside the authorized target")
        space = re.fullmatch(r"/?space/([1-9][0-9]*)(?:/)?", target.fragment)
        if target.path in ("/k", "/k/") and space:
            require(space[1] == ticket["target"]["space"], "Delivery URL points to another Space")
            self.api.space(space[1], origin)
            return
        require(not space_only, "Use the authorized Space URL")
        app = re.fullmatch(r"/k/([1-9][0-9]*)/?", target.path)
        require(app, "Deliver a real application or Space URL on the authorized target")
        result = self.api.request(origin, "app", {"id": app[1]})
        require(str(result["appId"]) == app[1] and str(result["spaceId"]) == ticket["target"]["space"],
                "Delivery App does not belong to the authorized Space")

    def delivery_fields(self, message, record, ticket):
        require((record["acceptance_criteria"] or "").strip(), "Record confirmed acceptance criteria before delivery writeback")
        url = message["url"]
        _, content = self.evidence(record["$id"], message["acceptance_evidence"])
        report = json.loads(content)
        require(report.get("record_key") == PREFIX + record["$id"] and report.get("url") == url and
                report.get("result") == "passed" and report.get("checks"),
                "Attach passing acceptance results for this exact record and delivery URL")
        if record["root_order_id"] and re.fullmatch(r"/k/([1-9][0-9]*)/?", urlsplit(url).path):
            root_id = positive_id(record["root_order_id"])
            require(root_id != record["$id"], "A follow-up must reference a different root order")
            root = self.api.record(root_id)
            require(root["状态"] == DONE and root["delivery_url"] == url,
                    "Use the original accepted App URL for an in-place follow-up")
            self.delivery_identity(url, ticket)
        else:
            self.delivery_identity(url, ticket, space_only=True)
        require(message["notes"].strip(), "Write a delivery summary based on actual acceptance")
        return {"delivery_url": url, "delivery_notes": message["notes"]}

    def verify_confirmed_delivery(self, record, ticket):
        require(record["状态"] == DONE and record["acceptance_status"] == "通过" and
                record["acceptance_feedback"], "Delivery was not confirmed in the native process")
        require_reconciled(ticket)
        self.delivery_identity(record["delivery_url"], ticket)

    def finish(self, message):
        ticket = self.current(message)
        record = self.fresh(message)
        self.verify_confirmed_delivery(record, ticket)
        ticket.update(state="done", source_status=DONE, revision=record["$revision"])
        self.save()
        return {"id": record["$id"], "status": DONE, "delivery_url": record["delivery_url"]}

    def target_read(self, message):
        ticket = self.current(message)
        app = positive_id(message["app"])
        origin = ticket["target"]["origin"]
        self.delivery_identity(f"{origin}/k/{app}/", ticket)
        endpoint = message["endpoint"]
        require(endpoint in {"app/form/fields", "app/status", "record"}, "Unsupported scoped read")
        params = {"app": app}
        if endpoint == "record":
            params["id"] = positive_id(message["record"])
        return self.api.request(origin, endpoint, params)

    def review_access(self, record_id, app, reviewer, *, check_directory=False, source_owner_candidate=False):
        record_id, app = positive_id(record_id), positive_id(app)
        require(not source_owner_candidate or reviewer is None, "Choose one basis for the reviewer login")
        require(not check_directory or isinstance(reviewer, str) and reviewer.strip(),
                "Directory lookup requires an exact target login name")
        key = PREFIX + record_id
        ticket = self.tickets.get(key)
        require(ticket and ticket.get("target", {}).get("space"), "The order has no bound delivery Space")
        target = ticket["target"]
        origin, space_id = target["origin"], positive_id(target["space"])
        record = self.api.record(record_id)
        require(delivery_origin(record["target_url"]) == origin, "Source target URL is outside the bound environment")
        source_space = re.match(r"/?space/([1-9][0-9]*)(?:/|$)", urlsplit(record["target_url"]).fragment)
        require(source_space is None or source_space[1] == space_id, "Source target URL points to another Space")
        if source_owner_candidate:
            owners = record["acceptance_owner"]
            require(isinstance(owners, list) and len(owners) == 1 and isinstance(owners[0], dict),
                    "The source order must name one acceptance owner")
            reviewer = owners[0].get("code")
            require(isinstance(reviewer, str) and reviewer.strip(), "The source acceptance owner has no login code")
            check_directory = True
        space = self.api.space(space_id, origin)
        require(space["private"] and not space["guest"], "This check requires a private non-guest Space")
        self.delivery_identity(f"{origin}/k/{app}/", ticket)
        members = self.api.request(origin, "space/members", {"id": space_id})["members"]
        acl = self.api.request(origin, "app/acl", {"app": app})

        member = None
        membership = "not_specified"
        if reviewer is not None:
            member = next((item for item in members if item["entity"] == {"type": "USER", "code": reviewer}), None)
            membership = "not_reported" if member is None else ("inherited" if member["isImplicit"] else "direct")

        reviewer_access = {"space_membership": membership, "space_admin": member["isAdmin"] if member else None}
        if source_owner_candidate:
            reviewer_access["identity_basis"] = "source_owner_login_candidate"
        if check_directory:
            reviewer_access["directory_status"] = "unavailable"
            try:
                users = self.api.lookup_user(origin, reviewer)
            except (QueueError, KeyError, TypeError):
                users = None
            if users == []:
                reviewer_access["directory_status"] = "not_found"
            elif (isinstance(users, list) and len(users) == 1 and isinstance(users[0], dict) and
                  users[0].get("code") == reviewer and isinstance(users[0].get("valid"), bool)):
                reviewer_access["directory_status"] = "enabled" if users[0]["valid"] else "disabled"

        def permissions_for(entity_type, code):
            entity = {"type": entity_type, "code": code}
            rule = next((item for item in acl["rights"] if item["entity"] == entity), None)
            if rule is None:
                return None
            return {field: rule[field] for field in (
                "appEditable", "recordViewable", "recordAddable", "recordEditable", "recordDeletable",
                "recordImportable", "recordExportable",
            )}

        return {
            "schema_version": "0.1", "observed_at": now(), "record_key": key,
            "source_revision": positive_id(record["$revision"]),
            "target": {"origin": origin, "space": space_id, "app": app, "app_revision": positive_id(acl["revision"])},
            "space_members": len(members),
            "reviewer": reviewer_access,
            "app_rules": {"reviewer": permissions_for("USER", reviewer) if reviewer is not None else None,
                          "everyone": permissions_for("GROUP", "everyone")},
            "browser_verification_required": True,
        }

    def dispatch(self, message):
        op = message["op"]
        if op == "scan":
            return self.scan()
        if op == "status":
            return {"active": self.active(), "parked": self.parked(), "suspended": self.suspended(), "tickets": self.tickets}
        if op == "read":
            return self.api.record(message["id"])
        if op == "comments":
            order = message.get("order", "asc")
            require(order in {"asc", "desc"}, "Comment order must be asc or desc")
            return self.api.request(SOURCE, "record/comments", {
                "app": 617, "record": positive_id(message["id"]), "order": order,
                "limit": 10, "offset": int(message.get("offset", 0)),
            })
        if op == "space":
            return self.api.space(message["space"], message.get("origin", DEVELOPMENT))
        if op == "target-read":
            return self.target_read(message)
        if op in {"inspect", "run"}:
            return self.run_tool(message, write=op == "run")
        if op == "publish-wait-reason":
            return self.publish_wait_reason(message)
        if op == "reconcile-legacy-return":
            return self.reconcile_legacy_return(message)
        require(op in {"reserve", "park", "resume", "defer", "prepare", "checked", "native", "finish"}, "Unknown worker command")
        return getattr(self, op)(message)


def emit(value, api):
    print(api.redact(json.dumps(value, ensure_ascii=False)), flush=True)


def session(api, state, *, workspace):
    state.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (state / "worker.lock").open("a") as lock:
        try:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            emit({"status": "busy"}, api)
            return
        worker = Worker(api, state, lock.fileno(), workspace=workspace)
        emit({"status": "locked", "active": worker.active()}, api)
        signal.signal(signal.SIGALRM, lambda *_: sys.exit(0))
        while True:
            signal.alarm(12 * 60)
            line = sys.stdin.readline()
            signal.alarm(0)
            if not line:
                return
            try:
                message = json.loads(line)
                if message.get("op") == "exit":
                    return
                emit({"ok": True, "result": worker.dispatch(message)}, api)
            except QueueError as error:
                emit({"ok": False, "error": str(error)}, api)
            except (KeyError, TypeError, ValueError, AttributeError, OSError):
                emit({"ok": False, "error": "Invalid command or unavailable evidence; inspect actual state"}, api)


def main(*, default_workspace=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("scan", "worker", "review-access", "review-readiness", "snapshot"),
                        nargs="?", default="scan")
    parser.add_argument("--workspace", type=Path, default=default_workspace, required=default_workspace is None,
                        help="Existing 2water queue checkout holding the queue state, lock and deployers")
    parser.add_argument("--id", help="Source order ID for review-access, review-readiness or snapshot")
    parser.add_argument("--stage", help="Stage name for a write-once JSON snapshot read from standard input")
    parser.add_argument("--report", type=Path, help="Independent review JSON report, relative to the queue workspace or absolute")
    parser.add_argument("--app", help="App ID in the bound delivery Space for review-access")
    identity = parser.add_mutually_exclusive_group()
    identity.add_argument("--reviewer", help="Confirmed login name in the target tenant for review-access")
    identity.add_argument("--source-owner-candidate", action="store_true",
                          help="Check the source acceptance owner's login as an unconfirmed target candidate")
    parser.add_argument("--check-directory", action="store_true", help="Check the exact reviewer login in the target user directory")
    args = parser.parse_args()
    if args.mode != "review-readiness" and args.report is not None:
        parser.error("--report applies only to review-readiness")
    if args.mode in {"snapshot", "review-readiness"}:
        if args.mode == "review-readiness" and (not args.id or args.report is None or args.stage is not None):
            parser.error("review-readiness requires --id and --report")
        if args.mode == "snapshot" and (not args.id or not args.stage):
            parser.error("snapshot requires --id and --stage")
        if args.app or args.reviewer is not None or args.source_owner_candidate or args.check_directory:
            parser.error("App and reviewer options apply only to review-access")
    elif args.stage is not None:
        parser.error("--stage applies only to snapshot")
    elif args.mode == "review-access":
        if not args.id or not args.app or (args.reviewer is not None and not args.reviewer.strip()):
            parser.error("review-access requires --id and --app; --reviewer, if provided, must be nonblank")
        if args.check_directory and args.reviewer is None:
            parser.error("--check-directory requires --reviewer")
    elif args.check_directory or args.source_owner_candidate or any(
            value is not None for value in (args.id, args.app, args.reviewer)):
        parser.error("Order, App and reviewer options do not apply to this mode")
    api = Kintone()
    try:
        workspace = resolve_workspace(args.workspace)
        state = workspace / STATE_DIRECTORY
        if args.mode == "snapshot":
            emit(save_snapshot(workspace, args.id, args.stage, sys.stdin.buffer.read()), api)
        elif args.mode == "worker":
            session(api, state, workspace=workspace)
        else:
            worker = Worker(api, state, workspace=workspace)
            if args.mode == "review-access":
                result = worker.review_access(args.id, args.app, args.reviewer, check_directory=args.check_directory,
                                              source_owner_candidate=args.source_owner_candidate)
            elif args.mode == "review-readiness":
                result = worker.review_readiness(args.id, args.report)
            else:
                result = worker.scan()
            emit(result, api)
    except QueueError as error:
        emit({"error": str(error)}, api)
        sys.exit(1)
    except (KeyError, TypeError, ValueError, OSError):
        error = ("Snapshot could not be saved. Check the destination before retrying"
                 if args.mode == "snapshot" else "Queue or source response could not be read")
        emit({"error": error}, api)
        sys.exit(1)


if __name__ == "__main__":
    main()
