export type PartyType = 'vendor' | 'customer' | 'transporter' | 'both';

export type PartyCategory =
  | 'Bitumen & Emulsion'
  | 'Stone Aggregates & GSB'
  | 'Cement & Flyash'
  | 'Fuel, Diesel & Oils'
  | 'Machinery, Spares & Maintenance'
  | 'Road Contracting Client'
  | 'Govt Dept (NHAI/PWD/MSRDC)'
  | 'Private Developer'
  | 'Transporter & Logistics'
  | 'General Supplies'
  /** INTERNAL TRANSFER counterpart (2026-12-15): the one auto party per stock
   *  location that represents the location as a customer/vendor in the books
   *  whenever a sale is done to a location (the location buys via GRN). */
  | 'Internal Location';

/** INTERNAL LOCATION PARTY test — every business picker / directory filters
 *  these out; they exist only as the customer/vendor face of a stock location
 *  in sale-to-location transfers (and their auto GRNs). */
export const isInternalParty = (party?: Party | null): boolean => Boolean(party?.isInternal);

export interface Address {
  street: string;
  city: string;
  state: string;
  stateCode: string;
  pincode: string;
}

export interface Party {
  id: string;
  name: string;
  tradeName?: string;
  type: PartyType;
  category: PartyCategory;
  gstin?: string;
  pan?: string;
  contactPerson: string;
  phone: string;
  email?: string;
  address: Address;
  paymentTermsDays: number;
  creditLimit: number;
  openingBalance: number;
  openingBalanceType: 'to_pay' | 'to_receive'; // 'to_pay' = Payable (credit), 'to_receive' = Receivable (debit)
  currentBalance: number; // positive = we will receive (Receivable), negative = we have to pay (Payable)
  notes?: string;
  isActive: boolean;
  /** INTERNAL LOCATION PARTY (2026-12-15): the flag-marked party that stands
   *  for one stock location in the books (sales done to a location + the auto
   *  GRN of that transfer). Internal parties never appear in normal pickers
   *  or the party directory; their balance nets to ~zero (receivable vs
   *  payable mirror vouchers). */
  isInternal?: boolean;
  /** NON-PARTY HOLDER (2026-12-18): a hidden party minted ONE PER non-party
   *  sale, named with the typed bill-to name — it exists only so the sale's
   *  partyId FK resolves a name on every screen (fleet, movements, vouchers,
   *  documents). Never listed anywhere: no directory, no picker, no count. */
  isNonParty?: boolean;
  /** FK item_locations — the location this internal party represents (null on
   *  normal parties). Golden Rule §2: the location's display name is JOINed
   *  at read time; the party's own name is kept in step on location rename. */
  internalLocationId?: string;
  createdAt: string;
  updatedAt: string;
  // DONE-BY AUDIT (2026-11-21): FKs only (Golden Rule §2) — the acting user's
  // id, stamped server-side from the session (clients cannot fake it). The
  // display name (createdByName/updatedByName) is resolved live from the
  // users master at read time; blank when the user is later deleted.
  createdById?: string;
  updatedById?: string;
  // Hydrated read-time view fields (never persisted)
  createdByName?: string;
  updatedByName?: string;
}

export type VoucherType = 
  | 'sale_invoice'
  | 'purchase_bill'
  | 'payment_in'   // Received from Customer
  | 'payment_out'  // Paid to Vendor/Transporter
  | 'debit_note'
  | 'credit_note';

export type ItemType = 'product' | 'service' | 'asset';

/**
 * TRACKABLE INVENTORY UNIT (2026-11-13) — one row per PHYSICAL unit of an
 * `asset`-type item (a tyre, a battery, a paver machine). The asset item is
 * the catalog header (serial-register of its units below); units themselves
 * carry every fact. GOLDEN RULE §2: references are FKs only (item_id,
 * location_id, vehicle_id, party_id / supplier, sale_id) — display strings
 * (itemName, vehicleNo, supplierName, locationName) are JOINed at read time.
 * Aggregate stock NEVER applies to asset items: the register IS the count
 * (COUNT units WHERE status = 'in_stock'), computed by JOIN.
 */
export type InventoryUnitStatus = 'in_stock' | 'deployed' | 'maintenance' | 'sold' | 'scrapped';

/**
 * USER-DEFINED ATTRIBUTE KEY (serialized inventory, 2026-11-16): a serialized
 * item (tyre, battery, machinery...) declares WHICH per-unit fields exist on
 * its register. Fixed facts stay columns (serial, supplier, purchase date,
 * cost); everything else is a key the item creator adds — each key is typed
 * (text/number/date/select) and optionally required per unit entry.
 */
export interface ItemAttributeKey {
  key: string; // stable slug — the unit's attribute map key
  label: string; // form + column header label
  type: 'text' | 'number' | 'date' | 'select';
  options?: string[]; // select only — the pick-list values
  required?: boolean; // mandatory when adding/editing a unit entry
}

export interface InventoryUnit {
  id: string;
  itemId: string; // FK items (type 'asset' only)
  serialNumber: string; // unique within the item master (per-item scope)
  status: InventoryUnitStatus; // lifecycle: entered → deployed/maintenance → sold|scrapped
  // Storage / deployment context (FKs; at most one active context per status)
  locationId?: string; // FK item_locations — where it sits when in stock
  vehicleId?: string; // FK vehicles — mounted/serviced by (deployed units)
  position?: string; // mount position: FL / FR / RL / RR / spare / cab-wiper...
  fitOdometer?: number; // vehicle odometer at fitment (numeric snapshot)
  // Procurement facts (numeric snapshots per documentation §2)
  supplierId?: string; // FK parties
  purchaseDate?: string;
  purchaseCost?: number;
  warrantyExpiry?: string;
  // USER-DEFINED ATTRIBUTES (2026-11-16): values keyed by the owning item's
  // declared ItemAttributeKey list (tyre → brand/size, battery → volts...)
  attributes?: Record<string, string | number>;
  // Purchase linkage (FK to the purchase that received this unit; 2026-11-16)
  purchaseId?: string;
  // Sale linkage (FK sales) — set when the unit leaves via the sale ladder
  saleId?: string;
  // Condition + narrative
  condition?: 'excellent' | 'good' | 'worn' | 'damaged';
  notes?: string;
  createdAt: string;
  updatedAt?: string;
  // DONE-BY AUDIT (2026-11-21): mirrors Party.createdById (server-stamped
  // session id); name resolved live from the users master at read time.
  createdById?: string;
  updatedById?: string;
  // Hydrated read-time view fields (never persisted)
  createdByName?: string;
  updatedByName?: string;

  // Display copies — JOIN-resolved at read time, display-only, never
  // authoritative (Golden Rule §2: renames propagate on every read).
  itemName?: string;
  itemCode?: string;
  locationName?: string;
  vehicleNo?: string;
  supplierName?: string;
  saleNumber?: string;
}

/**
 * 12-TYRE DUMPER FITMENT LAYOUT (client directive, 2026-11-17) — tyre units
 * fitted on a fleet vehicle always carry ONE of these wheel positions:
 * FL/FR at the front axle, then L1–L5 / R1–R5 down the five rear axles.
 * Only tyres are position-aware — every other trackable unit may ride a
 * vehicle but never a position.
 */
export const TYRE_POSITIONS = ['FL', 'FR', 'L1', 'R1', 'L2', 'R2', 'L3', 'R3', 'L4', 'R4', 'L5', 'R5'] as const;
export type TyrePosition = (typeof TYRE_POSITIONS)[number];

/** Human labels for the 12 dumper positions (dropdowns + tooltips). */
export const TYRE_POSITION_LABELS: Record<TyrePosition, string> = {
  FL: 'Front-Left (FL)',
  FR: 'Front-Right (FR)',
  L1: 'Axle 1 — Left (L1)',
  R1: 'Axle 1 — Right (R1)',
  L2: 'Axle 2 — Left (L2)',
  R2: 'Axle 2 — Right (R2)',
  L3: 'Axle 3 — Left (L3)',
  R3: 'Axle 3 — Right (R3)',
  L4: 'Axle 4 — Left (L4)',
  R4: 'Axle 4 — Right (R4)',
  L5: 'Axle 5 — Left (L5)',
  R5: 'Axle 5 — Right (R5)',
};

/**
 * True when an ITEM MASTER is a tyre item — the client directive (2026-11-17):
 * an asset item whose NAME carries the word "Tyre"/"Tyres" owns position-aware
 * serial units. Word-boundary match so "Tyre Tube 10x20" qualifies while
 * "Tyrecor 500" does not.
 */
export const isTyreItemName = (name?: string): boolean => /\btyres?\b/i.test(name || '');

/**
 * True when an ITEM MASTER is the diesel stock item — the fleet-directive
 * (2026-11-17): diesel fuel fills are ALWAYS issued from the inventory item
 * (its per-location stock), never entered directly. Word-boundary match, same
 * convention as tyres.
 */
export const isDieselItemName = (name?: string): boolean => /\bdiesel\b/i.test(name || '');

/** Append-only lifecycle log for a unit (mirrors the movements ledger). */
export type InventoryUnitEventType = 'entered' | 'deployed' | 'returned' | 'maintenance' | 'scrapped' | 'unscrapped' | 'sold' | 'restored';

export interface InventoryUnitEvent {
  id: string;
  unitId: string; // FK inventory_units
  date: string; // event timestamp (ISO)
  type: InventoryUnitEventType;
  notes?: string; // narrative (renames never break it)
  // Context facts as of the event (FKs + numeric snapshots)
  vehicleId?: string;
  position?: string;
  odometer?: number;
  locationId?: string;
  saleId?: string;
  supplierId?: string;
  createdAt: string;
  // DONE-BY AUDIT (2026-11-21): the operator who performed the movement
  // (server-stamped session id); name resolves live from the users master.
  createdById?: string;
  // Hydrated read-time view field (never persisted)
  createdByName?: string;
}

