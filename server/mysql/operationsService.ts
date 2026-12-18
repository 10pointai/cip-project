import { executeMysqlQuery, executeMysqlOne } from './queryClient';
import { isMysqlConfigured } from './connection';
import { resolveActorNames } from './financeService';
import { Item, ItemAttributeKey, ItemCategory, ItemUnit, ItemLocation, ItemSubLocation, ItemIssue, ItemScrapEntry, ProductionBatchRun, BatchMix, Vehicle, Driver, TripSlip, VehicleExpenseEntry, ItemStockAdjustment, StockMovementLog, Sale, Purchase, SaleInvoice, InventoryUnit, InventoryUnitEvent, InventoryUnitStatus, InventoryUnitEventType } from '../../src/types';
import { serverDb } from '../db';
import { computeItemValuation } from '../inventoryValuation';
import { resolveUnitIdByCode, liveSyncTripSlip, mapSubLocationRow } from './azureSync';

function parseJsonField<T>(field: any, fallback: T): T {
  if (!field) return fallback;
  if (typeof field === 'object') return field;
  try {
    return JSON.parse(field);
  } catch {
    return fallback;
  }
}

function parseNum(val: any, fallback = 0): number {
  if (val === null || val === undefined) return fallback;
  const n = parseFloat(val);
  return isNaN(n) ? fallback : n;
}

// ==========================================
// ITEMS & INVENTORY
// ==========================================

function mapItemRow(it: any): Item {
  return {
    id: it.id,
    name: it.name,
    code: it.code,
    type: it.type,
    categoryId: it.category_id,
    unitId: it.unit_id || undefined,
    // categoryName / unit are LIVE VIEW fields (Golden Rule §2) — resolved by
    // JOINs against the masters in the selecting queries.
    categoryName: it.category_display || undefined,
    unit: it.unit_display || it.unit_name_display || undefined,
    hsnSacCode: it.hsn_sac_code || undefined,
    taxRateGst: parseNum(it.tax_rate_gst, 18),
    salePrice: parseNum(it.sale_price),
    purchasePrice: parseNum(it.purchase_price),
    // PURCHASE ON SALE (2026-12-18): the product's fixed vendor setup (§2 —
    // the party is an FK id; the client resolves the display from the directory)
    purchaseOnSaleEnabled: Boolean(it.purchase_on_sale_enabled),
    purchaseOnSalePartyId: it.purchase_on_sale_party_id || undefined,
    purchaseOnSaleRate: it.purchase_on_sale_rate !== null && it.purchase_on_sale_rate !== undefined ? parseNum(it.purchase_on_sale_rate) : undefined,
    purchaseOnSaleGstRate: it.purchase_on_sale_gst_rate !== null && it.purchase_on_sale_gst_rate !== undefined ? parseNum(it.purchase_on_sale_gst_rate) : undefined,
    openingStock: it.opening_stock !== null && it.opening_stock !== undefined ? parseNum(it.opening_stock) : undefined,
    openingStockPrice: it.opening_stock_price !== null && it.opening_stock_price !== undefined ? parseNum(it.opening_stock_price) : undefined,
    openingStockDate: it.opening_stock_date || undefined,
    technicalSpecs: it.technical_specs || undefined,
    remarks: it.remarks || undefined,
    isActive: Boolean(it.is_active),
    currentStock: parseNum(it.current_stock),
    minStockLevel: parseNum(it.min_stock_level),
    maxCapacity: it.max_capacity ? parseNum(it.max_capacity) : undefined,
    lastStockUpdate: it.last_stock_update || undefined,
    movements: parseJsonField(it.movements, []),
    // DYNAMIC ATTRIBUTES (serialized, 2026-11-16): the item's declared
    // per-unit key list (asset items only — other types carry none)
    attributes: ((): ItemAttributeKey[] | undefined => {
      const parsed = parseJsonField(it.attributes, []);
      return Array.isArray(parsed) && parsed.length > 0 ? parsed : undefined;
    })(),
    createdAt: it.created_at,
    updatedAt: it.updated_at,
    // DONE-BY AUDIT (2026-11-21): ids from the row; display names filled by
    // resolveActorNames (live view of the users master — §2).
    createdById: it.created_by_id || undefined,
    updatedById: it.updated_by_id || undefined,
  };
}

async function attachLocationsToItems(items: Item[]): Promise<Item[]> {
  if (items.length === 0) return items;
  try {
    const itemIds = items.map((it) => it.id);
    const placeholders = itemIds.map(() => '?').join(',');
    // Location NAME resolved with a JOIN against the item_locations master
    // (no location_name copy in the mapping table).
    const mappingRows = await executeMysqlQuery(
      `SELECT m.*, ml.name AS location_display
       FROM item_location_mapping m
       LEFT JOIN item_locations ml ON ml.id = m.location_id
       WHERE m.item_id IN (${placeholders})
       ORDER BY location_display ASC`,
      itemIds
    );

    const mapByItem = new Map<string, any[]>();
    for (const m of mappingRows) {
      const list = mapByItem.get(m.item_id) || [];
      list.push({
        locationId: m.location_id,
        locationName: m.location_display || undefined,
        openingStock: parseNum(m.opening_stock),
        currentStock: parseNum(m.current_stock),
        minStockLevel: parseNum(m.min_stock_level),
        maxCapacity: m.max_capacity !== null && m.max_capacity !== undefined ? parseNum(m.max_capacity) : undefined,
      });
      mapByItem.set(m.item_id, list);
    }

    for (const item of items) {
      const locs = mapByItem.get(item.id);
      if (locs && locs.length > 0) {
        item.locations = locs;
        item.stockLocations = locs.map((l) => l.locationName);
        item.stockLocation = item.stockLocations.join(', ');
      }
    }
  } catch (err: any) {
    console.warn('[OperationsService] Error fetching item_location_mapping:', err.message);
  }
  return items;
}

/**
 * Hydrates item.movements from the stock_movements ledger (latest 100 per item, newest first).
 * The ledger stores FKs only (item_id, location_id, party_id); names are resolved with JOINs
 * so item/location/party renames always propagate into movement history display.
 */
