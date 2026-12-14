const quantityLimit = '999999999.999';
const field = (type, ownership, required = false, extra = {}) => ({ type, ownership, required, ...extra });
const text = (ownership, required = false, format) => field('text', ownership, required, format ? { format } : {});
const identity = () => text('fixed', true, 'uuid');
const boundedText = (ownership, required = false, format) => ({ ...text(ownership, required, format), max_length: 64 });
const quantity = (ownership, required = false, signed = false) => field('number', ownership, required, { scale: 3, minimum: signed ? `-${quantityLimit}` : '0', maximum: quantityLimit });
const enumeration = (ownership, values) => field('enum', ownership, true, { values });
const actor = (required = false, ownership = 'system') => field('user', ownership, required, { multiple: false });
const timestamp = (required = false, ownership = 'system') => field('datetime', ownership, required);
const snapshots = (ownership = 'system', required = false) => Object.fromEntries(['product_code_snap', 'product_name_snap', 'unit_snap'].map((name) => [name, text(ownership, required)]));
const documentRoot = () => ({
  document_id: identity(), document_no: boundedText('fixed', true), business_date: field('date', 'draft'),
  business_state: enumeration('system', ['draft', 'pending', 'posted', 'reversed', 'cancelled']), maker: actor(true),
  confirmed_by: actor(), confirmed_at: timestamp(), posting_key: boundedText('system', false, 'json_tuple'),
  reversal_key: boundedText('system', false, 'json_tuple'), reversed_by: actor(), reversed_at: timestamp(),
  reversal_reason: field('multiline_text', 'system'), note: field('multiline_text', 'draft'),
});
const documentLines = () => ({
  line_id: identity(), product_id: text('draft', false, 'uuid'), ...snapshots(),
  lot_code: text('draft', false, 'lot_code'), lot_key: text('derived', false, 'sha256'), qty: quantity('draft'),
});

export const inventoryApps = {
  products: { root: {
    product_id: identity(), product_code: boundedText('fixed', true), product_name: text('master', true),
    base_unit: text('fixed', true), product_state: enumeration('master', ['active', 'inactive']), note: field('multiline_text', 'master'),
  }, tables: {} },
  purchase_orders: { root: {
    po_id: identity(), po_no: boundedText('fixed', true), order_date: field('date', 'draft'), supplier_label: text('draft'),
    maker: actor(true), po_state: enumeration('system', ['draft', 'pending', 'open', 'received', 'closed', 'cancelled']),
    approved_by: actor(), approved_at: timestamp(), closed_by: actor(), closed_at: timestamp(), close_reason: field('multiline_text', 'system'),
  }, tables: { po_lines: { identity: 'line_id', fields: {
    line_id: identity(), product_id: text('draft', false, 'uuid'), ...snapshots(), ordered_qty: quantity('draft'),
    expected_date: field('date', 'draft'), net_received_qty: quantity('derived', true), remaining_qty: quantity('derived', true),
  } } } },
  receipts: { root: { ...documentRoot(), po_id: text('draft', false, 'uuid'), po_no_snap: text('system') }, tables: { lines: { identity: 'line_id', fields: {
    ...documentLines(), product_id: text('system', false, 'uuid'), po_line_id: text('draft', false, 'uuid'), supplier_lot_label: text('draft'),
  } } } },
  issues: { root: { ...documentRoot(), recipient: text('draft'), purpose: text('draft') }, tables: { lines: { identity: 'line_id', fields: documentLines() } } },
  lot_balances: { root: {
    lot_key: text('fixed', true, 'sha256'), warehouse_id: text('fixed', true), product_id: text('fixed', true, 'uuid'),
    lot_code: text('fixed', true, 'lot_code'), product_code_snap: text('fixed', true), unit_snap: text('fixed', true),
    ...Object.fromEntries(['received_total', 'issued_total', 'receipt_reversed_total', 'issue_reversed_total', 'on_hand_qty'].map((name) => [name, quantity('derived', true)])),
  }, tables: {} },
  inventory_postings: { root: {
    operation_key: boundedText('fixed', true, 'json_tuple'), posting_kind: enumeration('fixed', ['receipt', 'issue', 'receipt_reversal', 'issue_reversal']),
    source_type: enumeration('fixed', ['receipt', 'issue']), source_id: text('fixed', true, 'uuid'), source_no_snap: text('fixed', true),
    source_revision: field('number', 'fixed', true, { scale: 0, minimum: '1', maximum: '9007199254740991' }),
    payload_hash: text('fixed', true, 'sha256'), business_date: field('date', 'fixed', true), confirmed_at: timestamp(true, 'fixed'),
    confirmed_by: actor(true, 'fixed'), reverses_key: boundedText('fixed', false, 'json_tuple'), reversal_reason: field('multiline_text', 'fixed'),
  }, tables: { movements: { identity: 'source_line_id', fields: {
    source_line_id: identity(), product_id: text('fixed', true, 'uuid'), lot_key: text('fixed', true, 'sha256'), ...snapshots('fixed', true),
    stock_delta: quantity('fixed', true, true), po_id: text('fixed', false, 'uuid'), po_line_id: text('fixed', false, 'uuid'), po_received_delta: quantity('fixed', false, true),
  } } } },
};