/**
 * DONE-BY AUDIT (2026-11-21): the acting user stamped server-side on every
 * created/edited row (FK only — Golden Rule §2; the display name resolves
 * live from the users master at read time; blank if the user is deleted).
 */
export interface DoneByAudit {
  createdById?: string;
  updatedById?: string;
  // Hydrated read-time view fields (never persisted)
  createdByName?: string;
  updatedByName?: string;
}

export interface ItemCategory extends DoneByAudit {
  id: string;
  name: string;
  description?: string;
  type: 'product' | 'service' | 'both';
  color?: string;
  createdAt: string;
}

export interface ItemUnit extends DoneByAudit {
  id: string;
  code: string;
  name: string;
  allowDecimal: boolean;
  isStandard?: boolean;
}

export interface ItemLocation extends DoneByAudit {
  id: string;
  name: string;
  code?: string;
  description?: string;
  capacity?: string;
  type?: 'silo' | 'tank' | 'stockpile' | 'warehouse' | 'bin' | 'yard' | 'other';
  isStandard?: boolean;
  createdAt: string;
}

/** SUB-LOCATION (2026-12-16): a named subdivision of ONE stock location
 *  (one level deep — a sub-location never has children). Master data only:
 *  NOT referenced by stock, sales, purchases or any picker yet — it lives in
 *  its own table (item_sub_locations) so it never leaks into the location
 *  lists those features read. Add/edit only (no delete, user decision). */
export interface ItemSubLocation extends DoneByAudit {
  id: string;
  /** FK item_locations — the parent location (§2: id only, name JOINed) */
  locationId: string;
  name: string;
  code?: string;
  createdAt: string;
  updatedAt?: string;
}

/** ISSUE (2026-12-16, revised same day): moves `quantity` of a product OUT
 *  of a location's stock into one of that location's SUB-LOCATIONS. A real
 *  stock reduction: one 'issue_out' ledger row (FIFO outward) — the location
 *  shows only the remaining stock. Issued stock comes back through RETURNS
 *  (partial, logged; 'issue_return' inward to the SAME location at the rate
 *  the issue consumed). Consumed qty (2026-12-17, MARK CONSUMED — diesel
 *  burned in a generator etc.) is stock that is USED UP: it leaves the
 *  outstanding balance and can never be returned (books-only record — the
 *  location already kept the 'issue_out' at issue time, no ledger row). One
 *  entry per issued row (ISS-YYYY-NNNN). Qty is locked after issue. Never
 *  deleted. */
export interface ItemIssue extends DoneByAudit {
  id: string;
  issueNumber: string;
  itemId: string; // FK items
  locationId: string; // FK item_locations — the location the stock left
  subLocationId: string; // FK item_sub_locations — must belong to locationId
  quantity: number; // issued qty (locked after issue)
  date: string; // YYYY-MM-DD
  notes?: string;
  createdAt: string;
  updatedAt?: string;
  // Hydrated read-time view fields (§2 — never persisted)
  itemName?: string;
  itemCode?: string;
  unit?: string;
  locationName?: string;
  subLocationName?: string;
  subLocationCode?: string;
  /** Σ returns; outstanding = quantity − returnedQuantity − consumedQuantity */
  returnedQuantity?: number;
  /** Σ consumptions (2026-12-17) — used-up qty that cannot be returned */
  consumedQuantity?: number;
  /** Σ scraps (2026-12-17) — qty moved to the virtual scrap location */
  scrapQuantity?: number;
  outstandingQuantity?: number;
  status?: 'issued' | 'partly_returned' | 'returned' | 'consumed';
  returns?: ItemIssueReturn[];
  consumptions?: ItemIssueConsumption[];
  /** Σ-linked SCRAP entries (2026-12-17) — the partial scraps of this issue */
  scraps?: ItemScrapEntry[];
}

/** One RETURN of issued stock back into the issue's location (2026-12-16). */
export interface ItemIssueReturn extends DoneByAudit {
  id: string;
  returnNumber: string; // ISR-YYYY-NNNN (server-minted)
  issueId: string; // FK item_issues
  quantity: number;
  date: string;
  notes?: string;
  createdAt: string;
}

/** One MARK-CONSUMED entry (2026-12-17): issued stock that was USED UP
 *  (diesel burned in a generator, etc.) — removed from the outstanding
 *  balance forever, never returned. Books-only: no stock movement (the
 *  location already kept the 'issue_out' at issue time; the ledger row is the
 *  ISS- itself). */
export interface ItemIssueConsumption extends DoneByAudit {
  id: string;
  consumptionNumber: string; // ISC-YYYY-NNNN (server-minted)
  issueId: string; // FK item_issues
  quantity: number;
  date: string;
  notes?: string;
  createdAt: string;
}

/** One SCRAP entry (2026-12-17): issued stock moved to the VIRTUAL SCRAP
 *  location (damaged / unusable). Books-only — no stock movement; the qty
 *  leaves the issue's outstanding balance forever. The register tab lists
 *  every entry; "mark as sold" sells off the remaining scrap qty (partial
 *  allowed) — the item does NOT re-enter any stock; sold is sold. */
export interface ItemScrapEntry extends DoneByAudit {
  id: string;
  scrapNumber: string; // SCR-YYYY-NNNN (server-minted)
  issueId: string; // FK item_issues
  quantity: number; // qty in the scrap location (locked at scrap time)
  scrapDate: string; // YYYY-MM-DD
  notes?: string;
  /** Σ mark-as-sold (partial sells accumulate); remaining = quantity − soldQuantity */
  soldQuantity?: number;
  soldDate?: string; // date of the latest mark-as-sold (statutory snapshot)
  soldNotes?: string;
  /** FK users — the actor who last marked a sell (server-stamped) */
  soldById?: string;
  // Hydrated read-time view fields (§2 — never persisted)
  itemName?: string;
  itemCode?: string;
  unit?: string;
  locationName?: string;
  subLocationName?: string;
  issueNumber?: string;
  remainingQuantity?: number;
  status?: 'in_scrap' | 'partly_sold' | 'sold';
  createdAt: string;
  updatedAt?: string;
}

export interface StockMovementLog {
  id: string;
  date: string;
  type: 'purchase_inward' | 'production_output' | 'production_consumed' | 'production_consumed_reversal' | 'sale_dispatch' | 'opening' | 'reconciliation_in' | 'reconciliation_out' | 'adjustment_increase' | 'adjustment_decrease' | 'dispatch_reversal' | 'inward_reversal' | /** fleet diesel fuel-fill issue from a location's stock (2026-11-17) */ 'diesel_issue' | /** the fill's stock restoration on edit/delete (2026-11-17) */ 'diesel_issue_reversal' | /** STOCK TRANSFER (2026-11-17): leaves one location … */ 'transfer_out' | /** … and lands on another (paired, one adjustment doc) */ 'transfer_in' | /** ISSUE to a sub-location (2026-12-16) */ 'issue_out' | /** return of issued stock */ 'issue_return';
  quantity: number; // positive for additions, negative for deductions
  balanceAfter: number;
  // Actual-cost snapshots (facts-as-of-event; numeric snapshots per documentation §2):
  // rate = actual cost per unit of THIS movement (inward = the rate it entered
  // at; outward = the blended FIFO rate of what it actually consumed),
  // movementValue = the value of the quantity moved at that rate,
  // valuationRateAfter = the item's blended valuation rate after this movement.
  rate?: number;
  movementValue?: number;
  valuationRateAfter?: number;
  referenceNumber?: string;
  referenceId?: string; // FK to the source document master (sale/purchase id)
  locationId?: string; // FK to the item_locations master (resolved server-side)
  locationName?: string; // display resolved with a JOIN at read time
  sourcePartyOrBatch?: string;
  /** NON-PARTY (2026-12-18): the movement's party is a non-party sale's hidden
   *  holder — the UI prefixes the name with a Non-Party badge. */
  sourceIsNonParty?: boolean;
  notes?: string;
  // DONE-BY AUDIT (2026-11-27): the user FK the ledger row was stamped with
  // at write time; the display name is a live view of the users master
  // resolved at read time (engine/backfill rows stay unstamped).
  createdById?: string;
  createdByName?: string;
}

export interface ItemLocationStock {
  locationId?: string;
  locationName: string;
  currentStock: number;
  openingStock?: number;
  minStockLevel?: number;
  maxCapacity?: number;
}

export interface Item {
  id: string;
  name: string;
  code: string; // SKU or item code
  type: ItemType;
  categoryId: string;
  // FK to item_units (resolved at write time from the master; the display
  // unit string is JOINed at read time — no unit name saving on the row)
  unitId?: string;
  categoryName?: string;
  unit: string; // e.g. MT, LTR, CUM, BRASS, HR, TRIP, NOS
  hsnSacCode?: string; // HSN for goods, SAC for services
  taxRateGst: number; // e.g. 0, 5, 12, 18, 28
  salePrice: number; // Default selling rate
  purchasePrice?: number; // Legacy or computed procurement rate

  // PURCHASE ON SALE (2026-12-18): a product may carry a FIXED vendor setup —
  // every sale order line for it auto-mints a matching purchase GRN (real
  // inward at the configured rate, payable voucher at credit) in the same
  // beat, so the item reads as purchased-then-sold. Party is a FK (§2 —
  // the display resolves from the parties master at read time); OFF by default.
  purchaseOnSaleEnabled?: boolean;
  purchaseOnSalePartyId?: string; // FK parties — the GRN's vendor, fixed per item
  purchaseOnSaleRate?: number; // the fixed purchase rate the GRN books
  purchaseOnSaleGstRate?: number; // the fixed GST slab the GRN books
  /** SERIALIZED item (type 'asset') only: the per-unit attribute keys this
   *  register tracks (2026-11-16). Values live on each InventoryUnit. */
  attributes?: ItemAttributeKey[];

  // FIFO actual-cost valuation, computed server-side from the stock
  // movements ledger at read time (never persisted on the items row).
  // Each entered quantity keeps its own rate forever; valuationRate is the
  // blended rate of the remaining lots (display only).
  valuationRate?: number; // Blended rate of remaining FIFO lots
  stockValue?: number; // currentStock x valuationRate
  