async function attachMovementsToItems(items: Item[]): Promise<Item[]> {
  if (items.length === 0) return items;
  try {
    const itemIds = items.map((it) => it.id);
    const placeholders = itemIds.map(() => '?').join(',');
    const rows = await executeMysqlQuery(
      `SELECT sm.*, p.name AS party_display, p.is_non_party AS party_is_non_party,
              loc.name AS location_display,
              veh.registration_number AS vehicle_display,
              u.full_name AS created_by_name,
              u.username AS created_by_username,
              -- ISSUES (2026-12-16): the movement's source is the SUB-LOCATION
              -- the stock moved to/from (via the item_issues doc it traces to).
              sub.name AS subloc_display
       FROM stock_movements sm
       LEFT JOIN parties p ON p.id = sm.party_id
       LEFT JOIN item_locations loc ON loc.id = sm.location_id
       LEFT JOIN users u ON u.id = sm.created_by_id
       -- Fleet diesel fills: the movement's source is the VEHICLE (plate
       -- resolved through the vehicle_expense_entries doc it traces to).
       LEFT JOIN vehicle_expense_entries vxe ON vxe.id = sm.reference_id AND sm.reference_type = 'vehicle_expense'
       LEFT JOIN vehicles veh ON veh.id = vxe.vehicle_id
       -- Sub-location issues: source resolved live through the issue row (§2).
       LEFT JOIN item_issues iss ON iss.id = sm.reference_id AND sm.reference_type = 'item_issue'
       LEFT JOIN item_sub_locations sub ON sub.id = iss.sub_location_id

       WHERE sm.item_id IN (${placeholders})
       ORDER BY sm.movement_date DESC, sm.created_at DESC`,
      itemIds
    );

    // Full per-item ledger for valuation (uncapped) + capped display history.
    // referenceType rides the replay entries so the audit-only direct-sale
    // rows (direct_sale_dispatch marker) are skipped by the FIFO replay.
    const fullLedger = new Map<string, { type: string; quantity: number; rate?: number | null; date?: string; referenceType?: string }[]>();
    const movsByItem = new Map<string, StockMovementLog[]>();
    for (const m of rows) {
      const rate = m.rate !== null && m.rate !== undefined ? parseNum(m.rate) : undefined;
      const entry = {
        type: m.movement_type,
        quantity: parseNum(m.quantity),
        rate,
        date: m.movement_date || m.created_at,
        referenceType: m.reference_type || undefined,
      };
      if (!fullLedger.has(m.item_id)) fullLedger.set(m.item_id, []);
      fullLedger.get(m.item_id)!.push(entry);
      const list = movsByItem.get(m.item_id);
      if (!list) {
        movsByItem.set(m.item_id, []);
      } else if (list.length >= 100) {
        continue;
      }
      movsByItem.get(m.item_id)!.push({
        id: m.id,
        date: m.movement_date || m.created_at,
        type: m.movement_type,
        quantity: parseNum(m.quantity),
        balanceAfter: m.balance_after !== null && m.balance_after !== undefined ? parseNum(m.balance_after) : 0,
        rate,
        movementValue: m.movement_value !== null && m.movement_value !== undefined ? parseNum(m.movement_value) : undefined,
        valuationRateAfter: m.valuation_rate_after !== null && m.valuation_rate_after !== undefined ? parseNum(m.valuation_rate_after) : undefined,
        referenceNumber: m.reference_number || undefined,
        locationId: m.location_id || undefined,
        locationName: m.location_display || undefined,
        sourcePartyOrBatch: m.party_display || m.vehicle_display || m.subloc_display || undefined,
        // NON-PARTY (2026-12-18): the party is a non-party sale's hidden holder
        sourceIsNonParty: Boolean(m.party_display && Number(m.party_is_non_party) === 1) || undefined,
        notes: m.notes || undefined,
        createdById: m.created_by_id || undefined,
        createdByName: m.created_by_name || m.created_by_username || undefined,
      });
    }

    for (const item of items) {
      const ledgerMovs = movsByItem.get(item.id);
      if (ledgerMovs && ledgerMovs.length > 0) {
        item.movements = ledgerMovs;
      }
      // FIFO actual-cost valuation replayed server-side from the full ledger.
      const valuation = computeItemValuation(item, fullLedger.get(item.id) || []);
      if (valuation.valuationRate > 0) item.valuationRate = valuation.valuationRate;
      if (valuation.stockValue > 0) item.stockValue = valuation.stockValue;
    }
  } catch (err: any) {
    console.warn('[OperationsService] Error fetching stock_movements ledger:', err.message);
  }
  return items;
}

export async function fetchItemsDirect(filter: { categoryId?: string; type?: string; query?: string }): Promise<Item[]> {
  if (!isMysqlConfigured()) {
    return resolveActorNames(serverDb.getItems(filter));
  }

  // Category name + unit string resolved with JOINs against the masters
  // (Golden Rule §2) so renames propagate to every item display.
  const params: any[] = [];
  let sql = `SELECT it.*, c.name AS category_display, u.code AS unit_display, u.name AS unit_name_display
             FROM items it
             LEFT JOIN item_categories c ON c.id = it.category_id
             LEFT JOIN item_units u ON u.id = it.unit_id
             WHERE 1=1`;

  if (filter.categoryId) {
    sql += ' AND it.category_id = ?';
    params.push(filter.categoryId);
  }
  if (filter.type) {
    sql += ' AND it.type = ?';
    params.push(filter.type);
  }
  if (filter.query) {
    sql += ' AND (it.name LIKE ? OR it.code LIKE ?)';
    const q = `%${filter.query}%`;
    params.push(q, q);
  }

  sql += ' ORDER BY it.name ASC';
  const rows = await executeMysqlQuery(sql, params);
  const items = await resolveActorNames(rows.map(mapItemRow));
  return attachMovementsToItems(await attachLocationsToItems(items));
}

export async function fetchItemByIdDirect(id: string): Promise<Item | null> {
  if (!isMysqlConfigured()) {
    const raw = serverDb.getItemById(id);
    if (!raw) return null;
    return (await resolveActorNames([raw as Item]))[0];
  }
  const row = await executeMysqlOne('SELECT * FROM items WHERE id = ?', [id]);
  if (!row) return null;
  const [item] = await resolveActorNames([mapItemRow(row)]);
  const hydrated = await attachMovementsToItems(await attachLocationsToItems([item]));
  return hydrated[0] || item;
}

export async function fetchCategoriesDirect(): Promise<ItemCategory[]> {
  if (!isMysqlConfigured()) {
    return resolveActorNames(serverDb.getCategories());
  }
  const rows = await executeMysqlQuery('SELECT * FROM item_categories ORDER BY name ASC');
  return resolveActorNames(rows.map((r: any) => ({
    id: r.id,
    name: r.name,
    description: r.description || undefined,
    type: r.type || 'both',
    color: r.color || undefined,
    createdAt: r.created_at,
    // DONE-BY AUDIT (2026-11-21)
    createdById: r.created_by_id || undefined,
    updatedById: r.updated_by_id || undefined,
  })));
}

export async function fetchUnitsDirect(): Promise<ItemUnit[]> {
  if (!isMysqlConfigured()) {
    return resolveActorNames(serverDb.getUnits());
  }
  const rows = await executeMysqlQuery('SELECT * FROM item_units ORDER BY name ASC');
  return resolveActorNames(rows.map((r: any) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    allowDecimal: Boolean(r.allow_decimal),
    isStandard: Boolean(r.is_standard),
    // DONE-BY AUDIT (2026-11-21)
    createdById: r.created_by_id || undefined,
    updatedById: r.updated_by_id || undefined,
  })));
}

/** ISSUES (2026-12-16): served from the hydrated working copy (item /
 *  location / sub-location names resolve live from the masters, §2 — same
 *  read path as sales), recorded-by names resolved from the users master. */
export async function fetchIssuesDirect(): Promise<ItemIssue[]> {
  const issues = await resolveActorNames(serverDb.getIssues());
  // Returns listed under each issue carry their own Recorded By
  await resolveActorNames(issues.flatMap((i) => i.returns || []));
  // Consumption entries (2026-12-17) carry their own Recorded By as well
  await resolveActorNames(issues.flatMap((i) => i.consumptions || []));
  // Scrap entries (2026-12-17) — the issue row's expandable scraps section
  await resolveActorNames(issues.flatMap((i) => i.scraps || []));
  return issues;
}

/** SCRAPS (2026-12-17): the virtual scrap location's register — each entry
 *  resolves its item / location / sub-location / issue numbers LIVE from the
 *  masters via the issue FK, plus its own Recorded By. */
