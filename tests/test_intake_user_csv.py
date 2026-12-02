import csv
import importlib.util
import io
import json
from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("user_csv", ROOT / "tools/2water-user-csv-preflight.py")
preflight = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(preflight)


def row(login, display, *, new_login="*", password="synthetic-only", delete=""):
    return [login, display, new_login, password, *([""] * 20), delete]


def rows(*records):
    source = io.StringIO(newline="")
    csv.writer(source).writerows(records)
    source.seek(0)
    return source


class Directory:
    def __init__(self):
        self.lookups = []

    def source(self):
        pass

    def record(self, order_id):
        assert order_id == "39"
        return {
            "order_kind": "原始需求", "request_title": "【虚构试跑】名单",
            "target_url": "https://jarvisneighborwhocanlendahand.cybozu.cn/", "$revision": "9",
        }

    def lookup_users(self, origin, codes):
        self.lookups.append((origin, codes))
        return [{"code": "second", "name": "private display name", "id": "12"}]


class UserCsvTest(unittest.TestCase):
    def test_reproduces_original_129_character_rejection_without_directory_call(self):
        result = preflight.preflight(rows(row("first", "甲"), row("second", "X" * 129)), "39")
        self.assertEqual(result["checked_rows"], 2)
        self.assertEqual(result["issues"], [
            {"line": 2, "code": "display_name_too_long", "length": 129, "limit": 128},
        ])
        self.assertEqual(result["directory"], {"state": "skipped_invalid_input"})
        self.assertFalse(preflight.preflight(rows(row("first", "字" * 128)))["issues"])

    def test_new_account_file_flags_update_delete_and_duplicate_rows(self):
        result = preflight.preflight(rows(
            row("Case", "甲"),
            row("case", "乙"),
            row("Case", "丙", new_login="replacement", password="*", delete="1"),
            ["too few"],
            row(" leading", ""),
        ))
        self.assertEqual([(issue["line"], issue["code"]) for issue in result["issues"]], [
            (3, "duplicate_login"), (3, "new_login_mismatch"), (3, "password_required"), (3, "deletion_flag"),
            (4, "missing_base_columns"), (5, "invalid_login"), (5, "display_name_required"),
        ])
        self.assertEqual(result["issues"][0]["first_line"], 1)

    def test_quoted_text_uses_physical_start_lines_and_custom_columns_are_allowed(self):
        result = preflight.preflight(rows(
            [*row("first", "姓, 名"), "quoted, custom\nvalue"],
            row("second", "X" * 129),
        ))
        self.assertEqual(result["checked_rows"], 2)
        self.assertEqual(result["issues"][0]["line"], 3)
        malformed = preflight.preflight(io.StringIO('"open quote'))
        self.assertEqual(malformed["issues"], [{"line": 1, "code": "invalid_csv"}])

    def test_directory_reports_only_lines_for_collisions_in_the_order_tenant(self):
        directory = Directory()
        result = preflight.preflight(rows(row("first", "甲"), row("second", "乙")), "39", directory)
        origin = "https://jarvisneighborwhocanlendahand.cybozu.cn"
        self.assertEqual(directory.lookups, [(origin, ["first", "second"])])
        self.assertEqual(result["directory"], {
            "state": "checked", "origin": origin, "order_id": "39", "source_revision": "9",
        })
        self.assertEqual(result["issues"], [{"line": 2, "code": "login_exists"}])
        output = json.dumps(result)
        for value in ("first", "second", "private display name", "synthetic-only"):
            self.assertNotIn(value, output)

    def test_batch_handles_large_encoded_unicode_logins(self):
        codes = [str(i) + "展" * 120 for i in range(120)]
        batches = list(preflight.directory_batches(codes))
        self.assertEqual([code for batch in batches for code in batch], codes)
        self.assertTrue(all(sum(24 + len(preflight.quote(code, safe="")) for code in batch) <= 6000
                            and len(batch) <= 100 for batch in batches))