  // Opening stock & procurement cost tracking
  openingStock?: number; // Quantity of opening stock
  openingStockPrice?: number; // Procurement cost per unit of opening stock
  openingStockDate?: string; // Date of opening stock entry
  
  technicalSpecs?: string; // Specifications / mix formula notes
  remarks?: string; // Remarks and delivery / handling notes
  isActive: boolean;
  
  // Stockyard Inventory Attributes (applicable for physical products)
  currentStock?: number;
  minStockLevel?: number; // Safety / Reorder threshold
  maxCapacity?: number; // Silo / Tank / Stockpile capacity limit
  stockLocation?: string; // e.g. "Batching Silo Tower A", "Insulated Bitumen Tank 1"
  stockLocations?: string[]; // Multiple storage location names
  locations?: ItemLocationStock[]; // Detailed per-location stock breakdown
  lastStockUpdate?: string;
  movements?: StockMovementLog[];

  createdAt: string;
  updatedAt: string;
  // DONE-BY AUDIT (2026-11-21): mirrors Party.createdById
  createdById?: string;
  updatedById?: string;
  // Hydrated read-time view fields (never persisted)
  createdByName?: string;
  updatedByName?: string;
}

export type StockAdjustmentType = 'increase' | 'decrease' | /** Stock Transfer (2026-11-17): move stock BETWEEN two locations of the same item — one doc, From → To */ 'transfer';

// ==========================================
// DOCUMENTS (generic S3 upload records + order mapping)
// ==========================================
// Every feature (sales, purchases, and later others) uploads files to AWS S3
// via s3Upload.ts and persists the resulting link here. Named AppDocument —
// `Document` collides with the DOM's Document interface.

export type DocumentStatus = 'active' | 'deleted';

export interface AppDocument {
  id: string;
  /** Original file name (e.g. "Weighbridge Slip 26_001.pdf") — captured from the File object */
  fileName: string;
  /** User-entered document name, taken in an input against the upload (required; primary display label) */
  documentName?: string;
  /** S3 object key, e.g. Sale/<saleId>/<uuid4>.pdf */
  s3Key: string;
  /** Permanent S3 object URL — the value saved at upload time */
  url: string;
  contentType?: string;
  sizeBytes?: number;
  /** FK users.id — who uploaded it (null = system/tech-team upload) */
  uploadedById?: string;
  /** Soft-life flag: 'deleted' rows keep their mapping history but hide in UI */
  status: DocumentStatus;
  createdAt: string;
}

/** sales ↔ documents join row (FK-only per the data standard §Golden Rule) */
export interface SaleOrderDocumentLink {
  id: string;
  /** FK sales.id */
  saleId: string;
  /** FK documents.id */
  documentId: string;
  createdAt: string;
}

/** purchases ↔ documents join row (FK-only per the data standard §Golden Rule) */
export interface PurchaseOrderDocumentLink {
  id: string;
  /** FK purchases.id */
  purchaseId: string;
  /** FK documents.id */
  documentId: string;
  createdAt: string;
}

/** parties ↔ documents join row (FK-only) — table parties_documents */
export interface PartyDocumentLink {
  id: string;
  /** FK parties.id */
  partyId: string;
  /** FK documents.id */
  documentId: string;
  createdAt: string;
}

/** items ↔ documents join row (FK-only) — table inventory_documents */
export interface ItemDocumentLink {
  id: string;
  /** FK items.id */
  itemId: string;
  /** FK documents.id */
  documentId: string;
  createdAt: string;
}

/** employees ↔ documents join row (FK-only) — table employee_documents */
export interface EmployeeDocumentLink {
  id: string;
  /** FK employees.id */
  employeeId: string;
  /** FK documents.id */
  documentId: string;
  createdAt: string;
}

/** vehicles ↔ documents join row (FK-only) — table vehicle_documents */
export interface VehicleDocumentLink {
  id: string;
  /** FK vehicles.id */
  vehicleId: string;
  /** FK documents.id */
  documentId: string;
  createdAt: string;
}

/** vehicle_expense_entries ↔ documents join row (FK-only) — table vehicle_expense_documents */
export interface ExpenseDocumentLink {
  id: string;
  /** FK vehicle_expense_entries.id */
  expenseId: string;
  /** FK documents.id */
  documentId: string;
  createdAt: string;
}

export interface ItemStockAdjustment {
  id: string;
  adjustmentNumber: string; // e.g. "STK-ADJ-26/001"
  itemId: string;
  itemName: string;
  itemCode: string;
  unit: string;
  date: string; // YYYY-MM-DD
  type: StockAdjustmentType; // 'increase' (Add Stock) | 'decrease' (Reduce Stock) | 'transfer' (move between locations)
  /** STOCK TRANSFER (2026-11-17): the location the quantity leaves (stored in
   *  locationId/location too) and the destination it lands on. Both ledger
   *  movements (transfer_out + transfer_in) trace to this one document. */
  fromLocationId?: string;
  toLocationId?: string;
  // Hydrated read-time display names (never persisted)
  fromLocationName?: string;
  toLocationName?: string;
  quantity: number;
  rate: number; // Procurement / valuation cost per unit at adjustment
  totalValue: number; // quantity * rate
  previousStock: number;
  newStock: number;
  reason: string; // e.g. "Physical Stock Audit / Reconciliation", "Damaged / Waste", "Opening Stock Correction", etc.
  location?: string;
  locationId?: string; // FK: resolved display name lives on the item's location mapping, never copied here
  referenceNumber?: string;
  notes?: string;
  createdAt: string;
  // DONE-BY AUDIT (2026-11-21): mirrors Party.createdById
  createdById?: string;
  updatedById?: string;
  // Hydrated read-time view fields (never persisted)
  createdByName?: string;
  updatedByName?: string;
}

// ============================================================================
// BATCH MIX (RECIPE) — the production feature's recipe master (2026-11-12)
// A mix says: produce <outputItem> using these ingredient items. EACH
// ingredient row independently picks its own sizing basis:
//   - 'quantity':   absolute qty in the item's OWN unit; one mix of the
//                   quantity-basis quantities yields referenceOutputQty of the
//                   output item. A production run of X scales every
//                   quantity row by (X / referenceOutputQty).
//   - 'percentage': a % of the PRODUCED output qty — e.g. "bitumen 5%"
//                   consumed 5 units on a 100-unit run.
// The two mix freely on one recipe (bitumen in %, LDO in MT). Mixing is
// per-ROW, never a recipe-level selector (2026-11-12 client correction).
// FK-ONLY storage (Golden Rule §2): items are referenced by id and ALL display
// names/units JOIN (resolve live) from the items master at read time.
// ============================================================================
export interface BatchMixIngredient {
  id?: string; // server-minted row id (ingredient rows are fully replaced per save)
  itemId: string; // FK — the required item
  basis: 'quantity' | 'percentage'; // THIS ROW's sizing basis (independent)
  quantity?: number; // 'quantity' basis: absolute qty in the item's own unit
  percentage?: number; // 'percentage' basis: % of the produced output qty
}

export interface BatchMix {
  id: string;
  mixNumber: string; // server-minted (BM-26/NNN)
  name: string;
  outputItemId: string; // FK — what one mix produces (never the output item's name copy)
  /** @deprecated legacy recipe-level basis (pre per-row sizing); kept only so old rows still map */
  basis?: 'quantity' | 'percentage';
  referenceOutputQty?: number; // the yield of ONE mix — scales the quantity-basis rows
  ingredients: BatchMixIngredient[];
  notes?: string;
  isActive?: boolean; // inactive mixes: kept, hidden from the Run picker
  createdAt: string;
  // DONE-BY AUDIT (2026-11-21): mirrors Party.createdById (server-stamped
  // session id); name resolved live from the users master at read time.
  createdById?: string;
  updatedById?: string;
  // Hydrated read-time view fields (never persisted)
  createdByName?: string;
  updatedByName?: string;
}

export interface ProductionBatchRun {
  id: string;
  batchNumber: string;
  date: string;
  plantUnit: string; // legacy free-text plant label — no longer the location source
  targetItemId: string;
  targetItemName: string;
  targetQuantity: number; // e.g. 200 MT
  unit: string;
  rawMaterialsConsumed: Array<{
    itemId: string;
    itemName?: string; // legacy rows carry a name copy; new rows are FK + qty only (resolved live)
    quantity: number;
    unit?: string; // legacy; resolved from the items master for new rows
    percentage?: number; // % of produced output when the run's mix was on the % basis
    locationId?: string; // FK: the stock location this qty left (server may fill the id from the item's breakdown)
    locationName?: string; // display snapshot as issued on the run (resolved live for display when id is present)
  }>;
  // Recipe ancestry + costing snapshots (numeric facts, documentation §2):
  // batchMixId is the FK; mixName is a display-only live view the UI resolves
  // from the batchMixes master (never authoritative).
  batchMixId?: string;
  mixName?: string;
  /** PRODUCE & SELL DIRECTLY (2026-11-16): FKs to the sale this run was
   *  recorded from — the run skips the output-lot inward (its output sells
   *  straight off the run; raw-material consumption still posts). */
  saleId?: string;
  saleItemId?: string;
  /** True when the output never entered stock (direct-to-sale run) */
  directSale?: boolean;
  outputRate?: number; // blended cost per unit charged into the output lot
  outputValue?: number; // total value consumed into this run (the output lot's value)
  supervisorName: string;
  mixTemperatureCelsius?: number; // e.g. 165°C
  notes?: string;
  createdAt: string;
  // DONE-BY AUDIT (2026-11-21): mirrors Party.createdById (server-stamped
  // session id); name resolved live from the users master at read time.
  createdById?: string;
  updatedById?: string;
  // OUTPUT PLACEMENT (2026-11-23): where the produced output LANDED — the
  // stock location the run's production_output ledger row posted into,
  // resolved live from the ledger + locations master at read time (a
  // location rename propagates; a direct-sale run carries no location).
  outputLocationName?: string;
  // Hydrated read-time view fields (never persisted)
  createdByName?: string;
  updatedByName?: string;
}