export async function fetchScrapsDirect(): Promise<ItemScrapEntry[]> {
  return resolveActorNames(serverDb.getScraps());
}

/** SUB-LOCATIONS (2026-12-16): read straight from MySQL when configured
 *  (sandbox otherwise). Consumed ONLY by the Manage Locations screen. */
export async function fetchSubLocationsDirect(): Promise<ItemSubLocation[]> {
  if (!isMysqlConfigured()) {
    return resolveActorNames(serverDb.getSubLocations());
  }
  const rows = await executeMysqlQuery('SELECT * FROM item_sub_locations ORDER BY name ASC');
  return resolveActorNames(rows.map((r: any) => mapSubLocationRow(r)));
}

export async function fetchLocationsDirect(): Promise<ItemLocation[]> {
  if (!isMysqlConfigured()) {
    return resolveActorNames(serverDb.getLocations());
  }
  const rows = await executeMysqlQuery('SELECT * FROM item_locations ORDER BY name ASC');
  return resolveActorNames(rows.map((r: any) => ({
    id: r.id,
    name: r.name,
    code: r.code || undefined,
    description: r.description || undefined,
    capacity: r.capacity || undefined,
    type: r.type || 'yard',
    isStandard: Boolean(r.is_standard),
    createdAt: r.created_at,
    // DONE-BY AUDIT (2026-11-21)
    createdById: r.created_by_id || undefined,
    updatedById: r.updated_by_id || undefined,
  })));
}

export async function fetchStockAdjustmentsDirect(): Promise<ItemStockAdjustment[]> {
  if (!isMysqlConfigured()) {
    return resolveActorNames(serverDb.getStockAdjustments());
  }
  // FK store: adjustments keep item_id/location_id only; names resolved via JOIN
  // so item/location renames stay in sync everywhere.
  const rows = await executeMysqlQuery(
    `SELECT a.*, i.name AS item_name, i.code AS item_code,
            u.code AS item_unit_display, u.name AS item_unit_name,
            loc.name AS location_display,
            floc.name AS from_location_display, tloc.name AS to_location_display
     FROM item_stock_adjustments a
     LEFT JOIN items i ON i.id = a.item_id
     LEFT JOIN item_units u ON u.id = i.unit_id
     LEFT JOIN item_locations loc ON loc.id = a.location_id
     LEFT JOIN item_locations floc ON floc.id = a.from_location_id
     LEFT JOIN item_locations tloc ON tloc.id = a.to_location_id
     ORDER BY a.created_at DESC, a.adjustment_date DESC`
  );
  const mapped = rows.map((a: any) => ({
    id: a.id,
    adjustmentNumber: a.adjustment_number,
    itemId: a.item_id,
    itemName: a.item_name || '',
    itemCode: a.item_code || '',
    unit: a.item_unit_display || a.item_unit_name || 'MT',
    date: a.adjustment_date,
    type: (['increase', 'decrease', 'transfer'] as const).includes(a.adjustment_type) ? a.adjustment_type : 'increase',
    quantity: parseNum(a.quantity),
    rate: parseNum(a.rate),
    totalValue: parseNum(a.total_value),
    previousStock: parseNum(a.previous_stock),
    newStock: parseNum(a.new_stock),
    reason: a.reason || '',
    location: a.location_display || undefined,
    fromLocationId: a.from_location_id || undefined,
    toLocationId: a.to_location_id || undefined,
    fromLocationName: a.from_location_display || undefined,
    toLocationName: a.to_location_display || undefined,
    referenceNumber: a.reference_number || undefined,
    notes: a.notes || undefined,
    createdAt: a.created_at,
    // DONE-BY AUDIT (2026-11-21)
    createdById: a.created_by_id || undefined,
    updatedById: a.updated_by_id || undefined,
  }));
  return resolveActorNames(mapped);
}

// ==========================================
// PRODUCTION BATCHES
// ==========================================

export async function fetchBatchesDirect(): Promise<ProductionBatchRun[]> {
  if (!isMysqlConfigured()) {
    return resolveActorNames(serverDb.getProductionBatches());
  }
  // OUTPUT PLACEMENT (2026-11-23): the run's landing location resolves live
  // from its production_output ledger row → item_locations JOIN.
  const rows = await executeMysqlQuery(`
    SELECT pb.*,
           oloc.name AS output_location_display
    FROM production_batches pb
    LEFT JOIN stock_movements osm
           ON osm.reference_id = pb.id AND osm.movement_type = 'production_output'
          AND osm.location_id IS NOT NULL
    LEFT JOIN item_locations oloc ON oloc.id = osm.location_id
    ORDER BY pb.date DESC, pb.created_at DESC
  `);
  return resolveActorNames(rows.map((b: any) => ({
    id: b.id,
    batchNumber: b.batch_number,
    date: b.date,
    plantUnit: b.plant_unit,
    targetItemId: b.target_item_id,
    targetItemName: b.target_item_name,
    targetQuantity: parseNum(b.target_quantity),
    unit: b.unit,
    rawMaterialsConsumed: parseJsonField(b.raw_materials_consumed, []),
    batchMixId: b.batch_mix_id || undefined,
    // Produce-&-sell-directly (2026-11-16): sale(line) FKs + no-output-lot flag
    saleId: b.sale_id || undefined,
    saleItemId: b.sale_item_id || undefined,
    directSale: Boolean(b.sale_id),
    outputRate: b.output_rate !== null && b.output_rate !== undefined ? parseNum(b.output_rate) : undefined,
    outputValue: b.output_value !== null && b.output_value !== undefined ? parseNum(b.output_value) : undefined,
    supervisorName: b.supervisor_name || undefined,
    mixTemperatureCelsius: b.mix_temperature_celsius !== null && b.mix_temperature_celsius !== undefined ? parseNum(b.mix_temperature_celsius) : undefined,
    notes: b.notes || undefined,
    createdAt: b.created_at,
    // DONE-BY AUDIT (2026-11-21)
    createdById: b.created_by_id || undefined,
    updatedById: b.updated_by_id || undefined,
    // Where the output LANDED (resolved from the ledger at read time)
    outputLocationName: b.output_location_display || undefined,
  })));
}

// ==========================================
// BATCH MIXES (RECIPES) — 2026-11-12
// Reads funnel through serverDb (sandbox working copy — the source of truth
// for business rules); writes call its CRUD, which liveSync to MySQL. The
// client refetches after mutations, rehydrating the sandbox from MySQL.
// ==========================================

export async function fetchBatchMixesDirect(): Promise<BatchMix[]> {
  // DONE-BY AUDIT (2026-11-21): acting-user names resolve live.
  return resolveActorNames(serverDb.getBatchMixes());
}

export async function fetchBatchMixByIdDirect(id: string): Promise<BatchMix | undefined> {
  const raw = serverDb.getBatchMixById(id);
  if (!raw) return undefined;
  return (await resolveActorNames([raw]))[0];
}

export async function createBatchMixDirect(data: any, actorId?: string): Promise<BatchMix> {
  return serverDb.createBatchMix(data, actorId);
}

export async function updateBatchMixDirect(id: string, updates: any, actorId?: string): Promise<BatchMix | undefined> {
  return serverDb.updateBatchMix(id, updates, actorId);
}

export async function deleteBatchMixDirect(id: string): Promise<boolean> {
  return serverDb.deleteBatchMix(id);
}