export const inventorySlots = Object.fromEntries(Object.entries(inventoryApps).flatMap(([app, definition]) => [
  ...Object.entries(definition.root).map(([name, spec]) => [`${app}__${name}`, { app, field: name, spec }]),
  ...Object.entries(definition.tables).flatMap(([table, value]) => Object.entries(value.fields).map(([name, spec]) => [`${app}__${table}__${name}`, { app, table, field: name, spec }])),
]));

const root = (field) => ({ field });
const row = (table, field) => ({ table, field });
const recordKey = (app, name, fields, enforcement = 'platform_unique') => ({ app, name, scope: 'record', fields: fields.map(root), enforcement });
const rowKey = (app, name, parent, table, identity) => ({ app, name, scope: 'row', table, fields: [root(parent), row(table, identity)], enforcement: 'operation' });
export const inventoryKeys = {
  products__identity: recordKey('products', 'identity', ['product_id']),
  products__code: recordKey('products', 'code', ['product_code']),
  purchase_orders__identity: recordKey('purchase_orders', 'identity', ['po_id']),
  purchase_orders__number: recordKey('purchase_orders', 'number', ['po_no']),
  purchase_orders__line: rowKey('purchase_orders', 'line', 'po_id', 'po_lines', 'line_id'),
  lot_balances__identity: recordKey('lot_balances', 'identity', ['lot_key']),
  lot_balances__tuple: recordKey('lot_balances', 'tuple', ['warehouse_id', 'product_id', 'lot_code'], 'operation'),
  inventory_postings__identity: recordKey('inventory_postings', 'identity', ['operation_key']),
  inventory_postings__movement: rowKey('inventory_postings', 'movement', 'operation_key', 'movements', 'source_line_id'),
  ...Object.fromEntries(['receipts', 'issues'].flatMap((app) => [
    [`${app}__identity`, recordKey(app, 'identity', ['document_id'])],
    [`${app}__number`, recordKey(app, 'number', ['document_no'])],
    [`${app}__posting`, recordKey(app, 'posting', ['posting_key'])],
    [`${app}__reversal`, recordKey(app, 'reversal', ['reversal_key'])],
    [`${app}__line`, rowKey(app, 'line', 'document_id', 'lines', 'line_id')],
  ])),
};
const reference = (app, name, from, target, table) => ({ app, name, scope: table ? { table } : { record: true }, from, target });
export const inventoryReferences = {
  purchase_orders__product: reference('purchase_orders', 'product', [row('po_lines', 'product_id')], 'products__identity', 'po_lines'),
  receipts__po: reference('receipts', 'po', [root('po_id')], 'purchase_orders__identity'),
  receipts__po_line: reference('receipts', 'po_line', [root('po_id'), row('lines', 'po_line_id')], 'purchase_orders__line', 'lines'),
  lot_balances__product: reference('lot_balances', 'product', [root('product_id')], 'products__identity'),
  inventory_postings__product: reference('inventory_postings', 'product', [row('movements', 'product_id')], 'products__identity', 'movements'),
  inventory_postings__lot: reference('inventory_postings', 'lot', [row('movements', 'lot_key')], 'lot_balances__identity', 'movements'),
  inventory_postings__po_line: reference('inventory_postings', 'po_line', [row('movements', 'po_id'), row('movements', 'po_line_id')], 'purchase_orders__line', 'movements'),
  inventory_postings__reverses: reference('inventory_postings', 'reverses', [root('reverses_key')], 'inventory_postings__identity'),
  inventory_postings__source: { app: 'inventory_postings', name: 'source', scope: { record: true }, from: [root('source_id')], discriminator: root('source_type'), targets: { receipt: 'receipts__identity', issue: 'issues__identity' } },
  inventory_postings__source_line: { app: 'inventory_postings', name: 'source_line', scope: { table: 'movements' }, from: [root('source_id'), row('movements', 'source_line_id')], discriminator: root('source_type'), targets: { receipt: 'receipts__line', issue: 'issues__line' } },
  ...Object.fromEntries(['receipts', 'issues'].flatMap((app) => [
    [`${app}__product`, reference(app, 'product', [row('lines', 'product_id')], 'products__identity', 'lines')],
    [`${app}__lot`, reference(app, 'lot', [row('lines', 'lot_key')], 'lot_balances__identity', 'lines')],
    [`${app}__posting`, reference(app, 'posting', [root('posting_key')], 'inventory_postings__identity')],
    [`${app}__reversal`, reference(app, 'reversal', [root('reversal_key')], 'inventory_postings__identity')],
  ])),
};