export type OrderType = 'sales' | 'purchase';
export type OrderStatus = 'pending' | 'partially_delivered' | 'completed' | 'cancelled' | 'deleted';
export type SalesStage = 'quotation' | 'sales_order' | 'proforma_invoice' | 'delivery_note' | 'sales_invoice';
export type PurchaseStage = 'rfq' | 'purchase_order' | 'goods_receipt';

export interface OrderItem {
  itemId: string;
  itemName: string;
  itemCode?: string; // hydrated read-time from the items master
  quantity: number;
  unit: string;
  rate: number;
  amount: number;
  gstRate?: number; // GST slab % for this line (each item can carry its own slab)
  location?: string; // Location dispatched from (Sales) or received into (Purchase)
  weightTonnes?: number; // Line load weight in tonnes (sales dispatch planning)
  receivedQuantity?: number; // Actual received quantity in goods receipt
  shortageQuantity?: number; // Discrepancy (quantity - receivedQuantity)
  overageQuantity?: number; // Excess quantity if received > ordered
  itemNotes?: string;
  /** PRODUCE & SELL DIRECTLY: output manufactured by a sale-bound run (see
   *  SalesOrderItem.produceDirect) — never dispatched from yard stock. */
  produceDirect?: boolean;
  /** PURCHASE ON SALE line flag (2026-12-18): tri-state — true/false are the
   *  explicit bulk-modal toggle states; undefined = legacy/no config (the
   *  item's own purchase-on-sale setup decides). */
  purchaseOnSale?: boolean;
  /** NON-INVENTORY LINE (2026-12-18): the typed no-ledger item's name. */
  nonInventoryName?: string;
}

export type PaymentMode = 'bank_transfer' | 'cheque' | 'cash' | 'upi' | 'neft_rtgs';

export interface RfqStageDetails {
  rfqNumber?: string;
  rfqDate?: string;
  quotationRef?: string;
  quotationDate?: string;
  validityDate?: string;
  expectedDeliveryDate?: string;
  notes?: string;
}

export interface PoStageDetails {
  poNumber?: string;
  poDate?: string;
  expectedDeliveryDate?: string;
  paymentTerms?: string;
  vendorContact?: string;
  notes?: string;
}

export interface ReceiptStageDetails {
  grnNumber?: string;
  receiptDate?: string;
  challanNumber?: string;
  vendorInvoiceNumber?: string;
  receivedBy?: string;
  inspectionStatus?: 'accepted' | 'accepted_with_shortage' | 'rejected';
  reconciliationNotes?: string;
  notes?: string;
}

export interface Order {
  /** @deprecated Split into Sale / Purchase (relational stage model). Kept only for legacy-row reads. */
  id: string;
  orderNumber: string;
  type: OrderType;
  partyId: string;
  partyName: string;
  date: string;
  status?: OrderStatus;
  stage?: SalesStage;
  purchaseStage?: PurchaseStage;
  rfqDetails?: RfqStageDetails;
  poDetails?: PoStageDetails;
  receiptDetails?: ReceiptStageDetails;
  items: OrderItem[];
  taxRateGst: number; // e.g. 18
  taxAmount: number;
  totalAmount: number;
  notes?: string;
  /** Dispatch trip details (sales view) — FK + hydrated vehicle/driver + plan */
  vehicleId?: string;
  siteAddress?: string;
  distanceKm?: number;
  vehicleNo?: string;
  driverName?: string;
  /** Fleet cost (transportation) — ₹ rate per TONNE per KM priced PER SALE
   *  (never per vehicle); transportCharges = weightTonnes × distanceKm × rate.
   *  Renders as its own row on the document with its own GST slab. */
  freightRatePerTonne?: number;
  freightGstRate?: number;
  transportCharges?: number;
  paymentMode: PaymentMode;
  accountId: string; // Account where money is added (Sales) or deducted (Purchase)
  accountName?: string;
  paymentStatus?: 'paid' | 'pending' | 'partially_paid' | 'settled';
  createdAt: string;
  updatedAt: string;
}

export interface Transaction {
  id: string;
  voucherNumber: string;
  // FKs only (Golden Rule §2): partyId + accountId are authoritative; the
  // party/account display names are resolved via JOINs at read time
  // (transactions stores NO name copies).
  partyId: string;
  partyType: PartyType;
  // Hydrated read-time view fields (never persisted)
  partyName?: string;
  accountName?: string;
  /** NON-PARTY receipt (2026-12-18): a party-less voucher whose sale was booked
   *  against a typed bill-to name — the typed name is the §2 snapshot (there
   *  is no master to JOIN; partyId rides NULL). */
  nonPartyName?: string;
  type: VoucherType;
  amount: number;
  date: string;
  accountId?: string; // Links transaction directly to Bank or Cash Account (FK)
  paymentMode?: 'bank_transfer' | 'cheque' | 'cash' | 'upi' | 'neft_rtgs';
  referenceNumber?: string;
  itemId?: string; // Associated product/service catalog item ID
  materialOrService?: string;
  quantityTonnes?: number;
  location?: string; // Location dispatched from (sale invoice) or received into (purchase bill)
  description: string;
  status: 'paid' | 'pending' | 'partially_paid' | 'settled' | 'cancelled';
  dueDate?: string;
  attachments?: EvidenceFile[];
  createdAt: string;
  // DONE-BY AUDIT (2026-11-21): acting user's server-stamped session id (mirrors
  // Party.createdById); name resolved live from the users master at read time.
  createdById?: string;
  updatedById?: string;
  // Hydrated read-time view fields (never persisted)
  createdByName?: string;
  updatedByName?: string;
}

export type AccountType = 'bank' | 'cash';

export interface CashBankAccount {
  id: string;
  name: string; // Display Name (e.g. "SBI Current A/c", "Main Plant Cash Drawer")
  type: AccountType; // 'bank' or 'cash'
  accountNumber?: string; // Optional for bank accounts
  ifscCode?: string; // Optional IFSC / Branch
  bankName?: string;
  openingBalance: number;
  currentBalance: number;
  asOfDate: string; // YYYY-MM-DD
  notes?: string;
  isDefault?: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  // DONE-BY AUDIT (2026-11-21): FKs only (Golden Rule §2) — the acting user's
  // id, stamped server-side from the session (clients cannot fake it). The
  // display name (createdByName/updatedByName) is resolved live from the
  // users master at read time; blank when the user is later deleted.
  createdById?: string;
  updatedById?: string;
  // Hydrated read-time view fields (never persisted)
  createdByName?: string;
  updatedByName?: string;
}

export type TransferType = 'bank_to_bank' | 'cash_to_bank' | 'bank_to_cash' | 'cash_to_cash';

export interface InternalTransfer {
  id: string;
  transferNumber: string;
  date: string; // YYYY-MM-DD
  // FKs only (Golden Rule, documentation §2): from/to account NAME and every
  // other display field are resolved with JOINs against cash_bank_accounts at
  // read time, so account renames propagate to all transfer displays.
  fromAccountId: string;
  toAccountId: string;
  transferType: TransferType;
  amount: number;
  referenceNumber?: string; // UTR / Cheque / Slip No.
  notes?: string;
  createdAt: string;
  // Hydrated read-time fields (never persisted)
  fromAccountName?: string;
  toAccountName?: string;
  // DONE-BY AUDIT (2026-11-21): mirrors Party.createdById (server-stamped
  // session id); name resolved live from the users master at read time.
  createdById?: string;
  updatedById?: string;
  createdByName?: string;
  updatedByName?: string;
}

export type AdjustmentType = 'increase' | 'decrease';

export interface AccountAdjustment {
  id: string;
  adjustmentNumber: string;
  // FK only (Golden Rule, documentation §2): account display name/type are
  // resolved with JOINs against cash_bank_accounts at read time.
  accountId: string;
  date: string; // YYYY-MM-DD
  type: AdjustmentType; // 'increase' (Add Money) or 'decrease' (Reduce Money)
  amount: number;
  previousBalance: number;
  newBalance: number;
  reason: string;
  referenceNumber?: string;
  notes?: string;
  createdAt: string;
  // Hydrated read-time fields (never persisted)
  accountName?: string;
  accountType?: AccountType;
  // DONE-BY AUDIT (2026-11-21): mirrors Party.createdById (server-stamped
  // session id); name resolved live from the users master at read time.
  createdById?: string;
  updatedById?: string;
  createdByName?: string;
  updatedByName?: string;
}

export interface BankDetails {
  bankName: string;
  accountName: string;
  accountNumber: string;
  ifscCode: string;
  branchName: string;
  upiId?: string;
}

export interface CompanySettings {
  companyName: string;
  tradeName: string;
  tagline: string;
  gstin: string;
  pan: string;
  cin?: string;
  registeredAddress: Address;
  phone: string;
  email: string;
  website?: string;
  currency: {
    code: string;
    symbol: string;
    name: string;
    format: 'indian' | 'international';
  };
  defaultPaymentTermsDays: number;
  prefixes: {
    salesInvoice: string;
    purchaseBill: string;
    dispatchChallan: string;
    paymentReceipt: string;
  };
  themeColor: 'amber' | 'blue' | 'emerald' | 'slate';
  authorizedSignatoryName: string;
  authorizedSignatoryDesignation: string;
  invoiceNotes: string;
  // DONE-BY AUDIT (2026-11-21): the last operator to save the company profile
  // (server-stamped session id; name resolved live from the users master)
  updatedById?: string;
  // Hydrated read-time view field (never persisted on the client)
  updatedByName?: string;
}

export type VehicleType = 'tipper' | 'tanker' | 'mixer' | 'loader' | 'other';
export type VehicleStatus = 'available' | 'on_trip' | 'maintenance' | 'out_of_service';
export type VehicleOwnership = 'owned' | 'contractor' | 'market';