// ==========================================
// TRACKABLE INVENTORY — unit register (2026-11-13)
// FK-only rows; every display resolves via JOINs / the client masters.
// ==========================================

const UNIT_SELECT = `
  SELECT iu.*,
         it.name AS item_display, it.code AS item_code,
         il.name AS location_display,
         v.registration_number AS vehicle_display,
         p.name AS supplier_display,
         s.sale_number AS sale_display
  FROM inventory_units iu
  LEFT JOIN items it ON it.id = iu.item_id
  LEFT JOIN item_locations il ON il.id = iu.location_id
  LEFT JOIN vehicles v ON v.id = iu.vehicle_id
  LEFT JOIN parties p ON p.id = iu.party_id
  LEFT JOIN sales_orders s ON s.id = iu.sale_id`;

function mapUnitRow(u: any): InventoryUnit {
  return {
    id: u.id,
    itemId: u.item_id,
    serialNumber: u.serial_number,
    status: (u.status || 'in_stock') as InventoryUnitStatus,
    locationId: u.location_id || undefined,
    vehicleId: u.vehicle_id || undefined,
    position: u.position || undefined,
    fitOdometer: u.fit_odometer !== null && u.fit_odometer !== undefined ? parseNum(u.fit_odometer) : undefined,
    supplierId: u.party_id || undefined,
    purchaseDate: u.purchase_date || undefined,
    purchaseCost: u.purchase_cost !== null && u.purchase_cost !== undefined ? parseNum(u.purchase_cost) : undefined,
    warrantyExpiry: u.warranty_expiry || undefined,
    saleId: u.sale_id || undefined,
    purchaseId: u.purchase_id || undefined,
    condition: u.unit_condition || undefined,
    notes: u.notes || undefined,
    // DYNAMIC ATTRIBUTES (serialized, 2026-11-16): values keyed by the owning
    // item's declared keys (JSON object on the row)
    attributes: (() => {
      const parsed = parseJsonField(u.attributes, {}) as Record<string, string | number>;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.keys(parsed).length > 0
        ? parsed
        : undefined;
    })(),
    createdAt: u.created_at,
    updatedAt: u.updated_at || undefined,
    // DONE-BY AUDIT (2026-11-21): ids from the row; display names filled by
    // resolveActorNames (live view of the users master — §2).
    createdById: u.created_by_id || undefined,
    updatedById: u.updated_by_id || undefined,
    // Display copies (JOINs; display-only — Golden Rule §2)
    itemName: u.item_display || undefined,
    itemCode: u.item_code || undefined,
    locationName: u.location_display || undefined,
    vehicleNo: u.vehicle_display || undefined,
    supplierName: u.supplier_display || undefined,
    saleNumber: u.sale_display || undefined,
  };
}

export async function fetchInventoryUnitsDirect(itemId?: string): Promise<InventoryUnit[]> {
  if (!isMysqlConfigured()) {
    const units = serverDb.getInventoryUnits().filter((u) => !itemId || u.itemId === itemId);
    // Sandbox reads resolve display copies from the hydrated masters.
    const mapped = units.map((u) => ({
      ...u,
      itemName: serverDb.getItems().find((i) => i.id === u.itemId)?.name,
      locationName: serverDb.getLocations().find((l) => l.id === u.locationId)?.name,
      vehicleNo: serverDb.getVehicles().find((v) => v.id === u.vehicleId)?.vehicleNo,
      supplierName: serverDb.getParties().find((p) => p.id === u.supplierId)?.name,
      saleNumber: (serverDb.getSales() as any[]).find((s) => s.id === u.saleId)?.saleNumber,
    }));
    return resolveActorNames(mapped);
  }
  if (itemId) {
    const rows = await executeMysqlQuery(`${UNIT_SELECT} WHERE iu.item_id = ? ORDER BY iu.created_at DESC`, [itemId]);
    return resolveActorNames(rows.map(mapUnitRow));
  }
  const rows = await executeMysqlQuery(`${UNIT_SELECT} ORDER BY iu.created_at DESC`);
  return resolveActorNames(rows.map(mapUnitRow));
}

export async function fetchInventoryUnitEventsDirect(unitId?: string): Promise<InventoryUnitEvent[]> {
  if (!isMysqlConfigured()) {
    return resolveActorNames(serverDb.getInventoryUnitEvents(unitId));
  }
  if (unitId) {
    const rows = await executeMysqlQuery(
      'SELECT * FROM inventory_unit_events WHERE unit_id = ? ORDER BY date DESC, created_at DESC',
      [unitId]
    );
    return resolveActorNames(rows.map((e: any) => mapUnitEventRow(e)));
  }
  const rows = await executeMysqlQuery('SELECT * FROM inventory_unit_events ORDER BY date DESC, created_at DESC');
  return resolveActorNames(rows.map((e: any) => mapUnitEventRow(e)));
}

function mapUnitEventRow(e: any): InventoryUnitEvent {
  return {
    id: e.id,
    unitId: e.unit_id,
    date: e.date,
    type: (e.type || 'entered') as InventoryUnitEventType,
    notes: e.notes || undefined,
    vehicleId: e.vehicle_id || undefined,
    position: e.position || undefined,
    odometer: e.odometer !== null && e.odometer !== undefined ? parseNum(e.odometer) : undefined,
    locationId: e.location_id || undefined,
    saleId: e.sale_id || undefined,
    supplierId: e.party_id || undefined,
    createdAt: e.created_at,
    // DONE-BY AUDIT (2026-11-21); name filled by resolveActorNames
    createdById: e.created_by_id || undefined,
  };
}

export async function createInventoryUnitDirect(data: any, actorId?: string): Promise<InventoryUnit> {
  return serverDb.createInventoryUnit(data, actorId);
}

export async function createInventoryUnitsBulkDirect(entries: any[], actorId?: string): Promise<InventoryUnit[]> {
  return serverDb.createInventoryUnitsBulk(entries, actorId);
}

export async function updateInventoryUnitDirect(id: string, updates: any, actorId?: string): Promise<InventoryUnit> {
  return serverDb.updateInventoryUnit(id, updates, actorId);
}

export async function deployInventoryUnitDirect(id: string, data: any, actorId?: string): Promise<InventoryUnit> {
  return serverDb.deployInventoryUnit(id, data, actorId);
}

export async function returnInventoryUnitDirect(id: string, data: any, actorId?: string): Promise<InventoryUnit> {
  return serverDb.returnInventoryUnit(id, data, actorId);
}

export async function maintainInventoryUnitDirect(id: string, data: any, actorId?: string): Promise<InventoryUnit> {
  return serverDb.maintainInventoryUnit(id, data, actorId);
}

export async function restoreInventoryUnitDirect(id: string, data: any, actorId?: string): Promise<InventoryUnit> {
  return serverDb.restoreInventoryUnit(id, data, actorId);
}

export async function scrapInventoryUnitDirect(id: string, data: any, actorId?: string): Promise<InventoryUnit> {
  return serverDb.scrapInventoryUnit(id, data, actorId);
}

export async function unscrapInventoryUnitDirect(id: string, data: any, actorId?: string): Promise<InventoryUnit> {
  return serverDb.unscrapInventoryUnit(id, data, actorId);
}

export async function deleteInventoryUnitDirect(id: string): Promise<boolean> {
  return serverDb.deleteInventoryUnit(id);
}