export const inventoryLimits = { warehouse_id: 'main', max_document_lines: 20, max_lots_per_operation: 10, quantity_scale: 3, max_abs_quantity: quantityLimit, business_timezone: 'Asia/Shanghai' };

const slots = (app, names, table) => names.map((name) => `${app}__${table ? `${table}__` : ''}${name}`);
const submitRequired = (app) => app === 'purchase_orders'
  ? [...slots(app, ['order_date', 'supplier_label']), ...slots(app, ['line_id', 'product_id', 'product_code_snap', 'product_name_snap', 'unit_snap', 'ordered_qty'], 'po_lines')]
  : [...slots(app, ['business_date']), ...slots(app, app === 'receipts' ? ['po_id', 'po_no_snap'] : ['recipient', 'purpose']), ...slots(app, ['line_id', 'product_id', 'product_code_snap', 'product_name_snap', 'unit_snap', 'lot_code', 'lot_key', 'qty', ...(app === 'receipts' ? ['po_line_id'] : [])], 'lines')];
const operation = (app, from, to, actor, makerSeparation, requirements, requiredSlots = []) => ({ app, from, to, actor, maker_separation: makerSeparation, source_revision: 'required', requirements, required_slots: requiredSlots, implementation: 'NOT IMPLEMENTED' });
const stockRequirements = ['single_atomic_bulk', 'all_existing_record_revisions', 'aggregate_by_lot_and_po_line', 'exact_bounded_arithmetic', 'deterministic_identities', 'verify_lot_key_components', 'frozen_content_retry', 'unknown_result_reconciliation', 'immutable_posting_evidence', 'verify_persisted_result'];
export const inventoryOperations = {
  'po.submit': operation('purchase_orders', ['draft'], 'pending', 'purchase_maker', false, ['validate_positive_inputs', 'stable_row_identity', 'freeze_submitted_content', 'action_audit'], submitRequired('purchase_orders')),
  'po.return': operation('purchase_orders', ['pending'], 'draft', 'purchase_confirmer', true, ['resolved_in_flight_attempts', 'action_audit']),
  'po.publish': operation('purchase_orders', ['pending'], 'open', 'purchase_confirmer', true, ['active_products', 'freeze_po_facts', 'action_audit'], [...submitRequired('purchase_orders'), ...slots('purchase_orders', ['approved_by', 'approved_at'])]),
  'po.cancel': operation('purchase_orders', ['draft', 'pending'], 'cancelled', 'purchase_maker', false, ['resolved_in_flight_attempts', 'action_audit']),
  'po.close': operation('purchase_orders', ['open', 'received'], 'closed', 'purchase_confirmer', true, ['preserve_po_quantities', 'freeze_close_evidence', 'action_audit'], slots('purchase_orders', ['closed_by', 'closed_at', 'close_reason'])),
};
for (const [prefix, app] of [['receipt', 'receipts'], ['issue', 'issues']]) {
  inventoryOperations[`${prefix}.submit`] = operation(app, ['draft'], 'pending', 'warehouse_maker', false, ['validate_positive_inputs', 'stable_row_identity', 'freeze_submitted_content', 'action_audit'], submitRequired(app));
  inventoryOperations[`${prefix}.return`] = operation(app, ['pending'], 'draft', 'warehouse_confirmer', true, ['resolved_in_flight_attempts', 'invalidate_old_revision', 'action_audit']);
  inventoryOperations[`${prefix}.cancel`] = { ...operation(app, ['draft', 'pending'], 'cancelled', 'state_dependent', false, ['resolved_in_flight_attempts', 'no_stock_posting', 'action_audit']), actors_by_state: { draft: { actor: 'warehouse_maker', maker_separation: false }, pending: { actor: 'warehouse_confirmer', maker_separation: true } } };
  inventoryOperations[`${prefix}.post`] = operation(app, ['pending'], 'posted', 'warehouse_confirmer', true, [...stockRequirements, ...(prefix === 'receipt' ? ['published_unclosed_po', 'po_line_membership_and_facts', 'create_missing_lot_atomically'] : ['existing_lots_only']), 'nonnegative_inventory', 'po_received_within_ordered'], [...submitRequired(app), ...slots(app, ['confirmed_by', 'confirmed_at', 'posting_key'])]);
  inventoryOperations[`${prefix}.reverse`] = operation(app, ['posted'], 'reversed', 'inventory_supervisor', true, [...stockRequirements, 'original_post_only', 'one_whole_reversal', 'copy_original_movements_and_snapshots', 'inverse_original_deltas', 'nonnegative_inventory', 'po_received_within_ordered', 'preserve_closed_po', 'no_repost'], slots(app, ['reversal_key', 'reversed_by', 'reversed_at', 'reversal_reason']));
  inventoryOperations[`${prefix}.post`].posting = { source_type: prefix, posting_kind: prefix, action: 'post', stock_sign: prefix === 'receipt' ? 1 : -1, po_received_sign: prefix === 'receipt' ? 1 : null, po_fields: prefix === 'receipt' ? 'required' : 'absent' };
  inventoryOperations[`${prefix}.reverse`].posting = { source_type: prefix, posting_kind: `${prefix}_reversal`, action: 'reverse', stock_sign: prefix === 'receipt' ? -1 : 1, po_received_sign: prefix === 'receipt' ? -1 : null, po_fields: prefix === 'receipt' ? 'required' : 'absent' };
  for (const action of ['post', 'reverse']) inventoryOperations[`${prefix}.${action}`].required_slots.push(
    ...Object.entries(inventorySlots).filter(([, slot]) => slot.app === 'inventory_postings' && slot.spec.required).map(([role]) => role),
    ...(prefix === 'receipt' ? slots('inventory_postings', ['po_id', 'po_line_id', 'po_received_delta'], 'movements') : []),
    ...(action === 'reverse' ? slots('inventory_postings', ['reverses_key', 'reversal_reason']) : []),
  );
}