export interface VehicleEmiDetails {
  hasEmi: boolean;
  financierName?: string; // e.g. "HDFC Bank Commercial", "Tata Capital", "ICICI Bank", "Sundaram Finance"
  loanAccountNumber?: string; // e.g. "LN-CV-89210"
  monthlyEmiAmount?: number; // e.g. 42500
  emiDueDay?: number; // Day of month 1 - 31 (e.g. 10)
  /** YYYY-MM-DD — the day this loan config was saved. The auto-debit cron
   *  NEVER posts an EMI whose due date falls before it (a loan attached on
   *  the 15th doesn't back-deduct this month's 10th). */
  emiActivatedOn?: string;
  loanStartDate?: string; // YYYY-MM-DD
  loanEndDate?: string; // YYYY-MM-DD
  totalLoanAmount?: number; // e.g. 2400000
  interestRate?: number; // e.g. 8.75%
  totalTenureMonths?: number; // e.g. 48
  paidEmisCount?: number; // e.g. 18
  autoDebitAccount?: string; // Bank account name (legacy string — emiAccountId is the FK authority)
  status?: 'active' | 'closed' | 'defaulted';
  lastPaymentDate?: string;
  notes?: string;
  /** FK cash_bank_accounts.id — the account the auto EMI debit posts against */
  emiAccountId?: string;
}

export interface Vehicle {
  id: string;
  vehicleNo: string;
  type: VehicleType;
  capacityTonnes: number;
  ownership: VehicleOwnership;
  status: VehicleStatus;
  /** DAY-SHIFT DRIVER (2026-12-17, TWO DRIVERS PER VEHICLE): the vehicle's
   *  day driver — kept as currentDriverId for backward compatibility (every
   *  legacy hydrate / trip-slip flow reads it). FK employees (role driver). */
  currentDriverId?: string;
  /** NIGHT-SHIFT DRIVER (2026-12-17): the vehicle's second driver — night
   *  shifts. FK employees; assigned from the vehicle form or the driver's
   *  employee profile (shift picker). */
  nightDriverId?: string;
  /** Hydrated read-time only — JOINed from the employees master by
   * currentDriverId (NEVER persisted on the vehicle row; renames in
   * Employees propagate automatically). */
  currentDriverName?: string;
  /** Hydrated read-time view of the night driver (JOIN employees) */
  nightDriverName?: string;
  insuranceExpiry?: string;
  /** Monthly insurance premium paid for this vehicle (₹/mo) */
  insuranceMonthlyAmount?: number;
  fitnessExpiry?: string;
  emiDetails?: VehicleEmiDetails;
  notes?: string;
  createdAt: string;
  // DONE-BY AUDIT (2026-11-21): mirrors Party.createdById (server-stamped
  // session id); name resolved live from the users master at read time.
  createdById?: string;
  updatedById?: string;
  // Hydrated read-time view fields (never persisted)
  createdByName?: string;
  updatedByName?: string;
}

export interface Driver {
  id: string;
  name: string;
  licenseNo: string;
  phone: string;
  status: 'available' | 'on_duty' | 'leave';
  createdAt: string;
}

export interface TripSlip {
  id: string;
  slipNumber: string;
  date: string;
  time: string;
  vehicleId: string;
  vehicleNo: string;
  driverId: string; // FK employees — the driver display name JOINs at read
  /** Hydrated read-time (JOIN employees by driverId — never persisted) */
  driverName?: string;
  tripType: 'outward' | 'inward' | 'internal';
  orderId?: string;
  orderNumber?: string;
  /** FK parties — the sale's party; the display name JOINs the parties master at read */
  partyId?: string;
  /** Hydrated read-time (JOIN parties by partyId — never persisted) */
  partyName?: string;
  /** FK sales_orders — set when the slip was auto-derived from a sales order;
   *  sale edits upsert the slip fields in place against this key. */
  saleId?: string;
  /** Manual (non-order) slips capture it; sale-derived slips resolve their
   *  material from the sale's items (order weight is ONE common value). */
  materialName?: string;
  netWeightTonnes: number;
  destination: string;
  /** Travel distance (km) carried over from the sale's dispatch plan */
  distanceKm?: number;
  status: 'loading' | 'transit' | 'delivered' | 'closed';
  fuelIssuedLiters: number;
  cashAdvanceRupees: number;
  notes?: string;
  createdAt: string;
}

/** Legacy STANDALONE tyre record — RETIRED (2026-11-17). Tyres are now the
 *  serials (inventory_units) of tyre-named asset items; a fitted serial
 *  carries vehicleId + one of the 12 dumper TYRE_POSITIONS (see above). */

/**
 * Vehicle EMI ledger entry — one row per monthly loan installment debited
 * from a cash/bank account against a financed vehicle. `auto` rows are
 * posted by the server-side daily cron (on the EMI due date); `manual`
 * rows are recorded by an operator (early payment, missed auto debit…).
 * Any edit/delete rebalances the linked account (entries are a balance
 * stream in recalculateAccountBalance — the truth is this list).
 */
export interface VehicleEmiEntry {
  id: string;
  /** FK vehicles.id */
  vehicleId: string;
  /** FK cash_bank_accounts.id — the account the EMI debited */
  accountId: string;
  /** Effective debit date YYYY-MM-DD */
  date: string;
  amount: number;
  /** 'auto' — cron-posted on the due date; 'manual' — operator recorded */
  source: 'auto' | 'manual';
  notes?: string;
  createdAt: string;
  // DONE-BY AUDIT (2026-11-21): manual rows carry the recording operator
  // (server-stamped session id); auto/cron rows carry none by design.
  createdById?: string;
  updatedById?: string;
  // Hydrated read-time view fields (never persisted)
  vehicleNo?: string;
  createdByName?: string;
  updatedByName?: string;
  accountName?: string;
}

/**
 * Vehicle expense log entry — one row per recorded fleet expense, either a
 * generic `expense` (free-text type, entered amount) or a `diesel` fuel fill
 * (litres × ₹/litre = cost). The amount DEBITS the linked cash/bank account:
 * the entry list is a balance stream in recalculateAccountBalance (same
 * semantics as vehicle_emi_entries — the truth is this list).
 */
export interface VehicleExpenseEntry {
  id: string;
  entryType: 'expense' | 'diesel';
  /** Effective expense date YYYY-MM-DD */
  date: string;
  /** FK vehicles.id — compulsory (every expense is attributable to a truck) */
  vehicleId: string;
  /** FK cash_bank_accounts.id — the account the expense debited. COMPELSORY
   *  for generic expenses; DIESEL rows carry '' (2026-11-17): a diesel fill
   *  is an internal issue from yard stock — the cash left at PURCHASE time,
   *  so no debit fires on the fill (the row is a vehicle-cost record only). */
  accountId?: string;
  /** Free-text expense classification (normal entries), e.g. "PUCHER + FITING" */
  expenseType?: string;
  /** Diesel: litres filled */
  litres?: number;
  /** Diesel: ₹ per litre — STRICTLY the global diesel_rate (app_defaults)
   *  snapshot saved per row; never operator-entered (2026-11-17) */
  ratePerLitre?: number;
  /** Total vehicle cost (normal: entered; diesel: litres × global rate) */
  amount: number;
  /** Diesel: FK items.id — the diesel inventory item the fill was issued from */
  dieselItemId?: string;
  /** Diesel: FK item_locations.id — the location bucket the litres left */
  dieselLocationId?: string;
  notes?: string;
  createdAt: string;
  // Hydrated read-time view fields (never persisted)
  vehicleNo?: string;
  accountName?: string;
  dieselLocationName?: string;
  // DONE-BY AUDIT (2026-11-21): mirrors Party.createdById (server-stamped
  // session id); name resolved live from the users master at read time.
  createdById?: string;
  updatedById?: string;
  // Hydrated read-time view fields (never persisted)
  createdByName?: string;
  updatedByName?: string;
}

export interface Employee {
  id: string;
  name: string;
  role: 'driver' | 'supervisor' | 'operator' | 'accountant' | 'manager' | 'helper' | 'other';
  phone: string;
  email?: string;
  aadhaarNo?: string;
  panNo?: string;
  joiningDate: string;
  salaryBase: number;
  salaryType: 'monthly' | 'daily';
  status: 'active' | 'inactive';
  licenseNo?: string; // primarily for drivers
  bankAccountNo?: string;
  bankIFSC?: string;
  /** UPI VPA for instant payouts, e.g. name@upi */
  upiAddress?: string;
  /** Account holder name as printed on the bank/passbook — required by the bank for NEFT */
  nameOnAccount?: string;
  /** Employee's standard shift in-time (HH:mm) — the reference for late detection in attendance */
  defaultInTime?: string;
  /** Employee's standard shift out-time (HH:mm) */
  defaultOutTime?: string;
  /**
   * Employee ledger opening balance (SIGNED, ledger = employee's virtual account):
   * +ve → company owes the employee (employee's credit, e.g. advance salary given);
   * −ve → employee owes the company (e.g. advance taken before the ledger existed).
   * The CREATE UI collects a positive amount plus the employer's sign choice.
   */
  openingBalance?: number;
  createdAt: string;
  // DONE-BY AUDIT (2026-11-21): mirrors Party.createdById (server-stamped
  // session id); name resolved live from the users master at read time.
  createdById?: string;
  updatedById?: string;
  // Hydrated read-time view fields (never persisted)
  createdByName?: string;
  updatedByName?: string;
}

export interface AttendancePunchLog {
  id: string;
  type: 'IN' | 'OUT';
  time: string; // HH:mm or HH:mm:ss
  source?: 'manual' | 'kiosk' | 'web' | 'biometric';
  note?: string;
}