export async function markUnitsSoldDirect(unitIds: string[], saleId: string, notes?: string, actorId?: string): Promise<InventoryUnit[]> {
  return serverDb.markUnitsSold(unitIds, saleId, notes, actorId);
}


// ==========================================
// ORDERS (LEGACY — retired for reads/writes by the relational model above)
// ==========================================

// ==========================================
// SALES & PURCHASE — RELATIONAL ORDER MODEL
// Reads/writes funnel through serverDb (server/db.ts): the sandbox is the
// working copy, its repositories apply the business logic — FK normalization,
// status computation, one-shot inventory application — and the liveSync*
// helpers persist master + items + stages to Azure MySQL (azureSync.ts).
// The client refetches GET /api/sync?fresh=true after mutations, which
// rehydrates the sandbox straight from MySQL.
// ==========================================

export async function fetchSalesDirect(): Promise<Sale[]> {
  // DONE-BY AUDIT (2026-11-21): acting-user names resolve live from the
  // users master on both the MySQL-rehydrated sandbox and the local sandbox.
  return resolveActorNames(serverDb.getSales());
}

export async function fetchSaleByIdDirect(id: string): Promise<Sale | null> {
  const raw = serverDb.getSaleById(id);
  if (!raw) return null;
  return (await resolveActorNames([raw]))[0];
}

export async function createSaleDirect(data: any, actorId?: string): Promise<Sale> {
  return serverDb.createSale(data, actorId);
}

export async function updateSaleDirect(id: string, updates: any, actorId?: string): Promise<Sale | null> {
  // redateCurrentStage: a master edit that inserts an order date re-dates the
  // edited (current) stage document with it — stage docs always show the
  // user-inserted order date, never a created/modified date.
  return serverDb.updateSale(id, updates, { redateCurrentStage: true }, actorId);
}

export async function addSaleStageDirect(id: string, stageInput: any, actorId?: string): Promise<Sale | null> {
  // Master date/notes/party ride along; items are NOT pushed through
  // updateSale — the new stage owns its own rows (seeded from the current
  // stage's rows, or from stageInput.items when the caller provides them).
  // Pushing items into updateSale first would overwrite the CURRENT stage's rows.
  const masterUpdates: any = {};
  if (stageInput.date) masterUpdates.date = stageInput.date;
  if (stageInput.notes !== undefined) masterUpdates.notes = stageInput.notes;
  // Party is LOCKED at creation — stage issuance never touches it.
  if (Object.keys(masterUpdates).length > 0) {
    // skipMysqlSync: addSaleStage syncs AFTER the stage save with final state
  serverDb.updateSale(id, masterUpdates, { skipMysqlSync: true }, actorId);
  }
  return serverDb.addSaleStage(id, stageInput, actorId);
}

export async function deleteSaleDirect(id: string, actorId?: string): Promise<boolean> {
  return serverDb.deleteSale(id, actorId);
}

/** Next RST serial for the Add-Sale form's prefill (server-minted authority). */
export async function fetchNextRstDirect(): Promise<{ nextRst: string }> {
  return { nextRst: serverDb.peekNextRstNumber() };
}

// ==========================================
// CONSOLIDATED SALES INVOICES (one invoice = N sales orders)
// ==========================================

export async function fetchSaleInvoicesDirect(): Promise<SaleInvoice[]> {
  return resolveActorNames(serverDb.getSaleInvoices());
}

export async function fetchSaleInvoiceByIdDirect(id: string): Promise<SaleInvoice | null> {
  const raw = serverDb.getSaleInvoiceById(id);
  if (!raw) return null;
  return (await resolveActorNames([raw]))[0];
}

export async function createSaleInvoiceDirect(data: any, actorId?: string): Promise<SaleInvoice> {
  return serverDb.createSaleInvoice(data, actorId);
}

export async function deleteSaleInvoiceDirect(id: string): Promise<boolean> {
  return serverDb.deleteSaleInvoice(id);
}

export async function fetchPurchasesDirect(): Promise<Purchase[]> {
  return resolveActorNames(serverDb.getPurchases());
}

export async function fetchPurchaseByIdDirect(id: string): Promise<Purchase | null> {
  const raw = serverDb.getPurchaseById(id);
  if (!raw) return null;
  return (await resolveActorNames([raw]))[0];
}

export async function createPurchaseDirect(data: any, actorId?: string): Promise<Purchase> {
  return serverDb.createPurchase(data, actorId);
}

export async function updatePurchaseDirect(id: string, updates: any, actorId?: string): Promise<Purchase | null> {
  // redateCurrentStage: master-edit order-date insertions re-date the current
  // stage document (mirror of updateSaleDirect — see its comment).
  return serverDb.updatePurchase(id, updates, { redateCurrentStage: true }, actorId);
}

export async function addPurchaseStageDirect(id: string, stageInput: any, actorId?: string): Promise<Purchase | null> {
  // Goods-receipt saves carry the master edits + received quantities: apply
  // them to the master items BEFORE the stage save so its totals and inward
  // use them.
  const masterUpdates: any = {};
  if (stageInput.partyId !== undefined) masterUpdates.partyId = stageInput.partyId;
  if (stageInput.date) masterUpdates.date = stageInput.date;
  if (stageInput.notes !== undefined) masterUpdates.notes = stageInput.notes;
  if (stageInput.items) masterUpdates.items = stageInput.items;
  if (Object.keys(masterUpdates).length > 0) {
    // skipMysqlSync: addPurchaseStage syncs AFTER the stage save with final state
  serverDb.updatePurchase(id, masterUpdates, { skipMysqlSync: true }, actorId);
  }
  return serverDb.addPurchaseStage(id, stageInput, actorId);
}

export async function deletePurchaseDirect(id: string, actorId?: string): Promise<boolean> {
  return serverDb.deletePurchase(id, actorId);
}

// ==========================================
// LOGISTICS: VEHICLES, DRIVERS, TRIPS, TYRES
// ==========================================

