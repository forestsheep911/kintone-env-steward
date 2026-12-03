import importlib.util
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("permissions", ROOT / "tools/2water-review-permissions.py")
permissions = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(permissions)

ORIGIN = "https://jarvisneighborwhocanlendahand.cybozu.cn"
ALLOW = {"viewable": True, "editable": False, "deletable": False}
DENY = dict(ALLOW, viewable=False)


def row(record_id):
    return {"$id": {"value": record_id}, "$revision": {"value": "1"}}


class TrialApp:
    def __init__(self, visible, assessed=None):
        self.visible = visible
        self.assessed = assessed
        self.app_space = "11"
        self.field_revision = "7"
        self.field_rights = {}
        self.detail_fields = {}
        self.delivery_url = ORIGIN + "/k/#/space/11"
        self.source_status = "待验收"

    def source(self):
        pass

    def record(self, record_id):
        assert record_id == "25"
        return {"order_kind": "原始需求", "request_title": "【虚构试跑】读权限",
                "delivery_url": self.delivery_url, "target_url": ORIGIN,
                "$id": record_id, "$revision": "8", "状态": self.source_status}

    def space(self, space_id, origin):
        assert (space_id, origin) == ("11", ORIGIN)
        return {"private": True, "guest": False, "name": "复验 [2water 617-25]",
                "app_creation": "ADMIN", "thread": "7"}

    def request(self, origin, endpoint, params):
        assert origin == ORIGIN
        if endpoint == "app":
            return {"appId": "22", "spaceId": self.app_space}
        if endpoint in {"app/acl", "record/acl"}:
            return {"revision": "7"}
        if endpoint == "field/acl":
            return {"revision": self.field_revision}
        if endpoint == "records":
            assert params["query"] == "$id in (1, 2) order by $id asc limit 100"
            return {"records": [row(record_id) for record_id in self.visible]}
        if endpoint == "records/acl/evaluate":
            return {"rights": [{"id": key, "record": rights, "fields": self.field_rights.get(key, {})}
                               for key, rights in self.assessed.items()]}
        if endpoint == "record":
            record_id = params["id"]
            if record_id not in self.visible:
                raise permissions.KintoneHTTPError("GET", endpoint, 403)
            return {"record": {**row(record_id), **self.detail_fields.get(record_id, {})}}
        raise AssertionError(endpoint)


