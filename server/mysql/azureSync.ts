import { getMysqlPool, isMysqlConfigured } from './connection';
import { computeItemValuation } from '../inventoryValuation';
import {
  CompanySettings,
  Party,
  Transaction,
  Item,
  ItemAttributeKey,
  ItemCategory,
  ItemUnit,
  ItemLocation,
  ItemSubLocation,
  ItemIssue,
  ItemIssueReturn,
  ItemIssueConsumption,
  ItemScrapEntry,
  ProductionBatchRun,
  BatchMix,
  BatchMixIngredient,
  InventoryUnit,
  InventoryUnitEvent,
  InventoryUnitStatus,
  Order,
  Vehicle,
  Driver,
  TripSlip,
  Employee,
  EmployeeAttendance,
  EmployeeLeave,
  EmployeePayment,
  AppUser,
  AppDefault,
  AppDocument,
  SaleOrderDocumentLink,
  PurchaseOrderDocumentLink,
  PartyDocumentLink,
  ItemDocumentLink,
  EmployeeDocumentLink,
  VehicleDocumentLink,
  VehicleEmiEntry,
  VehicleExpenseEntry,
  ExpenseDocumentLink,
  DocumentStatus,
  CashBankAccount,
  InternalTransfer,
  AccountAdjustment,
  ItemStockAdjustment,
  StockMovementLog,
  Sale,
  Purchase,
  SalesOrderItem,
  SalesOrderStage,
  SaleInvoice,
  SaleInvoiceItem,
  SaleInvoiceOrderLink,
  PurchaseOrderItem,
  PurchaseOrderStage,
  EmployeeLedgerTransaction,
} from '../../src/types';
import { DatabaseSchema, AuditLog, StockMovementRecord } from '../db';
import {
  SEED_SETTINGS,
  SEED_ORDERS,
  SEED_ACCOUNTS,
  SEED_TRANSFERS,
  SEED_ADJUSTMENTS,
} from '../seedData';

/**
 * Transforms raw Azure MySQL rows into standard TypeScript schema models
 */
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

let hasCheckedOrdersSeed = false;