export interface EmployeeAttendance {
  id: string;
  employeeId: string;
  employeeName: string;
  date: string; // YYYY-MM-DD
  status: 'present' | 'absent' | 'half_day' | 'leave' | 'late' | 'early_exit' | 'holiday';
  /** SHIFT (2026-12-02): the record's shift — 'day' (legacy default) or
   *  'night'. Attendance is keyed per (employee, date, SHIFT): one record
   *  per shift per day; the grid draws a row per shift. */
  shift?: 'day' | 'night';
  checkInTime?: string; // HH:mm  (RETIRED 2026-12-02 — legacy data only)
  checkOutTime?: string; // HH:mm (RETIRED 2026-12-02 — legacy data only)
  totalHoursWorked?: number; // e.g. 9.25 (RETIRED 2026-12-02)
  shiftName?: string; // e.g. "Day Shift (08:30 - 17:30)"
  punchLogs?: AttendancePunchLog[];
  notes?: string;
  createdAt?: string;
  updatedAt?: string;
  // DONE-BY AUDIT (2026-11-21): mirrors Party.createdById (server-stamped
  // session id); name resolved live from the users master at read time.
  createdById?: string;
  updatedById?: string;
  // Hydrated read-time view fields (never persisted)
  createdByName?: string;
  updatedByName?: string;
}

export interface EmployeeLeave {
  id: string;
  employeeId: string;
  employeeName: string;
  leaveType: 'casual' | 'sick' | 'earned' | 'maternity' | 'unpaid';
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  totalDays: number;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  // DONE-BY AUDIT (2026-11-21): mirrors Party.createdById (server-stamped
  // session id); name resolved live from the users master at read time.
  createdById?: string;
  updatedById?: string;
  // Hydrated read-time view fields (never persisted)
  createdByName?: string;
  updatedByName?: string;
}

export interface EmployeePayment {
  id: string;
  employeeId: string;
  /** FK employees.id only (Golden Rule §2) — the name is resolved from the
   *  employees master via JOIN/read-time hydration, never stored on the row */
  employeeName?: string;
  date: string; // YYYY-MM-DD
  type: 'salary' | 'advance' | 'bonus' | 'reimbursement';
  amount: number;
  paymentMode: 'bank_transfer' | 'cash' | 'upi' | 'cheque';
  /** FK cash_bank_accounts.id — the account the payout leaves (decides the mode: bank → transfer, cash → cash) */
  accountId?: string;
  referenceNo?: string;
  notes?: string;
  monthYear?: string; // e.g. "August 2026"
  /** Hydrated read-time display field (never persisted on the row) */
  accountName?: string;
  createdAt?: string;
}

export type EvidenceEntityType = 'party' | 'vehicle' | 'employee' | 'production' | 'general';

/**
 * Employee Ledger row — one line of an employee's virtual account (running
 * balance kept like the account ledger: opening + chronological fold, no
 * stored balance column). amount is ALWAYS a positive number; the type (and
 * bank direction) decides the effect's sign:
 *   wage_accrual      + amount (auto earnings row — daily wages from attendance,
 *                     monthly salary on the 1st minus absent/half-day deductions)
 *   add_balance       + amount (balance up; NEVER bank-linked)
 *   reduce_balance    − amount from the employee's balance; when a bank account
 *                     is chosen the payout also leaves that account (money out)
 *   direct_transaction  employee balance UNTOUCHED; bank optional (direction picks
 *                     money in/out on that account)
 */
export interface EmployeeLedgerTransaction {
  id: string;
  /** FK employees.id ONLY (Golden Rule §2) — the name resolves from the
   *  employees master via read-time hydration, never stored on the row */
  employeeId: string;
  /** Hydrated read-time display field (never persisted on the row) */
  employeeName?: string;
  /** Effective ledger date (YYYY-MM-DD) — accruals dated their earning day */
  date: string;
  type: 'wage_accrual' | 'add_balance' | 'reduce_balance' | 'direct_transaction';
  /** Always POSITIVE; sign comes from the type + bank direction */
  amount: number;
  /** Mandatory reason: salary, festival bonus, advance disbursed, reimbursement … */
  reason: string;
  /** FK cash_bank_accounts.id — only on bank-linked reduce / direct rows */
  accountId?: string;
  /** Bank side of a bank-linked DIRECT transaction (reduce rows are always out) */
  direction?: 'money_in' | 'money_out';
  /**
   * Which record surface created the row — drives the Particulars tag:
   *   'adjust'   → "Adjusted" (green on an increase, red on a reduce)
   *   'paid'     → "Paid To Employee" (red)
   *   'received' → "Received From Employee" (green)
   */
  intent?: 'adjust' | 'paid' | 'received';
  /** Auto rows from the accrual engine are locked — the employer cannot edit them */
  source?: 'accrual_engine' | 'manual';
  notes?: string;
  /** Hydrated read-time display field (never persisted on the row) */
  accountName?: string;
  createdAt: string;
  // DONE-BY AUDIT (2026-11-21): manual payroll rows carry the recording
  // operator; engine-generated wage accruals stay unstamped by design.
  createdById?: string;
  updatedById?: string;
  // Hydrated read-time view fields (never persisted)
  createdByName?: string;
  updatedByName?: string;
}

export interface EvidenceFolder {
  id: string;
  name: string;
  entityType: EvidenceEntityType;
  entityId?: string; // e.g. party.id, vehicle.id, employee.id, or null/undefined for general
  entityName?: string; // display name for quick lookup (e.g. "UltraTech Cement")
  parentId?: string | null; // For nested user folders (null = root level of entity)
  isSystemGenerated?: boolean;
  color?: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
}

export interface EvidenceFile {
  id: string;
  folderId: string;
  name: string;
  size: number; // in bytes
  type: string; // MIME type (e.g. "image/jpeg", "image/png", "application/pdf")
  dataUrl?: string; // Data URL / Base64 / SVG or simulated asset URL for preview
  s3Url?: string; // Permanent AWS S3 object URL — saved at upload time by s3Upload.ts
  s3Key?: string; // S3 object key (for presigned download / lifecycle ops)
  entityType: EvidenceEntityType;
  entityId?: string;
  entityName?: string;
  linkedEntryType?: string; // e.g. "sale_invoice", "purchase_bill", "payment_in", "payment_out", "trip_slip", "weighbridge", "fuel_slip", "salary_slip", "rc_document", "insurance"
  linkedEntryId?: string; // e.g. voucherNumber or transactionId or slipNumber
  uploadedBy?: string;
  description?: string;
  tags?: string[];
  createdAt: string;
}

// ==========================================
// USER MANAGEMENT & JWT AUTH TYPES
// ==========================================

export type UserRole = 'super_admin' | 'admin' | 'manager' | 'operator';

/** 'deleted' = legacy tombstone rows on disk (never shown in lists, never
 *  sign-in-able — legacy delete flows wrote the status instead of removing) */
export type UserStatus = 'pending_setup' | 'active' | 'suspended' | 'deleted';

export interface UserPermissions {
  view_dashboard: boolean;
  view_financial_metrics: boolean;
  manage_parties: boolean;
  record_payments: boolean;
  manage_cash_bank: boolean;
  manage_inventory: boolean;
  manage_production: boolean;
  manage_sales: boolean;
  manage_purchases: boolean;
  manage_fleet: boolean;
  /** Tyre Management is now its OWN feature (split from Fleet, 2026-10-23):
   *  tyre fleet + transit view live under this gate. */
  manage_tyres: boolean;
  manage_emi: boolean;
  dispatch_trips: boolean;
  manage_employees: boolean;
  process_payroll: boolean;
  manage_evidence: boolean;
  manage_users: boolean;
  manage_settings: boolean;
  /** Sub-permission: inventory location scoping (2026-10-30). The list holds
   *  item_locations ids the user may see/operate on. ABSENT or EMPTY array =
   *  FULL access to every location (backwards compatible — existing users have
   *  no entries). super_admin is always unrestricted regardless of this list.
   *  Enforced server-side on items / locations / stock-adjustments reads and
   *  writes; item aggregates are recomputed from the allowed mapping rows. */
  inventory_location_ids?: string[];
}

export interface AppUser {
  id: string;
  fullName: string;
  email: string;
  phone?: string;
  username: string; // Unique system-generated username (e.g., rahul.adm942)
  passwordHash?: string; // Stored securely on server
  role: UserRole;
  status: UserStatus;
  permissions: UserPermissions;
  activationCode?: string; // One-time verification token for first-time password setup
  createdAt: string;
  lastLoginAt?: string;
  notes?: string;
}

export interface AuthSession {
  token: string;
  user: AppUser;
}

// ==========================================
// SALES & PURCHASE — RELATIONAL ORDER MODEL
// (Phase 1 redesign: the legacy `orders` JSON-blob table is split into
//  sale/purchase MASTERS + items child tables + stage-history child tables.
//  A "sale"/"purchase" is created once; stage documents (quotation, sales
//  order, proforma, delivery note, invoice — or RFQ, PO, GRN) are separate
//  rows saved against the master, keeping the full document history.)
// Golden Rule §2: child tables store FKs (item_id, unit_id, location_id,
// party_id). The document numbers + stage totals rows are the §2 exception-1
// statutory snapshots.
// ==========================================

export interface SalesOrderItem {
  id: string;
  saleId: string;
  /** FK to sales_order_stages — items are scoped PER STAGE: a quotation keeps
   *  its own line set; editing a sales order touches only that stage's rows. */
  stageId?: string;
  itemId: string;
  unitId?: string; // FK item_units — unit display JOINed at read
  // Hydrated read-time view fields (never persisted)
  itemName?: string;
  itemCode?: string;
  unit?: string;
  location?: string;
  quantity: number;
  rate: number;
  amount?: number; // convenience: quantity * rate
  gstRate?: number; // GST slab % for this line
  locationId?: string; // FK item_locations — dispatched from
  itemNotes?: string;
  /** Load weight of THIS line in metric tonnes — summing across the sale's
   *  lines gives the trip-load weight carried on the dispatch trip slip. */
  weightTonnes?: number;
  /** TRACKABLE (asset) lines: FKs to the register units sold here — the
   *  line's quantity equals unitIds.length (server-dermived). */
  unitIds?: string[];
  /** PRODUCE & SELL DIRECTLY (2026-11-16): this line's output is manufactured
   *  by a production run bound to THIS sale and never enters stockyard stock —
   *  the sale dispatch posts no outward for it. The linked run carries saleId
   *  + saleItemId. */
  produceDirect?: boolean;
  /** PURCHASE ON SALE line flag (2026-12-18): the sale's per-line toggle —
   *  true mints the item-configured purchase GRN with the sale, false opts
   *  the line out, undefined = legacy/no choice (the item master decides). */
  purchaseOnSale?: boolean;
  /** NON-INVENTORY LINE (2026-12-18): the typed no-ledger item name — the
   *  line's itemId is then NULL and the name is a §2 document snapshot. */
  nonInventoryName?: string;
}

