import importlib.util
from pathlib import Path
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

    def source(self):
        pass

    def record(self, record_id):
        assert record_id == "25"
        return {"order_kind": "原始需求", "request_title": "【虚构试跑】读权限",
                "delivery_url": ORIGIN + "/k/#/space/11", "target_url": ORIGIN,
                "$revision": "8", "状态": "待验收"}

    def space(self, space_id, origin):
        assert (space_id, origin) == ("11", ORIGIN)
        return {"private": True, "guest": False, "name": "复验 [2water 617-25]"}

    def request(self, origin, endpoint, params):
        assert origin == ORIGIN
        if endpoint == "app":
            return {"appId": "22", "spaceId": self.app_space}
        if endpoint in {"app/acl", "record/acl"}:
            return {"revision": "7"}
        if endpoint == "records":
            assert params["query"] == "$id in (1, 2) order by $id asc limit 100"
            return {"records": [row(record_id) for record_id in self.visible]}
        if endpoint == "records/acl/evaluate":
            return {"rights": [{"id": key, "record": rights} for key, rights in self.assessed.items()]}
        if endpoint == "record":
            record_id = params["id"]
            if record_id not in self.visible:
                raise permissions.KintoneHTTPError("GET", endpoint, 403)
            return {"record": row(record_id)}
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


if __name__ == "__main__":
    unittest.main()