export async function loadAllFromMysql(): Promise<DatabaseSchema | null> {
  if (!isMysqlConfigured()) return null;
  const pool = getMysqlPool();
  if (!pool) return null;

  try {
    const conn = await pool.getConnection();
    try {
      // 1. Settings — hydrate EVERY profile field the update path persists.
      // (Historical bug: this mapping dropped tagline, website and the five
      // registered-address columns, so each re-hydration silently reset them
      // to SEED and the address the user saved appeared never to persist.)
      // The 'default_settings' row is authoritative (updateDirect + snapshot
      // push both mint it); a stray legacy 'default' row is consolidated away.
      let settings: CompanySettings = { ...SEED_SETTINGS };
      const [settingRows]: [any[], any] = await conn.query(
        'SELECT * FROM company_settings ORDER BY (id = ?) DESC',
        ['default_settings'],
      );
      if (settingRows && settingRows.length > 0) {
        const s = settingRows[0];
        settings = {
          ...SEED_SETTINGS,
          companyName: s.company_name || SEED_SETTINGS.companyName,
          tradeName: s.trade_name || SEED_SETTINGS.tradeName,
          tagline: s.tagline || SEED_SETTINGS.tagline,
          gstin: s.gstin || SEED_SETTINGS.gstin,
          pan: s.pan || SEED_SETTINGS.pan,
          cin: s.cin || undefined,
          email: s.email || SEED_SETTINGS.email,
          phone: s.phone || SEED_SETTINGS.phone,
          website: s.website || SEED_SETTINGS.website,
          registeredAddress: {
            street: s.address_street || SEED_SETTINGS.registeredAddress.street,
            city: s.address_city || SEED_SETTINGS.registeredAddress.city,
            state: s.address_state || SEED_SETTINGS.registeredAddress.state,
            stateCode: s.address_state_code || SEED_SETTINGS.registeredAddress.stateCode,
            pincode: s.address_pincode || SEED_SETTINGS.registeredAddress.pincode,
          },
          invoiceNotes: s.invoice_notes || SEED_SETTINGS.invoiceNotes,
        };
        if (settingRows.length > 1) {
          await conn.query('DELETE FROM company_settings WHERE id <> ?', ['default_settings']);
        }
      }

      // 2. Users
      const [userRows]: [any[], any] = await conn.query('SELECT * FROM users');
      const users: AppUser[] = userRows.map((u) => ({
        id: u.id,
        username: u.username,
        fullName: u.full_name || u.name || u.username,
        email: u.email,
        phone: u.phone || undefined,
        role: u.role,
        status: u.status,
        passwordHash: u.password_hash || u.passwordHash || undefined,
        activationCode: u.activation_code || undefined,
        permissions: parseJsonField(u.permissions, {} as any),
        notes: u.notes || undefined,
        lastLoginAt: u.last_login || u.lastLoginAt || undefined,
        createdAt: u.created_at,
      }));

      // 3. Parties
      const [partyRows]: [any[], any] = await conn.query('SELECT * FROM parties ORDER BY name ASC');
      const parties: Party[] = partyRows.map((p) => ({
        id: p.id,
        name: p.name,
        tradeName: p.trade_name || undefined,
        type: p.type,
        category: p.category,
        gstin: p.gstin || undefined,
        pan: p.pan || undefined,
        contactPerson: p.contact_person || undefined,
        phone: p.phone,
        email: p.email || undefined,
        address: parseJsonField(p.address, {
          street: '',
          city: '',
          state: '',
          pincode: '',
          stateCode: '',
        }),
        paymentTermsDays: p.payment_terms_days || 30,
        creditLimit: parseNum(p.credit_limit),
        openingBalance: parseNum(p.opening_balance),
        openingBalanceType: p.opening_balance_type || 'to_receive',
        currentBalance: parseNum(p.current_balance),
        notes: p.notes || undefined,
        isActive: Boolean(p.is_active),
        // INTERNAL LOCATION PARTY (2026-12-15): the flag + its location FK
        isInternal: Boolean(p.is_internal),
        // NON-PARTY HOLDER (2026-12-18): hidden one-per-sale name holder
        isNonParty: Boolean(p.is_non_party),
        internalLocationId: p.internal_location_id || undefined,
        createdAt: p.created_at,
        updatedAt: p.updated_at,
        // DONE-BY AUDIT (2026-11-21)
        createdById: p.created_by_id || undefined,
        updatedById: p.updated_by_id || undefined,
      }));

      // 4. Items — category NAME and unit STRING are LIVE VIEWS (Golden Rule §2):
      // resolved with JOINs against the item_categories / item_units masters so
      // renames propagate everywhere. Per-location stock is NOT stored here —
      // it is attached from item_location_mapping below.
      const [itemRows]: [any[], any] = await conn.query(
        `SELECT it.*, c.name AS category_display, u.code AS unit_display, u.name AS unit_name_display
         FROM items it
         LEFT JOIN item_categories c ON c.id = it.category_id
         LEFT JOIN item_units u ON u.id = it.unit_id
         ORDER BY it.name ASC`
      );
      const items: Item[] = itemRows.map((it) => ({
        id: it.id,
        name: it.name,
        code: it.code,
        type: it.type,
        categoryId: it.category_id,
        unitId: it.unit_id || undefined,
        categoryName: it.category_display || undefined,
        unit: it.unit_display || it.unit_name_display || undefined,
        hsnSacCode: it.hsn_sac_code || undefined,
        taxRateGst: parseNum(it.tax_rate_gst, 18),
        salePrice: parseNum(it.sale_price),
        purchasePrice: parseNum(it.purchase_price),
        // PURCHASE ON SALE (2026-12-18): the product's fixed vendor setup —
        // party is a FK, the display resolves from the parties master (§2)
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
        // locations / stockLocations / stockLocation arrive from the
        // item_location_mapping JOIN below (no name copies on the items row)
        lastStockUpdate: it.last_stock_update || undefined,
        movements: parseJsonField(it.movements, []),
        // DYNAMIC ATTRIBUTES (serialized, 2026-11-16): the item's declared
        // per-unit key list (asset items only — other types carry none)
        attributes: Array.isArray(parseJsonField(it.attributes, [])) && (parseJsonField(it.attributes, []) as any[]).length > 0
          ? (parseJsonField(it.attributes, []) as ItemAttributeKey[])
          : undefined,
        createdAt: it.created_at,
        updatedAt: it.updated_at,
        // DONE-BY AUDIT (2026-11-21)
        createdById: it.created_by_id || undefined,
        updatedById: it.updated_by_id || undefined,
      }));

      // 4b. Load and attach normalized item location mappings
      try {
        // Location NAME resolved with a JOIN against the item_locations master
        // (no location_name copy in the mapping table).
        const [ilmRows]: [any[], any] = await conn.query(
          `SELECT m.*, ml.name AS location_display
           FROM item_location_mapping m
           LEFT JOIN item_locations ml ON ml.id = m.location_id
           ORDER BY location_display ASC`
        );
        const mappingByItem = new Map<string, any[]>();
        for (const m of ilmRows || []) {
          const list = mappingByItem.get(m.item_id) || [];
          list.push({
            locationId: m.location_id,
            locationName: m.location_display || undefined,
            openingStock: parseNum(m.opening_stock),
            currentStock: parseNum(m.current_stock),
            minStockLevel: parseNum(m.min_stock_level),
            maxCapacity: m.max_capacity !== null && m.max_capacity !== undefined ? parseNum(m.max_capacity) : undefined,
          });
          mappingByItem.set(m.item_id, list);
        }
        for (const item of items) {
          const locs = mappingByItem.get(item.id);
          if (locs && locs.length > 0) {
            item.locations = locs;
            item.stockLocations = locs.map((l) => l.locationName);
            item.stockLocation = item.stockLocations.join(', ');
          }
        }
      } catch (ilmErr: any) {
        console.warn('[Azure MySQL] Notice loading item_location_mapping:', ilmErr.message);
      }

      // 4b-audit. Startup integrity audit (log-only): Σ(location buckets) must
      // equal the item's total — any drift means an increment lost its
      // location leg and is surfaced loudly the moment it happens.
      for (const item of items) {
        if (!item.locations || item.locations.length === 0) continue;
        const bucketSum = item.locations.reduce((sum, l) => sum + (Number(l.currentStock) || 0), 0);
        if (Math.abs(bucketSum - (Number(item.currentStock) || 0)) > 1e-9) {
          console.warn(
            `[Azure MySQL] STOCK AUDIT drift on item ${item.name} (${item.id}): ` +
            `total ${item.currentStock} ≠ location buckets ${bucketSum} ` +
            `[${item.locations.map((l) => `${l.locationName}:${l.currentStock}`).join(', ')}] — ` +
            `fix with a stock adjustment or the /api/accounts-style recalculation.`
          );
        }
      }

      // 4c. Stock movements ledger -> hydrate item.movements (latest 100 per item, newest first).
      // FK store: item_id / location_id / party_id only. Names are resolved with JOINs
      // so party/item renames always propagate into the movement ledger display.
      const stockMovements: StockMovementRecord[] = [];
      try {
        const [smRows]: [any[], any] = await conn.query(`
          SELECT sm.*, p.name AS party_display, p.is_non_party AS party_is_non_party,
                 loc.name AS location_display,
                 veh.registration_number AS vehicle_display,
                 u.full_name AS created_by_name,
                 u.username AS created_by_username,
                 -- ISSUES (2026-12-16): the movement's source is the
                 -- SUB-LOCATION the stock moved to/from (via the issue doc).
                 sub.name AS subloc_display
          FROM stock_movements sm
          LEFT JOIN parties p ON p.id = sm.party_id
          LEFT JOIN item_locations loc ON loc.id = sm.location_id
          -- DONE-BY AUDIT (2026-11-27): ledger actor name is a live view of
          -- the users master (FK stored on the row, resolved with this JOIN).
          LEFT JOIN users u ON u.id = sm.created_by_id
          -- Fleet diesel fills: the ledger row's source is the VEHICLE the
          -- fill was issued to (via the vehicle_expense_entries doc it
          -- traces to), joined live so a plate correction propagates.
          LEFT JOIN vehicle_expense_entries vxe ON vxe.id = sm.reference_id AND sm.reference_type = 'vehicle_expense'
          LEFT JOIN vehicles veh ON veh.id = vxe.vehicle_id
          -- Sub-location issues: source resolved live through the issue row (§2).
          LEFT JOIN item_issues iss ON iss.id = sm.reference_id AND sm.reference_type = 'item_issue'
          LEFT JOIN item_sub_locations sub ON sub.id = iss.sub_location_id
          ORDER BY sm.movement_date DESC, sm.created_at DESC
        `);
        const movsByItem = new Map<string, StockMovementLog[]>();
        for (const m of smRows || []) {
          stockMovements.push({
            id: m.id,
            itemId: m.item_id,
            locationId: m.location_id || undefined,
            locationName: m.location_display || undefined,
            partyId: m.party_id || undefined,
            partyName: m.party_display || undefined,
            date: m.movement_date || m.created_at,
            type: m.movement_type,
            quantity: parseNum(m.quantity),
            balanceAfter: m.balance_after !== null && m.balance_after !== undefined ? parseNum(m.balance_after) : 0,
            rate: m.rate !== null && m.rate !== undefined ? parseNum(m.rate) : undefined,
            movementValue: m.movement_value !== null && m.movement_value !== undefined ? parseNum(m.movement_value) : undefined,
            valuationRateAfter: m.valuation_rate_after !== null && m.valuation_rate_after !== undefined ? parseNum(m.valuation_rate_after) : undefined,
            referenceNumber: m.reference_number || undefined,
            referenceId: m.reference_id || undefined,
            sourcePartyOrBatch: m.party_display || m.vehicle_display || m.subloc_display || undefined,
            sourceIsNonParty: Boolean(m.party_display && Number(m.party_is_non_party) === 1) || undefined,
            notes: m.notes || undefined,
            referenceType: m.reference_type || undefined,
            // DONE-BY AUDIT (2026-11-27): FK only — the sandbox hydrator
            // resolves the display name live from the users master.
            createdById: m.created_by_id || undefined,
          } as StockMovementRecord);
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
            referenceNumber: m.reference_number || undefined,
            sourcePartyOrBatch: m.party_display || m.vehicle_display || m.subloc_display || undefined,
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
          // FIFO actual-cost valuation, replayed from the FULL ledger
          // (not the 100-row display cap) at read time, server-side.
          const fullLedger = stockMovements.filter((m) => m.itemId === item.id);
          const valuation = computeItemValuation(item, fullLedger);
          if (valuation.valuationRate > 0) item.valuationRate = valuation.valuationRate;
          if (valuation.stockValue > 0) item.stockValue = valuation.stockValue;
        }
      } catch (smErr: any) {
        console.warn('[Azure MySQL] Notice loading stock_movements ledger:', smErr.message);
      }

      // 5. Transactions (filter out any orphaned transactions where party does not exist).
      // partyName AND accountName are LIVE VIEWS (Golden Rule §2): resolved with JOINs
      // against the parties / cash_bank_accounts masters at read time, so renames
      // update every voucher display. No name copies are stored on the row.
      const [txRows]: [any[], any] = await conn.query(
        `SELECT t.*, p.id AS party_exists, p.name AS party_display, acc.name AS account_display,
                COALESCE(t.non_party_name, nps.non_party_name) AS non_party_name
         FROM transactions t
         LEFT JOIN parties p ON p.id = t.party_id
         LEFT JOIN cash_bank_accounts acc ON acc.id = t.account_id
         LEFT JOIN sales_orders nps ON nps.settlement_voucher_id = t.id AND t.party_id IS NULL
         ORDER BY t.date DESC, t.created_at DESC`
      );
      // NON-PARTY vouchers (2026-12-18): a non-party sale's receipt carries
      // party_id NULL (money books straight into its Cash/Bank account) — it
      // must ride the snapshot; only an UNKNOWN non-null party filters out.
      const transactions: Transaction[] = txRows
        .filter((t) => t.party_exists !== null && t.party_exists !== undefined || (t.party_id === null || t.party_id === undefined))
        .map((t) => ({
        id: t.id,
        voucherNumber: t.voucher_number,
        date: t.date,
        accountId: t.account_id || undefined,
        accountName: t.account_display || undefined,
        type: t.type,
        partyId: t.party_id,
        partyName: t.party_display || undefined,
        // NON-PARTY receipt (2026-12-18): the typed bill-to snapshot
        nonPartyName: t.non_party_name || undefined,
        partyType: (t.party_type as any) || 'customer',
        amount: parseNum(t.amount),
        paymentMode: t.payment_mode || undefined,
        referenceNumber: t.reference_number || undefined,
        materialOrService: t.material_or_service || undefined,
        quantityTonnes: t.quantity_tonnes ? parseNum(t.quantity_tonnes) : undefined,
        description: t.description,
        status: t.status,
        dueDate: t.due_date || undefined,
        createdAt: t.created_at,
        // DONE-BY AUDIT (2026-11-21)
        createdById: t.created_by_id || undefined,
        updatedById: t.updated_by_id || undefined,
      }));

      // 6. Categories, Units, Locations
      const [catRows]: [any[], any] = await conn.query('SELECT * FROM item_categories ORDER BY name ASC');
      const categories: ItemCategory[] = catRows.map((c) => ({
        id: c.id,
        name: c.name,
        description: c.description || undefined,
        type: c.type || 'both',
        color: c.color || undefined,
        createdAt: c.created_at,
        // DONE-BY AUDIT (2026-11-21)
        createdById: c.created_by_id || undefined,
        updatedById: c.updated_by_id || undefined,
      }));

      const [unitRows]: [any[], any] = await conn.query('SELECT * FROM item_units ORDER BY name ASC');
      const units: ItemUnit[] = unitRows.map((u) => ({
        id: u.id,
        code: u.code || u.symbol || u.name,
        name: u.name,
        allowDecimal: u.allow_decimal !== undefined ? Boolean(u.allow_decimal) : true,
        isStandard: Boolean(u.is_standard),
        // DONE-BY AUDIT (2026-11-21)
        createdById: u.created_by_id || undefined,
        updatedById: u.updated_by_id || undefined,
      }));

      const [locRows]: [any[], any] = await conn.query('SELECT * FROM item_locations ORDER BY name ASC');
      const locations: ItemLocation[] = locRows.map((l) => ({        id: l.id,
        name: l.name,
        code: l.code || undefined,
        description: l.description || undefined,
        capacity: l.capacity || undefined,
        type: l.type || 'yard',
        isStandard: Boolean(l.is_standard),
        createdAt: l.created_at,
        // DONE-BY AUDIT (2026-11-21)
        createdById: l.created_by_id || undefined,
        updatedById: l.updated_by_id || undefined,
      }));

      // 6a. SUB-LOCATIONS (2026-12-16) — one-level subdivisions of a location
      // (own table; never joined into the location lists). A missing table
      // (migration not yet run) must not break the whole hydration.
      let subLocations: ItemSubLocation[] = [];
      try {
        const [subLocRows]: [any[], any] = await conn.query('SELECT * FROM item_sub_locations ORDER BY name ASC');
        subLocations = subLocRows.map((r) => mapSubLocationRow(r));
      } catch (subLocErr: any) {
        console.warn('[Azure MySQL] item_sub_locations load skipped:', subLocErr.message);
      }

      // 6a-2. ISSUES (2026-12-16) — stock moved into sub-locations (FK rows).
      let issues: ItemIssue[] = [];
      try {
        const [issueRows]: [any[], any] = await conn.query('SELECT * FROM item_issues ORDER BY created_at DESC');
        issues = issueRows.map((r) => mapIssueRow(r));
      } catch (issueErr: any) {
        console.warn('[Azure MySQL] item_issues load skipped:', issueErr.message);
      }
      let issueReturns: ItemIssueReturn[] = [];
      try {
        const [retRows]: [any[], any] = await conn.query('SELECT * FROM item_issue_returns ORDER BY created_at ASC');
        issueReturns = retRows.map((r) => ({
          id: r.id,
          returnNumber: r.return_number,
          issueId: r.issue_id,
          quantity: Number(r.quantity) || 0,
          date: r.date,
          notes: r.notes || undefined,
          createdAt: r.created_at,
          createdById: r.created_by_id || undefined,
        }));
      } catch (retErr: any) {
        console.warn('[Azure MySQL] item_issue_returns load skipped:', retErr.message);
      }
      // ISSUE CONSUMPTIONS (2026-12-17): used-up issued stock (books-only).
      let issueConsumptions: ItemIssueConsumption[] = [];
      try {
        const [conRows]: [any[], any] = await conn.query('SELECT * FROM item_issue_consumptions ORDER BY created_at ASC');
        issueConsumptions = conRows.map((r) => ({
          id: r.id,
          consumptionNumber: r.consumption_number,
          issueId: r.issue_id,
          quantity: Number(r.quantity) || 0,
          date: r.date,
          notes: r.notes || undefined,
          createdAt: r.created_at,
          createdById: r.created_by_id || undefined,
        }));
      } catch (conErr: any) {
        console.warn('[Azure MySQL] item_issue_consumptions load skipped:', conErr.message);
      }
      // ISSUE SCRAPS (2026-12-17): the virtual scrap location's register
      // (books-only rows).
      let itemScraps: ItemScrapEntry[] = [];
      try {
        const [scrRows]: [any[], any] = await conn.query('SELECT * FROM item_scrap_entries ORDER BY created_at DESC');
        itemScraps = scrRows.map((r) => ({
          id: r.id,
          scrapNumber: r.scrap_number,
          issueId: r.issue_id,
          quantity: Number(r.quantity) || 0,
          scrapDate: r.scrap_date,
          notes: r.notes || undefined,
          soldQuantity: Number(r.sold_quantity) || 0,
          soldDate: r.sold_date || undefined,
          soldNotes: r.sold_notes || undefined,
          soldById: r.sold_by_id || undefined,
          createdAt: r.created_at,
          updatedAt: r.updated_at || undefined,
          createdById: r.created_by_id || undefined,
          updatedById: r.updated_by_id || undefined,
        }));
      } catch (scrErr: any) {
        console.warn('[Azure MySQL] item_scrap_entries load skipped:', scrErr.message);
      }

      // 6b. TRACKABLE INVENTORY — unit register + lifecycle log. FK-only rows;
      // every display (item name, storage location, vehicle number, supplier,
      // sale number) resolves via LEFT JOINs at read time.
      const [trackableUnitRows]: [any[], any] = await conn.query(`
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
        LEFT JOIN sales_orders s ON s.id = iu.sale_id
        ORDER BY iu.created_at DESC
      `);
      const inventoryUnitEvents: InventoryUnitEvent[] = [];
      const [ueRows]: [any[], any] = await conn.query(
        'SELECT * FROM inventory_unit_events ORDER BY date DESC, created_at DESC'
      );
      for (const e of ueRows || []) {
        inventoryUnitEvents.push({
          id: e.id,
          unitId: e.unit_id,
          date: e.date,
          type: (e.type || 'entered') as InventoryUnitEvent['type'],
          notes: e.notes || undefined,
          vehicleId: e.vehicle_id || undefined,
          position: e.position || undefined,
          odometer: e.odometer !== null && e.odometer !== undefined ? parseNum(e.odometer) : undefined,
          locationId: e.location_id || undefined,
          saleId: e.sale_id || undefined,
          supplierId: e.party_id || undefined,
          createdAt: e.created_at,
          // DONE-BY AUDIT (2026-11-21)
          createdById: e.created_by_id || undefined,
        });
      }
      const inventoryUnits: InventoryUnit[] = trackableUnitRows.map((u) => ({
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
        // Purchase linkage (2026-11-16): the purchase that received this unit
        purchaseId: u.purchase_id || undefined,
        condition: u.unit_condition || undefined,
        notes: u.notes || undefined,
        // DYNAMIC ATTRIBUTES (serialized, 2026-11-16): values keyed by the
        // owning item's declared keys (JSON object on the row)
        attributes: (() => {
          const parsed = parseJsonField(u.attributes, {}) as Record<string, string | number>;
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.keys(parsed).length > 0
            ? parsed
            : undefined;
        })(),
        createdAt: u.created_at,
        updatedAt: u.updated_at || undefined,
        createdById: u.created_by_id || undefined,
        updatedById: u.updated_by_id || undefined,
        // Display copies (JOINs resolved; display-only, never authoritative)
        itemName: u.item_display || undefined,
        itemCode: u.item_code || undefined,
        locationName: u.location_display || undefined,
        vehicleNo: u.vehicle_display || undefined,
        supplierName: u.supplier_display || undefined,
        saleNumber: u.sale_display || undefined,
      }));

      // 7. Production Batches (batchMixId / outputRate / outputValue are the
      // 2026-11-12 recipe columns — NULL on pre-recipe historical runs)
      // OUTPUT PLACEMENT (2026-11-23): each run's landing location resolves
      // live from its production_output ledger row → item_locations JOIN.
      const [batchRows]: [any[], any] = await conn.query(`
        SELECT pb.*,
               oloc.name AS output_location_display
        FROM production_batches pb
        LEFT JOIN stock_movements osm
               ON osm.reference_id = pb.id AND osm.movement_type = 'production_output'
              AND osm.location_id IS NOT NULL
        LEFT JOIN item_locations oloc ON oloc.id = osm.location_id
        ORDER BY pb.date DESC, pb.created_at DESC
      `);
      const productionBatches: ProductionBatchRun[] = batchRows.map((b) => ({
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
        // Produce-&-sell-directly (2026-11-16): sale FKs bind the run to its
        // sale(line); a sale-bound run never posted an output lot inward.
        saleId: b.sale_id || undefined,
        saleItemId: b.sale_item_id || undefined,
        directSale: Boolean(b.sale_id),
        outputRate: b.output_rate !== null && b.output_rate !== undefined ? parseNum(b.output_rate) : undefined,
        outputValue: b.output_value !== null && b.output_value !== undefined ? parseNum(b.output_value) : undefined,
        supervisorName: b.supervisor_name || 'Plant Supervisor',
        mixTemperatureCelsius: b.mix_temperature_celsius ? parseNum(b.mix_temperature_celsius) : undefined,
        notes: b.notes || undefined,
        createdAt: b.created_at,
        // DONE-BY AUDIT (2026-11-21)
        createdById: b.created_by_id || undefined,
        updatedById: b.updated_by_id || undefined,
        // Where the output LANDED (resolved from the ledger at read time)
        outputLocationName: b.output_location_display || undefined,
      }));

      // 7a. BATCH MIXES (recipes) — ingredients JOINed per mix from their FKs
      // (Golden Rule §2: names never stored on the mix or its rows).
      const [mixRows]: [any[], any] = await conn.query('SELECT * FROM batch_mixes ORDER BY created_at DESC');
      const [mixIngRows]: [any[], any] = await conn.query(
        `SELECT bmi.* FROM batch_mix_ingredients bmi ORDER BY bmi.id ASC`
      );
      const batchMixes: BatchMix[] = mixRows.map((m) => ({
        id: m.id,
        mixNumber: m.mix_number || '',
        name: m.name,
        outputItemId: m.output_item_id,
        // Recipe-level basis is legacy (per-row sizing shipped the same day);
        // mixes created under per-row sizing leave it NULL. New rows always
        // carry their own basis; legacy rows with none fall back to the
        // mix-level basis (mapped below per ingredient).
        basis: m.basis ? ((m.basis === 'percentage' ? 'percentage' : 'quantity') as BatchMix['basis']) : undefined,
        referenceOutputQty: m.reference_output_qty !== null && m.reference_output_qty !== undefined ? parseNum(m.reference_output_qty) : undefined,
        ingredients: (mixIngRows as any[])
          .filter((ing) => ing.batch_mix_id === m.id)
          .map((ing) => {
            const mixLegacyBasis = m.basis === 'percentage' ? 'percentage' : 'quantity';
            return {
              id: ing.id,
              itemId: ing.item_id,
              // This ROW's sizing basis; legacy rows created before the
              // per-row column fall back to the mix-level basis.
              basis: (ing.basis || mixLegacyBasis) as BatchMixIngredient['basis'],
              quantity: ing.quantity !== null && ing.quantity !== undefined ? parseNum(ing.quantity) : undefined,
              percentage: ing.percentage !== null && ing.percentage !== undefined ? parseNum(ing.percentage) : undefined,
            };
          }),
        notes: m.notes || undefined,
        isActive: Boolean(m.is_active),
        createdAt: m.created_at,
        // DONE-BY AUDIT (2026-11-21)
        createdById: m.created_by_id || undefined,
        updatedById: m.updated_by_id || undefined,
      }));

      // 8. Orders
      const [orderRows]: [any[], any] = await conn.query('SELECT * FROM orders ORDER BY date DESC, created_at DESC');
      let orders: Order[] = orderRows.map((o) => ({
        id: o.id,
        orderNumber: o.order_number,
        type: o.type,
        partyId: o.party_id,
        partyName: o.party_name,
        date: o.date,
        stage: o.stage || 'sales_order',
        status: o.status,
        paymentMode: o.payment_mode || 'bank_transfer',
        accountId: o.account_id || '',
        accountName: o.account_name || undefined,
        paymentStatus: o.payment_status || 'paid',
        items: parseJsonField(o.items, []),
        taxRateGst: parseNum(o.tax_rate_gst, 18),
        taxAmount: parseNum(o.tax_amount),
        totalAmount: parseNum(o.total_amount),
        notes: o.notes || undefined,
        vehicleNo: o.vehicle_no || undefined,
        driverName: o.driver_name || undefined,
        transportCharges: parseNum(o.transport_charges),
        createdAt: o.created_at,
        updatedAt: o.updated_at,
      }));

      // Orders seed disabled for production
      if (!hasCheckedOrdersSeed) {
        hasCheckedOrdersSeed = true;
      }

      // 8b. SALES & PURCHASE — relational order model (Phase 1 redesign).
      // Masters JOIN the party master for the live display name; items and
      // stage-history rows are attached to each master (FKs only in storage).
      let sales: Sale[] = [];
      let purchases: Purchase[] = [];
      // Consolidated invoices load in the sales block below (declared here so
      // the schema return — outside this try — sees it)
      let saleInvoices: SaleInvoice[] = [];
      try {
        // --- SALES ---
        const [saleMasterRows]: [any[], any] = await conn.query(
          `SELECT so.*, p.name AS party_display,
                  sloc.name AS sold_location_display,
                  acc.name AS settlement_account_display,
                  sd.name AS sale_driver_display,
                  iv.voucher_number AS invoice_voucher_display,
                  sv.voucher_number AS settlement_voucher_display
           FROM sales_orders so
           LEFT JOIN parties p ON p.id = so.party_id
           LEFT JOIN item_locations sloc ON sloc.id = so.sold_to_location_id
           LEFT JOIN cash_bank_accounts acc ON acc.id = so.settlement_account_id
           LEFT JOIN employees sd ON sd.id = so.driver_id AND so.driver_id <> ''
           LEFT JOIN transactions iv ON iv.id = so.invoice_voucher_id
           LEFT JOIN transactions sv ON sv.id = so.settlement_voucher_id
           ORDER BY so.date DESC, so.created_at DESC`
        );
        const [saleItemRows]: [any[], any] = await conn.query(
          `SELECT soi.*, i.name AS item_name, i.code AS item_code,
                  u.code AS unit_display, loc.name AS location_display
           FROM sales_order_items soi
           LEFT JOIN items i ON i.id = soi.item_id
           LEFT JOIN item_units u ON u.id = soi.unit_id
           LEFT JOIN item_locations loc ON loc.id = soi.location_id`
        );
        const [saleStageRows]: [any[], any] = await conn.query(
          // Stage rows MUST come back in LADDER order, not date order — a
          // back-dated stage document (e.g. a PO dated before its RFQ) would
          // otherwise flip the array and every `stages[last]` "latest stage"
          // consumer (ladder guards, status computation, document cards).
          `SELECT * FROM sales_order_stages
           ORDER BY CASE stage_type
             WHEN 'quotation' THEN 0
             WHEN 'sales_order' THEN 1
             WHEN 'proforma_invoice' THEN 2
             WHEN 'delivery_note' THEN 3
             ELSE 4
           END ASC, created_at ASC, date ASC`
        );
        // Stage-scoped items: bucket key = saleId::stageId ('master' for
        // legacy rows without stage linkage). Each stage row carries its own
        // items; the sale master view = the effective (latest) stage's set.
        const saleItemsByBucket = new Map<string, SalesOrderItem[]>();
        for (const li of saleItemRows || []) {
          const key = `${li.sale_id}::${li.sales_order_stage_id || 'master'}`;
          const list = saleItemsByBucket.get(key) || [];
          list.push({
            id: li.id,
            saleId: li.sale_id,
            stageId: li.sales_order_stage_id || undefined,
            itemId: li.item_id,
            // NON-INVENTORY LINE (2026-12-18): the typed name IS the line's
            // item name (no catalog row to join — name_display is JOIN-null)
            itemName: li.item_name || li.non_inventory_name || undefined,
            nonInventoryName: li.non_inventory_name || undefined,
            itemCode: li.item_code || undefined,
            unit: li.item_id ? (li.unit_display || undefined) : undefined,
            location: li.location_display || undefined,
            quantity: numOr(li.quantity),
            rate: numOr(li.rate),
            amount: numOr(li.quantity) * numOr(li.rate),
            gstRate: li.gst_rate !== null && li.gst_rate !== undefined ? numOr(li.gst_rate) : undefined,
            locationId: li.location_id || undefined,
            itemNotes: li.item_notes || undefined,
            weightTonnes: li.weight_tonnes !== null && li.weight_tonnes !== undefined ? numOr(li.weight_tonnes) : undefined,
            // Trackable register units sold on this line (JSON array or NULL)
            unitIds: Array.isArray(parseJsonField(li.unit_ids, [])) && (parseJsonField(li.unit_ids, []) as any[]).length > 0
              ? (parseJsonField(li.unit_ids, []) as string[])
              : undefined,
            // Produce-&-sell-directly flag (dispatch posts no outward; the run
            // carrying sale_id + sale_item_id is the linked production record)
            produceDirect: Boolean(li.produce_direct),
            // PURCHASE ON SALE line toggle (2026-12-18): TRI-STATE — 1 = the
            // line mints its item-GRN with the sale, 0 = the line opted out,
            // NULL = legacy/undefined (the item master's setup then decides)
            purchaseOnSale: li.purchase_on_sale === 1 ? true : (li.purchase_on_sale === 0 ? false : undefined),
          });
          saleItemsByBucket.set(key, list);
        }
        const saleBucket = (saleId: string, stageId?: string) =>
          saleItemsByBucket.get(`${saleId}::${stageId || 'master'}`) || [];
        const saleStagesByMaster = new Map<string, SalesOrderStage[]>();
        for (const st of saleStageRows || []) {
          const list = saleStagesByMaster.get(st.sale_id) || [];
          list.push({
            id: st.id,
            saleId: st.sale_id,
            stageType: st.stage_type,
            stageNumber: st.stage_number,
            date: st.date,
            subtotal: numOr(st.subtotal),
            taxAmount: numOr(st.tax_amount),
            totalAmount: numOr(st.total_amount),
            notes: st.notes || undefined,
            createdAt: st.created_at,
          });
          saleStagesByMaster.set(st.sale_id, list);
        }
        sales = (saleMasterRows || []).map((so) => {
          const stages = (saleStagesByMaster.get(so.id) || []).map((st) => ({
            ...st,
            items: saleBucket(so.id, st.id),
          }));
          // Sale.items = effective (latest) stage's rows; legacy rows without
          // stage linkage fall back to the master bucket.
          const latestWithRows = [...stages].reverse().find((st) => (st.items || []).length > 0);
          const items = latestWithRows ? (latestWithRows.items as SalesOrderItem[]) : saleBucket(so.id);
          // Load weight = the persisted ORDER-LEVEL value (one common weight
          // for the whole order); legacy rows fall back to per-line sums
          const lineWeightSum = items.reduce((sum, li) => sum + (numOr(li.weightTonnes)), 0);
          return {
            id: so.id,
            saleNumber: so.sale_number,
            partyId: so.party_id,
            partyName: so.party_display || undefined, // live view (§2)
            // NON-PARTY SALE (2026-12-18): the typed bill-to name (party_id
            // is NULL — the money settled straight into a Cash/Bank account)
            nonPartyName: so.non_party_name || undefined,
            // SALE TO A LOCATION (2026-12-15): transfer FKs + live location name
            soldToLocationId: so.sold_to_location_id || undefined,
            soldToLocationName: so.sold_location_display || undefined, // live view (§2)
            internalPurchaseId: so.internal_purchase_id || undefined,
            date: so.date,
            status: so.status || 'pending',
            notes: so.notes || undefined,
            vehicleId: so.vehicle_id || undefined,
            siteAddress: so.site_address || undefined,
            distanceKm: so.distance_km !== null && so.distance_km !== undefined ? numOr(so.distance_km) : undefined,
            weightTonnes: so.weight_tonnes !== null && so.weight_tonnes !== undefined ? numOr(so.weight_tonnes) : (lineWeightSum > 0 ? lineWeightSum : undefined),
            vehicleNo: so.vehicle_no || undefined,
            // DISPATCH DRIVER (2026-12-17): the explicit FK ('' = explicitly
            // none — the trip carries no driver); undefined = legacy derive
            // (day driver, whose name rides the synced driver_name snapshot).
            driverId: so.driver_id !== null && so.driver_id !== undefined
              ? (so.driver_id === '' ? '' : so.driver_id)
              : undefined,
            driverName: so.driver_id !== null && so.driver_id !== undefined
              ? (so.driver_id === '' ? undefined : so.sale_driver_display || undefined)
              : (so.driver_name || undefined),
            transportCharges: numOr(so.transport_charges),
            freightRatePerTonne: so.freight_rate_per_tonne !== null && so.freight_rate_per_tonne !== undefined ? numOr(so.freight_rate_per_tonne) : undefined,
            freightGstRate: so.freight_gst_rate !== null && so.freight_gst_rate !== undefined ? numOr(so.freight_gst_rate) : undefined,
            inventoryApplied: Boolean(so.inventory_applied),
            cashApplied: Boolean(so.cash_applied),
            isInvoiced: Boolean(so.is_invoiced),
            // CREATE CANCELLED RST (2026-12-17): the frozen plain-registration flag
            isCancelledRst: Boolean(so.is_cancelled_rst),
            // NON-RST SALE (2026-12-18): SO-numbered, no dispatch trip
            isNonRst: Boolean(so.is_non_rst),
            settlementType: so.settlement_type || (so.settlement_voucher_id ? 'account' : undefined),
            settlementAccountId: so.settlement_account_id || undefined,
            settlementAccountName: so.settlement_account_display || undefined, // live view (§2)
            paymentMode: so.payment_mode || undefined,
            invoiceVoucherId: so.invoice_voucher_id || undefined,
            invoiceVoucherNumber: so.invoice_voucher_display || undefined, // live view (§2)
            settlementVoucherId: so.settlement_voucher_id || undefined,
            settlementVoucherNumber: so.settlement_voucher_display || undefined, // live view (§2)
            settledAmount: so.settled_amount !== null && so.settled_amount !== undefined ? numOr(so.settled_amount) : undefined,
            settledDate: so.settled_date || undefined,
            items,
            stages,
            createdAt: so.created_at,
            updatedAt: so.updated_at || so.created_at,
            // DONE-BY AUDIT (2026-11-21)
            createdById: so.created_by_id || undefined,
            updatedById: so.updated_by_id || undefined,
          };
        });

        // --- CONSOLIDATED SALES INVOICES (invoice-eligible flags live on the
        // sale masters: sales_orders.is_invoiced) ---
        try {
          const [sinvMasterRows]: [any[], any] = await conn.query(
            `SELECT si.*, p.name AS party_display,
                    acc.name AS settlement_account_display,
                    iv.voucher_number AS invoice_voucher_display,
                    sv.voucher_number AS settlement_voucher_display
             FROM sales_invoices si
             LEFT JOIN parties p ON p.id = si.party_id
             LEFT JOIN cash_bank_accounts acc ON acc.id = si.settlement_account_id
             LEFT JOIN transactions iv ON iv.id = si.invoice_voucher_id
             LEFT JOIN transactions sv ON sv.id = si.settlement_voucher_id
             ORDER BY si.date DESC, si.created_at DESC`
          );
          const [sinvItemRows]: [any[], any] = await conn.query(
            `SELECT sii.*, i.name AS item_name, i.code AS item_code,
                    u.code AS unit_display, loc.name AS location_display,
                    so.sale_number AS sale_number
             FROM sales_invoice_items sii
             LEFT JOIN items i ON i.id = sii.item_id
             LEFT JOIN item_units u ON u.id = sii.unit_id
             LEFT JOIN item_locations loc ON loc.id = sii.location_id
             LEFT JOIN sales_orders so ON so.id = sii.sale_id`
          );
          const [sinvOrderRows]: [any[], any] = await conn.query(
            `SELECT sio.*, so.sale_number AS sale_number, so.date AS sale_date
             FROM sales_invoice_orders sio
             LEFT JOIN sales_orders so ON so.id = sio.sale_id`
          );
          const sinvItemsByInvoice = new Map<string, SaleInvoiceItem[]>();
          for (const li of sinvItemRows || []) {
            const list = sinvItemsByInvoice.get(li.sales_invoice_id) || [];
            list.push({
              id: li.id,
              salesInvoiceId: li.sales_invoice_id,
              saleId: li.sale_id,
              saleNumber: li.sale_number || undefined,
              saleStageId: li.sale_stage_id || undefined,
              itemId: li.item_id,
              unitId: li.unit_id || undefined,
              itemName: li.item_name || undefined,
              itemCode: li.item_code || undefined,
              unit: li.unit_display || undefined,
              location: li.location_display || undefined,
              quantity: numOr(li.quantity),
              rate: numOr(li.rate),
              amount: numOr(li.quantity) * numOr(li.rate),
              gstRate: li.gst_rate !== null && li.gst_rate !== undefined ? numOr(li.gst_rate) : undefined,
              locationId: li.location_id || undefined,
              itemNotes: li.item_notes || undefined,
            });
            sinvItemsByInvoice.set(li.sales_invoice_id, list);
          }
          const sinvOrdersByInvoice = new Map<string, SaleInvoiceOrderLink[]>();
          for (const lk of sinvOrderRows || []) {
            const list = sinvOrdersByInvoice.get(lk.sales_invoice_id) || [];
            list.push({
              id: lk.id,
              salesInvoiceId: lk.sales_invoice_id,
              saleId: lk.sale_id,
              saleTotalAmount: numOr(lk.sale_total_amount),
              saleNumber: lk.sale_number || undefined,
              saleDate: lk.sale_date || undefined,
              createdAt: lk.created_at,
            });
            sinvOrdersByInvoice.set(lk.sales_invoice_id, list);
          }
          saleInvoices = (sinvMasterRows || []).map((si) => ({
            id: si.id,
            invoiceNumber: si.invoice_number,
            partyId: si.party_id,
            partyName: si.party_display || undefined, // live view (§2)
            date: si.date,
            notes: si.notes || undefined,
            subtotal: numOr(si.subtotal),
            taxAmount: numOr(si.tax_amount),
            totalAmount: numOr(si.total_amount),
            transportCharges: si.transport_charges !== null && si.transport_charges !== undefined ? numOr(si.transport_charges) : undefined,
            cashApplied: Boolean(si.cash_applied),
            settlementType: si.settlement_type || 'credit',
            settlementAccountId: si.settlement_account_id || undefined,
            settlementAccountName: si.settlement_account_display || undefined, // live view (§2)
            paymentMode: si.payment_mode || undefined,
            invoiceVoucherId: si.invoice_voucher_id || undefined,
            invoiceVoucherNumber: si.invoice_voucher_display || undefined, // live view (§2)
            settlementVoucherId: si.settlement_voucher_id || undefined,
            settlementVoucherNumber: si.settlement_voucher_display || undefined, // live view (§2)
            settledAmount: si.settled_amount !== null && si.settled_amount !== undefined ? numOr(si.settled_amount) : undefined,
            settledDate: si.settled_date || undefined,
            orders: sinvOrdersByInvoice.get(si.id) || [],
            items: sinvItemsByInvoice.get(si.id) || [],
            createdAt: si.created_at,
            updatedAt: si.updated_at || si.created_at,
            // DONE-BY AUDIT (2026-11-21)
            createdById: si.created_by_id || undefined,
            updatedById: si.updated_by_id || undefined,
          }));
        } catch (sinvLoadErr: any) {
          console.warn('[Azure MySQL] Consolidated sales invoices load skipped:', sinvLoadErr.message);
        }

        // --- PURCHASES ---
        const [purMasterRows]: [any[], any] = await conn.query(
          `SELECT po.*, p.name AS party_display,
                  sso.sale_number AS source_sale_display,
                  acc.name AS settlement_account_display,
                  iv.voucher_number AS invoice_voucher_display,
                  sv.voucher_number AS settlement_voucher_display
           FROM purchase_orders po
           LEFT JOIN parties p ON p.id = po.party_id
           LEFT JOIN sales_orders sso ON sso.id = po.source_sale_id
           LEFT JOIN cash_bank_accounts acc ON acc.id = po.settlement_account_id
           LEFT JOIN transactions iv ON iv.id = po.invoice_voucher_id
           LEFT JOIN transactions sv ON sv.id = po.settlement_voucher_id
           ORDER BY po.date DESC, po.created_at DESC`
        );
        const [purItemRows]: [any[], any] = await conn.query(
          `SELECT poi.*, i.name AS item_name, i.code AS item_code,
                  u.code AS unit_display, loc.name AS location_display
           FROM purchase_order_items poi
           LEFT JOIN items i ON i.id = poi.item_id
           LEFT JOIN item_units u ON u.id = poi.unit_id
           LEFT JOIN item_locations loc ON loc.id = poi.location_id`
        );
        const [purStageRows]: [any[], any] = await conn.query(
          // Ladder order (RFQ -> PO -> GRN) regardless of stage dates — a
          // back-dated edit must never reorder the stage documents.
          `SELECT * FROM purchase_order_stages
           ORDER BY CASE stage_type
             WHEN 'rfq' THEN 0
             WHEN 'purchase_order' THEN 1
             ELSE 2
           END ASC, created_at ASC, date ASC`
        );
        const purItemsByMaster = new Map<string, PurchaseOrderItem[]>();
        for (const li of purItemRows || []) {
          const list = purItemsByMaster.get(li.purchase_id) || [];
          list.push({
            id: li.id,
            purchaseId: li.purchase_id,
            itemId: li.item_id,
            unitId: li.unit_id || undefined,
            itemName: li.item_name || undefined,
            itemCode: li.item_code || undefined,
            unit: li.unit_display || undefined,
            location: li.location_display || undefined,
            quantity: numOr(li.quantity),
            rate: numOr(li.rate),
            amount: numOr(li.quantity) * numOr(li.rate),
            gstRate: li.gst_rate !== null && li.gst_rate !== undefined ? numOr(li.gst_rate) : undefined,
            locationId: li.location_id || undefined,
            receivedQuantity: li.received_quantity !== null && li.received_quantity !== undefined ? numOr(li.received_quantity) : undefined,
            shortageQuantity: li.shortage_quantity !== null && li.shortage_quantity !== undefined ? numOr(li.shortage_quantity) : undefined,
            overageQuantity: li.overage_quantity !== null && li.overage_quantity !== undefined ? numOr(li.overage_quantity) : undefined,
            itemNotes: li.item_notes || undefined,
            // SERIALIZED line (2026-11-16): serial + declared-key values
            unitEntry: (() => {
              const entry = typeof li.unit_entry === 'string' ? (() => { try { return JSON.parse(li.unit_entry); } catch { return null; } })() : (li.unit_entry || null);
              if (!entry || typeof entry !== 'object' || !entry.serialNumber) return undefined;
              return {
                serialNumber: String(entry.serialNumber),
                ...(entry.attributes && typeof entry.attributes === 'object' ? { attributes: entry.attributes } : {}),
              };
            })(),
          });
          purItemsByMaster.set(li.purchase_id, list);
        }
        const purStagesByMaster = new Map<string, PurchaseOrderStage[]>();
        for (const st of purStageRows || []) {
          const list = purStagesByMaster.get(st.purchase_id) || [];
          let details: any = null;
          try {
            details = typeof st.stage_details === 'string' ? JSON.parse(st.stage_details) : st.stage_details;
          } catch {
            details = null;
          }
          list.push({
            id: st.id,
            purchaseId: st.purchase_id,
            stageType: st.stage_type,
            stageNumber: st.stage_number,
            date: st.date,
            subtotal: numOr(st.subtotal),
            taxAmount: numOr(st.tax_amount),
            totalAmount: numOr(st.total_amount),
            rfqDetails: st.stage_type === 'rfq' ? details : undefined,
            poDetails: st.stage_type === 'purchase_order' ? details : undefined,
            receiptDetails: st.stage_type === 'goods_receipt' ? details : undefined,
            notes: st.notes || undefined,
            createdAt: st.created_at,
          });
          purStagesByMaster.set(st.purchase_id, list);
        }
        purchases = (purMasterRows || []).map((po) => ({
          id: po.id,
          purchaseNumber: po.purchase_number,
          partyId: po.party_id || undefined,
          partyName: po.party_display || undefined, // live view (§2)
          // INTERNAL TRANSFER GRN (2026-12-15): flag + the sale that auto-issued it
          isInternal: Boolean(po.is_internal),
          // PURCHASE ON SALE GRN (2026-12-18): a sale-line's auto-minted
          // purchase GRN — same sourceSaleId FK, no transport mirror
          isPurchaseOnSale: Boolean(po.is_purchase_on_sale),
          sourceSaleId: po.source_sale_id || undefined,
          sourceSaleNumber: po.source_sale_display || undefined, // live view (§2)
          // TRANSPORT MIRROR (2026-12-18): the primary internal GRN's mirrored
          // fleet-cost row — snapshots of its sale, hydrated from the columns
          transportCharges: numOr(po.transport_charges) || undefined,
          freightRatePerTonne: po.freight_rate_per_tonne !== null && po.freight_rate_per_tonne !== undefined ? numOr(po.freight_rate_per_tonne) : undefined,
          freightGstRate: po.freight_gst_rate !== null && po.freight_gst_rate !== undefined ? numOr(po.freight_gst_rate) : undefined,
          weightTonnes: po.weight_tonnes !== null && po.weight_tonnes !== undefined ? numOr(po.weight_tonnes) : undefined,
          distanceKm: po.distance_km !== null && po.distance_km !== undefined ? numOr(po.distance_km) : undefined,
          date: po.date,
          status: po.status || 'pending',
          notes: po.notes || undefined,
          inventoryApplied: Boolean(po.inventory_applied),
          cashApplied: Boolean(po.cash_applied),
          settlementType: po.settlement_type || (po.settlement_voucher_id ? 'account' : undefined),
          settlementAccountId: po.settlement_account_id || undefined,
          settlementAccountName: po.settlement_account_display || undefined, // live view (§2)
          paymentMode: po.payment_mode || undefined,
          invoiceVoucherId: po.invoice_voucher_id || undefined,
          invoiceVoucherNumber: po.invoice_voucher_display || undefined, // live view (§2)
          settlementVoucherId: po.settlement_voucher_id || undefined,
          settlementVoucherNumber: po.settlement_voucher_display || undefined, // live view (§2)
          settledAmount: po.settled_amount !== null && po.settled_amount !== undefined ? numOr(po.settled_amount) : undefined,
          settledDate: po.settled_date || undefined,
          items: purItemsByMaster.get(po.id) || [],
          stages: purStagesByMaster.get(po.id) || [],
          createdAt: po.created_at,
          updatedAt: po.updated_at || po.created_at,
          // DONE-BY AUDIT (2026-11-21)
          createdById: po.created_by_id || undefined,
          updatedById: po.updated_by_id || undefined,
        }));
      } catch (spErr: any) {
        console.warn('[Azure MySQL] Notice loading sales/purchase relational tables:', spErr.message);
      }

      // 9. Vehicles & Drivers
      const [vehRows]: [any[], any] = await conn.query(`
        SELECT v.*, e.name AS assigned_driver_name, e2.name AS night_driver_name
        FROM vehicles v
        LEFT JOIN employees e ON e.id = v.assigned_driver_id
        LEFT JOIN employees e2 ON e2.id = v.night_driver_id
        ORDER BY v.registration_number ASC
      `);
      const vehicles: Vehicle[] = vehRows.map((v) => ({
        id: v.id,
        vehicleNo: v.registration_number,
        type: (v.type as any) || 'tipper',
        capacityTonnes: parseNum(v.capacity_tonnes),
        ownership: (v.ownership as any) || 'owned',
        status: (v.status as any) || 'available',
        currentDriverId: v.assigned_driver_id || undefined,
        // Driver names JOINed from the employees master (FK-only storage) —
        // employee renames propagate to every vehicle display.
        currentDriverName: v.assigned_driver_name || undefined,
        // NIGHT-SHIFT DRIVER (2026-12-17, two drivers per vehicle)
        nightDriverId: v.night_driver_id || undefined,
        nightDriverName: v.night_driver_name || undefined,
        insuranceExpiry: v.insurance_expiry_date || undefined,
        insuranceMonthlyAmount: parseNum(v.insurance_monthly_amount) || undefined,
        fitnessExpiry: v.fitness_expiry_date || undefined,
        notes: v.notes || undefined,
        createdAt: v.created_at || new Date().toISOString(),
        // DONE-BY AUDIT (2026-11-21)
        createdById: v.created_by_id || undefined,
        updatedById: v.updated_by_id || undefined,
        // EMI/financing config — the daily cron deducts from these persisted
        // columns (emiDetails round-trips through the vehicles table now).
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
      }));

      const [driverRows]: [any[], any] = await conn.query('SELECT * FROM drivers ORDER BY name ASC');
      const drivers: Driver[] = driverRows.map((d) => ({
        id: d.id,
        name: d.name,
        phone: d.phone,
        licenseNo: d.license_number,
        status: (d.status as any) || 'available',
        createdAt: d.created_at || new Date().toISOString(),
      }));

      // 10. Trip Slips & Tyres
      // Sale master snapshot lookup — sale-derived slips re-hydrate their
      // order link (orderId/orderNumber) from the sale master (trip_slips
      // keeps ONLY the sale_id FK). Driver/party/material are FK-only (§2):
      // driver_name/party_name are not stored — the driver name joins the
      // employees master (hydrated after section 11 loads it), the party name
      // the parties master (loaded in section 3), and a sale-derived slip's
      // material resolves from the sale's items (order weight is ONE value).
      const saleNumberById = new Map(sales.map((s) => [s.id, s.saleNumber]));
      const partyNameById = new Map(parties.map((pt) => [pt.id, pt.tradeName || pt.name]));
      // First material per sale — from the ASSEMBLED sales array (each sale's
      // items are already its effective/latest stage's hydrated rows; reaching
      // into the 8b bucket maps from here would be out of scope)
      const firstMaterialBySaleId = new Map<string, string>();
      for (const s of sales) {
        const first = (s.items || []).find((li) => li.itemName);
        if (first?.itemName) firstMaterialBySaleId.set(s.id, first.itemName);
      }
      const [tripRows]: [any[], any] = await conn.query('SELECT * FROM trip_slips ORDER BY date DESC, created_at DESC');
      const tripSlips: TripSlip[] = tripRows.map((ts) => ({
        id: ts.id,
        slipNumber: ts.slip_number,
        date: ts.date,
        time: ts.time || '10:00',
        vehicleId: ts.vehicle_id || '',
        // Own-fleet rows carry NULL (plate JOINs the vehicles master); the
        // persisted plate survives only on outsourced slips (no FK master)
        vehicleNo: ts.vehicle_number || '',
        saleId: ts.sale_id || undefined,
        // Sale-derived slips surface their sale order link from the FK;
        // legacy/other linkages come from the persisted order columns
        orderId: ts.order_id || ts.sale_id || undefined,
        orderNumber: ts.order_number || (ts.sale_id && saleNumberById.get(ts.sale_id)) || undefined,
        driverId: ts.driver_id,
        tripType: (ts.trip_type as any) || 'outward',
        partyId: ts.party_id || undefined,
        partyName: (ts.party_id && partyNameById.get(ts.party_id)) || undefined,
        destination: ts.destination,
        // Sale-derived slips resolve their material from the sale items;
        // manual slips keep the operator-entered text
        materialName: (ts.sale_id && firstMaterialBySaleId.get(ts.sale_id)) || ts.material_name || undefined,
        netWeightTonnes: parseNum(ts.net_weight_tonnes),
        distanceKm: ts.distance_km ? parseNum(ts.distance_km) : undefined,
        status: (ts.status as any) || 'transit',
        fuelIssuedLiters: parseNum(ts.fuel_issued_litres),
        cashAdvanceRupees: parseNum(ts.driver_advance),
        notes: ts.notes || undefined,
        createdAt: ts.created_at,
      }));

      // TYRES RETIRED (2026-11-17) — the legacy `tyres` table is no longer
      // fetched into the sync payload; tyre serials live in inventory_units.

      // 11. Employees, Attendance, Leaves, Payments
      const [empRows]: [any[], any] = await conn.query('SELECT * FROM employees ORDER BY name ASC');
      const employees: Employee[] = empRows.map((e) => ({
        id: e.id,
        name: e.name,
        role: (e.designation as any) || 'other',
        phone: e.phone,
        email: e.email || undefined,
        joiningDate: e.date_of_joining,
        salaryBase: parseNum(e.base_salary) || parseNum(e.daily_wage_rate),
        salaryType: (e.salary_type as any) || 'monthly',
        status: (e.status as any) || 'active',
        // DONE-BY AUDIT (2026-11-21)
        createdById: e.created_by_id || undefined,
        updatedById: e.updated_by_id || undefined,
        bankAccountNo: (parseJsonField(e.bank_details, {}) as any).accountNumber || undefined,
        bankIFSC: (parseJsonField(e.bank_details, {}) as any).ifscCode || undefined,
        upiAddress: e.upi_address || undefined,
        nameOnAccount: e.name_on_account || undefined,
        defaultInTime: e.default_in_time || undefined,
        defaultOutTime: e.default_out_time || undefined,
        openingBalance: parseNum(e.opening_balance),
        createdAt: e.created_at,
      }));

      const [attRows]: [any[], any] = await conn.query('SELECT * FROM attendance ORDER BY date DESC');
      // employee_name resolved from the just-fetched employees list (the
      // attendance table no longer stores it)
      const empNameById = new Map(employees.map((e) => [e.id, e.name]));
      // Trip slip driver names (FK-only — driver_name is not a column):
      // resolved here now that the employees master has loaded
      for (const ts of tripSlips) {
        if (ts.driverId) ts.driverName = empNameById.get(ts.driverId) || undefined;
      }
      const attendance: EmployeeAttendance[] = attRows.map((a) => ({
        id: a.id,
        employeeId: a.employee_id,
        employeeName: empNameById.get(a.employee_id) || '',
        date: a.date,
        status: (a.status as any) || 'present',
        checkInTime: a.in_time || undefined,
        checkOutTime: a.out_time || undefined,
        totalHoursWorked: parseNum(a.work_hours),
        notes: a.notes || undefined,
        createdAt: a.created_at,
        updatedAt: a.updated_at,
        // DONE-BY AUDIT (2026-11-21)
        createdById: a.created_by_id || undefined,
        updatedById: a.updated_by_id || undefined,
      }));

      const [leaveRows]: [any[], any] = await conn.query('SELECT * FROM leaves ORDER BY start_date DESC');
      const leaves: EmployeeLeave[] = leaveRows.map((l) => ({
        id: l.id,
        employeeId: l.employee_id,
        employeeName: l.employee_name,
        leaveType: (l.leave_type as any) || 'casual',
        startDate: l.start_date,
        endDate: l.end_date,
        totalDays: parseNum(l.total_days, 1),
        reason: l.reason || '',
        status: (l.status as any) || 'approved',
        createdAt: l.created_at || new Date().toISOString(),
        // DONE-BY AUDIT (2026-11-21)
        createdById: l.created_by_id || undefined,
        updatedById: l.updated_by_id || undefined,
      }));

      const [payRows]: [any[], any] = await conn.query(
        `SELECT ep.*, e.name AS employee_name, a.name AS account_name
         FROM employee_payments ep
         LEFT JOIN employees e ON e.id = ep.employee_id
         LEFT JOIN cash_bank_accounts a ON a.id = ep.account_id
         ORDER BY ep.created_at DESC`
      );
      const employeePayments: EmployeePayment[] = payRows.map((p) => ({
        id: p.id,
        employeeId: p.employee_id,
        employeeName: p.employee_name || undefined,
        date: p.date,
        type: (p.type as any) || 'salary',
        amount: parseNum(p.amount),
        paymentMode: (p.payment_mode as any) || 'bank_transfer',
        accountId: p.account_id || undefined,
        accountName: p.account_name || undefined,
        referenceNo: p.reference_no || undefined,
        notes: p.notes || undefined,
        monthYear: p.month_year || undefined,
      }));

      // 11b. Employee Ledger — FK-only rows; employee name JOINs from the master
      const [eltRows]: [any[], any] = await conn.query(
        `SELECT t.*, e.name AS employee_name, a.name AS account_name
         FROM employee_ledger_transactions t
         LEFT JOIN employees e ON e.id = t.employee_id
         LEFT JOIN cash_bank_accounts a ON a.id = t.account_id
         ORDER BY t.created_at DESC`
      );
      const employeeLedgerTransactions: EmployeeLedgerTransaction[] = eltRows.map((t: any) => ({
        id: t.id,
        employeeId: t.employee_id,
        employeeName: t.employee_name || undefined,
        date: t.date,
        type: (t.type as any) || 'add_balance',
        amount: parseNum(t.amount),
        reason: t.reason || '',
        accountId: t.account_id || undefined,
        accountName: t.account_name || undefined,
        direction: (t.direction as any) || undefined,
        intent: (t.intent as any) || undefined,
        source: (t.source as any) || 'manual',
        notes: t.notes || undefined,
        createdAt: t.created_at,
        // DONE-BY AUDIT (2026-11-21)
        createdById: t.created_by_id || undefined,
        updatedById: t.updated_by_id || undefined,
      }));

      // 12. Cash & Bank Management
      let accounts: CashBankAccount[] = [];
      try {
        const [accRows]: [any[], any] = await conn.query('SELECT * FROM cash_bank_accounts ORDER BY is_default DESC, name ASC');
        accounts = accRows.map((a) => ({
          id: a.id,
          name: a.name,
          type: a.type,
          accountNumber: a.account_number || undefined,
          ifscCode: a.ifsc_code || undefined,
          bankName: a.bank_name || undefined,
          openingBalance: parseNum(a.opening_balance),
          currentBalance: parseNum(a.current_balance),
          asOfDate: a.as_of_date || '2026-04-01',
          notes: a.notes || undefined,
          isDefault: Boolean(a.is_default),
          isActive: Boolean(a.is_active),
          createdAt: a.created_at,
          updatedAt: a.updated_at || a.created_at,
          // DONE-BY AUDIT (2026-11-21)
          createdById: a.created_by_id || undefined,
          updatedById: a.updated_by_id || undefined,
        }));
      } catch (accErr: any) {
        console.warn('[Azure MySQL] Notice querying cash_bank_accounts:', accErr.message);
      }

      let transfers: InternalTransfer[] = [];
      try {
        // Names are resolved with JOINs against the account master so account
        // renames propagate to every transfer display (Golden Rule §2).
        const [trfRows]: [any[], any] = await conn.query(
          `SELECT tr.*, fa.name AS from_account_display, ta.name AS to_account_display
           FROM internal_transfers tr
           LEFT JOIN cash_bank_accounts fa ON fa.id = tr.from_account_id
           LEFT JOIN cash_bank_accounts ta ON ta.id = tr.to_account_id
           ORDER BY tr.date DESC, tr.created_at DESC`
        );
        transfers = trfRows.map((tr) => ({
          id: tr.id,
          transferNumber: tr.transfer_number,
          date: tr.date,
          fromAccountId: tr.from_account_id,
          fromAccountName: tr.from_account_display || undefined,
          toAccountId: tr.to_account_id,
          toAccountName: tr.to_account_display || undefined,
          transferType: tr.transfer_type,
          amount: parseNum(tr.amount),
          referenceNumber: tr.reference_number || undefined,
          notes: tr.notes || undefined,
          createdAt: tr.created_at,
          // DONE-BY AUDIT (2026-11-21)
          createdById: tr.created_by_id || undefined,
          updatedById: tr.updated_by_id || undefined,
        }));
      } catch (trfErr: any) {
        console.warn('[Azure MySQL] Notice querying internal_transfers:', trfErr.message);
      }

      let adjustments: AccountAdjustment[] = [];
      try {
        // Account name/type resolved with JOINs (Golden Rule §2).
        const [adjRows]: [any[], any] = await conn.query(
          `SELECT aj.*, acc.name AS account_display, acc.type AS account_type_display
           FROM account_adjustments aj
           LEFT JOIN cash_bank_accounts acc ON acc.id = aj.account_id
           ORDER BY aj.date DESC, aj.created_at DESC`
        );
        adjustments = adjRows.map((ad) => ({
          id: ad.id,
          adjustmentNumber: ad.adjustment_number,
          accountId: ad.account_id,
          accountName: ad.account_display || undefined,
          accountType: ad.account_type_display || undefined,
          date: ad.date,
          type: ad.type,
          amount: parseNum(ad.amount),
          previousBalance: parseNum(ad.previous_balance),
          newBalance: parseNum(ad.new_balance),
          reason: ad.reason,
          referenceNumber: ad.reference_number || undefined,
          notes: ad.notes || undefined,
          createdAt: ad.created_at,
          // DONE-BY AUDIT (2026-11-21)
          createdById: ad.created_by_id || undefined,
          updatedById: ad.updated_by_id || undefined,
        }));
      } catch (adjErr: any) {
        console.warn('[Azure MySQL] Notice querying account_adjustments:', adjErr.message);
      }

      // 12b. Item Stock Adjustments (STK-ADJ vouchers) — names via JOIN, FKs only in storage
      let stockAdjustments: ItemStockAdjustment[] = [];
      try {
        const [isaRows]: [any[], any] = await conn.query(`
          SELECT a.*, i.name AS item_name, i.code AS item_code,
                 u.code AS item_unit_display, u.name AS item_unit_name,
                 COALESCE(loc.name) AS location_display
          FROM item_stock_adjustments a
          LEFT JOIN items i ON i.id = a.item_id
          LEFT JOIN item_units u ON u.id = i.unit_id
          LEFT JOIN item_locations loc ON loc.id = a.location_id
          ORDER BY a.created_at DESC, a.adjustment_date DESC
        `);
        stockAdjustments = (isaRows || []).map((a) => ({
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
          referenceNumber: a.reference_number || undefined,
          notes: a.notes || undefined,
          createdAt: a.created_at,
          // DONE-BY AUDIT (2026-11-21)
          createdById: a.created_by_id || undefined,
          updatedById: a.updated_by_id || undefined,
        }));
      } catch (isaErr: any) {
        console.warn('[Azure MySQL] Notice querying item_stock_adjustments:', isaErr.message);
      }

      // 13. Audit Logs
      const [audRows]: [any[], any] = await conn.query('SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT 200');
      const auditLogs: AuditLog[] = audRows.map((aud) => ({
        id: aud.id,
        timestamp: aud.timestamp,
        userId: aud.user_id || undefined,
        userName: aud.user_name || undefined,
        action: aud.action,
        entity: aud.entity,
        entityId: aud.entity_id || undefined,
        details: aud.details,
      }));

      // Documents + order mapping tables (S3 upload records + pure FK joins)
      const [documentRows]: any[] = await conn.query(
        'SELECT * FROM documents ORDER BY created_at DESC'
      );
      const documents: AppDocument[] = (documentRows || []).map((d: any) => ({
        id: d.id,
        fileName: d.file_name || d.name,
        documentName: d.document_name || undefined,
        s3Key: d.s3_key,
        url: d.url,
        contentType: d.content_type || undefined,
        sizeBytes: Number(d.size_bytes) || 0,
        uploadedById: d.uploaded_by_id || undefined,
        status: (d.status as DocumentStatus) || 'active',
        createdAt: d.created_at,
      }));
      const [saleDocRows]: any[] = await conn.query(
        'SELECT * FROM sale_order_documents ORDER BY created_at ASC'
      );
      const saleOrderDocuments: SaleOrderDocumentLink[] = (saleDocRows || []).map((l: any) => ({
        id: l.id,
        saleId: l.sale_id,
        documentId: l.document_id,
        createdAt: l.created_at,
      }));
      const [purchaseDocRows]: any[] = await conn.query(
        'SELECT * FROM purchase_order_documents ORDER BY created_at ASC'
      );
      const purchaseOrderDocuments: PurchaseOrderDocumentLink[] = (purchaseDocRows || []).map((l: any) => ({
        id: l.id,
        purchaseId: l.purchase_id,
        documentId: l.document_id,
        createdAt: l.created_at,
      }));
      const [partyDocRows]: any[] = await conn.query(
        'SELECT * FROM parties_documents ORDER BY created_at ASC'
      );
      const partyDocuments: PartyDocumentLink[] = (partyDocRows || []).map((l: any) => ({
        id: l.id,
        partyId: l.party_id,
        documentId: l.document_id,
        createdAt: l.created_at,
      }));
      const [itemDocRows]: any[] = await conn.query(
        'SELECT * FROM inventory_documents ORDER BY created_at ASC'
      );
      const itemDocuments: ItemDocumentLink[] = (itemDocRows || []).map((l: any) => ({
        id: l.id,
        itemId: l.item_id,
        documentId: l.document_id,
        createdAt: l.created_at,
      }));
      const [employeeDocRows]: any[] = await conn.query(
        'SELECT * FROM employee_documents ORDER BY created_at ASC'
      );
      const employeeDocuments: EmployeeDocumentLink[] = (employeeDocRows || []).map((l: any) => ({
        id: l.id,
        employeeId: l.employee_id,
        documentId: l.document_id,
        createdAt: l.created_at,
      }));
      const [vehicleDocRows]: any[] = await conn.query(
        'SELECT * FROM vehicle_documents ORDER BY created_at ASC'
      );
      const vehicleDocuments: VehicleDocumentLink[] = (vehicleDocRows || []).map((l: any) => ({
        id: l.id,
        vehicleId: l.vehicle_id,
        documentId: l.document_id,
        createdAt: l.created_at,
      }));

      // 10a-iv. Vehicle EMI ledger — posted monthly installments (auto cron
      // rows land here too, debiting the linked cash/bank account).
      const [vehEmiRows]: any[] = await conn.query(
        'SELECT * FROM vehicle_emi_entries ORDER BY date ASC'
      );
      const vehicleEmiEntries: VehicleEmiEntry[] = (vehEmiRows || []).map((e: any) => ({
        id: e.id,
        vehicleId: e.vehicle_id,
        accountId: e.account_id,
        date: e.date,
        amount: parseNum(e.amount),
        source: (e.source as any) || 'auto',
        notes: e.notes || undefined,
        createdAt: e.created_at || new Date().toISOString(),
        // DONE-BY AUDIT (2026-11-21): manual rows carry the recording operator
        createdById: e.created_by_id || undefined,
        updatedById: e.updated_by_id || undefined,
      }));

      // 10a-v. Vehicle expense log — generic + diesel entries (FK-only; the
      // vehicle number and account name JOIN their masters at read time).
      const [vehExpenseRows]: any[] = await conn.query(
        'SELECT * FROM vehicle_expense_entries ORDER BY date ASC'
      );
      const vehicleExpenseEntries: VehicleExpenseEntry[] = (vehExpenseRows || []).map((e: any) => ({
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
        createdAt: e.created_at || new Date().toISOString(),
        // DONE-BY AUDIT (2026-11-21)
        createdById: e.created_by_id || undefined,
        updatedById: e.updated_by_id || undefined,
      }));
      const [expenseDocRows]: any[] = await conn.query(
        'SELECT * FROM vehicle_expense_documents ORDER BY created_at ASC'
      );
      const expenseDocuments: ExpenseDocumentLink[] = (expenseDocRows || []).map((l: any) => ({
        id: l.id,
        expenseId: l.expense_id,
        documentId: l.document_id,
        createdAt: l.created_at,
      }));

      if (!settings) {
        return null;
      }

      // APP DEFAULTS — the generic key/value store (diesel_rate = '99.8' …)
      let appDefaults: AppDefault[] = [];
      try {
        const [adRows]: any[] = await conn.query('SELECT * FROM app_defaults ORDER BY app_key ASC');
        appDefaults = (adRows || []).map((d) => ({
          key: d.app_key,
          value: d.app_value,
          updatedAt: d.updated_at || new Date().toISOString(),
          // DONE-BY AUDIT (2026-11-21)
          updatedById: d.updated_by_id || undefined,
        }));
      } catch (appDefErr: any) {
        console.warn('[Azure MySQL] app_defaults load skipped:', appDefErr.message);
      }

      console.log(`[Azure MySQL] Loaded live data from Azure: ${parties.length} parties, ${items.length} items, ${transactions.length} transactions, ${accounts.length} accounts, ${sales.length} sales, ${purchases.length} purchases, ${orders.length} legacy orders.`);

      return {
        version: '1.0.0',
        lastUpdated: new Date().toISOString(),
        settings,
        users,
        parties,
        items,
        transactions,
        categories,
        units,
        locations,
        subLocations,
        issues,
        issueReturns,
        issueConsumptions,
        itemScraps,
        productionBatches,
        batchMixes,
        inventoryUnits,
        inventoryUnitEvents,
        orders,
        sales,
        salesInvoices: saleInvoices,
        purchases,
        vehicles,
        drivers,
        tripSlips,
        employees,
        attendance,
        leaves,
        employeePayments,
        employeeLedgerTransactions,
        accounts,
        transfers,
        adjustments,
        stockAdjustments,
        stockMovements,
        documents,
        saleOrderDocuments,
        purchaseOrderDocuments,
        partyDocuments,
        itemDocuments,
        employeeDocuments,
        vehicleDocuments,
        vehicleEmiEntries,
        vehicleExpenseEntries,
        expenseDocuments,
        appDefaults,
        auditLogs,
      };
    } finally {
      conn.release();
    }
  } catch (err: any) {
    console.error('[Azure MySQL] Error loading all tables from MySQL:', err.message);
    return null;
  }
}