class PermissionsTest(unittest.TestCase):
    def setUp(self):
        self.plan = {"schema_version": "1.0", "order_id": "25", "app_id": "22", "roles": {
            "zone_a": {"login": "ticket25-zone-a", "records": {"1": ALLOW, "2": DENY}},
        }}
        self.admin = TrialApp(["1", "2"])
        self.role = TrialApp(["1"], {"1": ALLOW, "2": DENY})

    def resolve_role(self, origin, login):
        self.assertEqual((origin, login), (ORIGIN, "ticket25-zone-a"))
        return self.role

    def test_compares_the_role_matrix_with_list_and_direct_access(self):
        result = permissions.review(self.admin, self.plan, self.resolve_role)
        self.assertEqual(result["result"], "passed")
        self.assertEqual(result["target"]["revision"], "7")
        self.assertEqual(result["roles"]["zone_a"]["1"]["direct_http"], 200)
        self.assertEqual(result["roles"]["zone_a"]["2"]["direct_http"], 403)
        self.role.visible = ["1", "2"]
        result = permissions.review(self.admin, self.plan, self.resolve_role)
        self.assertEqual(result["result"], "failed")
        self.assertFalse(result["roles"]["zone_a"]["2"]["matches_expected"])

    def test_rejects_another_orders_login_or_unbound_app_before_role_authentication(self):
        self.plan["roles"]["zone_a"]["login"] = "ticket26-zone-a"
        with self.assertRaisesRegex(permissions.QueueError, "own target login"):
            permissions.review(self.admin, self.plan, self.resolve_role)
        self.plan["roles"]["zone_a"]["login"] = "ticket25-zone-a"
        self.admin.app_space = "12"
        with self.assertRaisesRegex(permissions.QueueError, "outside the trial"):
            permissions.review(self.admin, self.plan, self.resolve_role)

    def test_pre_delivery_review_requires_the_current_parked_space_binding(self):
        self.admin.delivery_url = ""
        self.admin.source_status = "制作中"
        with self.assertRaisesRegex(permissions.QueueError, "Provide the queue workspace"):
            permissions.review(self.admin, self.plan, self.resolve_role)

        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        workspace = Path(directory.name)
        for name in ("tools/2water-queue.py", "docs/2water-queue.md"):
            file = workspace / name
            file.parent.mkdir()
            file.touch()
        path = workspace / permissions.STATE_DIRECTORY / "queue.json"
        path.parent.mkdir(parents=True)
        parked_at = "2026-12-04T01:02:32+08:00"
        ticket = {"state": "parked", "source_status": "制作中", "revision": "8", "steps": {},
                  "target": {"origin": ORIGIN, "space": "11", "new_space_name": "复验 [2water 617-25]"},
                  "parking": {"target_url": ORIGIN, "parked_at": parked_at}}
        state = {"schema_version": "2.0", "tickets": {"2water.cybozu.com/617/25": ticket}}
        path.write_text(json.dumps(state), encoding="utf-8")
        result = permissions.review(self.admin, self.plan, self.resolve_role, workspace=workspace)
        self.assertEqual(result["result"], "passed")
        self.assertEqual(result["parked_at"], parked_at)
        self.admin.app_space = "12"
        with self.assertRaisesRegex(permissions.QueueError, "outside the trial"):
            permissions.review(self.admin, self.plan, self.resolve_role, workspace=workspace)
        self.admin.app_space = "11"

        ticket["revision"] = "7"
        path.write_text(json.dumps(state), encoding="utf-8")
        with self.assertRaisesRegex(permissions.QueueError, "current source order"):
            permissions.review(self.admin, self.plan, self.resolve_role, workspace=workspace)

        ticket["revision"] = "8"
        path.write_text(json.dumps(state), encoding="utf-8")

        def change_parking(origin, login):
            ticket["parking"]["parked_at"] = "2026-12-04T01:03:00+08:00"
            path.write_text(json.dumps(state), encoding="utf-8")
            return self.resolve_role(origin, login)

        with self.assertRaisesRegex(permissions.QueueError, "parked delivery changed"):
            permissions.review(self.admin, self.plan, change_parking, workspace=workspace)

    def test_checks_field_rights_against_the_actual_record_without_returning_values(self):
        fields = {
            "repair_progress": {"viewable": True, "editable": True},
            "priority": {"viewable": True, "editable": False},
            "quote_amount": {"viewable": False, "editable": False},
        }
        self.plan["roles"]["zone_a"]["records"]["1"] = dict(ALLOW, editable=True, fields=fields)
        self.role.assessed["1"] = dict(ALLOW, editable=True)
        self.role.field_rights["1"] = fields
        self.role.detail_fields["1"] = dict(repair_progress={"value": "样本进度"}, priority={"value": "加急"})
        result = permissions.review(self.admin, self.plan, self.resolve_role)
        self.assertEqual(result["result"], "passed")
        self.assertFalse(result["roles"]["zone_a"]["1"]["fields"]["quote_amount"]["present_in_detail"])
        self.assertNotIn("样本进度", repr(result))

        self.role.detail_fields["1"]["quote_amount"] = {"value": "虚构报价"}
        result = permissions.review(self.admin, self.plan, self.resolve_role)
        self.assertEqual(result["result"], "failed")
        self.assertTrue(result["roles"]["zone_a"]["1"]["fields"]["quote_amount"]["present_in_detail"])
        self.assertNotIn("虚构报价", repr(result))

        self.admin.field_revision = "8"
        with self.assertRaisesRegex(permissions.QueueError, "same published revision"):
            permissions.review(self.admin, self.plan, self.resolve_role)


if __name__ == "__main__":
    unittest.main()
