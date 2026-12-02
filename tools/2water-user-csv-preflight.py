"""Check a new-account Cybozu User API CSV without uploading it."""

import argparse
import csv
import json
from pathlib import Path
import sys
from urllib.parse import quote

SCRIPTS = Path(__file__).resolve().parents[1] / (
    "plugins/kintone-env-steward/skills/kintone-intake-operator/scripts"
)
sys.path.insert(0, str(SCRIPTS))
from intake_queue import Kintone, QueueError, delivery_origin, positive_id, require


BASE_COLUMNS = 25
NAME_LIMIT = 128
INVALID_LOGIN_CHARS = frozenset('\\¥[]":;<>,/')


def inspect_csv(source):
    issues = []
    logins = {}
    checked = 0
    line = 1
    try:
        reader = csv.reader(source, strict=True)
        for row in reader:
            checked += 1
            issues.extend(check_row(row, line, logins))
            line = reader.line_num + 1
    except (csv.Error, UnicodeError):
        issues.append({"line": line, "code": "invalid_csv"})
    if not checked and not issues:
        issues.append({"line": 1, "code": "empty_file"})
    return checked, issues, logins


def check_row(row, line, logins):
    def issue(code, **detail):
        return {"line": line, "code": code, **detail}

    if len(row) < BASE_COLUMNS:
        yield issue("missing_base_columns", length=len(row), limit=BASE_COLUMNS)
        return

    login, display, new_login, password = row[:4]
    if (not login or login != login.strip() or INVALID_LOGIN_CHARS.intersection(login)
            or any(ord(character) < 32 for character in login)):
        yield issue("invalid_login")
    elif len(login) > NAME_LIMIT:
        yield issue("login_too_long", length=len(login), limit=NAME_LIMIT)
    elif login in logins:
        yield issue("duplicate_login", first_line=logins[login])
    else:
        logins[login] = line
    if not display.strip() or display == "*":
        yield issue("display_name_required")
    elif len(display) > NAME_LIMIT:
        yield issue("display_name_too_long", length=len(display), limit=NAME_LIMIT)
    if new_login not in {"*", login}:
        yield issue("new_login_mismatch")
    if not password or password == "*":
        yield issue("password_required")
    if row[24] not in {"", "*"}:
        yield issue("deletion_flag")


def directory_batches(logins):
    batch = []
    query_size = 0
    for code in logins:
        # Leave room for parameter names in a GET query, including encoded Unicode.
        size = 24 + len(quote(code, safe=""))
        if batch and (len(batch) == 100 or query_size + size > 6000):
            yield batch
            batch, query_size = [], 0
        batch.append(code)
        query_size += size
    if batch:
        yield batch


def check_directory(api, order_id, logins, issues):
    api.source()
    record = api.record(order_id)
    require(record["order_kind"] == "原始需求" and
            (record["request_title"] or "").startswith("【虚构试跑】"),
            "Directory preflight requires the original synthetic work order")
    origin = delivery_origin(record["target_url"] or "")
    for batch in directory_batches(logins):
        users = api.lookup_users(origin, batch)
        codes = [user["code"] for user in users]
        require(len(codes) == len(set(codes)) and set(codes).issubset(batch),
                "Directory lookup did not return exact matches")
        issues.extend({"line": logins[code], "code": "login_exists"} for code in codes)
    issues.sort(key=lambda item: item["line"])
    return {
        "state": "checked", "order_id": order_id, "source_revision": positive_id(record["$revision"]),
        "origin": origin,
    }


def preflight(source, order_id=None, api=None):
    checked, issues, logins = inspect_csv(source)
    directory = {"state": "not_requested"}
    if order_id:
        directory = ({"state": "skipped_invalid_input"} if issues
                     else check_directory(api, order_id, logins, issues))
    return {"schema_version": "1.0", "checked_rows": checked, "issues": issues, "directory": directory}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv_file", type=Path, help="UTF-8, headerless User API CSV for new accounts")
    parser.add_argument("--check-directory", metavar="ORDER_ID",
                        help="Read exact logins only in this trial order's bound development tenant")
    args = parser.parse_args()
    try:
        order_id = positive_id(args.check_directory) if args.check_directory is not None else None
        with args.csv_file.open(encoding="utf-8-sig", newline="") as source:
            result = preflight(source, order_id, Kintone() if order_id else None)
    except QueueError as error:
        parser.error(str(error))
    except (OSError, ValueError, KeyError, AttributeError, TypeError):
        parser.error("The CSV file or the directory response could not be read")
    print(json.dumps(result))
    return 1 if result["issues"] else 0


if __name__ == "__main__":
    sys.exit(main())