// -------------------------------------------------------------
// ASYNC LIVE WRITE HELPERS (Fire-and-forget or awaited)
// -------------------------------------------------------------

export async function liveSyncParty(party: Party, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM parties WHERE id = ?', [party.id]);
    } else {
      await pool.query(
        // INTERNAL LOCATION PARTY (2026-12-15): the flag + its location FK ride
        // the row (§2 — the location's display name JOINs at read time)
        `REPLACE INTO parties (id, name, trade_name, type, category, gstin, pan, contact_person, phone, email, address, payment_terms_days, credit_limit, opening_balance, opening_balance_type, current_balance, notes, is_internal, is_non_party, internal_location_id, is_active, created_by_id, updated_by_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          party.id,
          party.name,
          party.tradeName || null,
          party.type,
          party.category,
          party.gstin || null,
          party.pan || null,
          party.contactPerson || null,
          party.phone || '',
          party.email || null,
          JSON.stringify(party.address || {}),
          party.paymentTermsDays || 30,
          party.creditLimit || 0,
          party.openingBalance || 0,
          party.openingBalanceType || 'to_receive',
          party.currentBalance || 0,
          party.notes || null,
          (party as any).isInternal ? 1 : 0,
          (party as any).isNonParty ? 1 : 0,
          (party as any).internalLocationId || null,
          party.isActive ? 1 : 0,
          (party as any).createdById || null,
          (party as any).updatedById || null,
          party.createdAt || new Date().toISOString(),
          party.updatedAt || new Date().toISOString(),
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync party:', e.message);
  }
}

/**
 * Resolve an item_units FK from the unit code the UI already stores on the
 * item (matched case/trim-insensitively against code, then name). Returns
 * null when the unit code is not a known master unit — callers keep the
 * legacy display string in that case, and the migration reports unmatched rows.
 */
export async function resolveUnitIdByCode(unitCode?: string | null): Promise<string | null> {
  const code = (unitCode || '').trim();
  if (!code || !getMysqlPool()) return null;
  try {
    const [rows]: any = await getMysqlPool()!.query(
      `SELECT id FROM item_units
       WHERE LOWER(TRIM(code)) = LOWER(?) OR LOWER(TRIM(name)) = LOWER(?)
       LIMIT 1`,
      [code.toLowerCase(), code.toLowerCase()]
    );
    return (rows || [])[0]?.id || null;
  } catch {
    return null;
  }
}

export async function liveSyncItem(item: Item, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM item_location_mapping WHERE item_id = ?', [item.id]);
      await pool.query('DELETE FROM items WHERE id = ?', [item.id]);
    } else {
      // FK store (Golden Rule §2): no category_name / unit / location names are
      // saved on the items row — categoryId + unit_id only. The display strings
      // are resolved with JOINs at read time, and per-location stock lives ONLY
      // in item_location_mapping (written below with FKs + numeric stock).
      const unitId = await resolveUnitIdByCode(item.unit);
      await pool.query(
        // DONE-BY AUDIT (2026-11-21): actor ids ride the row (§2 — names at read).
        `REPLACE INTO items (
          id, name, code, type, category_id, unit_id, hsn_sac_code,
          tax_rate_gst, sale_price, purchase_price, opening_stock, opening_stock_price,
          opening_stock_date, technical_specs, remarks, is_active, current_stock,
          min_stock_level, max_capacity, last_stock_update, movements, attributes,
          purchase_on_sale_enabled, purchase_on_sale_party_id, purchase_on_sale_rate, purchase_on_sale_gst_rate,
          created_by_id, updated_by_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
          null,
          // DYNAMIC ATTRIBUTES (serialized, 2026-11-16): the declared per-unit
          // key list (a trackable item's register schema)
          item.attributes && item.attributes.length > 0 ? JSON.stringify(item.attributes) : null,
          // PURCHASE ON SALE (2026-12-18): the fixed vendor setup (§2 — ids only)
          item.purchaseOnSaleEnabled ? 1 : 0,
          item.purchaseOnSalePartyId || null,
          item.purchaseOnSaleRate !== undefined && item.purchaseOnSaleRate !== null ? item.purchaseOnSaleRate : null,
          item.purchaseOnSaleGstRate !== undefined && item.purchaseOnSaleGstRate !== null ? item.purchaseOnSaleGstRate : null,
          (item as any).createdById || null,
          (item as any).updatedById || null,
          item.createdAt || new Date().toISOString(),
          item.updatedAt || new Date().toISOString(),
        ]
      );

      // Sync relational item_location_mapping table
      if (item.locations !== undefined) {
        const locations = item.locations || [];
        const now = new Date().toISOString();
        if (locations.length === 0) {
          await pool.query('DELETE FROM item_location_mapping WHERE item_id = ?', [item.id]);
        } else {
          const locIds = locations.map((l) => l.locationId || `loc-${l.locationName.toLowerCase().replace(/[^a-z0-9]/g, '-')}`);
          const placeholders = locIds.map(() => '?').join(',');
          await pool.query(
            `DELETE FROM item_location_mapping WHERE item_id = ? AND location_id NOT IN (${placeholders})`,
            [item.id, ...locIds]
          );
          for (const l of locations) {
            const locId = l.locationId || `loc-${l.locationName.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
            const mappingId = `ilm-${item.id}-${locId}`;
            await pool.query(
              `REPLACE INTO item_location_mapping (
                id, item_id, location_id, max_capacity, opening_stock, current_stock, min_stock_level, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                mappingId,
                item.id,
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
      }
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync item:', e.message);
  }
}

export async function liveSyncTransaction(txn: Transaction, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM transactions WHERE id = ?', [txn.id]);
    } else {
      await pool.query(
        // FKs only (Golden Rule §2): no party_name/account_name copies stored.
        // DONE-BY AUDIT (2026-11-21): actor ids ride the row (created_by_id is
        // untouched by a re-run — REPLACE overwrites it, but the id comes from
        // the sandbox which preserves the original booking user).
        `REPLACE INTO transactions (id, voucher_number, date, account_id, type, party_id, non_party_name, amount, payment_mode, reference_number, material_or_service, quantity_tonnes, description, status, due_date, created_by_id, updated_by_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          txn.id,
          txn.voucherNumber,
          txn.date,
          txn.accountId || null,
          txn.type,
          txn.partyId,
          // NON-PARTY receipt (2026-12-18): the typed bill-to snapshot rides
          // the party-less voucher (§2 — no master to JOIN)
          (txn as any).nonPartyName || null,
          txn.amount,
          txn.paymentMode || null,
          txn.referenceNumber || null,
          txn.materialOrService || null,
          txn.quantityTonnes || null,
          txn.description,
          txn.status || 'paid',
          txn.dueDate || null,
          (txn as any).createdById || null,
          (txn as any).updatedById || null,
          txn.createdAt || new Date().toISOString(),
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync transaction:', e.message);
  }
}

export async function liveSyncOrder(order: Order, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM orders WHERE id = ?', [order.id]);
    } else {
      await pool.query(
        `REPLACE INTO orders (id, order_number, type, party_id, party_name, date, stage, status, items, tax_rate_gst, tax_amount, total_amount, notes, vehicle_no, driver_name, transport_charges, payment_mode, account_id, account_name, payment_status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          order.id,
          order.orderNumber,
          order.type || 'sales',
          order.partyId,
          order.partyName,
          order.date,
          order.stage || 'sales_order',
          order.status || 'pending',
          JSON.stringify(order.items || []),
          order.taxRateGst || 18,
          order.taxAmount || 0,
          order.totalAmount || 0,
          order.notes || null,
          order.vehicleNo || null,
          order.driverName || null,
          order.transportCharges || 0,
          order.paymentMode || 'bank_transfer',
          order.accountId || null,
          order.accountName || null,
          order.paymentStatus || 'paid',
          order.createdAt || new Date().toISOString(),
          order.updatedAt || new Date().toISOString(),
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync order:', e.message);
  }
}

// -------------------------------------------------------------
// SALES & PURCHASE — RELATIONAL ORDER MODEL (Phase 1 redesign).
// Masters + items + stage-history child tables; FKs only (Golden Rule §2) —
// party / item / unit / location display names are JOINed at read time.
// -------------------------------------------------------------

function numOr(v: any, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export async function liveSyncSale(sale: Sale, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    await pool.query(
      // DONE-BY AUDIT (2026-11-21): actor ids ride the row (§2 — names at read).
      `REPLACE INTO sales_orders (id, sale_number, party_id, non_party_name, date, status, notes, vehicle_id, driver_id, site_address, distance_km, weight_tonnes, vehicle_no, driver_name, transport_charges, freight_rate_per_tonne, freight_gst_rate, inventory_applied, cash_applied, is_invoiced, is_cancelled_rst, is_non_rst, settlement_type, settlement_account_id, payment_mode, invoice_voucher_id, settlement_voucher_id, settled_amount, settled_date, sold_to_location_id, internal_purchase_id, created_by_id, updated_by_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        sale.id,
        sale.saleNumber,
        sale.partyId,
        // NON-PARTY SALE (2026-12-18): the typed bill-to name; party_id stays
        // NULL (§2 snapshot — a name without a master, no ledger)
        (sale as any).nonPartyName || null,
        sale.date,
        sale.status || 'pending',
        sale.notes || null,
        sale.vehicleId || null,
        // DISPATCH DRIVER (2026-12-17): '' persists as an empty string (the
        // explicit "no driver" marker); undefined/null = legacy derive.
        (sale as any).driverId !== undefined && (sale as any).driverId !== null
          ? String((sale as any).driverId) === '' ? '' : (sale as any).driverId
          : null,
        sale.siteAddress || null,
        sale.distanceKm !== undefined && sale.distanceKm !== null ? sale.distanceKm : null,
        sale.weightTonnes !== undefined && sale.weightTonnes !== null ? sale.weightTonnes : null,
        sale.vehicleId ? null : (sale.vehicleNo || null), // FK-only vehicle number — typed plate for outsourced only
        sale.driverName || null,
        numOr(sale.transportCharges),
        (sale as any).freightRatePerTonne !== undefined && (sale as any).freightRatePerTonne !== null ? (sale as any).freightRatePerTonne : null,
        (sale as any).freightGstRate !== undefined && (sale as any).freightGstRate !== null ? (sale as any).freightGstRate : null,
        sale.inventoryApplied ? 1 : 0,
        sale.cashApplied ? 1 : 0,
        (sale as any).isInvoiced ? 1 : 0,
        (sale as any).isCancelledRst ? 1 : 0,
        // NON-RST SALE (2026-12-18)
        (sale as any).isNonRst ? 1 : 0,
        (sale as any).settlementType || null,
        sale.settlementAccountId || null,
        sale.paymentMode || null,
        sale.invoiceVoucherId || null,
        sale.settlementVoucherId || null,
        sale.settledAmount !== undefined && sale.settledAmount !== null ? sale.settledAmount : null,
        sale.settledDate || null,
        (sale as any).soldToLocationId || null,
        (sale as any).internalPurchaseId || null,
        (sale as any).createdById || null,
        (sale as any).updatedById || null,
        sale.createdAt || new Date().toISOString(),
        sale.updatedAt || new Date().toISOString(),
      ]
    );
    if (isDelete) {
      await pool.query('DELETE FROM sales_order_items WHERE sale_id = ?', [sale.id]);
      await pool.query('DELETE FROM sales_order_stages WHERE sale_id = ?', [sale.id]);
      await pool.query('DELETE FROM sales_orders WHERE id = ?', [sale.id]);
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync sale:', e.message);
  }
}

export async function liveSyncSaleItems(saleId: string, items: SalesOrderItem[], isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM sales_order_items WHERE sale_id = ?', [saleId]);
      return;
    }
    // Master edits regenerate line ids — remove child rows that are no longer
    // part of the current line set before replacing (no stale dup rows).
    const ids = (items || []).map((li) => li.id);
    if (ids.length === 0) {
      await pool.query('DELETE FROM sales_order_items WHERE sale_id = ?', [saleId]);
    } else {
      const ph = ids.map(() => '?').join(',');
      await pool.query(`DELETE FROM sales_order_items WHERE sale_id = ? AND id NOT IN (${ph})`, [saleId, ...ids]);
    }
    for (const li of items || []) {
      await pool.query(
        `REPLACE INTO sales_order_items (id, sale_id, sales_order_stage_id, item_id, non_inventory_name, unit_id, quantity, rate, gst_rate, location_id, item_notes, weight_tonnes, unit_ids, produce_direct, purchase_on_sale)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          li.id,
          saleId,
          li.stageId || null,
          li.itemId,
          // NON-INVENTORY LINE (2026-12-18): the typed no-ledger item name
          ((li as any).nonInventoryName || null),
          li.unitId || null,
          numOr(li.quantity),
          numOr(li.rate),
          li.gstRate ?? null,
          li.locationId || null,
          li.itemNotes || null,
          li.weightTonnes !== undefined && li.weightTonnes !== null ? numOr(li.weightTonnes) : null,
          Array.isArray(li.unitIds) && li.unitIds.length > 0 ? JSON.stringify(li.unitIds) : null,
          li.produceDirect ? 1 : 0,
          // Tri-state line toggle: true=1, false=0, null=undefined/legacy
          (li as any).purchaseOnSale === true ? 1 : ((li as any).purchaseOnSale === false ? 0 : null),
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync sale items:', e.message);
  }
}

export async function liveSyncSaleStages(saleId: string, stages: SalesOrderStage[], isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM sales_order_stages WHERE sale_id = ?', [saleId]);
      return;
    }
    for (const st of stages || []) {
      await pool.query(
        `REPLACE INTO sales_order_stages (id, sale_id, stage_type, stage_number, date, subtotal, tax_amount, total_amount, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          st.id,
          saleId,
          st.stageType,
          st.stageNumber,
          st.date,
          numOr(st.subtotal),
          numOr(st.taxAmount),
          numOr(st.totalAmount),
          st.notes || null,
          st.createdAt || new Date().toISOString(),
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync sale stages:', e.message);
  }
}

export async function liveSyncSaleInvoice(invoice: SaleInvoice, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    await pool.query(
      // DONE-BY AUDIT (2026-11-21): actor ids ride the row (§2 — names at read).
      `REPLACE INTO sales_invoices (id, invoice_number, party_id, date, notes, subtotal, tax_amount, total_amount, transport_charges, settlement_type, settlement_account_id, payment_mode, invoice_voucher_id, settlement_voucher_id, settled_amount, settled_date, cash_applied, created_by_id, updated_by_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        invoice.id,
        invoice.invoiceNumber,
        invoice.partyId,
        invoice.date,
        invoice.notes || null,
        numOr(invoice.subtotal),
        numOr(invoice.taxAmount),
        numOr(invoice.totalAmount),
        invoice.transportCharges !== undefined && invoice.transportCharges !== null ? numOr(invoice.transportCharges) : null,
        invoice.settlementType || 'credit',
        invoice.settlementAccountId || null,
        invoice.paymentMode || null,
        invoice.invoiceVoucherId || null,
        invoice.settlementVoucherId || null,
        invoice.settledAmount !== undefined && invoice.settledAmount !== null ? numOr(invoice.settledAmount) : null,
        invoice.settledDate || null,
        invoice.cashApplied ? 1 : 0,
        (invoice as any).createdById || null,
        (invoice as any).updatedById || null,
        invoice.createdAt || new Date().toISOString(),
        invoice.updatedAt || new Date().toISOString(),
      ]
    );
    if (isDelete) {
      await pool.query('DELETE FROM sales_invoice_items WHERE sales_invoice_id = ?', [invoice.id]);
      await pool.query('DELETE FROM sales_invoice_orders WHERE sales_invoice_id = ?', [invoice.id]);
      await pool.query('DELETE FROM sales_invoices WHERE id = ?', [invoice.id]);
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync consolidated sales invoice:', e.message);
  }
}

export async function liveSyncSaleInvoiceItems(invoiceId: string, items: SaleInvoiceItem[], isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    const ids = (items || []).map((li) => li.id);
    if (isDelete || ids.length === 0) {
      await pool.query('DELETE FROM sales_invoice_items WHERE sales_invoice_id = ?', [invoiceId]);
      return;
    }
    const ph = ids.map(() => '?').join(',');
    await pool.query(`DELETE FROM sales_invoice_items WHERE sales_invoice_id = ? AND id NOT IN (${ph})`, [invoiceId, ...ids]);
    for (const li of items || []) {
      await pool.query(
        `REPLACE INTO sales_invoice_items (id, sales_invoice_id, sale_id, sale_stage_id, item_id, unit_id, quantity, rate, gst_rate, location_id, item_notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          li.id,
          invoiceId,
          li.saleId,
          li.saleStageId || null,
          li.itemId,
          li.unitId || null,
          numOr(li.quantity),
          numOr(li.rate),
          li.gstRate ?? null,
          li.locationId || null,
          li.itemNotes || null,
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync consolidated sales invoice items:', e.message);
  }
}

export async function liveSyncSaleInvoiceOrders(invoiceId: string, orders: SaleInvoiceOrderLink[], isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM sales_invoice_orders WHERE sales_invoice_id = ?', [invoiceId]);
      return;
    }
    for (const lk of orders || []) {
      await pool.query(
        `REPLACE INTO sales_invoice_orders (id, sales_invoice_id, sale_id, sale_total_amount, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        [
          lk.id,
          invoiceId,
          lk.saleId,
          numOr(lk.saleTotalAmount),
          lk.createdAt || new Date().toISOString(),
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync consolidated sales invoice order links:', e.message);
  }
}

export async function liveSyncPurchase(purchase: Purchase, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    await pool.query(
      // DONE-BY AUDIT (2026-11-21): actor ids ride the row (§2 — names at read).
      // TRANSPORT MIRROR (2026-12-18): the primary internal GRN's mirrored
      // fleet-cost row (numeric snapshots of its sale — §2 exception 3).
      `REPLACE INTO purchase_orders (id, purchase_number, party_id, date, status, notes, inventory_applied, cash_applied, settlement_type, settlement_account_id, payment_mode, invoice_voucher_id, settlement_voucher_id, settled_amount, settled_date, is_internal, is_purchase_on_sale, source_sale_id, transport_charges, freight_rate_per_tonne, freight_gst_rate, weight_tonnes, distance_km, created_by_id, updated_by_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        purchase.id,
        purchase.purchaseNumber,
        purchase.partyId || null,
        purchase.date,
        purchase.status || 'pending',
        purchase.notes || null,
        purchase.inventoryApplied ? 1 : 0,
        purchase.cashApplied ? 1 : 0,
        (purchase as any).settlementType || null,
        purchase.settlementAccountId || null,
        purchase.paymentMode || null,
        purchase.invoiceVoucherId || null,
        purchase.settlementVoucherId || null,
        purchase.settledAmount !== undefined && purchase.settledAmount !== null ? purchase.settledAmount : null,
        purchase.settledDate || null,
        (purchase as any).isInternal ? 1 : 0,
        // PURCHASE ON SALE (2026-12-18): the sale-line auto-GRN flag
        (purchase as any).isPurchaseOnSale ? 1 : 0,
        (purchase as any).sourceSaleId || null,
        Number((purchase as any).transportCharges) || 0,
        (purchase as any).freightRatePerTonne !== undefined && (purchase as any).freightRatePerTonne !== null && Number((purchase as any).freightRatePerTonne) > 0 ? Number((purchase as any).freightRatePerTonne) : null,
        (purchase as any).freightGstRate !== undefined && (purchase as any).freightGstRate !== null && Number((purchase as any).freightGstRate) > 0 ? Number((purchase as any).freightGstRate) : null,
        (purchase as any).weightTonnes !== undefined && (purchase as any).weightTonnes !== null && Number((purchase as any).weightTonnes) > 0 ? Number((purchase as any).weightTonnes) : null,
        (purchase as any).distanceKm !== undefined && (purchase as any).distanceKm !== null && Number((purchase as any).distanceKm) > 0 ? Number((purchase as any).distanceKm) : null,
        (purchase as any).createdById || null,
        (purchase as any).updatedById || null,
        purchase.createdAt || new Date().toISOString(),
        purchase.updatedAt || new Date().toISOString(),
      ]
    );
    if (isDelete) {
      await pool.query('DELETE FROM purchase_order_items WHERE purchase_id = ?', [purchase.id]);
      await pool.query('DELETE FROM purchase_order_stages WHERE purchase_id = ?', [purchase.id]);
      await pool.query('DELETE FROM purchase_orders WHERE id = ?', [purchase.id]);
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync purchase:', e.message);
  }
}

export async function liveSyncPurchaseItems(purchaseId: string, items: PurchaseOrderItem[], isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM purchase_order_items WHERE purchase_id = ?', [purchaseId]);
      return;
    }
    // Master edits regenerate line ids — remove child rows that are no longer
    // part of the current line set before replacing (no stale dup rows).
    const ids = (items || []).map((li) => li.id);
    if (ids.length === 0) {
      await pool.query('DELETE FROM purchase_order_items WHERE purchase_id = ?', [purchaseId]);
    } else {
      const ph = ids.map(() => '?').join(',');
      await pool.query(`DELETE FROM purchase_order_items WHERE purchase_id = ? AND id NOT IN (${ph})`, [purchaseId, ...ids]);
    }
    for (const li of items || []) {
      await pool.query(
        `REPLACE INTO purchase_order_items (id, purchase_id, item_id, unit_id, quantity, rate, gst_rate, location_id, received_quantity, shortage_quantity, overage_quantity, item_notes, unit_entry)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          li.id,
          purchaseId,
          li.itemId,
          li.unitId || null,
          numOr(li.quantity),
          numOr(li.rate),
          li.gstRate ?? null,
          li.locationId || null,
          li.receivedQuantity ?? null,
          li.shortageQuantity ?? null,
          li.overageQuantity ?? null,
          li.itemNotes || null,
          // SERIALIZED line (2026-11-16): the ONE unit this line enters
          li.unitEntry ? JSON.stringify(li.unitEntry) : null,
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync purchase items:', e.message);
  }
}

export async function liveSyncPurchaseStages(purchaseId: string, stages: PurchaseOrderStage[], isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM purchase_order_stages WHERE purchase_id = ?', [purchaseId]);
      return;
    }
    for (const st of stages || []) {
      const details = st.rfqDetails || st.poDetails || st.receiptDetails || null;
      await pool.query(
        `REPLACE INTO purchase_order_stages (id, purchase_id, stage_type, stage_number, date, subtotal, tax_amount, total_amount, stage_details, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          st.id,
          purchaseId,
          st.stageType,
          st.stageNumber,
          st.date,
          numOr(st.subtotal),
          numOr(st.taxAmount),
          numOr(st.totalAmount),
          details ? JSON.stringify(details) : null,
          st.notes || null,
          st.createdAt || new Date().toISOString(),
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync purchase stages:', e.message);
  }
}

export async function liveSyncBatch(batch: ProductionBatchRun, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM production_batches WHERE id = ?', [batch.id]);
    } else {
      await pool.query(
        // DONE-BY AUDIT (2026-11-21): actor ids ride the row (§2 — names at read).
        `REPLACE INTO production_batches (id, batch_number, date, plant_unit, target_item_id, target_item_name, target_quantity, unit, raw_materials_consumed, batch_mix_id, output_rate, output_value, supervisor_name, mix_temperature_celsius, sale_id, sale_item_id, notes, created_by_id, updated_by_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          batch.id,
          batch.batchNumber,
          batch.date || batch.createdAt?.slice(0, 10) || new Date().toISOString().slice(0, 10),
          batch.plantUnit,
          batch.targetItemId,
          batch.targetItemName,
          batch.targetQuantity,
          batch.unit,
          JSON.stringify(batch.rawMaterialsConsumed || []),
          // Recipe ancestry FK + costing snapshots (numeric facts, §2)
          batch.batchMixId || null,
          batch.outputRate ?? null,
          batch.outputValue ?? null,
          batch.supervisorName || null,
          batch.mixTemperatureCelsius || null,
          // Produce-&-sell-directly (2026-11-16): the sale(line) FKs — a
          // sale-bound run skipped the output-lot inward by design.
          batch.saleId || null,
          batch.saleItemId || null,
          batch.notes || null,
          (batch as any).createdById || null,
          (batch as any).updatedById || null,
          batch.createdAt || new Date().toISOString(),
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync batch:', e.message);
  }
}

// ============================================================================
// BATCH MIX (RECIPE) — production feature, 2026-11-12
// The mix row stores FKs only (output_item_id etc. — Golden Rule §2); the
// ingredient child rows REPLACE wholesale on every save (each ingredient
// carries its per-item quantity OR percentage).
// ============================================================================
export async function liveSyncBatchMix(mix: BatchMix, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM batch_mix_ingredients WHERE batch_mix_id = ?', [mix.id]);
      await pool.query('DELETE FROM batch_mixes WHERE id = ?', [mix.id]);
      return;
    }
    await pool.query(
      // DONE-BY AUDIT (2026-11-21): actor ids ride the row (§2 — names at read).
      `REPLACE INTO batch_mixes (id, mix_number, name, output_item_id, basis, reference_output_qty, notes, is_active, created_by_id, updated_by_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        mix.id,
        mix.mixNumber || null,
        mix.name,
        mix.outputItemId,
        // Recipe-level basis is LEGACY (per-row sizing shipped the same day);
        // kept so old rows keep meaning. New mixes leave it unset and each
        // ingredient row carries its own basis. The column is NOT NULL — an
        // explicit NULL REJECTED the entire REPLACE (mixes silently never
        // reached MySQL and vanished on restart), so unset rows write the
        // DEFAULT and per-row rows stay authoritative on read-back.
        mix.basis || 'quantity',
        mix.referenceOutputQty ?? null,
        mix.notes || null,
        mix.isActive === false ? 0 : 1,
        (mix as any).createdById || null,
        (mix as any).updatedById || null,
        mix.createdAt,
      ]
    );
    // Ingredients: delete-then-insert wholesale (child rows are fully owned
    // by the mix — a save is a full replacement, like purchase stage rows).
    // Each row's sizing basis rides WITH the row (2026-11-12 correction).
    await pool.query('DELETE FROM batch_mix_ingredients WHERE batch_mix_id = ?', [mix.id]);
    for (const ing of mix.ingredients || []) {
      await pool.query(
        `INSERT INTO batch_mix_ingredients (id, batch_mix_id, item_id, basis, quantity, percentage)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          ing.id,
          mix.id,
          ing.itemId,
          ing.basis || 'quantity',
          ing.quantity ?? null,
          ing.percentage ?? null,
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync batch mix:', e.message);
  }
}

// ============================================================================
// TRACKABLE INVENTORY (2026-11-13) — unit register + lifecycle log
// FK-only storage; display names resolve via JOINs at read time.
// ============================================================================
export async function liveSyncInventoryUnit(unit: InventoryUnit, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM inventory_units WHERE id = ?', [unit.id]);
      return;
    }
    await pool.query(
      // DONE-BY AUDIT (2026-11-21): actor ids ride the row (§2 — names at read).
      `REPLACE INTO inventory_units (
        id, item_id, serial_number, status, location_id, vehicle_id, position,
        fit_odometer, party_id, purchase_date, purchase_cost, warranty_expiry,
        sale_id, purchase_id, unit_condition, notes, attributes, created_by_id, updated_by_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        unit.id,
        unit.itemId,
        String(unit.serialNumber || '').trim(),
        unit.status || 'in_stock',
        unit.locationId || null,
        unit.vehicleId || null,
        unit.position || null,
        unit.fitOdometer ?? null,
        unit.supplierId || null,
        unit.purchaseDate || null,
        unit.purchaseCost ?? null,
        unit.warrantyExpiry || null,
        unit.saleId || null,
        // Purchase linkage (FK to the purchase that received the unit, 2026-11-16)
        unit.purchaseId || null,
        unit.condition || null,
        unit.notes || null,
        // DYNAMIC ATTRIBUTES (serialized, 2026-11-16): values keyed by the
        // owning item's declared keys
        unit.attributes && Object.keys(unit.attributes).length > 0 ? JSON.stringify(unit.attributes) : null,
        (unit as any).createdById || null,
        (unit as any).updatedById || null,
        unit.createdAt,
        unit.updatedAt || unit.createdAt,
      ]
    );
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync inventory unit:', e.message);
  }
}

export async function liveSyncInventoryUnitEvent(event: InventoryUnitEvent, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM inventory_unit_events WHERE id = ?', [event.id]);
      return;
    }
    await pool.query(
      // DONE-BY AUDIT (2026-11-21): the movement's acting user rides the row.
      `REPLACE INTO inventory_unit_events (
        id, unit_id, date, type, notes, vehicle_id, position, odometer,
        location_id, sale_id, party_id, created_by_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        event.id,
        event.unitId,
        event.date,
        event.type,
        event.notes || null,
        event.vehicleId || null,
        event.position || null,
        event.odometer ?? null,
        event.locationId || null,
        event.saleId || null,
        event.supplierId || null,
        (event as any).createdById || null,
        event.createdAt,
      ]
    );
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync inventory unit event:', e.message);
  }
}

/** Unit removal cascades: its lifecycle log leaves with it. */
export async function liveSyncInventoryUnitEventsBulk(unitId: string) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    await pool.query('DELETE FROM inventory_unit_events WHERE unit_id = ?', [unitId]);
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to clear a unit\'s events:', e.message);
  }
}

export async function liveSyncAuditLog(log: AuditLog) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    await pool.query(
      `INSERT INTO audit_logs (id, timestamp, action, entity, entity_id, details)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        log.id,
        log.timestamp,
        log.action,
        log.entity,
        log.entityId || null,
        log.details || '',
      ]
    );
  } catch (e: any) {
    // Non-blocking
  }
}

export async function liveSyncVehicle(v: Vehicle, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM vehicles WHERE id = ?', [v.id]);
    } else {
      await pool.query(
        // DONE-BY AUDIT (2026-11-21): actor ids ride the row (§2 — names at read).
        `REPLACE INTO vehicles (id, registration_number, type, capacity_tonnes, tare_weight_kg, status, assigned_driver_id, night_driver_id, current_odometer, fuel_capacity_litres, fitness_expiry_date, insurance_expiry_date, insurance_monthly_amount, puc_expiry_date, notes, is_active, created_by_id, updated_by_id, created_at, updated_at,
          emi_has_emi, emi_financier_name, emi_loan_account_number, emi_amount, emi_due_day, emi_activated_on, emi_loan_start_date, emi_loan_end_date, emi_total_loan_amount, emi_interest_rate, emi_tenure_months, emi_paid_count, emi_account_id, emi_auto_debit_account, emi_status, emi_last_payment_date, emi_notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          v.id,
          v.vehicleNo,
          v.type,
          v.capacityTonnes || 0,
          0,
          v.status || 'available',
          v.currentDriverId || null,
          (v as any).nightDriverId || null,
          0,
          200,
          v.fitnessExpiry || null,
          v.insuranceExpiry || null,
          v.insuranceMonthlyAmount ?? null,
          null,
          v.notes || null,
          1,
          (v as any).createdById || null,
          (v as any).updatedById || null,
          v.createdAt || new Date().toISOString(),
          new Date().toISOString(),
          // EMI config (the emiDetails object persists with the vehicle row)
          v.emiDetails?.hasEmi ? 1 : 0,
          v.emiDetails?.financierName || null,
          v.emiDetails?.loanAccountNumber || null,
          v.emiDetails?.monthlyEmiAmount ?? null,
          v.emiDetails?.emiDueDay ?? null,
          v.emiDetails?.emiActivatedOn || null,
          v.emiDetails?.loanStartDate || null,
          v.emiDetails?.loanEndDate || null,
          v.emiDetails?.totalLoanAmount ?? null,
          v.emiDetails?.interestRate ?? null,
          v.emiDetails?.totalTenureMonths ?? null,
          v.emiDetails?.paidEmisCount ?? null,
          v.emiDetails?.emiAccountId || null,
          v.emiDetails?.autoDebitAccount || null,
          v.emiDetails?.status || null,
          v.emiDetails?.lastPaymentDate || null,
          v.emiDetails?.notes || null,
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync vehicle:', e.message);
  }
}

export async function liveSyncVehicleEmiEntry(entry: VehicleEmiEntry, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM vehicle_emi_entries WHERE id = ?', [entry.id]);
    } else {
      await pool.query(
        // DONE-BY AUDIT (2026-11-21): manual rows carry the operator; auto rows null.
        `REPLACE INTO vehicle_emi_entries (id, vehicle_id, account_id, date, amount, source, notes, created_by_id, updated_by_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [entry.id, entry.vehicleId, entry.accountId, entry.date, entry.amount || 0, entry.source || 'auto', entry.notes || null, (entry as any).createdById || null, (entry as any).updatedById || null, entry.createdAt || new Date().toISOString()]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync vehicle EMI entry:', e.message);
  }
}

export async function liveSyncVehicleExpenseEntry(e: VehicleExpenseEntry, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM vehicle_expense_entries WHERE id = ?', [e.id]);
    } else {
      await pool.query(
        // DONE-BY AUDIT (2026-11-21): actor ids ride the row (§2 — names at read).
        `REPLACE INTO vehicle_expense_entries (id, entry_type, vehicle_id, account_id, date, expense_type, litres, rate_per_litre, amount, diesel_item_id, diesel_location_id, notes, created_by_id, updated_by_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          e.id,
          e.entryType || 'expense',
          e.vehicleId,
          e.accountId || '',
          e.date,
          e.expenseType || null,
          e.litres ?? null,
          e.ratePerLitre ?? null,
          e.amount || 0,
          e.dieselItemId || null,
          e.dieselLocationId || null,
          e.notes || null,
          (e as any).createdById || null,
          (e as any).updatedById || null,
          e.createdAt || new Date().toISOString(),
        ]
      );
    }
  } catch (err: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync vehicle expense entry:', err.message);
  }
}

