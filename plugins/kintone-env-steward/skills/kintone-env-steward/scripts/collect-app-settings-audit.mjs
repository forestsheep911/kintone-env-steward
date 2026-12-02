import { readResponse, safeFailure } from "./collection-runtime.mjs";
export const ENDPOINTS = {
  views: "app/views", graphs: "app/reports", customization: "app/customize",
  app_permissions: "app/acl", record_permissions: "record/acl", field_permissions: "field/acl",
  general_notifications: "app/notifications/general", per_record_notifications: "app/notifications/perRecord",
  reminder_notifications: "app/notifications/reminder", actions: "app/actions",
  plugins: "app/plugins", admin_notes: "app/adminNotes"
};

const countBy = (items, key) => Object.fromEntries((items ?? []).reduce((map, item) => {
  const value = String(key(item) ?? "unknown"); map.set(value, (map.get(value) ?? 0) + 1); return map;
}, new Map()));
const entities = (items) => countBy(items, ({ entity }) => entity?.type ?? entity?.entityType);
const listValues = (value) => Object.values(value ?? {});
const summarizePermission = (response, appLevel = false) => {
  const rights = response.rights ?? [];
  const enabled = appLevel ? Object.fromEntries(["appEditable", "recordViewable", "recordAddable", "recordEditable", "recordDeletable", "recordImportable", "recordExportable"].map((key) => [key, rights.filter((right) => right[key] === true).length])) : undefined;
  const everyone = rights.filter(({ entity }) => entity?.type === "GROUP" && String(entity?.code).toLowerCase() === "everyone");
  const everyoneEnabled = appLevel ? Object.fromEntries(["appEditable", "recordViewable", "recordAddable", "recordEditable", "recordDeletable", "recordImportable", "recordExportable"].map((key) => [key, everyone.filter((right) => right[key] === true).length])) : undefined;
  return { rule_count: rights.length, entity_types: entities(rights), everyone_rule_count: everyone.length, ...(enabled ? { permission_rule_counts: enabled, everyone_permission_rule_counts: everyoneEnabled } : {}) };
};
const summarizeNotifications = (response) => ({ rule_count: (response.notifications ?? []).length, entity_types: entities(response.notifications), notify_to_commenter: response.notifyToCommenter ?? null });
const hosts = (files) => [...new Set((files ?? []).map(({ url }) => { try { return new URL(url).host; } catch { return null; } }).filter(Boolean))].sort();

function summarizeActions({ actions, revision }) {
  const nonempty = (value) => typeof value === "string" && value.trim().length > 0;
  const id = (value) => typeof value === "string" && /^[1-9][0-9]*$/.test(value);
  const invalid = () => new Error("Unrecognized App settings response: actions");
  if (typeof revision !== "string" || !/^[0-9]+$/.test(revision)) throw invalid();

  const details = Object.values(actions).map((action) => {
    if (!id(action?.id) || !nonempty(action.name) || !id(action.destApp?.app) ||
        !Array.isArray(action.mappings) || typeof action.filterCond !== "string") throw invalid();

    const mappings = action.mappings.map((mapping) => {
      const sourceType = mapping?.srcType;
      if (!["FIELD", "RECORD_URL"].includes(sourceType) || !nonempty(mapping.destField) ||
          (sourceType === "FIELD" && !nonempty(mapping.srcField))) throw invalid();
      return {
        source_type: sourceType,
        source_field: sourceType === "FIELD" ? mapping.srcField : null,
        destination_field: mapping.destField,
      };
    });

    return {
      id: action.id,
      name: action.name,
      destination_app_id: action.destApp.app,
      condition_configured: action.filterCond.trim() !== "",
      mappings,
    };
  });
  return { count: details.length, revision, details };
}

export function summarize(key, value) {
  const collection = { views: "views", graphs: "reports", app_permissions: "rights", record_permissions: "rights", field_permissions: "rights", actions: "actions", plugins: "plugins" }[key];
  const arrayKeys = ["app_permissions", "record_permissions", "field_permissions", "plugins"];
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      (collection && (arrayKeys.includes(key) ? !Array.isArray(value[collection]) : !value[collection] || typeof value[collection] !== "object" || Array.isArray(value[collection]))) ||
      (key.endsWith("notifications") && !Array.isArray(value.notifications)) ||
      (key === "admin_notes" && typeof value.content !== "string") ||
      (key === "customization" && !["desktop", "mobile"].every((device) => ["js", "css"].every((type) => Array.isArray(value[device]?.[type]))))) {
    throw new Error(`Unrecognized App settings response: ${key}`);
  }
  if (key === "views") { const views = listValues(value.views); return { count: views.length, types: countBy(views, ({ type }) => type), custom_view_count: views.filter(({ type }) => type === "CUSTOM").length }; }
  if (key === "graphs") { const reports = listValues(value.reports); return { count: reports.length, types: countBy(reports, ({ chartType, type }) => chartType ?? type) }; }
  if (key === "customization") { const desktop = value.desktop ?? {}, mobile = value.mobile ?? {}; return { scope: value.scope ?? null, desktop: { js_count: (desktop.js ?? []).length, css_count: (desktop.css ?? []).length, external_hosts: [...new Set([...hosts(desktop.js), ...hosts(desktop.css)])] }, mobile: { js_count: (mobile.js ?? []).length, css_count: (mobile.css ?? []).length, external_hosts: [...new Set([...hosts(mobile.js), ...hosts(mobile.css)])] } }; }
  if (key === "app_permissions") return summarizePermission(value, true);
  if (["record_permissions", "field_permissions"].includes(key)) return summarizePermission(value);
  if (key.endsWith("notifications")) return summarizeNotifications(value);
  if (key === "actions") return summarizeActions(value);
  if (key === "plugins") { const plugins = value.plugins ?? []; return { count: plugins.length, enabled_count: plugins.filter(({ enabled }) => enabled).length }; }
  if (key === "admin_notes") return { present: Boolean(String(value.content ?? "").trim()), length: String(value.content ?? "").length, included_in_template_and_duplicates: value.includeInTemplateAndDuplicates ?? null };
  return {};
}

export async function collectAppSettingsAudit({ baseUrl, authorization, appIds, concurrency = 4, capture = (_key, collect) => collect() }) {
  const fetchSetting = async (appId, key, endpoint) => {
    const url = new URL(`/k/v1/${endpoint}.json`, baseUrl); url.searchParams.set("app", appId);
    const response = await readResponse(url, { headers: { "X-Cybozu-Authorization": authorization } });
    return summarize(key, JSON.parse(response.text));
  };
  const byApp = {}, unknowns = [];
  for (let index = 0; index < appIds.length; index += concurrency) {
    await Promise.all(appIds.slice(index, index + concurrency).map(async (appId) => {
      const results = await Promise.all(Object.entries(ENDPOINTS).map(async ([key, endpoint]) => {
        try { return [key, await capture(`rest:${appId}:${key}`, () => fetchSetting(appId, key, endpoint))]; }
        catch (error) { unknowns.push({ appId, source: `rest-${key}`, error: safeFailure(error) }); return [key, null]; }
      }));
      byApp[appId] = Object.fromEntries(results);
    }));
  }
  return { byApp, unknowns };
}