/** One-shot produce-and-sell-directly run configuration taken from the sales
 *  order form (NOT persisted on the line — the production_batches run row is
 *  the record; these fields ride the creation/edit payload only). */
export interface SaleDirectRunInput {
  date?: string;
  supervisorName?: string;
  mixTemperatureCelsius?: number;
  notes?: string;
  /** WHERE each material ingredient's qty leaves stock (FK-based sourcing) */
  itemLocations?: Array<{ itemId: string; locationId?: string; locationName?: string }>;
}

export interface SalesOrderStage {
  id: string;
  saleId: string;
  stageType: SalesStage; // quotation | sales_order | proforma_invoice | delivery_note | sales_invoice
  stageNumber: string; // document number as issued (SO-2026-0004, INV-26/…)
  date: string; // YYYY-MM-DD
  // Document totals snapshot (§2 exception 1 — figures as printed at issue)
  subtotal: number;
  taxAmount: number;
  totalAmount: number;
  // Line items captured for THIS stage document (quotation lines are frozen
  // once the sale advances; invoice issuance locks the sale)
  items?: SalesOrderItem[];
  notes?: string;
  createdAt: string;
}

export interface Sale {
  id: string;
  saleNumber: string;
  partyId: string;
  partyName?: string; // hydrated read-time (JOIN parties)
  /** NON-PARTY SALE (2026-12-18): the sale was booked against a typed entity
   *  that is NOT a party in the database — a bill-to name for invoicing only
   *  (no ledger, no consolidation). partyId is then NULL/undefined and the
   *  money MUST have settled into a Cash/Bank account (never on credit). */
  nonPartyName?: string;
  /** NON-RST SALE (2026-12-18): a sales order WITHOUT an RST number — numbered
   *  SO-YYYY-NNNN and carrying NO dispatch trip (no vehicle, driver, weight,
   *  distance, site, fleet cost or transport). Sales Order stage only. */
  isNonRst?: boolean;
  date: string; // YYYY-MM-DD (master creation date)
  status: OrderStatus; // computed server-side from stage history + flags
  notes?: string;
  /** FK vehicles — the fleet truck attached at creation (COMPULSORY; every sale
   *  carries its own dispatch trip). Multiple sales may share one truck. */
  vehicleId?: string;
  /** Drop / unloading site address for this sale's trip */
  siteAddress?: string;
  /** Travel distance the vehicle is expected to cover (km) */
  distanceKm?: number;
  /** Load weight of the whole order — ONE common value for ALL items
   *  (persisted; legacy rows fall back to per-line weight sums at read) */
  weightTonnes?: number;
  // Hydrated read-time (JOIN vehicles + employees via vehicleId): the truck's
  // number and its CURRENT assigned driver resolve at read — renames propagate.
  vehicleNo?: string;
  driverName?: string;
  /** DISPATCH DRIVER (2026-12-17): the sale's explicitly chosen driver — ONE
   *  of the vehicle's assigned drivers (day/night); optional. '' = explicitly
   *  no driver (bulk modal's blank Select Driver — the trip slip carries none);
   *  undefined = legacy derive: the dispatch trip uses the vehicle's DAY driver
   *  exactly as before (single-create form keeps that). FK employees. */
  driverId?: string;
  /** Fleet cost (transportation) — ₹ rate per TONNE per KM priced PER SALE
   *  (never per vehicle); transportCharges = weightTonnes × distanceKm × rate.
   *  Renders as its own row on the document with its own GST slab. */
  freightRatePerTonne?: number;
  freightGstRate?: number;
  transportCharges?: number;
  // One-shot application flags — stock / cash may post at most ONCE per sale;
  // the user decides WHERE (which stage save) via the toggle in the UI.
  inventoryApplied: boolean;
  // cashApplied = "payment flow applied (locked)" — true for BOTH the account
  // and the credit flow; settlementType tells which one.
  cashApplied: boolean;
  // Which payment flow was applied: 'credit' = booked on the party ledger (no
  // cash moved), 'account' = settled into a Cash/Bank account; undefined =
  // Don't touch — flow never applied.
  settlementType?: 'credit' | 'account';
  // Cash & Bank wiring (FKs per Golden Rule §2 — names JOINed at read time;
  // settled_amount is the §2 exception statutory snapshot of the settled total)
  settlementAccountId?: string;
  settlementAccountName?: string; // hydrated read-time (JOIN cash_bank_accounts)
  paymentMode?: 'bank_transfer' | 'cheque' | 'cash' | 'upi' | 'neft_rtgs';
  invoiceVoucherId?: string; // FK transactions — the sale_invoice journal voucher
  settlementVoucherId?: string; // FK transactions — the payment_in receipt voucher
  invoiceVoucherNumber?: string; // hydrated read-time (JOIN transactions)
  settlementVoucherNumber?: string; // hydrated read-time (JOIN transactions)
  settledAmount?: number;
  settledDate?: string;
  /** Included in a CONSOLIDATED Sales Invoice (see SaleInvoice) — the sale is
   *  locked (no edit / stage issue / delete) and counted as Completed. */
  isInvoiced?: boolean;
  /** SALE TO A LOCATION (2026-12-15): presence marks an INTERNAL TRANSFER —
   *  FK item_locations, the location the goods were transferred TO (which is
   *  also the sale's party via its internal location party). The party lock
   *  still holds (partyId = the internal party); the locationId is the §2
   *  FK authority for the transfer display ("From <line location> to <this>"). */
  soldToLocationId?: string;
  /** Hydrated read-time view (JOIN item_locations) — never persisted. */
  soldToLocationName?: string;
  /** CREATE CANCELLED RST (2026-12-17): a plain RST registration booked WITH
   *  NO party, items, vehicle, ledger voucher or stock movement — recorded
   *  directly at status 'cancelled' from the Bulk Sales modal's toggle.
   *  FROZEN forever: no edit, no stage, no delete, no invoice membership. */
  isCancelledRst?: boolean;
  /** FK purchase_orders — the AUTO-GENERATED internal GRN of this transfer
   *  (books the payable leg against the internal location party). */
  internalPurchaseId?: string;
  // Attached child rows (hydrated at read)
  items: SalesOrderItem[];
  stages: SalesOrderStage[]; // chronological (oldest first)
  createdAt: string;
  updatedAt: string;
  // DONE-BY AUDIT (2026-11-21): mirrors Party.createdById (server-stamped
  // session id); name resolved live from the users master at read time.
  createdById?: string;
  updatedById?: string;
  // Hydrated read-time view fields (never persisted)
  createdByName?: string;
  updatedByName?: string;
}

// ==========================================
// APP DEFAULTS — the generic key/value default-value store (app_defaults)
// ==========================================

/** One default value: the KEY is the primary key ('diesel_rate' ⇒ ₹99.8 …).
 *  Editable from Settings (manage_settings); read anywhere in the app. */
export interface AppDefault {
  key: string;
  value: string;
  updatedAt: string;
  // DONE-BY AUDIT (2026-11-21): the operator who last saved the default
  updatedById?: string;
  // Hydrated read-time view field (never persisted on the client)
  updatedByName?: string;
}

// ==========================================
// CONSOLIDATED SALES INVOICE — ONE invoice for N sales orders
// (The invoice is no longer a rung of the sale ladder. A sale carries only
//  Quotation → Sales Order; invoices are created from the Create Invoice
//  action (Sales page / Party detail) by picking a party + a date range and
//  checking the sales orders to bill together. sales_orders.is_invoiced
//  marks membership: an invoiced sale can never join another invoice.)
// ==========================================

/** Member link row — one per sales order folded into the invoice. */
export interface SaleInvoiceOrderLink {
  id: string;
  salesInvoiceId: string;
  saleId: string; // FK sales_orders — the member sales order
  /** Statutory snapshot: the member's stage total at invoicing time (§2 exc. 1) */
  saleTotalAmount: number;
  /** Hydrated read-time (JOIN sales_orders) */
  saleNumber?: string;
  saleDate?: string;
  createdAt: string;
}

/** Invoice line flattened from a member sale's current-stage rows (§2 FKs:
 *  item_id / unit_id / location_id; quantity / rate / gst are statutory
 *  snapshots — invoiced orders are locked so they cannot drift). */
export interface SaleInvoiceItem {
  id: string;
  salesInvoiceId: string;
  /** Source sales order + the stage whose rows were invoiced (FKs, §2) */
  saleId: string;
  saleNumber?: string; // hydrated read-time (JOIN sales_orders)
  saleStageId?: string;
  itemId: string;
  unitId?: string;
  // Hydrated read-time view fields (never persisted)
  itemName?: string;
  itemCode?: string;
  unit?: string;
  location?: string;
  hsnCode?: string; // JOINed live from the items master (hsnSacCode)
  quantity: number;
  rate: number;
  amount?: number; // convenience: quantity * rate
  gstRate?: number;
  locationId?: string;
  itemNotes?: string;
}