export async function fetchVehiclesDirect(): Promise<Vehicle[]> {
  if (!isMysqlConfigured()) {
    return resolveActorNames(serverDb.getVehicles());
  }
  // Driver display names JOIN from the employees master — FK-only storage,
  // so renames/deactivation in Employees propagate to every vehicle display.
  // TWO DRIVERS PER VEHICLE (2026-12-17): day (assigned_driver_id) + night.
  const rows = await executeMysqlQuery(`
    SELECT v.*, e.name AS assigned_driver_name, e2.name AS night_driver_name
    FROM vehicles v
    LEFT JOIN employees e ON e.id = v.assigned_driver_id
    LEFT JOIN employees e2 ON e2.id = v.night_driver_id
    ORDER BY v.registration_number ASC
  `);
  return resolveActorNames(rows.map((v: any) => ({
    id: v.id,
    vehicleNo: v.registration_number || v.vehicleNo || '',
    type: (v.type as any) || 'tipper',
    capacityTonnes: parseNum(v.capacity_tonnes),
    ownership: (v.ownership as any) || 'owned',
    status: (v.status as any) || 'available',
    currentDriverId: v.assigned_driver_id || v.currentDriverId || undefined,
    currentDriverName: v.assigned_driver_name || v.currentDriverName || undefined,
    // NIGHT-SHIFT DRIVER (2026-12-17)
    nightDriverId: v.night_driver_id || undefined,
    nightDriverName: v.night_driver_name || undefined,
    insuranceExpiry: v.insurance_expiry_date || v.insuranceExpiry || undefined,
    insuranceMonthlyAmount: parseNum(v.insurance_monthly_amount) || undefined,
    fitnessExpiry: v.fitness_expiry_date || v.fitnessExpiry || undefined,
    notes: v.notes || undefined,
    createdAt: v.created_at || new Date().toISOString(),
    // DONE-BY AUDIT (2026-11-21): ids from the row; display names filled by
    // resolveActorNames (live view of the users master — §2).
    createdById: v.created_by_id || undefined,
    updatedById: v.updated_by_id || undefined,
    // EMI/financing config — persisted on the vehicle row (the auto-debit
    // cron and the EMI ledger read from these columns).
    emiDetails: {
      hasEmi: !!v.emi_has_emi,
      financierName: v.emi_financier_name || undefined,
      loanAccountNumber: v.emi_loan_account_number || undefined,
      monthlyEmiAmount: parseNum(v.emi_amount) || undefined,
      emiDueDay: Number(v.emi_due_day) || undefined,
      emiActivatedOn: v.emi_activated_on || undefined,
      loanStartDate: v.emi_loan_start_date || undefined,
      loanEndDate: v.emi_loan_end_date || undefined,
      totalLoanAmount: parseNum(v.emi_total_loan_amount) || undefined,
      interestRate: parseNum(v.emi_interest_rate) || undefined,
      totalTenureMonths: Number(v.emi_tenure_months) || undefined,
      paidEmisCount: Number(v.emi_paid_count) || undefined,
      emiAccountId: v.emi_account_id || undefined,
      autoDebitAccount: v.emi_auto_debit_account || undefined,
      status: (v.emi_status as any) || undefined,
      lastPaymentDate: v.emi_last_payment_date || undefined,
      notes: v.emi_notes || undefined,
    },
  })));
}

export async function fetchDriversDirect(): Promise<Driver[]> {
  if (!isMysqlConfigured()) {
    return serverDb.getDrivers();
  }
  const rows = await executeMysqlQuery('SELECT * FROM drivers ORDER BY name ASC');
  return rows.map((d: any) => ({
    id: d.id,
    name: d.name,
    licenseNo: d.license_number || d.licenseNo || '',
    phone: d.phone,
    status: (d.status as any) || 'available',
    createdAt: d.created_at || new Date().toISOString(),
  }));
}

export async function fetchTripSlipsDirect(): Promise<TripSlip[]> {
  if (!isMysqlConfigured()) {
    // Sandbox read — same FK-only hydration as the MySQL path
    return serverDb.getHydratedTripSlips();
  }
  // FK-only storage (Golden Rule §2): driver/party display names JOIN their
  // masters; the VEHICLE NUMBER likewise JOINs the vehicles master by the
  // slip's vehicle_id FK — the persisted vehicle_number column now lives only
  // on OURSOURCED slips (typed plate, no fleet row to join; COALESCE covers it).
  // A sale-derived slip's material resolves from the SALE's items
  // (the load weight is ONE common order-level value — no persisted copies).
  const rows = await executeMysqlQuery(`
    SELECT ts.*,
           e.name AS driver_display,
           p.name AS party_display,
           v.registration_number AS vehicle_display,
           (SELECT i.name
              FROM sales_order_items soi
              JOIN items i ON i.id = soi.item_id
             WHERE ts.sale_id IS NOT NULL AND soi.sale_id = ts.sale_id
             ORDER BY soi.sales_order_stage_id IS NULL, soi.sales_order_stage_id,
                      soi.id ASC
             LIMIT 1) AS sale_material
    FROM trip_slips ts
    LEFT JOIN employees e ON e.id = ts.driver_id
    LEFT JOIN parties p ON p.id = ts.party_id
    LEFT JOIN vehicles v ON v.id = ts.vehicle_id
    ORDER BY ts.date DESC, ts.created_at DESC
  `);
  return rows.map((ts: any) => ({
    id: ts.id,
    slipNumber: ts.slip_number,
    date: ts.date,
    time: ts.time || '10:00',
    vehicleId: ts.vehicle_id || '',
    // The master row is authoritative for own-fleet slips; the typed plate
    // (persisted on outsourced slips only) is the fallback
    vehicleNo: ts.vehicle_display || ts.vehicle_number || '',
    driverId: ts.driver_id,
    // Hydrated display names (§2) — never stored on the row
    driverName: ts.driver_display || undefined,
    tripType: (ts.trip_type as any) || (ts.tripType as any) || 'outward',
    saleId: ts.sale_id || undefined,
    orderId: ts.order_id || undefined,
    orderNumber: ts.order_number || undefined,
    partyId: ts.party_id || undefined,
    partyName: ts.party_display || undefined,
    materialName: ts.sale_material || ts.material_name || undefined,
    netWeightTonnes: parseNum(ts.net_weight_tonnes),
    destination: ts.destination,
    distanceKm: ts.distance_km ? parseNum(ts.distance_km) : undefined,
    status: (ts.status as any) || 'delivered',
    fuelIssuedLiters: parseNum(ts.fuel_issued_litres || ts.fuelIssuedLiters),
    cashAdvanceRupees: parseNum(ts.driver_advance || ts.cashAdvanceRupees),
    notes: ts.notes || undefined,
    createdAt: ts.created_at,
  }));
}

export async function fetchVehicleExpensesDirect(vehicleId?: string): Promise<VehicleExpenseEntry[]> {
  if (!isMysqlConfigured()) {
    // Sandbox read — identical hydration contract as the MySQL path
    const sandbox = serverDb.getVehicleExpenseEntries(vehicleId);
    const filtered = vehicleId ? sandbox.filter((e: any) => e.vehicleId === vehicleId) : sandbox;
    return resolveActorNames(filtered);
  }
  // FK-only storage (Golden Rule §2): the vehicle number and account name JOIN
  // their masters — renames in Fleet / Cash & Bank propagate to every row.
  const rows = await executeMysqlQuery(
    `SELECT xe.*, v.registration_number AS vehicle_display, ca.name AS account_display, dl.name AS diesel_location_display
     FROM vehicle_expense_entries xe
     LEFT JOIN vehicles v ON v.id = xe.vehicle_id
     LEFT JOIN cash_bank_accounts ca ON ca.id = xe.account_id
     LEFT JOIN item_locations dl ON dl.id = xe.diesel_location_id
     ${vehicleId ? 'WHERE xe.vehicle_id = ?' : ''}
     ORDER BY xe.date DESC, xe.created_at DESC`,
    vehicleId ? [vehicleId] : undefined
  );
  const mapped = rows.map((e: any) => ({
    id: e.id,
    entryType: (e.entry_type as any) || 'expense',
    vehicleId: e.vehicle_id,
    accountId: e.account_id || undefined,
    date: e.date,
    expenseType: e.expense_type || undefined,
    litres: e.litres !== null && e.litres !== undefined ? parseNum(e.litres) : undefined,
    ratePerLitre: e.rate_per_litre !== null && e.rate_per_litre !== undefined ? parseNum(e.rate_per_litre) : undefined,
    amount: parseNum(e.amount),
    dieselItemId: e.diesel_item_id || undefined,
    dieselLocationId: e.diesel_location_id || undefined,
    notes: e.notes || undefined,
    // Hydrated display names (§2) — never stored on the row
    vehicleNo: e.vehicle_display || e.vehicleNo || undefined,
    accountName: e.account_display || e.accountName || undefined,
    dieselLocationName: e.diesel_location_display || undefined,
    createdAt: e.created_at,
    // DONE-BY AUDIT (2026-11-21)
    createdById: e.created_by_id || undefined,
    updatedById: e.updated_by_id || undefined,
  }));
  return resolveActorNames(mapped);
}