export const inventoryRequirements = {
  implementation: 'NOT IMPLEMENTED',
  execution_readiness: 'not-assessed',
  arithmetic: { representation: 'exact-decimal-or-thousandth-integer', rounding: 'reject', inputs: 'finite-positive', intermediate_and_cumulative_bounds: quantityLimit, aggregate_before_guard: ['lot_key', 'po_id+po_line_id'], final_stock_minimum: '0', po_net_received: 'between-zero-and-ordered', remaining: 'ordered-minus-net-received', on_hand: 'received-receipt_reversed-issued+issue_reversed' },
  po_quantity_state: { eligible: ['open', 'received', 'closed'], all_lines_received: 'received', otherwise: 'open', preserve: { closed: 'closed' }, close_keeps_remaining_quantity: true },
  identity: { operation_key: ['source_type', 'source_id', 'action'], actions: ['post', 'reverse'], lot_key: ['warehouse_id', 'product_id', 'lot_code'], encoding: 'canonical-json-array-no-whitespace', lot_key_encoding: 'sha256-lowercase-hex-of-utf8-canonical-json-array', lot_key_lookup: 'compare-warehouse-product-lot-components-stop-on-mismatch-never-merge', unique_text_max_length: 64, operation_key_max_length: 60, lot_code: 'trimmed-1-to-40-uppercase-ascii-letter-digit-hyphen-underscore-reject-invalid', copies: 'new-document-and-row-uuids', rows: 'stable-nonreused-uuid-within-parent', retain_platform_row_ids: true },
  retry: { freeze: ['source_content', 'stable_row_ids', 'original_actor', 'reason', 'first_confirmation_time'], hash: 'sha256-canonical-business-payload', sorted_by: 'stable-row-id', excludes: ['retry_time', 'read_revisions', 'read_balances'], payload_contract: 'inventory-payload/0.1', canonicalization: 'offline-implemented-with-synthetic-hash-vectors', same_key_same_content: 'return-existing-result', same_key_different_content: 'conflict', unknown_response: 'reconcile-original-key-content-ledger-and-source-before-edit-cancel-or-retry', absence_once: 'not-proof-of-failure', conflicts: 'bounded-reread-all-and-reaggregate-with-same-key', omit_revision: 'forbidden' },
  atomicity: { boundary: 'one-bulk-per-whole-operation', max_subrequests: 20, affected: ['ledger_create', 'missing_lot_create', 'existing_lot_update', 'receipt_po_update', 'source_state_update'], existing_record_revision: 'fresh-required-on-every-update', one_update_per_record: true, partial_retry: 'forbidden', upsert_overwrite: 'forbidden', source_revision_invalidate_on_return: true },
  mutability: { draft: 'only-owner-editable', pending: 'controlled-actions-only', fixed: 'write-once', master: 'controlled-maintenance', system: 'controlled-actions-only', derived: 'calculated-only', po_publish: 'freeze-lines-and-procurement-facts', snapshots: 'retain-historical-values', postings: 'append-only-no-update-no-delete', non_draft_delete: 'forbidden', zero_balance: 'preserve', product_delete_or_code_reuse: 'forbidden', inactive_product: 'no-new-po-publish-existing-po-stock-and-reversal-allowed' },
  actors: { identity: 'verified-real-actor-not-service-updater', confirmers_and_supervisors: 'different-from-maker', recovery_admin: 'reconcile-and-propose-repair-never-rewrite-ledger-or-replace-original-actor', enforcement: 'server-controlled-write-boundary-and-direct-api-denial', action_audit: ['actor', 'before_state', 'after_state', 'time', 'reason'], credentials: 'runtime-key-vault-no-browser-secret' },
  reversal: { original: 'post-only-never-reversal', count: 'at-most-one-whole-reversal-per-source', movements: 'all-original-rows-snapshots-and-source-identities-with-exact-inverse-deltas', issue_po_fields: 'absent', receipt_po_fields: 'required', receipt_stock: 'sufficient-current-interchangeable-lot-stock', closed_po: 'update-quantities-preserve-closed', repost: 'forbidden' },
  recovery: { success: 'read-back-ledger-and-source-state', balances: 'later-trades-may-change-current-values', integrity_gap: 'stop-system-posting-preserve-evidence-investigate', reconciliation: 'pause-writes-resolve-in-flight-full-pagination-recompute-ledger-by-lot-and-po-line-and-check-four-counters-and-source-reversal-bijection', ordering: 'never-business-date-or-platform-id', repair: 'separate-evidence-revision-and-recovery-plan-no-silent-adjustment' },
};