export interface SaleInvoice {
  id: string;
  invoiceNumber: string; // CINV-YYYY-#### (server-minted, collision-safe)
  partyId: string;
  partyName?: string; // hydrated read-time (JOIN parties)
  date: string; // YYYY-MM-DD (invoice date)
  notes?: string;
  // Totals = Σ member sales orders' current-stage figures (each stage total
  // already includes its own transport / freight GST) — statutory snapshots.
  subtotal: number;
  taxAmount: number;
  totalAmount: number;
  /** Σ member transportCharges — a display roll-up, not an added charge. */
  transportCharges?: number;
  // One-shot settlement — COMPULSORY at invoice creation (mirrors the old
  // invoice stage): 'credit' books the receivable on the party ledger (no
  // cash), 'account' settles into a Cash/Bank account (journal + receipt).
  cashApplied: boolean;
  settlementType: 'credit' | 'account';
  settlementAccountId?: string;
  settlementAccountName?: string; // hydrated read-time (JOIN cash_bank_accounts)
  paymentMode?: 'bank_transfer' | 'cheque' | 'cash' | 'upi' | 'neft_rtgs';
  invoiceVoucherId?: string; // FK transactions — the sale_invoice journal voucher
  settlementVoucherId?: string; // FK transactions — the payment_in receipt voucher
  invoiceVoucherNumber?: string; // hydrated read-time (JOIN transactions)
  settlementVoucherNumber?: string; // hydrated read-time (JOIN transactions)
  settledAmount?: number;
  settledDate?: string;
  // Attached child rows (hydrated at read)
  orders?: SaleInvoiceOrderLink[];
  items?: SaleInvoiceItem[];
  createdAt: string;
  updatedAt: string;
  // DONE-BY AUDIT (2026-11-21): mirrors Party.createdById (server-stamped
  // session id); name resolved live from the users master at read time.
  createdById?: string;
  updatedById?: string;
  // Hydrated read-time view fields (never persisted)
  createdByName?: string;
  updatedByName?: string;
}

export interface PurchaseOrderItem {
  id: string;
  purchaseId: string;
  itemId: string;
  unitId?: string;
  // Hydrated read-time view fields (never persisted)
  itemName?: string;
  itemCode?: string;
  unit?: string;
  location?: string;
  quantity: number;
  rate: number;
  amount?: number;
  gstRate?: number;
  locationId?: string; // FK item_locations — received into
  receivedQuantity?: number; // actual received at goods receipt (GRN stage)
  shortageQuantity?: number;
  overageQuantity?: number;
  itemNotes?: string;
  /** SERIALIZED line (asset item; 2026-11-16): the ONE unit this line enters —
   *  quantity is fixed at 1, the serial + declared-key values ride here, and
   *  the register unit is created against the purchase (supplier = the
   *  purchase's vendor, date = the stage date, cost = the line rate). */
  unitEntry?: {
    serialNumber: string;
    attributes?: Record<string, string | number>;
  };
}

export interface PurchaseOrderStage {
  id: string;
  purchaseId: string;
  stageType: PurchaseStage; // rfq | purchase_order | goods_receipt (one each per purchase)
  stageNumber: string; // RFQ-…/PO-…/GRN-… document number as issued
  date: string; // YYYY-MM-DD
  subtotal: number;
  taxAmount: number;
  totalAmount: number;
  // Stage-specific document details (statutory snapshot of what was recorded)
  rfqDetails?: RfqStageDetails;
  poDetails?: PoStageDetails;
  receiptDetails?: ReceiptStageDetails;
  notes?: string;
  createdAt: string;
}

export interface Purchase {
  id: string;
  purchaseNumber: string;
  partyId?: string; // nullable: RFQ ingestion may have no vendor yet
  partyName?: string; // hydrated read-time (JOIN parties)
  date: string;
  status: OrderStatus;
  notes?: string;
  /** INTERNAL TRANSFER GRN (2026-12-15): system-generated by a sale done to a
   *  location — books the goods inward at the buying location and the payable
   *  against the internal location party. Immutable from the Purchases module:
   *  it follows its sale (sourceSaleId FK) instead. */
  isInternal?: boolean;
  /** PURCHASE ON SALE GRN (2026-12-18): system-generated for a sale line whose
   *  item carries "purchase on sale" — the item is bought (from its configured
   *  fixed vendor, at its fixed rate + slab) then sold, every time a sale
   *  order books. NOT an internal transfer (no transport mirror — a party
   *  sale's GRN is item-only). Immutable from the Purchases module: it follows
   *  its sale (sourceSaleId FK) for its whole life. */
  isPurchaseOnSale?: boolean;
  /** FK sales_orders — the sale whose transfer this GRN recorded. */
  sourceSaleId?: string;
  /** Hydrated read-time view (JOIN sales_orders) — the sale's RST number. */
  sourceSaleNumber?: string;
  inventoryApplied: boolean;
  // cashApplied = "payment flow applied (locked)" — true for BOTH the account
  // and the credit flow; settlementType tells which one.
  cashApplied: boolean;
  // 'credit' = payable on the party ledger (no cash moved); 'account' = paid
  // from a Cash/Bank account; undefined = Don't touch — flow never applied.
  settlementType?: 'credit' | 'account';
  settlementAccountId?: string;
  settlementAccountName?: string; // hydrated read-time (JOIN cash_bank_accounts)
  paymentMode?: 'bank_transfer' | 'cheque' | 'cash' | 'upi' | 'neft_rtgs';
  invoiceVoucherId?: string; // FK transactions — the purchase_bill journal voucher
  settlementVoucherId?: string; // FK transactions — the payment_out payout voucher
  invoiceVoucherNumber?: string; // hydrated read-time (JOIN transactions)
  settlementVoucherNumber?: string; // hydrated read-time (JOIN transactions)
  settledAmount?: number;
  settledDate?: string;
  items: PurchaseOrderItem[];
  stages: PurchaseOrderStage[]; // chronological (oldest first)
  // INTERNAL TRANSFER GRN transport mirror (2026-12-18, user decision): the
  // sale's fleet-cost row carried onto the PRIMARY internal GRN verbatim —
  // same amount, same GST slab (rendered as its own row on the GRN document
  // and included in the GRN stage total / payable voucher, in step with the
  // sale's transport row). Secondary GRNs (multi-source sales) stay item-only.
  // These are §2 exception-3 numeric snapshots of the sale at booking time.
  transportCharges?: number;
  freightGstRate?: number;
  freightRatePerTonne?: number;
  weightTonnes?: number;
  distanceKm?: number;
  createdAt: string;
  updatedAt: string;
  // DONE-BY AUDIT (2026-11-21): mirrors Party.createdById (server-stamped
  // session id); name resolved live from the users master at read time.
  createdById?: string;
  updatedById?: string;
  // Hydrated read-time view fields (never persisted)
  createdByName?: string;
  updatedByName?: string;
}

/** Stage-save request payloads — `updateInventory` is the user's per-stage
 *  "update stockyard inventory?" toggle (applies the stock movement at most
 *  once per order: guards on the master's inventory_applied flag). */
export interface SalesOrderStageInput {
  stageType: SalesStage;
  stageNumber: string;
  date: string;
  notes?: string;
  updateInventory?: boolean;
  updateCash?: boolean;
  // Payment flow choice: 'none' = Don't touch settlement (nothing posts),
  // 'credit' = book on the party ledger (receivable, no cash), 'account' =
  // settle into settlementAccountId. NOTE: once the flow was applied the
  // section is locked — later saves must ECHO the stored value, never 'none'.
  settlementType?: 'none' | 'credit' | 'account';
  // Payment voucher — required when settlementType is 'account'.
  settlementAccountId?: string;
  paymentMode?: 'bank_transfer' | 'cheque' | 'cash' | 'upi' | 'neft_rtgs';
}

export interface PurchaseOrderStageInput {
  stageType: PurchaseStage;
  stageNumber: string;
  date: string;
  notes?: string;
  rfqDetails?: RfqStageDetails;
  poDetails?: PoStageDetails;
  receiptDetails?: ReceiptStageDetails;
  updateInventory?: boolean;
  updateCash?: boolean;
  // Mirror of SalesOrderStageInput.settlementType (payable vs receivable).
  // Once applied, later saves must ECHO the stored value, never 'none'.
  settlementType?: 'none' | 'credit' | 'account';
  settlementAccountId?: string;
  paymentMode?: 'bank_transfer' | 'cheque' | 'cash' | 'upi' | 'neft_rtgs';
}

/** Line-item input shape sent from the forms (ids may arrive as FKs or display
 *  fallbacks; the server resolves/authoritatively stores FKs only). */
export interface SalesOrderItemInput {
  itemId: string;
  quantity: number;
  rate: number;
  gstRate?: number;
  locationName?: string;
  locationId?: string;
  itemNotes?: string;
  /** Line load weight in metric tonnes (dispatch trip planning) */
  weightTonnes?: number;
  /** TRACKABLE lines: the chosen register units (quantity derives from these) */
  unitIds?: string[];
  /** PURCHASE ON SALE: create a production run for THIS sale's line —
   *  run qty is locked to the line qty; output never touches stock. */
  produceDirect?: boolean;
  /** NON-INVENTORY LINE (2026-12-18): a typed item NOT in the catalog — the
   *  name + rate + GST + qty ride the document only (no stock, no ledger;
   *  itemId is then undefined). */
  nonInventoryName?: string;
  /** PURCHASE ON SALE: this line's bulk-modal toggle — true mints the item's
   *  configured purchase GRN alongside the sale, false opts the line out
   *  (undefined = not configured / no choice; the item master decides). */
  purchaseOnSale?: boolean;
  /** Run configuration for a produceDirect line (one-shot input; see
   *  SaleDirectRunInput — the run row persists it, not the sale line). */
  production?: SaleDirectRunInput;
}

export interface PurchaseOrderItemInput extends SalesOrderItemInput {
  receivedQuantity?: number;
  /** SERIALIZED line (asset item): the ONE unit this line enters (serial +
   *  the item's declared-key values); quantity is fixed at 1. */
  unitEntry?: {
    serialNumber: string;
    attributes?: Record<string, string | number>;
  };
}