export async function liveSyncExpenseDocLink(link: ExpenseDocumentLink, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM vehicle_expense_documents WHERE id = ?', [link.id]);
    } else {
      await pool.query(
        `REPLACE INTO vehicle_expense_documents (id, expense_id, document_id, created_at) VALUES (?, ?, ?, ?)`,
        [link.id, link.expenseId, link.documentId, link.createdAt]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync vehicle expense document link:', e.message);
  }
}

export async function liveSyncDriver(d: Driver, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM drivers WHERE id = ?', [d.id]);
    } else {
      await pool.query(
        `REPLACE INTO drivers (id, name, phone, license_number, license_expiry_date, status, assigned_vehicle_id, assigned_vehicle_number, emergency_contact, address, date_of_joining, notes, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          d.id,
          d.name,
          d.phone,
          d.licenseNo,
          null,
          d.status || 'available',
          null,
          null,
          null,
          null,
          null,
          null,
          1,
          d.createdAt || new Date().toISOString(),
          new Date().toISOString(),
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync driver:', e.message);
  }
}

export async function liveSyncTripSlip(ts: TripSlip, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM trip_slips WHERE id = ?', [ts.id]);
    } else {
      await pool.query(
        `REPLACE INTO trip_slips (id, slip_number, date, time, vehicle_id, vehicle_number, sale_id, order_id, order_number, driver_id, trip_type, party_id, destination, material_item_id, material_name, gross_weight_kg, tare_weight_kg, net_weight_kg, net_weight_tonnes, start_odometer, end_odometer, distance_km, fuel_issued_litres, driver_advance, toll_charges, freight_rate_per_tonne, total_freight_amount, status, weighbridge_slip_number, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          ts.id,
          ts.slipNumber,
          ts.date,
          ts.time || null,
          ts.vehicleId || null, // FK — NULL for outsourced (typed-plate) slips
          // FK-only vehicle number (Golden Rule §2): the plate JOINs the
          // vehicles master at read for own-fleet slips; the typed plate is
          // persisted ONLY for outsourced slips (no master row to join).
          ts.vehicleId ? null : (ts.vehicleNo || null),
          ts.saleId || null,
          ts.orderId || null,
          ts.orderNumber || null,
          ts.driverId || null,
          ts.tripType || 'outward',
          ts.partyId || null,
          ts.destination,
          null, // material_item_id — slips track the material name only
          // Manual (non-order) slips keep their material text; sale-derived
          // slips resolve their material from the sale items at read — never a
          // persisted copy of a display name
          ts.saleId ? null : (ts.materialName || null),
          (ts.netWeightTonnes || 0) * 1000,
          0,
          (ts.netWeightTonnes || 0) * 1000,
          ts.netWeightTonnes || 0,
          0,
          0,
          // Planned travel distance (the sale's plan, mirrored by the
          // slip-derivation) — was hardcoded 0 here, zeroing every reload
          ts.distanceKm !== undefined && ts.distanceKm !== null ? ts.distanceKm : 0,
          ts.fuelIssuedLiters || 0,
          ts.cashAdvanceRupees || 0,
          0,
          0,
          0,
          ts.status,
          ts.slipNumber,
          ts.notes || null,
          ts.createdAt || new Date().toISOString(),
          new Date().toISOString(),
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync trip slip:', e.message);
  }
}

// TYRE STANDALONE SYNC RETIRED (2026-11-17) — liveSyncTyre removed with the
// standalone tyre table; inventory_units carry their own live sync.

export async function liveSyncEmployee(emp: Employee, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM employees WHERE id = ?', [emp.id]);
    } else {
      await pool.query(
        // DONE-BY AUDIT (2026-11-21): actor ids ride the row (§2 — names at read).
        `REPLACE INTO employees (id, employee_code, name, designation, department, phone, email, date_of_joining, salary_type, base_salary, daily_wage_rate, opening_balance, bank_details, upi_address, name_on_account, default_in_time, default_out_time, aadhar_number, pan_number, status, created_by_id, updated_by_id, emergency_contact, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          emp.id,
          emp.id,
          emp.name,
          emp.role,
          emp.role === 'driver' ? 'Logistics' : 'Operations',
          emp.phone,
          emp.email || null,
          emp.joiningDate,
          emp.salaryType,
          emp.salaryBase,
          emp.salaryType === 'daily' ? emp.salaryBase : 0,
          emp.openingBalance || 0,
          JSON.stringify({ accountNumber: emp.bankAccountNo, ifscCode: emp.bankIFSC }),
          emp.upiAddress || null,
          emp.nameOnAccount || null,
          emp.defaultInTime || null,
          emp.defaultOutTime || null,
          emp.aadhaarNo || null,
          emp.panNo || null,
          emp.status || 'active',
          (emp as any).createdById || null,
          (emp as any).updatedById || null,
          null,
          null,
          emp.createdAt || new Date().toISOString(),
          new Date().toISOString(),
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync employee:', e.message);
  }
}

export async function liveSyncAttendance(att: EmployeeAttendance, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM attendance WHERE id = ?', [att.id]);
    } else {
      await pool.query(
        // DONE-BY AUDIT (2026-11-21): actor ids ride the row (§2 — names at read).
        // OVERWRITE, not sibling rows (2026-12-03): the old REPLACE INTO (a)
        // dropped the shift column — resetting a saved row to the 'day' column
        // default so the next save's (employee, date, shift) lookup MISSED and
        // minted a duplicate — and (b) delete+reinserted by id, clobbering the
        // parallel in-route upsert. Upsert on BOTH keys (id PK and
        // uk_att_emp_date_shift) — whichever lands last MERGES, and the
        // (employee, date, shift) re-save is always an in-place UPDATE.
        `INSERT INTO attendance (id, employee_id, date, shift, status, in_time, out_time, work_hours, overtime_hours, notes, created_by_id, updated_by_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           shift=VALUES(shift),
           status=VALUES(status),
           in_time=VALUES(in_time), out_time=VALUES(out_time),
           work_hours=VALUES(work_hours), overtime_hours=VALUES(overtime_hours),
           notes=VALUES(notes),
           created_by_id=COALESCE(created_by_id, VALUES(created_by_id)),
           updated_by_id=COALESCE(VALUES(updated_by_id), updated_by_id),
           updated_at=VALUES(updated_at)`,
        [
          att.id,
          att.employeeId,
          att.date,
          att.shift || 'day',
          att.status,
          att.checkInTime || null,
          att.checkOutTime || null,
          att.totalHoursWorked || 0,
          0,
          att.notes || null,
          (att as any).createdById || null,
          (att as any).updatedById || null,
          att.createdAt || new Date().toISOString(),
          att.updatedAt || new Date().toISOString(),
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync attendance:', e.message);
  }
}

export async function liveSyncLeave(lv: EmployeeLeave, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM leaves WHERE id = ?', [lv.id]);
    } else {
      await pool.query(
        // DONE-BY AUDIT (2026-11-21): actor ids ride the row.
        `REPLACE INTO leaves (id, employee_id, employee_name, leave_type, start_date, end_date, total_days, reason, status, created_by_id, updated_by_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          lv.id,
          lv.employeeId,
          lv.employeeName,
          lv.leaveType,
          lv.startDate,
          lv.endDate,
          lv.totalDays || 1,
          lv.reason || null,
          lv.status || 'approved',
          (lv as any).createdById || null,
          (lv as any).updatedById || null,
          lv.createdAt || new Date().toISOString(),
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync leave:', e.message);
  }
}

export async function liveSyncEmployeePayment(ep: EmployeePayment, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM employee_payments WHERE id = ?', [ep.id]);
    } else {
      // employee_name is NOT persisted — the display name JOINs from the
      // employees master at read time (FK-only, Golden Rule §2)
      await pool.query(
        `REPLACE INTO employee_payments (id, employee_id, date, type, amount, payment_mode, account_id, reference_no, notes, month_year, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          ep.id,
          ep.employeeId,
          ep.date,
          ep.type,
          ep.amount,
          ep.paymentMode,
          ep.accountId || null,
          ep.referenceNo || null,
          ep.notes || null,
          ep.monthYear || null,
          ep.createdAt || new Date().toISOString(),
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync payment:', e.message);
  }
}

// Employee ledger rows: FK-only employee_id/account_id — both display names
// JOIN from their masters at read time (Golden Rule §2)
export async function liveSyncEmployeeLedgerTransaction(t: EmployeeLedgerTransaction, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM employee_ledger_transactions WHERE id = ?', [t.id]);
    } else {
      await pool.query(
        // DONE-BY AUDIT (2026-11-21): manual payroll rows carry the operator.
        `REPLACE INTO employee_ledger_transactions (id, employee_id, date, type, amount, reason, account_id, direction, intent, source, created_by_id, updated_by_id, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          t.id,
          t.employeeId,
          t.date,
          t.type,
          t.amount,
          t.reason,
          t.accountId || null,
          t.direction || null,
          (t as any).intent || null,
          t.source || 'manual',
          (t as any).createdById || null,
          (t as any).updatedById || null,
          t.notes || null,
          t.createdAt || new Date().toISOString(),
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync employee ledger transaction:', e.message);
  }
}

export async function liveSyncSettings(s: CompanySettings) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    // Single canonical row id ('default_settings' — same as the direct
    // update + snapshot-push paths, which both mint it). The historical
    // 'default' id created a second competing row that made `SELECT LIMIT 1`
    // nondeterministic; hydration now consolidates stray older rows.
    // tagline is written here too — omitting it REPLACE-deleted the value.
    await pool.query(
      // DONE-BY AUDIT (2026-11-21): the last saver's actor id rides the row.
      `REPLACE INTO company_settings (
        id, company_name, tagline, trade_name, gstin, pan, cin, email, phone, website,
        address_street, address_city, address_state, address_state_code, address_pincode,
        invoice_notes, updated_by_id, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        'default_settings',
        s.companyName,
        s.tagline || null,
        s.tradeName || null,
        s.gstin || null,
        s.pan || null,
        s.cin || null,
        s.email || null,
        s.phone || null,
        s.website || null,
        s.registeredAddress?.street || null,
        s.registeredAddress?.city || null,
        s.registeredAddress?.state || null,
        s.registeredAddress?.stateCode || null,
        s.registeredAddress?.pincode || null,
        s.invoiceNotes || '',
        // DONE-BY AUDIT (2026-11-21): the last saver's actor id
        (s as any).updatedById || null,
        new Date().toISOString(),
      ]
    );
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync settings:', e.message);
  }
}

export async function liveSyncUser(u: AppUser, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete || (u.status as any) === 'deleted') {
      await pool.query('DELETE FROM users WHERE id = ?', [u.id]);
    } else {
      await pool.query(
        `REPLACE INTO users (id, username, full_name, email, phone, password_hash, role, status, activation_code, permissions, notes, last_login, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          u.id,
          u.username,
          u.fullName || u.username,
          u.email,
          u.phone || null,
          u.passwordHash || '',
          u.role,
          u.status,
          u.activationCode || null,
          JSON.stringify(u.permissions || {}),
          u.notes || null,
          u.lastLoginAt || null,
          u.createdAt || new Date().toISOString(),
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync user:', e.message);
  }
}

/** APP DEFAULTS — upsert one key/value default (app_defaults; key = PK). */
export async function liveSyncAppDefault(d: AppDefault) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    await pool.query(
      // DONE-BY AUDIT (2026-11-21): the saver's actor id rides the row.
      `REPLACE INTO app_defaults (app_key, app_value, updated_by_id, updated_at) VALUES (?, ?, ?, ?)`,
      [d.key, d.value, (d as any).updatedById || null, d.updatedAt || new Date().toISOString()]
    );
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync app default:', e.message);
  }
}

export async function liveSyncDocument(doc: AppDocument, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM documents WHERE id = ?', [doc.id]);
    } else {
      await pool.query(
        `REPLACE INTO documents (
          id, file_name, document_name, s3_key, url, content_type, size_bytes, uploaded_by_id, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          doc.id,
          doc.fileName,
          doc.documentName || null,
          doc.s3Key,
          doc.url,
          doc.contentType || null,
          Number(doc.sizeBytes) || 0,
          doc.uploadedById || null,
          doc.status || 'active',
          doc.createdAt,
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync document:', e.message);
  }
}

export async function liveSyncSaleOrderDocLink(link: SaleOrderDocumentLink, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM sale_order_documents WHERE id = ?', [link.id]);
    } else {
      await pool.query(
        `REPLACE INTO sale_order_documents (id, sale_id, document_id, created_at) VALUES (?, ?, ?, ?)`,
        [link.id, link.saleId, link.documentId, link.createdAt]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync sale document link:', e.message);
  }
}

export async function liveSyncPurchaseOrderDocLink(link: PurchaseOrderDocumentLink, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM purchase_order_documents WHERE id = ?', [link.id]);
    } else {
      await pool.query(
        `REPLACE INTO purchase_order_documents (id, purchase_id, document_id, created_at) VALUES (?, ?, ?, ?)`,
        [link.id, link.purchaseId, link.documentId, link.createdAt]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync purchase document link:', e.message);
  }
}

export async function liveSyncPartyDocLink(link: PartyDocumentLink, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM parties_documents WHERE id = ?', [link.id]);
    } else {
      await pool.query(
        `REPLACE INTO parties_documents (id, party_id, document_id, created_at) VALUES (?, ?, ?, ?)`,
        [link.id, link.partyId, link.documentId, link.createdAt]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync party document link:', e.message);
  }
}

export async function liveSyncItemDocLink(link: ItemDocumentLink, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM inventory_documents WHERE id = ?', [link.id]);
    } else {
      await pool.query(
        `REPLACE INTO inventory_documents (id, item_id, document_id, created_at) VALUES (?, ?, ?, ?)`,
        [link.id, link.itemId, link.documentId, link.createdAt]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync item document link:', e.message);
  }
}

export async function liveSyncEmployeeDocLink(link: EmployeeDocumentLink, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM employee_documents WHERE id = ?', [link.id]);
    } else {
      await pool.query(
        `REPLACE INTO employee_documents (id, employee_id, document_id, created_at) VALUES (?, ?, ?, ?)`,
        [link.id, link.employeeId, link.documentId, link.createdAt]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync employee document link:', e.message);
  }
}

export async function liveSyncVehicleDocLink(link: VehicleDocumentLink, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM vehicle_documents WHERE id = ?', [link.id]);
    } else {
      await pool.query(
        `REPLACE INTO vehicle_documents (id, vehicle_id, document_id, created_at) VALUES (?, ?, ?, ?)`,
        [link.id, link.vehicleId, link.documentId, link.createdAt]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync vehicle document link:', e.message);
  }
}

export async function liveSyncCategory(cat: ItemCategory, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM item_categories WHERE id = ?', [cat.id]);
    } else {
      await pool.query(
        // DONE-BY AUDIT (2026-11-21): actor ids ride the row (§2 — names at read).
        `REPLACE INTO item_categories (id, name, description, type, color, created_by_id, updated_by_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [cat.id, cat.name, cat.description || null, cat.type || 'both', cat.color || null, (cat as any).createdById || null, (cat as any).updatedById || null, cat.createdAt || new Date().toISOString()]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync category:', e.message);
  }
}

export async function liveSyncUnit(unit: ItemUnit, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM item_units WHERE id = ?', [unit.id]);
    } else {
      await pool.query(
        // DONE-BY AUDIT (2026-11-21): actor ids ride the row (§2 — names at read).
        `REPLACE INTO item_units (id, code, name, allow_decimal, is_standard, created_by_id, updated_by_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [unit.id, unit.code, unit.name, unit.allowDecimal ? 1 : 0, unit.isStandard ? 1 : 0, (unit as any).createdById || null, (unit as any).updatedById || null]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync unit:', e.message);
  }
}

export async function liveSyncLocation(loc: ItemLocation, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM item_locations WHERE id = ?', [loc.id]);
    } else {
      await pool.query(
        // DONE-BY AUDIT (2026-11-21): actor ids ride the row (§2 — names at read).
        `REPLACE INTO item_locations (id, name, code, description, capacity, type, is_standard, created_by_id, updated_by_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [loc.id, loc.name, loc.code || null, loc.description || null, loc.capacity || '0', loc.type || 'yard', loc.isStandard ? 1 : 0, (loc as any).createdById || null, (loc as any).updatedById || null, loc.createdAt || new Date().toISOString()]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync location:', e.message);
  }
}

/** item_sub_locations row → ItemSubLocation (shared by the hydration and
 *  the MySQL-aware fetch in operationsService). */
export function mapSubLocationRow(r: any): ItemSubLocation {
  return {
    id: r.id,
    locationId: r.location_id,
    name: r.name,
    code: r.code || undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at || undefined,
    createdById: r.created_by_id || undefined,
    updatedById: r.updated_by_id || undefined,
  };
}

/** SUB-LOCATIONS (2026-12-16): FK + own fields only (§2). No delete path —
 *  sub-locations are add/edit only (user decision). */
export async function liveSyncSubLocation(sub: ItemSubLocation) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    await pool.query(
      `REPLACE INTO item_sub_locations (id, location_id, name, code, created_by_id, updated_by_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [sub.id, sub.locationId, sub.name, sub.code || null, sub.createdById || null, sub.updatedById || null, sub.createdAt || new Date().toISOString(), sub.updatedAt || null]
    );
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync sub-location:', e.message);
  }
}

/** item_issues row → ItemIssue (FK fields only; names hydrate at read). */
export function mapIssueRow(r: any): ItemIssue {
  return {
    id: r.id,
    issueNumber: r.issue_number,
    itemId: r.item_id,
    locationId: r.location_id,
    subLocationId: r.sub_location_id,
    quantity: Number(r.quantity) || 0,
    date: r.date,
    notes: r.notes || undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at || undefined,
    createdById: r.created_by_id || undefined,
    updatedById: r.updated_by_id || undefined,
  };
}

/** ISSUES (2026-12-16): FK + own fields only (§2). Never deleted. */
export async function liveSyncIssue(issue: ItemIssue) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    await pool.query(
      `REPLACE INTO item_issues (id, issue_number, item_id, location_id, sub_location_id, quantity, date, notes, created_by_id, updated_by_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [issue.id, issue.issueNumber, issue.itemId, issue.locationId, issue.subLocationId, Number(issue.quantity) || 0, issue.date, issue.notes || null, issue.createdById || null, issue.updatedById || null, issue.createdAt || new Date().toISOString(), issue.updatedAt || null]
    );
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync issue:', e.message);
  }
}

/** ISSUE RETURNS (2026-12-16): append-only rows (FK issue_id). */
export async function liveSyncIssueReturn(ret: ItemIssueReturn) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    await pool.query(
      `REPLACE INTO item_issue_returns (id, return_number, issue_id, quantity, date, notes, created_by_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [ret.id, ret.returnNumber, ret.issueId, Number(ret.quantity) || 0, ret.date, ret.notes || null, ret.createdById || null, ret.createdAt || new Date().toISOString()]
    );
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync issue return:', e.message);
  }
}

/** ISSUE CONSUMPTIONS (2026-12-17): append-only rows (FK issue_id) — the
 *  books-only record of issued stock marked used up (never returned). */
export async function liveSyncIssueConsumption(con: ItemIssueConsumption) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    await pool.query(
      `REPLACE INTO item_issue_consumptions (id, consumption_number, issue_id, quantity, date, notes, created_by_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [con.id, con.consumptionNumber, con.issueId, Number(con.quantity) || 0, con.date, con.notes || null, con.createdById || null, con.createdAt || new Date().toISOString()]
    );
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync issue consumption:', e.message);
  }
}

/** ISSUE SCRAPS (2026-12-17): the virtual scrap location's register (FK
 *  issue_id; mark-as-sold rides the same row's sold_* fields). */
export async function liveSyncScrapEntry(scr: ItemScrapEntry) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    await pool.query(
      `REPLACE INTO item_scrap_entries (id, scrap_number, issue_id, quantity, scrap_date, notes, sold_quantity, sold_date, sold_notes, sold_by_id, created_by_id, updated_by_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [scr.id, scr.scrapNumber, scr.issueId, Number(scr.quantity) || 0, scr.scrapDate, scr.notes || null, Number(scr.soldQuantity) || 0, scr.soldDate || null, scr.soldNotes || null, scr.soldById || null, scr.createdById || null, scr.updatedById || null, scr.createdAt || new Date().toISOString(), scr.updatedAt || null]
    );
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync scrap entry:', e.message);
  }
}

export async function liveSyncAccount(acc: CashBankAccount, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM cash_bank_accounts WHERE id = ?', [acc.id]);
    } else {
      await pool.query(
        // DONE-BY AUDIT (2026-11-21): actor ids ride the row; display names
        // JOIN from users at read time (Golden Rule §2).
        `REPLACE INTO cash_bank_accounts (id, name, type, account_number, ifsc_code, bank_name, opening_balance, current_balance, as_of_date, notes, is_default, is_active, created_by_id, updated_by_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          acc.id,
          acc.name,
          acc.type,
          acc.accountNumber || null,
          acc.ifscCode || null,
          acc.bankName || null,
          acc.openingBalance || 0,
          acc.currentBalance || 0,
          acc.asOfDate || '2026-04-01',
          acc.notes || null,
          acc.isDefault ? 1 : 0,
          acc.isActive ?? true ? 1 : 0,
          (acc as any).createdById || null,
          (acc as any).updatedById || null,
          acc.createdAt || new Date().toISOString(),
          acc.updatedAt || new Date().toISOString(),
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync account:', e.message);
  }
}

export async function liveSyncTransfer(trf: InternalTransfer, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM internal_transfers WHERE id = ?', [trf.id]);
    } else {
      // Stores account FKs only (Golden Rule, documentation §2); from/to account
      // display names are resolved with JOINs at read time so renames propagate.
      await pool.query(
        // DONE-BY AUDIT (2026-11-21): actor ids ride the row (§2 — names at read).
        `REPLACE INTO internal_transfers (id, transfer_number, date, from_account_id, to_account_id, transfer_type, amount, reference_number, notes, created_by_id, updated_by_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          trf.id,
          trf.transferNumber,
          trf.date,
          trf.fromAccountId,
          trf.toAccountId,
          trf.transferType,
          trf.amount || 0,
          trf.referenceNumber || null,
          trf.notes || null,
          (trf as any).createdById || null,
          (trf as any).updatedById || null,
          trf.createdAt || new Date().toISOString(),
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync transfer:', e.message);
  }
}

export async function liveSyncAdjustment(adj: AccountAdjustment, isDelete = false) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM account_adjustments WHERE id = ?', [adj.id]);
    } else {
      // Stores the account FK only (Golden Rule, documentation §2); account
      // display name/type are resolved with JOINs at read time so renames propagate.
      await pool.query(
        // DONE-BY AUDIT (2026-11-21): actor ids ride the row (§2 — names at read).
        `REPLACE INTO account_adjustments (id, adjustment_number, account_id, date, type, amount, previous_balance, new_balance, reason, reference_number, notes, created_by_id, updated_by_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          adj.id,
          adj.adjustmentNumber,
          adj.accountId,
          adj.date,
          adj.type,
          adj.amount || 0,
          adj.previousBalance || 0,
          adj.newBalance || 0,
          adj.reason,
          adj.referenceNumber || null,
          adj.notes || null,
          (adj as any).createdById || null,
          (adj as any).updatedById || null,
          adj.createdAt || new Date().toISOString(),
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync adjustment:', e.message);
  }
}


export async function liveSyncStockAdjustment(adj: ItemStockAdjustment, isDelete = false, locationId?: string) {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    if (isDelete) {
      await pool.query('DELETE FROM item_stock_adjustments WHERE id = ?', [adj.id]);
    } else {
      // Stores FKs only (item_id, location_id); item name/code/unit and location
      // display name are resolved with JOINs at read time so renames propagate.
      await pool.query(
        // DONE-BY AUDIT (2026-11-21): actor ids ride the row (§2 — names at read).
        `REPLACE INTO item_stock_adjustments (id, adjustment_number, item_id, location_id, from_location_id, to_location_id, adjustment_date, adjustment_type, quantity, rate, total_value, previous_stock, new_stock, reason, reference_number, notes, created_by_id, updated_by_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          adj.id,
          adj.adjustmentNumber,
          adj.itemId,
          locationId || null,
          adj.fromLocationId || null,
          adj.toLocationId || null,
          adj.date,
          adj.type,
          adj.quantity || 0,
          adj.rate || 0,
          adj.totalValue || 0,
          adj.previousStock || 0,
          adj.newStock || 0,
          adj.reason || null,
          adj.referenceNumber || null,
          adj.notes || null,
          (adj as any).createdById || null,
          (adj as any).updatedById || null,
          adj.createdAt || new Date().toISOString(),
        ]
      );
    }
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to sync stock adjustment:', e.message);
  }
}

/**
 * Appends a stock movement to the ledger and applies the delta atomically:
 *  - INSERT into stock_movements (append-only history; stores FKs only)
 *  - UPDATE items.current_stock  -> atomic in-place increment (no lost-update race)
 *  - UPDATE item_location_mapping.current_stock -> atomic per-location increment
 * Never does a full-row REPLACE of the items row, so concurrent stock changes
 * from orders, adjustments, and production cannot overwrite each other.
 * The ledger stores primary keys (item_id, location_id, party_id) — display names
 * are always resolved with JOINs at read time, so renames propagate everywhere.
 */
/**
 * Re-stamps ONE movement row's timestamps (sandbox-only repairs re-persisted
 * to MySQL: the direct-sale audit rows posted before the timestamp fix
 * carried a date-only string that displayed as the bogus "5:30 am").
 */
export async function updateStockMovementDate(id: string, date: string): Promise<void> {
  const pool = getMysqlPool();
  if (!pool) return;
  try {
    await pool.query(
      `UPDATE stock_movements SET movement_date = ?, created_at = ? WHERE id = ?`,
      [date, date, id]
    );
  } catch (e: any) {
    console.error('[Azure MySQL LiveSync] Failed to re-stamp stock movement date:', e.message);
  }
}

export async function liveSyncStockMovement(
  item: Item,
  movement: StockMovementRecord,
  locationName?: string,
  partyId?: string,
  /** applyStockDelta=false: ledger row ONLY (no items.current_stock /
   *  mapping increment). For the OPENING STOCK entry the opening qty is
   *  already baked into the item's stock (the item-row write carried it) —
   *  a delta increment would double-count it. */
  opts?: { applyStockDelta?: boolean },
) {
  const pool = getMysqlPool();
  if (!pool) return;
  const delta = Number(movement.quantity) || 0;
  try {
    // Resolve the REAL master location id up front so BOTH the ledger row and
    // the per-location mapping increment carry it (a movement without a valid
    // item_locations id is invisible to every location JOIN).
    let locId: string | undefined = movement.locationId || undefined;
    if (!locId && locationName?.trim()) {
      const [idRows]: [any[], any] = await pool.query(
        `SELECT id FROM item_locations WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1`,
        [locationName.trim()]
      );
      locId = idRows?.[0]?.id;
      if (!locId) {
        console.warn(`[Azure MySQL LiveSync] stock movement: location "${locationName}" not found in item_locations — per-location increment skipped for item ${item.id}`);
      }
    }
    // balance_after: normal movements anchor to the DB's own pre-delta
    // current_stock (authoritative). Ledger-ONLY rows (opening stock) carry
    // the movement's own balance snapshot — the item's CURRENT stock must not
    // leak into a historical row (it would read like a double-count).
    const isLedgerOnly = opts?.applyStockDelta === false;
    const balanceSql = isLedgerOnly
      ? `?`
      : `IFNULL((SELECT current_stock FROM items WHERE id = ?) + ?, ?)`;
    const balanceFallback = movement.balanceAfter !== undefined && movement.balanceAfter !== null
      ? Number(movement.balanceAfter)
      : null;
    const balanceParams = isLedgerOnly
      ? [balanceFallback]
      : [item.id, delta, balanceFallback];
    await pool.query(
      `INSERT INTO stock_movements (
        id, item_id, location_id, movement_type, quantity,
        balance_after, rate, movement_value, valuation_rate_after,
        reference_type, reference_number, reference_id, party_id, notes, movement_date, created_at,
        created_by_id
      ) VALUES (?, ?, ?, ?, ?,
        ${balanceSql},
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?)`,
      [
        movement.id,
        item.id,
        locId || null,
        movement.type,
        delta,
        ...balanceParams,
        movement.rate !== undefined && movement.rate !== null ? Number(movement.rate) : null,
        movement.movementValue !== undefined && movement.movementValue !== null ? Number(movement.movementValue) : null,
        movement.valuationRateAfter !== undefined && movement.valuationRateAfter !== null ? Number(movement.valuationRateAfter) : null,
        movement.referenceType || null,
        movement.referenceNumber || null,
        movement.referenceId || null,
        movement.partyId || null,
        movement.notes || null,
        movement.date,
        movement.date,
        // DONE-BY AUDIT (2026-11-27): engine/backfill rows stay NULL — only
        // user-action callers thread an actorId.
        (movement.createdById as any) || null,
      ]
    );

    // Apply the stock delta ONLY when asked (the opening-stock ledger entry
    // skips this entirely — its qty already lives on the item row).
    if (opts?.applyStockDelta === false) return;

    // Atomic item-level stock increment (single statement, race-safe)
    const [updateRes]: any = await pool.query(
      `UPDATE items SET current_stock = current_stock + ?, last_stock_update = ?, updated_at = ? WHERE id = ?`,
      [delta, item.lastStockUpdate || new Date().toISOString(), item.updatedAt || new Date().toISOString(), item.id]
    );

    // Row missing (item created in-memory but its create REPLACE hasn't landed yet):
    // fall back to a full-row write carrying the already-incremented memory state.
    if (!updateRes.affectedRows) {
      console.warn(`[Azure MySQL LiveSync] stock movement: items row ${item.id} missing, falling back to liveSyncItem REPLACE`);
      await liveSyncItem(item);
    }

    // Atomic per-location increment — HARDENED (2026-11-13): a movement's
    // delta must NEVER silently miss item_location_mapping (that froze the
    // per-location qty while the ledger row still showed the movement).
    // Increment the existing row; when the row is MISSING, CREATE it
    //      carrying the delta (negative allowed — the project permits
    //      negative stock; the item total already applied the delta).
    if (locId) {
      const now = new Date().toISOString();
      const [locRes]: any = await pool.query(
        `UPDATE item_location_mapping SET current_stock = current_stock + ?, updated_at = ? WHERE item_id = ? AND location_id = ?`,
        [delta, now, item.id, locId]
      );
      if (!locRes.affectedRows) {
        // Mapping row absent under the real id — clean this item's PHANTOM
        // mapping rows first (location_id not in the master: legacy slug-era
        // writes that can never JOIN to a name and never receive updates),
        // then insert the real-id row with the delta so the per-location qty
        // is never left behind.
        await pool.query(
          `DELETE FROM item_location_mapping
           WHERE item_id = ? AND location_id NOT IN (SELECT id FROM item_locations)`,
          [item.id]
        );
        const [insRes]: any = await pool.query(
          `INSERT IGNORE INTO item_location_mapping (id, item_id, location_id, opening_stock, current_stock, min_stock_level, created_at, updated_at)
           VALUES (?, ?, ?, 0, ?, 0, ?, ?)`,
          [`ilm-${item.id}-${locId}`, item.id, locId, delta, now, now]
        );
        if (!insRes.affectedRows) {
          console.warn(`[Azure MySQL LiveSync] stock movement: mapping row for item ${item.id} @ ${locId} could not be created — per-location qty unchanged`);
        }
      }
    }
  } catch (e: any) {
    // NEVER lose a stock effect silently: if the ledger insert fails (missing
    // column / table shape drift), fall back to writing the full item row so
    // the stock level and movement history remain visible, and surface it loudly.
    console.error('[Azure MySQL LiveSync] Failed to record stock movement:', e.message);
    if (!isMysqlConfigured()) return;
    try {
      console.warn('[Azure MySQL LiveSync] Falling back to liveSyncItem full-row write for item', item.id);
      await liveSyncItem(item);
    } catch (fallbackErr: any) {
      console.error('[Azure MySQL LiveSync] Stock movement fallback ALSO failed:', fallbackErr.message);
    }
  }
}