export async function createVehicleExpenseDirect(slipData: any, actorId?: string): Promise<VehicleExpenseEntry> {
  // Single writer: serverDb.addVehicleExpenseEntry owns the balance recalc,
  // the audit row, the liveSync AND the create-time document linking — this
  // function duplicates nothing (same shape as createTripSlipDirect).
  return serverDb.addVehicleExpenseEntry(slipData, actorId);
}

async function syncItemLocationMappings(itemId: string, locations: any[]) {
  if (!locations || !Array.isArray(locations)) return;
  const now = new Date().toISOString();
  
  if (locations.length === 0) {
    await executeMysqlQuery('DELETE FROM item_location_mapping WHERE item_id = ?', [itemId]);
    return;
  }

  const locIds = locations.map((l) => l.locationId || `loc-${l.locationName.toLowerCase().replace(/[^a-z0-9]/g, '-')}`);

  // Delete locations no longer associated with this item
  const placeholders = locIds.map(() => '?').join(',');
  await executeMysqlQuery(
    `DELETE FROM item_location_mapping WHERE item_id = ? AND location_id NOT IN (${placeholders})`,
    [itemId, ...locIds]
  );

  // Upsert current mapped locations (FKs only — no location_name copy;
  // numeric stock fields + optional per-location max capacity)
  for (const l of locations) {
    const locId = l.locationId || `loc-${l.locationName.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
    const mappingId = `ilm-${itemId}-${locId}`;
    await executeMysqlQuery(
      `INSERT INTO item_location_mapping (
        id, item_id, location_id, max_capacity, opening_stock, current_stock, min_stock_level, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        max_capacity = VALUES(max_capacity),
        opening_stock = VALUES(opening_stock),
        current_stock = VALUES(current_stock),
        min_stock_level = VALUES(min_stock_level),
        updated_at = VALUES(updated_at)`,
      [
        mappingId,
        itemId,
        locId,
        l.maxCapacity !== undefined && l.maxCapacity !== null ? Number(l.maxCapacity) : null,
        Number(l.openingStock) || 0,
        Number(l.currentStock) || 0,
        Number(l.minStockLevel) || 0,
        now,
        now,
      ]
    );
  }
}

export async function createItemDirect(itemData: any, actorId?: string): Promise<Item> {
  const item = serverDb.createItem(itemData, actorId);
  if (!isMysqlConfigured()) return item;

  // FK store (Golden Rule §2): categoryId + unit_id only — the category name,
  // unit string and all location data are JOINed at read time / live in
  // item_location_mapping (written below).
  const unitId = await resolveUnitIdByCode(item.unit);
  await executeMysqlQuery(
    `INSERT INTO items (
      id, name, code, type, category_id, unit_id, hsn_sac_code,
      tax_rate_gst, sale_price, purchase_price, opening_stock, opening_stock_price,
      opening_stock_date, technical_specs, remarks, is_active, current_stock,
      min_stock_level, max_capacity, last_stock_update,
      created_by_id, updated_by_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE
      name=VALUES(name), code=VALUES(code), type=VALUES(type),
      category_id=VALUES(category_id), unit_id=VALUES(unit_id),
      hsn_sac_code=VALUES(hsn_sac_code),
      tax_rate_gst=VALUES(tax_rate_gst), sale_price=VALUES(sale_price),
      purchase_price=VALUES(purchase_price),
      opening_stock=VALUES(opening_stock), opening_stock_price=VALUES(opening_stock_price),
      opening_stock_date=VALUES(opening_stock_date),
      technical_specs=VALUES(technical_specs),
      remarks=VALUES(remarks), is_active=VALUES(is_active),
      current_stock=VALUES(current_stock), min_stock_level=VALUES(min_stock_level),
      max_capacity=VALUES(max_capacity),
      last_stock_update=VALUES(last_stock_update),
      created_by_id=VALUES(created_by_id), updated_by_id=VALUES(updated_by_id),
      updated_at=VALUES(updated_at)`,
    [
      item.id,
      item.name,
      item.code,
      item.type,
      item.categoryId,
      item.unitId || unitId || null,
      item.hsnSacCode || null,
      item.taxRateGst || 18,
      item.salePrice || 0,
      item.purchasePrice || 0,
      item.openingStock !== undefined ? item.openingStock : null,
      item.openingStockPrice !== undefined ? item.openingStockPrice : null,
      item.openingStockDate || null,
      item.technicalSpecs || null,
      item.remarks || null,
      item.isActive ? 1 : 0,
      item.currentStock || 0,
      item.minStockLevel || 0,
      item.maxCapacity || null,
      item.lastStockUpdate || null,
      // Movements live in the stock_movements ledger only — never on the items row.
      (item as any).createdById || null,
      (item as any).updatedById || null,
      item.createdAt || new Date().toISOString(),
      item.updatedAt || new Date().toISOString(),
    ]
  );

  if (item.locations && item.locations.length > 0) {
    try {
      await syncItemLocationMappings(item.id, item.locations);
    } catch (mErr: any) {
      console.warn('[OperationsService] Error syncing item_location_mapping on create:', mErr.message);
    }
  }

  return item;
}

export async function updateItemDirect(id: string, updates: any, actorId?: string): Promise<Item | null> {
  const item = serverDb.updateItem(id, updates, actorId);
  if (!item || !isMysqlConfigured()) return item;

  // FK store + full-SET from the merged item (no COALESCE, no name copies —
  // Golden Rule §2; the mapping table below carries per-location stock).
  const unitId = await resolveUnitIdByCode(item.unit);
  await executeMysqlQuery(
    `UPDATE items SET
      name = ?,
      code = ?,
      type = ?,
      category_id = ?,
      unit_id = ?,
      hsn_sac_code = ?,
      tax_rate_gst = ?,
      sale_price = ?,
      purchase_price = ?,
      opening_stock = ?,
      opening_stock_price = ?,
      opening_stock_date = ?,
      technical_specs = ?,
      remarks = ?,
      is_active = ?,
      current_stock = ?,
      min_stock_level = ?,
      max_capacity = ?,
      movements = NULL,
      attributes = ?,
      last_stock_update = ?,
      updated_by_id = ?,
      updated_at = ?
    WHERE id = ?`,
    [
      item.name,
      item.code,
      item.type,
      item.categoryId,
      item.unitId || unitId || null,
      item.hsnSacCode || null,
      item.taxRateGst || 18,
      item.salePrice || 0,
      item.purchasePrice || 0,
      item.openingStock !== undefined ? item.openingStock : null,
      item.openingStockPrice !== undefined ? item.openingStockPrice : null,
      item.openingStockDate || null,
      item.technicalSpecs || null,
      item.remarks || null,
      item.isActive ? 1 : 0,
      item.currentStock || 0,
      item.minStockLevel || 0,
      item.maxCapacity || null,
      // DYNAMIC ATTRIBUTES (serialized, 2026-11-16): the declared key list
      item.attributes && item.attributes.length > 0 ? JSON.stringify(item.attributes) : null,
      item.lastStockUpdate || null,
      // DONE-BY AUDIT (2026-11-21): updated_by_id moves with the editing
      // actor; created_by_id is deliberately NOT in this SET — the booking
      // user is a historical fact.
      (item as any).updatedById || null,
      item.updatedAt || new Date().toISOString(),
      id,
    ]
  );

  if (item.locations !== undefined) {
    try {
      await syncItemLocationMappings(id, updates.locations);
    } catch (mErr: any) {
      console.warn('[OperationsService] Error syncing item_location_mapping on update:', mErr.message);
    }
  }

  return item;
}

export async function deleteItemDirect(id: string): Promise<boolean> {
  const deleted = serverDb.deleteItem(id);
  if (!isMysqlConfigured()) return deleted;
  try {
    await executeMysqlQuery('DELETE FROM item_location_mapping WHERE item_id = ?', [id]);
  } catch (mErr: any) {
    console.warn('[OperationsService] Error deleting from item_location_mapping:', mErr.message);
  }
  await executeMysqlQuery('DELETE FROM items WHERE id = ?', [id]);
  return true;
}

export async function createBatchDirect(batchData: any): Promise<ProductionBatchRun> {
  const batch = serverDb.createProductionBatch(batchData);
  if (!isMysqlConfigured()) return batch;

  await executeMysqlQuery(
    `INSERT INTO production_batches (
      id, batch_number, date, plant_unit, target_item_id, target_item_name,
      target_quantity, unit, raw_materials_consumed, supervisor_name,
      mix_temperature_celsius, notes, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE
      batch_number=VALUES(batch_number), date=VALUES(date), plant_unit=VALUES(plant_unit),
      target_item_id=VALUES(target_item_id), target_item_name=VALUES(target_item_name),
      target_quantity=VALUES(target_quantity), unit=VALUES(unit),
      raw_materials_consumed=VALUES(raw_materials_consumed), supervisor_name=VALUES(supervisor_name),
      mix_temperature_celsius=VALUES(mix_temperature_celsius), notes=VALUES(notes)`,
    [
      batch.id,
      batch.batchNumber,
      batch.date,
      batch.plantUnit,
      batch.targetItemId,
      batch.targetItemName,
      batch.targetQuantity,
      batch.unit,
      JSON.stringify(batch.rawMaterialsConsumed || []),
      batch.supervisorName || null,
      batch.mixTemperatureCelsius || null,
      batch.notes || null,
      batch.createdAt || new Date().toISOString(),
    ]
  );
  return batch;
}

export async function createVehicleDirect(vehData: any, actorId?: string): Promise<Vehicle> {
  const veh = serverDb.createVehicle(vehData, actorId);
  if (!isMysqlConfigured()) return veh;

  await executeMysqlQuery(
    `INSERT INTO vehicles (
      id, registration_number, type, capacity_tonnes, ownership, status,
      assigned_driver_id, insurance_expiry_date, insurance_monthly_amount,
      fitness_expiry_date, notes, created_by_id, updated_by_id, created_at,
      emi_has_emi, emi_financier_name, emi_loan_account_number, emi_amount,
      emi_due_day, emi_activated_on, emi_loan_start_date, emi_loan_end_date, emi_total_loan_amount,
      emi_interest_rate, emi_tenure_months, emi_paid_count, emi_account_id,
      emi_auto_debit_account, emi_status, emi_last_payment_date, emi_notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE
      registration_number=VALUES(registration_number), type=VALUES(type),
      capacity_tonnes=VALUES(capacity_tonnes), ownership=VALUES(ownership),
      status=VALUES(status), assigned_driver_id=VALUES(assigned_driver_id),
      insurance_expiry_date=VALUES(insurance_expiry_date),
      insurance_monthly_amount=VALUES(insurance_monthly_amount),
      fitness_expiry_date=VALUES(fitness_expiry_date), notes=VALUES(notes),
      emi_has_emi=VALUES(emi_has_emi), emi_financier_name=VALUES(emi_financier_name),
      emi_loan_account_number=VALUES(emi_loan_account_number), emi_amount=VALUES(emi_amount),
      emi_due_day=VALUES(emi_due_day), emi_activated_on=VALUES(emi_activated_on),
      emi_loan_start_date=VALUES(emi_loan_start_date),
      emi_loan_end_date=VALUES(emi_loan_end_date), emi_total_loan_amount=VALUES(emi_total_loan_amount),
      emi_interest_rate=VALUES(emi_interest_rate), emi_tenure_months=VALUES(emi_tenure_months),
      emi_paid_count=VALUES(emi_paid_count), emi_account_id=VALUES(emi_account_id),
      emi_auto_debit_account=VALUES(emi_auto_debit_account), emi_status=VALUES(emi_status),
      emi_last_payment_date=VALUES(emi_last_payment_date), emi_notes=VALUES(emi_notes)`,
    [
      veh.id,
      veh.vehicleNo,
      veh.type,
      veh.capacityTonnes || 0,
      veh.ownership || 'owned',
      veh.status || 'available',
      veh.currentDriverId || null,
      veh.insuranceExpiry || null,
      veh.insuranceMonthlyAmount ?? null,
      veh.fitnessExpiry || null,
      veh.notes || null,
      (veh as any).createdById || null,
      (veh as any).updatedById || null,
      veh.createdAt || new Date().toISOString(),
      // EMI financing config
      veh.emiDetails?.hasEmi ? 1 : 0,
      veh.emiDetails?.financierName || null,
      veh.emiDetails?.loanAccountNumber || null,
      veh.emiDetails?.monthlyEmiAmount ?? null,
      veh.emiDetails?.emiDueDay ?? null,
      veh.emiDetails?.emiActivatedOn || null,
      veh.emiDetails?.loanStartDate || null,
      veh.emiDetails?.loanEndDate || null,
      veh.emiDetails?.totalLoanAmount ?? null,
      veh.emiDetails?.interestRate ?? null,
      veh.emiDetails?.totalTenureMonths ?? null,
      veh.emiDetails?.paidEmisCount ?? null,
      veh.emiDetails?.emiAccountId || null,
      veh.emiDetails?.autoDebitAccount || null,
      veh.emiDetails?.status || null,
      veh.emiDetails?.lastPaymentDate || null,
      veh.emiDetails?.notes || null,
    ]
  );
  return veh;
}

export async function createDriverDirect(driverData: any): Promise<Driver> {
  const driver = serverDb.createDriver(driverData);
  if (!isMysqlConfigured()) return driver;

  await executeMysqlQuery(
    `INSERT INTO drivers (id, name, license_number, phone, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       name=VALUES(name), license_number=VALUES(license_number), phone=VALUES(phone), status=VALUES(status)`,
    [
      driver.id,
      driver.name,
      driver.licenseNo,
      driver.phone,
      driver.status || 'available',
      driver.createdAt || new Date().toISOString(),
    ]
  );
  return driver;
}

export async function createTripSlipDirect(slipData: any): Promise<TripSlip> {
  const slip = serverDb.createTripSlip(slipData);
  if (!isMysqlConfigured()) return slip;
  // Single writer: the liveSync carries the authoritative column set
  // (incl. sale_id/order_id/time/trip_type) — this function duplicates
  // nothing, so schema drift here is impossible (was a P0 bug: the inline
  // INSERT referenced columns that didn't exist and slip creation returned 500).
  await liveSyncTripSlip(slip);
  return slip;
}