const logicalId = { type: 'string', pattern: '^[a-z][a-z0-9_]{0,63}$' };
const object = (properties) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const roleMap = (registry, shape) => object(Object.fromEntries(Object.keys(registry).map((role) => [role, shape])));
const fieldPath = { oneOf: [object({ app: logicalId, field: logicalId }), object({ app: logicalId, table: logicalId, field: logicalId })] };
export const businessOperationSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema', $id: 'https://kintone-env-steward.invalid/schemas/business-operation/0.1',
  ...object({ schema_version: { const: '0.1' }, contract_id: logicalId, profile: { const: 'inventory-six-app/0.1' },
    blueprint: object({ blueprint_id: logicalId, sha256: { type: 'string', pattern: '^[a-f0-9]{64}$' } }),
    apps: roleMap(inventoryApps, logicalId), slots: roleMap(inventorySlots, { $ref: '#/$defs/fieldPath' }),
    keys: roleMap(inventoryKeys, { $ref: '#/$defs/keyBinding' }),
    references: roleMap(inventoryReferences, { $ref: '#/$defs/referenceBinding' }),
    limits: object(Object.fromEntries(Object.entries(inventoryLimits).map(([name, value]) => [name, { const: value }]))),
  }),
  $defs: { fieldPath, keyBinding: object({ app: logicalId, key: logicalId }), referenceBinding: object({ app: logicalId, reference: logicalId }) },
};
