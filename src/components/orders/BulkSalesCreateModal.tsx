import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  X,
  Plus,
  Trash2,
  Layers,
  AlertTriangle,
  ClipboardPaste,
  CheckCircle2,
  Boxes,
  Ban,
} from 'lucide-react';
import { Party, Item, ItemLocation, CompanySettings, SalesStage, BatchMix, isInternalParty } from '../../types';
import { cloudStore } from '../../services/cloudStore';
import { SearchableSelect } from './SearchableSelect';

/**
 * Produce-&-sell-directly run config captured per line (client draft — the
 * server persists it on the production_batches run row, not the sale line;
 * same shape as the single-create form's DirectRunConfig).
 */
interface BulkRunConfig {
  date: string;
  supervisorName: string;
  temperature: string;
  notes: string;
  /** ingredient itemId → the stock location its consumption leaves from */
  sources: Record<string, string>;
}

/** One item line inside a draft document. */
interface BulkItemLine {
  id: string;
  itemId: string;
  /** Pasted item text that could not be matched — flagged until fixed */
  itemRaw?: string;
  quantity: string;
  rate: string;
  gstRate: string;
  /** Stock location the line dispatches (deducts) FROM — defaults to the
   *  item's first assigned location; the picker chooses any assigned one */
  locationName?: string;
  /** PRODUCE & SELL DIRECTLY: a run bound to the eventual sale makes this
   *  line's output (never enters stock) */
  produceDirect?: boolean;
  production?: BulkRunConfig;
  /** PURCHASE ON SALE (2026-12-18): the line's per-line toggle, mirrored next
   *  to Produce — true mints the item's configured purchase GRN with the
   *  eventual sale, false opts this line out (DEFAULTS ON when the item
   *  carries the enabled purchase-on-sale config; undefined = item not
   *  configured — no toggle, no GRN regardless). */
  purchaseOnSale?: boolean;
  /** NON-INVENTORY ITEM (2026-12-18): a TYPED item not in the catalog — the
   *  name rides the document only (no stock, no ledger); defined (even '') =
   *  the line is in non-inventory mode with the name input showing. */
  nonInventoryName?: string;
}

/** One draft document: its own stage type, date, party, item LINES (one or
 *  many), one-shot inventory toggle and payment settlement. In the grid the
 *  document's item lines are consecutive rows — the document-level columns
 *  span them. */
interface BulkDoc {
  id: string;
  stage: SalesStage;
  date: string;
  /** Reference number typed by the user — wins over the prefilled auto
   *  number (undefined/empty = the docNumbers suggestion is used at save) */
  number?: string;
  partyId: string;
  /** Pasted party text that could not be matched — flagged until fixed */
  partyRaw?: string;
  /** SALE TO A LOCATION (2026-12-15, internal transfer): the row's recipient
   *  is a stock location, not a party — the goods transfer FROM the line
   *  locations TO this location (always on credit; the GRN is auto-issued).
   *  The picker token `loc:<locationId>` flips the row. */
  partyKind: 'party' | 'location' | 'nonparty';
  locationId: string;
  /** NON-PARTY SALE (2026-12-18): the recipient is a TYPED entity that is not
   *  a party in the database — a bill-to name for invoicing only (no ledger).
   *  partyId stays empty and the doc's money MUST settle into a Cash/Bank
   *  account (credit is refused — server + UI both enforce it). The picker
   *  token `__nonparty__` flips the row. */
  nonPartyName?: string;
  /** Compulsory fleet vehicle attachment (same rule as the Add Sale form) */
  vehicleId: string;
  /** DISPATCH DRIVER (2026-12-17, optional Select Driver column): one of the
   *  attached vehicle's day/night drivers — blank = explicitly NO driver for
   *  this trip (never the day fallback); 'day'/'night' resolved at save. */
  driverId: string;
  /** Outsourced plate — set when vehicleId is the '__out__' marker */
  outsourcedNo: string;
  /** Load weight of the whole document — ONE common value for all its items
   *  (rides the sale master; the trip slip's load derives from it) */
  weight: string;
  /** Trip plan — drop site address + travel distance (km), per document */
  siteAddress: string;
  distanceKm: string;
  /** Include-gate: ON → transport cost (weight × distance × rate + own GST)
   *  is added to the document; OFF → nothing added. Independent of the rate:
   *  rate + GST are ALWAYS captured (always saved), even with the toggle off. */
  includeTransport: boolean;
  freightRate: string;
  freightGst: string;
  items: BulkItemLine[];
  // Per-document one-shot inventory application (quotation never deducts;
  // invoice deducts permanently — the flag is forced on there)
  updateInventory: boolean;
  // Per-document payment settlement (sales order & invoice stages)
  settlementType: 'none' | 'credit' | 'account';
  settlementAccountId: string;
  paymentMode: string;
  /** PER-DOC PAYMENT (2026-12-02, replacing the batch-level mode): 'credit'
   *  (default) books the plain credit flow; a Cash/Bank account id keeps the
   *  SAME credit sale flow and adds one auto payment_in voucher for THIS
   *  document's grand total into that account. Quotation rows carry no
   *  money flow — an account there is a save-time error. */
  paymentValue: string;
}

// 2026-11-20 (user directive): bulk creation offers ONLY Quotation and Sales
// Order — direct invoices are not creatable from this modal.
const STAGE_CHOICES: Array<{ id: SalesStage; label: string }> = [
  { id: 'quotation', label: 'Quotation' },
  { id: 'sales_order', label: 'Sales Order' },
];

/** Document number prefix per stage (mirrors suggestStageNumber): */
const PREFIX_BY_STAGE: Record<string, string> = {
  quotation: 'QUO',
  sales_order: 'SO',
};

const todayStr = () => new Date().toISOString().split('T')[0];

// SALE TO A LOCATION (2026-12-15): locations ride the recipient picker as
// typed tokens so one selection list serves both parties AND stock locations
// (a location row is an internal transfer — see partyKind/locationId above)
const LOCATION_TOKEN_PREFIX = 'loc:';
const locationToken = (locationId: string) => `${LOCATION_TOKEN_PREFIX}${locationId}`;
const isLocationToken = (v: string) => v.startsWith(LOCATION_TOKEN_PREFIX);
const locationFromToken = (v: string) => (isLocationToken(v) ? v.slice(LOCATION_TOKEN_PREFIX.length) : '');

const emptyItemLine = (): BulkItemLine => ({
  id: `bulkline-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
  itemId: '',
  quantity: '',
  rate: '',
  gstRate: '',
});

const emptyDoc = (): BulkDoc => ({
  id: `bulkdoc-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
  stage: 'sales_order',
  date: todayStr(),
  partyId: '',
  partyKind: 'party',
  locationId: '',
  vehicleId: '',
  driverId: '',
  outsourcedNo: '',
  weight: '',
  siteAddress: '',
  distanceKm: '',
  includeTransport: false,
  freightRate: '',
  freightGst: '0',
  items: [emptyItemLine()],
  updateInventory: false,
  settlementType: 'none',
  settlementAccountId: '',
  paymentMode: 'bank_transfer',
  paymentValue: 'credit',
});

interface BulkSalesCreateModalProps {
  isOpen: boolean;
  onClose: () => void;
  parties: Party[];
  items: Item[];
  /** Stockyard location masters (§2) — the recipient choices of a LOCATION
   *  sale (internal transfer): picked in the same selection list as parties. */
  locations: ItemLocation[];
  settings: CompanySettings;
  /** All document numbers already in use (auto numbering skips them) */
  existingNumbers: string[];
  /** Same mutator the single-create form uses (one call per document) */
  onAddSale: (payload: any) => any;
  /** QUICK PARTY CREATE (2026-12-02): minimal legal-name-only party creation
   *  from any row's party picker; resolves with the server-minted party
   *  (caller reloads the parties cache). Omitted when the operator lacks
   *  manage_parties — the option does not render. */
  onQuickCreateParty?: (legalName: string) => Promise<{ party?: Party; error?: string }>;
  /** AUTO PAYMENT-IN (2026-12-02): posts one payment_in voucher into the
   *  chosen Cash/Bank account for a money-stage document's grand total
   *  (the sale itself stays on the credit flow). */
  onAutoPaymentIn?: (pay: { partyId: string; amount: number; date: string; accountId: string; paymentMode?: string; saleNumber?: string }) => void;
  /** NON-RST SALES (2026-12-18): 'nonrst' = sales orders numbered SO-YYYY-NNNN
   *  with NO dispatch trip (no vehicle / driver / weight / distance / site /
   *  fleet cost / transport). Sales Order stage only. Default 'rst'. */
  saleKind?: 'rst' | 'nonrst';
}

export function BulkSalesCreateModal({
  isOpen,
  onClose,
  parties,
  items,
  locations,
  settings,
  existingNumbers,
  onAddSale,
  onQuickCreateParty,
  onAutoPaymentIn,
  saleKind = 'rst',
}: BulkSalesCreateModalProps) {
  const isNonRst = saleKind === 'nonrst';
  const [docs, setDocs] = useState<BulkDoc[]>([]);
  const [error, setError] = useState<string | null>(null);
  // CREATE CANCELLED RST (2026-12-17): batch-level toggle, DISABLED by
  // default. When ON every row of the batch records a plain cancelled RST
  // entry — the only captured inputs are Type (fixed to Sales Order), REF/RST
  // and Date; the entry books NO ledger voucher, NO stock movement and NO
  // party, and is FROZEN forever (no edit/stage/delete afterwards).
  const [cancelledRstModeRaw, setCancelledRstMode] = useState(false);
  // Cancelled RST is an RST-only registration — never in the Non-RST grid.
  const cancelledRstMode = cancelledRstModeRaw && !isNonRst;
  const [isPasteOpen, setIsPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [pasteReport, setPasteReport] = useState<{ ok: number; badParties: string[]; badItems: string[] } | null>(null);

  // PER-DOC PAYMENT (2026-12-02, replaced the batch-level mode after the
  // user's change): each row settles into its own account via the payment
  // column ('credit' = plain credit flow, no voucher).

  // QUICK CREATE PARTY (2026-12-02, DIALOG RETIRED): the picker's
  // "Create New Party…" option now switches the row to an INLINE legal-name
  // input (like the outsourced-vehicle column) and the party is created at
  // SAVE time — party first, then the document (see handleSubmitBatch).

  // Fresh batch every time the modal opens — ONE empty document to start;
  // more rows via "Add Row" / paste-in
  useEffect(() => {
    if (!isOpen) return;
    setDocs(Array.from({ length: 1 }, emptyDoc));
    setCancelledRstMode(false); // the toggle always opens DISABLED
    setError(null);
    setIsPasteOpen(false);
    setPasteText('');
    setPasteReport(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // Toggling flips the whole batch to the simplified cancelled-RST entry
  // grid — the rows are reset (one clean row per side) so no stale party /
  // item / vehicle data rides along a mode switch.
  const toggleCancelledRst = () => {
    setCancelledRstMode((v) => !v);
    setDocs([emptyDoc()]);
    setError(null);
    setPasteReport(null);
  };

  const productItems = useMemo(() => items.filter((i) => i.type === 'product' && i.isActive), [items]);

  // Cash/Bank accounts + fleet vehicles are read straight from the cloud store
  // (the same sources the single-create form uses); keyed on isOpen so each
  // open re-reads them.
  const activeAccounts = useMemo(() => {
    try {
      return cloudStore.getAccounts().filter((a) => a.isActive);
    } catch {
      return [];
    }
  }, [isOpen]);

  const fleetVehicles = useMemo(() => {
    try {
      return cloudStore.getVehicles();
    } catch {
      return [];
    }
  }, [isOpen]);

  // Driver-mapped vehicles ONLY (2026-11-30 client rule): a sales order's
  // dispatch vehicle must carry a mapped driver — at least ONE of its two
  // shift slots (day or night — 2026-12-17); unmapped trucks never appear
  // in the list and the batch save refuses them.
  const mappedFleetVehicles = useMemo(
    () => fleetVehicles.filter((v) => !!v.currentDriverId || !!(v as any).nightDriverId),
    [fleetVehicles]
  );

  // --- PRODUCE & SELL DIRECTLY (2026-11-16) — same semantics as the single-
  // create form: the recipe resolves to the item's ONE batch mix (one active
  // recipe per output item is strict), the run quantity stays locked to the
  // line quantity, and the output never enters stockyard stock (raw materials
  // still consume FIFO; the eventual sale posts no dispatch outward).
  const batchMixes = useMemo(() => {
    try {
      return cloudStore.getBatchMixes();
    } catch {
      return [];
    }
  }, [isOpen]);
  const activeMixByItem = useMemo(() => {
    const map = new Map<string, BatchMix>();
    for (const m of batchMixes) {
      if (m.isActive !== false) map.set(m.outputItemId, m);
    }
    return map;
  }, [batchMixes]);

  /** Seed a run config for an item: the recipe (its run rows render beneath
   *  the line) — but NO location is pre-selected anywhere (2026-12-03): each
   *  ingredient's sourcing location is a deliberate pick, so every source sits
   *  empty and the save-blocks until the user chooses one. */
  const defaultRunConfig = (itemId: string, date: string): BulkRunConfig | undefined => {
    const mix = activeMixByItem.get(itemId);
    if (!mix) return undefined;
    const sources: Record<string, string> = {};
    for (const ing of mix.ingredients || []) {
      const ingItem = items.find((it) => it.id === ing.itemId);
      if (!ingItem || ingItem.type === 'service') continue;
      sources[ing.itemId] = '';
    }
    return { date, supervisorName: '', temperature: '', notes: '', sources };
  };

  /** Assigned locations of an item (deduped display names). */
  const itemLocationChoices = (item?: Item) => {
    if (!item) return [] as string[];
    const raw = item.locations && item.locations.length > 0
      ? item.locations.map((l) => l.locationName?.trim() || '')
      : (item.stockLocation || '').split(',').map((s) => s.trim());
    const seen = new Set<string>();
    return raw.filter((n) => {
      if (!n || seen.has(n.toLowerCase())) return false;
      seen.add(n.toLowerCase());
      return true;
    });
  };

  /** Assigned locations of an item WITH their per-bucket stock (deduped) —
   *  the dispatch-location picker's data (same shape the single-create form
   *  builds from the item master). */
  const itemLocationsWithStock = (item?: Item): Array<{ locationName: string; currentStock: number }> => {
    if (!item) return [];
    const raw = item.locations && item.locations.length > 0
      ? item.locations
      : (item.stockLocation
          ? item.stockLocation.split(',').map((s) => ({ locationName: s.trim(), currentStock: item.currentStock || 0 }))
          : []);
    const seen = new Set<string>();
    const out: Array<{ locationName: string; currentStock: number }> = [];
    for (const l of raw) {
      const n = l.locationName?.trim();
      if (!n || seen.has(n.toLowerCase())) continue;
      seen.add(n.toLowerCase());
      out.push({ locationName: n, currentStock: Number((l as any).currentStock) || 0 });
    }
    return out;
  };

  const toggleLineProduce = (doc: BulkDoc, line: BulkItemLine) => {
    if (line.produceDirect) {
      patchLine(doc.id, line.id, { produceDirect: false, production: undefined });
    } else {
      const cfg = defaultRunConfig(line.itemId, doc.date);
      if (!cfg) return; // recipe-less item — the toggle renders disabled
      patchLine(doc.id, line.id, { produceDirect: true, production: cfg });
    }
  };

  // PURCHASE ON SALE (2026-12-18): whether this item's line CAN mint its
  // configured purchase GRN — the item master carries the enabled toggle +
  // a complete vendor config (the same gate the auto-mint enforces server-side)
  const posConfigured = (itemId: string) => {
    const it = items.find((p) => p.id === itemId);
    return Boolean(it && it.purchaseOnSaleEnabled && (it as any).purchaseOnSalePartyId);
  };

  const toggleLinePurchase = (doc: BulkDoc, line: BulkItemLine) => {
    if (!posConfigured(line.itemId)) return; // unconfigured item — the toggle renders plain
    // An OFF→ON click re-arms the line (the default-ON semantics carry true);
    // ON→OFF is the explicit per-line opt-out (the payload sends false).
    patchLine(doc.id, line.id, { purchaseOnSale: !line.purchaseOnSale });
  };

  const setLineIngredientSource = (doc: BulkDoc, line: BulkItemLine, ingredientItemId: string, locationName: string) => {
    const base = line.production || defaultRunConfig(line.itemId, doc.date) || { date: doc.date, supervisorName: '', temperature: '', notes: '', sources: {} };
    patchLine(doc.id, line.id, {
      production: { ...base, sources: { ...base.sources, [ingredientItemId]: locationName } },
    });
  };

  // Per-document numbers: each document is numbered from ITS OWN stage's
  // sequence (QUO-… / SO-… / INV-…), always skipping every number already in
  // the books plus the ones handed out earlier in this batch.
  const stagePattern = docs.map((d) => d.stage).join('|');
  const docNumbers = useMemo(() => {
    const used = new Set(existingNumbers);
    const year = new Date().getFullYear();
    const nextForPrefix = new Map<string, number>();
    // RST (2026-10-28): sales_order numbers are BARE serials ('0001', no
    // prefix/year); the batch continues the global serial — skipping every
    // serial already in the books AND one past the highest in use (deleted
    // orders' numbers stay spent server-side).
    let serialStart = 0;
    for (const v of used) {
      if (/^\d+$/.test(String(v))) serialStart = Math.max(serialStart, parseInt(String(v), 10));
    }
    const mk = (prefix: string, n: number) =>
      prefix === 'RST' ? String(n).padStart(4, '0') : `${prefix}-${year}-${String(n).padStart(4, '0')}`;
    // Hand-typed reference numbers are RESERVED too — the auto suggestions
    // never collide with what the user typed on another document.
    for (const d of docs) {
      const typed = (d.number || '').trim();
      if (typed) used.add(typed);
    }
    return docs.map((doc) => {
      let prefix = PREFIX_BY_STAGE[doc.stage] || 'SO';
      // NON-RST (2026-12-18): sales orders take SO-YYYY-NNNN, not the RST serial
      if (doc.stage === 'sales_order') prefix = isNonRst ? 'SO' : 'RST';
      let n = nextForPrefix.get(prefix) || (prefix === 'RST' ? serialStart + 1 : 1);
      while (used.has(mk(prefix, n))) n++;
      const num = mk(prefix, n);
      used.add(num);
      nextForPrefix.set(prefix, n + 1);
      return num;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stagePattern, existingNumbers, docs.length, docs.map((d) => d.number).join('|')]);

  // Per-line totals (same 2dp rounding as the single-create form)
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const formatCurrency2 = (amount: number) =>
    new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: settings.currency?.code || 'INR',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(round2(amount));

  const calcLine = (line: BulkItemLine) => {
    const lineTotal = (Number(line.quantity) || 0) * (Number(line.rate) || 0);
    const subtotal = round2(lineTotal);
    const taxAmount = round2((lineTotal * (Number(line.gstRate) || 0)) / 100);
    return { subtotal, taxAmount, totalAmount: round2(subtotal + taxAmount) };
  };

  const calcDoc = (doc: BulkDoc) =>
    doc.items.reduce(
      (acc, line) => {
        const c = calcLine(line);
        return { subtotal: round2(acc.subtotal + c.subtotal), taxAmount: round2(acc.taxAmount + c.taxAmount), totalAmount: round2(acc.totalAmount + c.totalAmount) };
      },
      { subtotal: 0, taxAmount: 0, totalAmount: 0 }
    );

  // Fleet cost (per-sale): weight × distance × rate + its own GST slab. The
  // grand doc total includes both (computed client-side for display; the
  // server recomputes authoritative stage totals on save). toNum keeps null /
  // garbage states from ever producing NaN.
  const toNum = (v: any): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  // Outsource check: an outsourced vehicle books NO transport cost — the
  // rate/GST inputs are disabled (forced 0) and the include-toggle is off
  const isOutsourcedDoc = (doc: BulkDoc) => doc.vehicleId === '__out__';

  /** SELECT DRIVER (2026-12-17): the attached vehicle's two drivers (day =
   *  its legacy assigned driver, night = its night-shift driver). Optional —
   *  an empty pick means this trip carries NO driver at all. Names ride the
   *  hydrated vehicle rows (JOINed live from the employees master). */
  const vehicleDriverOptions = (doc: BulkDoc): Array<{ value: string; label: string; sub?: string }> => {
    const veh = fleetVehicles.find((v) => v.id === doc.vehicleId) as any;
    if (!veh) return [];
    const out: Array<{ value: string; label: string; sub?: string }> = [];
    if (veh.currentDriverId) out.push({ value: veh.currentDriverId, label: veh.currentDriverName || 'Day driver', sub: 'Day shift driver' });
    if (veh.nightDriverId) out.push({ value: veh.nightDriverId, label: veh.nightDriverName || 'Night driver', sub: 'Night shift driver' });
    return out;
  };
  // NON-RST (2026-12-18): no transport — the doc total never carries fleet cost
  const fleetCostOf = (doc: BulkDoc) =>
    !isNonRst && doc.includeTransport && !isOutsourcedDoc(doc)
      ? round2(toNum(doc.weight) * toNum(doc.distanceKm) * toNum(doc.freightRate))
      : 0;
  const fleetGstOf = (doc: BulkDoc) =>
    round2((fleetCostOf(doc) * toNum(doc.freightGst)) / 100);

  // Mutators
  const patchDoc = (id: string, patch: Partial<BulkDoc>) => {
    setDocs((prev) => prev.map((d) => (d.id === id ? { ...d, ...patch } : d)));
  };

  const patchLine = (docId: string, lineId: string, patch: Partial<BulkItemLine>) => {
    setDocs((prev) =>
      prev.map((d) =>
        d.id !== docId ? d : { ...d, items: d.items.map((l) => (l.id === lineId ? { ...l, ...patch } : l)) }
      )
    );
  };

  // Stage is a document property — switching re-seeds that document's
  // stage-driven defaults (settlement + inventory); item lines are kept.
  const setDocStage = (doc: BulkDoc, stage: SalesStage) => {
    if (doc.stage === stage) return;
    patchDoc(doc.id, {
      stage,
      // 2026-10-28 client rule: quotation touches nothing; SO / direct
      // invoice ALWAYS dispatch AND book the forced CREDIT flow.
      settlementType: stage === 'quotation' ? 'none' : 'credit',
      settlementAccountId: '',
      updateInventory: stage !== 'quotation',
    });
  };

  const handleLineChange = (doc: BulkDoc, line: BulkItemLine, field: keyof BulkItemLine, value: string) => {
    if (field === 'itemId') {
      // NON-INVENTORY ITEM (2026-12-18): the picker's last option flips the
      // line to the typed-name mode — the name input replaces the item picker
      // (rate/GST/qty stay the row's own; the line carries NO stock effects:
      // no dispatch location, no produce toggle, no purchase toggle). The GST
      // defaults to 0% (user request — an empty "--" cell reads as locked).
      if (value === '__nonitem__') {
        patchLine(doc.id, line.id, {
          itemId: '', itemRaw: undefined, nonInventoryName: '',
          // GST defaults to 0% (user request — an empty "--" cell reads
          // as locked); qty/rate already typed are kept.
          gstRate: '0',
          produceDirect: false, production: undefined, purchaseOnSale: undefined,
        });
        return;
      }
      // Back to a CATALOG item: drop the non-inventory mode entirely.
      if (line.nonInventoryName !== undefined) {
        patchLine(doc.id, line.id, { ...emptyItemLine(), id: line.id, itemId: value });
        return;
      }
      const prod = productItems.find((p) => p.id === value);
      const patch: Partial<BulkItemLine> = { itemId: value, itemRaw: undefined };
      if (prod) {
        patch.rate = String(prod.salePrice ?? 0);
        patch.gstRate = String(prod.taxRateGst ?? 0);
      }
      // LOCATION IS A DELIBERATE PICK (2026-12-03): no default dispatch
      // location is pre-selected — the cell shows "Please select a location"
      // and the save refuses money-stage lines without one (produce-direct &
      // asset lines post no yard dispatch, so they don't need one).
      // Produce-direct DEFAULTS ON when the item has its own recipe (user
      // directive 2026-11-19, matching the sale order form); a recipe-less
      // item drops the toggle (the server refuses recipe-less produce lines
      // outright).
      const cfg = defaultRunConfig(value, doc.date);
      patch.produceDirect = Boolean(cfg);
      patch.production = cfg;
      // PURCHASE ON SALE (2026-12-18): the line toggle mirrors Produce's
      // default-ON rule — a configured item's line starts ON (its GRN mints
      // with the sale); an unconfigured item's line carries undefined (the
      // toggle renders plain "—" and no GRN posts regardless).
      patch.purchaseOnSale = posConfigured(value) ? true : undefined;
      patchLine(doc.id, line.id, patch);
      return;
    }
    patchLine(doc.id, line.id, { [field]: value } as Partial<BulkItemLine>);
  };

  /** Runs can't ride asset lines — asset items ship register units. */
  const isBulkAssetLine = (itemId: string) =>
    items.find((it) => it.id === itemId)?.type === 'asset';

  const addDocument = (count: number) => {
    setDocs((prev) => [...prev, ...Array.from({ length: count }, emptyDoc)]);
  };

  /** Adds another item line to this document (the ＋ Item control on its last line) */
  const addLineToDoc = (docId: string) => {
    setDocs((prev) =>
      prev.map((d) => (d.id === docId ? { ...d, items: [...d.items, emptyItemLine()] } : d))
    );
  };

  /** Removes an item line; a document that loses its last line is removed */
  const removeLine = (docId: string, lineId: string) => {
    setDocs((prev) => {
      const target = prev.find((d) => d.id === docId);
      if (!target) return prev;
      if (target.items.length === 1) {
        // The document's last line — the document itself is removed
        return prev.length === 1 ? prev : prev.filter((d) => d.id !== docId);
      }
      return prev.map((d) => (d.id === docId ? { ...d, items: d.items.filter((l) => l.id !== lineId) } : d));
    });
  };

  const removeDoc = (docId: string) => {
    if (docs.length === 1) return;
    setDocs((prev) => prev.filter((d) => d.id !== docId));
  };

  // --- Excel paste -----------------------------------------------------------
  // Expected columns per line: Party | Item | Quantity | Rate (tab or comma
  // separated; copies straight out of Excel / Google Sheets). CONSECUTIVE
  // lines with the same party are merged into one document (its multiple
  // items); a line with a different (or unmatched) party starts a new one.
  const normKey = (s: string) => (s || '').trim().toLowerCase().replace(/\s+/g, ' ');

  const matchParty = (raw: string): Party | undefined => {
    const key = normKey(raw);
    if (!key) return undefined;
    return (
      parties.find((p) => normKey(p.name) === key) ||
      parties.find((p) => normKey(p.tradeName || '') === key) ||
      parties.find((p) => normKey(p.name).includes(key)) ||
      parties.find((p) => normKey(p.tradeName || '').includes(key))
    );
  };

  // LOCATION matching for pasted rows — a pasted stock-location name imports
  // the row as a sale to a location (internal transfer), not as a bad party
  const matchLocation = (raw: string): ItemLocation | undefined => {
    const key = normKey(raw);
    if (!key || locations.length === 0) return undefined;
    return (
      locations.find((l) => normKey(l.name) === key) ||
      locations.find((l) => normKey(l.code || '') === key) ||
      locations.find((l) => normKey(l.name).includes(key))
    );
  };

  const matchItem = (raw: string): Item | undefined => {
    const key = normKey(raw);
    if (!key) return undefined;
    return (
      productItems.find((p) => normKey(p.code) === key) ||
      productItems.find((p) => normKey(p.name) === key) ||
      productItems.find((p) => normKey(p.code).includes(key)) ||
      productItems.find((p) => normKey(p.name).includes(key))
    );
  };

  const importPaste = useCallback(
    (text: string) => {
      // Cancelled RST entries import nothing — a party/items paste is
      // meaningless for a plain registration.
      if (cancelledRstMode) return;
      const lines = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      if (lines.length === 0) return;

      // Skip a header line when the first row looks like column names
      const looksLikeHeader = /party|customer|client|item|material|product|qty|quantity/i.test(lines[0]);
      const dataLines = looksLikeHeader ? lines.slice(1) : lines;

      const badParties = new Set<string>();
      const badItems = new Set<string>();
      const imported: BulkDoc[] = [];
      let ok = 0;
      let lastPartyKey = '\u0000-none\u0000';

      dataLines.forEach((line) => {
        const cells = line.includes('\t') ? line.split('\t') : line.split(',');
        const get = (i: number) => (cells[i] ?? '').trim();
        const recipientRaw = get(0);
        const party = matchParty(recipientRaw);
        const location = !party ? matchLocation(recipientRaw) : undefined;
        const item = matchItem(get(1));
        const qty = get(2);
        const rate = get(3);
        // Recipient key drives the same-party grouping: a party id, a location
        // token, or a raw bucket for unmatched text
        const partyKey = party
          ? party.id
          : location
          ? locationToken(location.id)
          : `raw:${normKey(recipientRaw) || Math.random()}`;
        if (!party && !location) badParties.add(recipientRaw || '(empty)');
        if (!item) badItems.add(get(1) || '(empty)');
        if ((party || location) && item && Number(qty) > 0) ok++;

        const lineDraft: BulkItemLine = {
          ...emptyItemLine(),
          itemId: item?.id || '',
          itemRaw: item ? undefined : get(1),
          quantity: qty,
          rate: rate || String(item?.salePrice ?? ''),
          gstRate: String(item?.taxRateGst ?? 0),
        };

        // Same recipient as the previous pasted line → another item of THAT doc
        const prevDoc = imported[imported.length - 1];
        const groupingKey = (party || location) ? partyKey : '\u0000-none\u0000';
        if (prevDoc && (party || location) && partyKey === lastPartyKey) {
          prevDoc.items.push(lineDraft);
        } else {
          imported.push({
            ...emptyDoc(),
            stage: 'sales_order',
            date: todayStr(),
            partyId: party?.id || '',
            partyKind: location ? 'location' : 'party',
            locationId: location?.id || '',
            partyRaw: party || location ? undefined : recipientRaw,
            items: [lineDraft],
          });
          lastPartyKey = groupingKey === '\u0000-none\u0000' ? '\u0000-none\u0000' : partyKey;
        }
      });

      setDocs((prev) => {
        // A still-untouched grid (only the untouched default documents) is
        // replaced outright; otherwise the imported documents are appended
        const base = prev.every(
          (d) =>
            (d.partyKind === 'party'
              ? !d.partyId && !d.partyRaw
              : !d.locationId) &&
            d.items.every((l) => !l.itemId && !l.itemRaw && !l.quantity && !l.rate)
        )
          ? []
          : prev;
        return [...base, ...imported];
      });
      setPasteReport({ ok, badParties: [...badParties], badItems: [...badItems] });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [parties, locations, productItems]
  );

  // Pasting DIRECTLY anywhere onto the grid (Ctrl+V) fills new rows — the
  // fastest path from a spreadsheet to a batch of documents.
  const handleGridPaste = (e: React.ClipboardEvent) => {
    // No paste import in cancelled-RST mode — see importPaste
    if (cancelledRstMode) return;
    // Leave the textarea and every text/number input's own paste intact
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT')) return;
    const text = e.clipboardData.getData('text/plain') || '';
    if (!text.trim()) return;
    // Only intercept genuine multi-cell pastes; single-value copies should
    // not swallow a plain paste into an input.
    if (!(text.includes('\t') || text.includes('\n'))) return;
    e.preventDefault();
    importPaste(text);
  };

  // --- Submit ----------------------------------------------------------------
  const handleSubmitBatch = async () => {
    // FINAL reference numbers: a typed number wins; empty falls back to the
    // auto suggestion at save time. Typing is validated here.
    const finalNumbers = docs.map((doc, i) => (doc.number || '').trim() || docNumbers[i] || '');
    const firstSeenNum = new Map<string, number>();
    for (let i = 0; i < finalNumbers.length; i++) {
      const typed = (docs[i].number || '').trim();
      const num = finalNumbers[i];
      // Auto suggestions are unique by construction; typed numbers are not
      if (typed) {
        if (existingNumbers.includes(typed)) {
          setError(`Document ${i + 1} (${typed}): that reference number is already in use in the books — pick a different one.`);
          return;
        }
        if (firstSeenNum.has(num)) {
          setError(`Documents ${firstSeenNum.get(num)! + 1} and ${i + 1}: both use the reference number "${num}" — pick different numbers.`);
          return;
        }
      }
      if (num) firstSeenNum.set(num, i);
    }

    // CREATE CANCELLED RST (2026-12-17): the simplified batch — each row folds
    // into ONE plain cancelled RST payload (RST number + date only; the server
    // forces the sales-order stage, books no ledger and moves no stock, and
    // the entry is frozen the moment it lands).
    if (cancelledRstMode) {
      for (let i = 0; i < docs.length; i++) {
        const doc = docs[i];
        if (!doc.date) {
          setError(`Row ${i + 1}: Please pick the RST date.`);
          return;
        }
        onAddSale({
          saleNumber: finalNumbers[i] || undefined,
          date: doc.date,
          isCancelledRst: true,
          items: [],
          stage: {
            stageType: 'sales_order',
            ...(finalNumbers[i] ? { stageNumber: finalNumbers[i] } : {}),
            date: doc.date,
            updateInventory: false,
            updateCash: false,
          },
        });
      }
      onClose();
      return;
    }

    for (let i = 0; i < docs.length; i++) {
      const doc = docs[i];
      const num = finalNumbers[i] || `document ${i + 1}`;
      // RECIPIENT: a party (picker selection OR a new party typed inline —
      // partyRaw is that new legal name, created at save before the document,
      // a blank inline input is a validation error), OR a stock LOCATION
      // (SALE TO A LOCATION, internal transfer — 2026-12-15), OR a NON-PARTY
      // (2026-12-18: a typed bill-to name with no ledger; its money settles
      // into a bank account — credit is refused).
      const isNonPartyDoc = doc.partyKind === 'nonparty';
      const isNewPartyName = doc.partyKind === 'party' && !doc.partyId && doc.partyRaw !== undefined;
      const isLocationSale = doc.partyKind === 'location';
      if (isNonPartyDoc) {
        if (!doc.nonPartyName?.trim()) {
          setError(`Document ${i + 1} (${num}): Type the non-party entity's name (or pick a party from the list).`);
          return;
        }
        if (doc.stage !== 'quotation') {
          // NON-PARTY (2026-12-18, user rule): no credit, ever — a bank
          // account is COMPULSORY (never preselected; the server refuses too).
          if (!activeAccounts.some((a) => a.id === doc.paymentValue)) {
            setError(`Document ${i + 1} (${num}): Non-party sales cannot be booked on credit — you have to select a bank account for this sales order.`);
            return;
          }
        }
      } else if (isLocationSale) {
        if (!doc.locationId) {
          setError(`Document ${i + 1} (${num}): Please select the destination location.`);
          return;
        }
        // The transfer records at the money stage ONLY — a quotation to a
        // location would move nothing (the picker also disables the choice)
        if (doc.stage === 'quotation') {
          setError(`Document ${i + 1} (${num}) is a sale to a location — it records at the Sales Order stage only (the GRN is issued on the save).`);
          return;
        }
      } else if (!doc.partyId && !isNewPartyName) {
        setError(`Document ${i + 1} (${num}): Please select a Party.`);
        return;
      } else if (isNewPartyName && !doc.partyRaw.trim()) {
        setError(`Document ${i + 1} (${num}): Type the new party's legal name (or pick one from the list).`);
        return;
      }
      // INLINE DUPLICATE FLAG (user rule: BLOCK, never silently reuse): an
      // inline name that already belongs to a party blocks the save.
      if (isNewPartyName) {
        const n = doc.partyRaw.trim().toLowerCase();
        const dup = parties.find((p) => p.name.trim().toLowerCase() === n);
        if (dup) {
          setError(`Document ${i + 1} (${num}): a party named "${dup.name}" already exists — select it from the party list instead of creating it.`);
          return;
        }
      }
      // Compulsory vehicle (same rule as the Add Sale form) — the trip slip
      // derives from this attachment. Quotation-stage documents ship without
      // one (same rule as the single-create form; the vehicle attaches when
      // the quotation advances).
      // NON-RST (2026-12-18): no dispatch trip — no vehicle required.
      if (!isNonRst && doc.stage !== 'quotation') {
      if (doc.vehicleId === '__out__') {
        if (!doc.outsourcedNo.trim()) {
          setError(`Document ${i + 1} (${num}): Enter the outsourced vehicle number.`);
          return;
        }
      } else {
        const attachedVeh = fleetVehicles.find((v) => v.id === doc.vehicleId);
        if (!attachedVeh) {
          setError(`Document ${i + 1} (${num}): Attach a fleet vehicle or mark the vehicle as Outsourced — sales orders always carry a dispatch trip.`);
          return;
        }
        // DRIVER MAPPING IS COMPULSORY (2026-11-30) — at least ONE shift-slot
        // driver (day OR night — 2026-12-17, two drivers per vehicle). The
        // SELECT DRIVER column itself stays optional (blank = driver-less
        // trip); this rule is about the vehicle's equipment, not the trip's.
        if (!attachedVeh.currentDriverId && !(attachedVeh as any).nightDriverId) {
          setError(`Document ${i + 1} (${num}): Vehicle ${attachedVeh.vehicleNo} has no driver mapped — map a day or night driver under Logistics → Vehicles & Machinery, or attach a driver-mapped vehicle.`);
          return;
        }
        // An explicitly chosen driver must belong to THIS vehicle (one of its
        // two shift slots)
        if (doc.driverId && doc.driverId !== attachedVeh.currentDriverId && doc.driverId !== (attachedVeh as any).nightDriverId) {
          setError(`Document ${i + 1} (${num}): The selected driver is not one of ${attachedVeh.vehicleNo}'s assigned (day/night) drivers — choose from the vehicle's own drivers.`);
          return;
        }
      }
      }
      // NON-INVENTORY lines (a typed name ride in the line's nonInventoryName)
      // are valid lines too — no catalog item, no location, no produce/purchase.
      const isNonInvLine = (l: BulkItemLine) => l.nonInventoryName !== undefined;
      const validLines = doc.items.filter((l) =>
        (isNonInvLine(l)
          ? l.nonInventoryName && Number(l.quantity) > 0 && Number(l.rate) > 0
          : l.itemId && Number(l.quantity) > 0 && Number(l.rate) > 0)
      );
      if (validLines.length === 0) {
        setError(`Document ${i + 1} (${num}): Add at least one valid item with a quantity and rate greater than zero.`);
        return;
      }
      // SALE TO A LOCATION — line-level rules of the internal transfer:
      // produced-on-demand lines and serial-tracked stock are party-sale only,
      // and every line must leave a bucket different from the destination.
      if (isLocationSale) {
        const producedLine = validLines.find((l) => l.produceDirect);
        if (producedLine) {
          const nm = items.find((it) => it.id === producedLine.itemId)?.name || 'a produce-direct line';
          setError(`Document ${i + 1} (${num}): "${nm}" is a produce-and-sell-directly line — record those on a normal party sale (transfers move existing stock only).`);
          return;
        }
        const assetLine = validLines.find((l) => items.find((it) => it.id === l.itemId)?.type === 'asset');
        if (assetLine) {
          const nm = items.find((it) => it.id === assetLine.itemId)?.name || 'A serial-tracked item';
          setError(`Document ${i + 1} (${num}): "${nm}" is serial-tracked — trackable stock cannot be transferred to a location (record it as a normal party sale).`);
          return;
        }
        const targetName = locations.find((l) => l.id === doc.locationId)?.name?.trim().toLowerCase();
        const sameLocLine = targetName
          ? validLines.find((l) => (l.locationName || '').trim().toLowerCase() === targetName)
          : undefined;
        if (sameLocLine) {
          const nm = items.find((it) => it.id === sameLocLine.itemId)?.name || 'an item';
          setError(`Document ${i + 1} (${num}): "${nm}" leaves from the same location it is transferred to — a transfer must move stock BETWEEN two different locations.`);
          return;
        }
      }
      // PRODUCE & SELL DIRECTLY: every produce-direct line needs its recipe
      // (the toggle renders disabled without one) and every material
      // ingredient needs a sourcing location when the ingredient tracks
      // assigned locations.
      for (const line of validLines) {
        if (!line.produceDirect) continue;
        const lineItem = items.find((it) => it.id === line.itemId);
        const mix = activeMixByItem.get(line.itemId);
        if (!mix) {
          setError(`Document ${i + 1} (${num}): No recipe (batch mix) exists for "${lineItem?.name || 'this item'}" — create one in the Production module first.`);
          return;
        }
        for (const ing of mix.ingredients || []) {
          const ingItem = items.find((it) => it.id === ing.itemId);
          if (!ingItem || ingItem.type === 'service') continue;
          // Ingredient sourcing is a stock decision too — demanded with the
          // same stage rule as the dispatch location (quotation touches no
          // stock, its sources stay optional until the SO stage issues).
          if (doc.stage !== 'quotation'
            && !line.production?.sources?.[ing.itemId]?.trim()
            && itemLocationChoices(ingItem).length > 0) {
            setError(`Document ${i + 1} (${num}): Please select a source location for ${ingItem.name} on the "${lineItem?.name}" production run.`);
            return;
          }
        }
      }
      // LOCATION IS COMPULSORY (2026-12-03, SO stages): no default is applied
      // anywhere, so the user must pick where every stock-shipped line
      // deducts from. Quotation documents dispatch nothing — a location
      // there stays optional (the picks happen when the SO stage is issued).
      // Produce-direct lines post no outward dispatch; asset lines ship
      // register units — both are exempt. NON-INVENTORY lines (2026-12-18)
      // move no stock at all — they are exempt too.
      if (doc.stage !== 'quotation') {
        const missingLocLine = validLines.find((l) => {
          if (isNonInvLine(l)) return false;
          const prod = items.find((it) => it.id === l.itemId);
          return prod?.type !== 'asset' && !l.produceDirect && !l.locationName?.trim();
        });
        if (missingLocLine) {
          const nm = items.find((it) => it.id === missingLocLine.itemId)?.name || 'an item';
          setError(`Document ${i + 1} (${num}): Please select a location for "${nm}" — no location is pre-filled, choose the stock location this line dispatches from.`);
          return;
        }
      }
      if (!doc.date) {
        setError(`Document ${i + 1} (${num}): Please pick the document date.`);
        return;
      }
      // Transport-cost inclusion needs its computation basis (w × d × rate)
      if (!isNonRst && doc.includeTransport && !isOutsourcedDoc(doc)) {
        if (!(Number(doc.weight) > 0) || !(Number(doc.distanceKm) > 0)) {
          setError(`Document ${i + 1} (${num}): Including Transport Cost needs the doc weight (MT) and distance (km).`);
          return;
        }
        if (!(Number(doc.freightRate) > 0)) {
          setError(`Document ${i + 1} (${num}): Enter the Fleet Cost rate per tonne per KM.`);
          return;
        }
      }
      // (No settlement-account validation: 2026-10-28 — the money flow is
      // FORCE-BOOKED on credit for every SO / direct invoice; nothing to pick.)

      // PER-DOC PAYMENT (2026-12-02): 'credit' or a live Cash/Bank account —
      // quotations carry no money flow, so an account there is an error.
      // LOCATION rows: always on credit (user rule) — their column renders
      // disabled and any account pick is ignored at save.
      const wantsPayment = doc.partyKind !== 'location' && doc.paymentValue !== 'credit';
      if (wantsPayment) {
        if (doc.stage === 'quotation') {
          setError(`Document ${i + 1} (${num}) is a Quotation — quotations carry no money flow. Set its Payment back to Book on Credit.`);
          return;
        }
        if (!activeAccounts.some((a) => a.id === doc.paymentValue)) {
          setError(`Document ${i + 1} (${num}): the selected payment account is no longer active — pick another (or Book on Credit).`);
          return;
        }
      }
    }

    // SAVE-TIME PARTY CREATION (2026-12-02): rows in "new party" mode get
    // their party created FIRST — one sequential POST each — and only then
    // is the corresponding sales document created against the server-minted
    // id. The same inline name twice in one batch reuses the first creation
    // (never two POSTs for one party). The parties cache already reloaded by
    // the time the documents are booked (the App handler awaits it).
    const createdPartyByDoc = new Map<string, string>();
    const createdPartyByName = new Map<string, string>();
    for (const doc of docs) {
      if (doc.partyId || doc.partyRaw === undefined) continue;
      const name = doc.partyRaw.trim();
      if (!name) continue;
      let partyId = createdPartyByName.get(name.toLowerCase());
      if (!partyId && onQuickCreateParty) {
        const res = await onQuickCreateParty(name);
        if (!res?.party?.id) {
          setError(`Failed to create party "${name}"${res?.error ? `: ${res.error}` : ''}. Nothing was booked — fix the row and save again.`);
          return;
        }
        partyId = res.party.id;
        createdPartyByName.set(name.toLowerCase(), partyId);
      }
      if (partyId) createdPartyByDoc.set(doc.id, partyId);
    }

    docs.forEach((doc, i) => {
      // SALE TO A LOCATION rows book via the soldToLocationId FK only
      const isLocationSale = doc.partyKind === 'location';
      // NON-PARTY rows book against the typed bill-to name (no ledger) —
      // their money settles into the chosen bank account via the stage flow
      const isNonPartyRow = doc.partyKind === 'nonparty';
      // Party id: a picker selection, or the id minted for this row's new
      // party a moment ago
      const resolvedPartyId = doc.partyId || createdPartyByDoc.get(doc.id) || '';
      const itemsList = doc.items
        .filter((l) =>
          l.nonInventoryName !== undefined
            ? l.nonInventoryName && Number(l.quantity) > 0 && Number(l.rate) > 0
            : l.itemId && Number(l.quantity) > 0 && Number(l.rate) > 0)
        .map((line) => {
          // NON-INVENTORY ITEM (2026-12-18): a typed no-ledger line — the
          // name/qty/rate/GST ride the document; everything stock-related is
          // undefined (no dispatch, no produce run, no purchase GRN).
          if (line.nonInventoryName !== undefined) {
            return {
              nonInventoryName: line.nonInventoryName.trim(),
              itemId: undefined,
              quantity: Number(line.quantity),
              rate: Number(line.rate),
              gstRate: Number(line.gstRate) || 0,
              locationName: undefined,
              produceDirect: undefined,
              purchaseOnSale: undefined,
              production: undefined,
            };
          }
          // PRODUCE & SELL DIRECTLY: the run config rides the payload once —
          // the server records it on the sale-bound run (recipe auto-resolved
          // by item, qty locked, sourcing locations)
          const runMix = line.produceDirect ? activeMixByItem.get(line.itemId) : undefined;
          const runSrcs: Record<string, string> = line.production?.sources || {};
          // PURCHASE ON SALE (2026-12-18): the line toggle rides the payload
          // explicitly — true/false for a configured item (false = the line's
          // explicit opt-out; the server never mints it), undefined for
          // produced / location-transfer / unconfigured lines.
          const purchaseWanted =
            !runMix && !isLocationSale && posConfigured(line.itemId)
              ? line.purchaseOnSale === false ? false : true
              : undefined;
          return {
            itemId: line.itemId,
            quantity: Number(line.quantity),
            rate: Number(line.rate),
            gstRate: Number(line.gstRate) || 0,
            // LOCATION IS A DELIBERATE PICK (2026-12-03): only an explicit
            // selection rides the payload — the old first-assigned-bucket
            // fallback is gone (validation above refuses unset locations,
            // so an undefined here can't reach the server on a money stage).
            locationName: line.locationName?.trim() || undefined,
            produceDirect: runMix ? true : undefined,
            purchaseOnSale: purchaseWanted,
            production: runMix
              ? {
                  date: line.production?.date || doc.date,
                  supervisorName: line.production?.supervisorName?.trim() || undefined,
                  mixTemperatureCelsius: Number(line.production?.temperature) > 0
                    ? Number(line.production!.temperature)
                    : undefined,
                  notes: line.production?.notes?.trim() || undefined,
                  itemLocations: Object.entries(runSrcs)
                    .filter(([, loc]) => loc && loc.trim())
                    .map(([ingredientItemId, loc]) => ({ itemId: ingredientItemId, locationName: loc })),
                }
              : undefined,
          };
        });
      const { subtotal, taxAmount } = calcDoc(doc);
      // 2026-10-28 client rule: SO / direct-invoice docs ALWAYS apply the
      // dispatch + book the forced CREDIT flow (the server enforces this too —
      // payload values are explicit so the optimistic row matches instantly);
      // quotations touch nothing.
      const moneyStage = doc.stage === 'sales_order' || doc.stage === 'sales_invoice';
      const updateInventory = moneyStage ? true : false;
      // Dispatch: own fleet (FK) or OUTSOURCED (typed plate on the master)
      onAddSale({
        saleNumber: finalNumbers[i],
        // SALE TO A LOCATION (internal transfer): the destination FK only —
        // the SERVER resolves the internal location party (and auto-issues the
        // GRN); the client never picks or mints a hidden party. Normal rows
        // keep their picked/created party. NON-PARTY rows ride the typed
        // bill-to name (partyId stays undefined; server refuses credit).
        ...(isLocationSale
          ? { soldToLocationId: doc.locationId, partyId: undefined }
          : isNonPartyRow
            ? { partyId: undefined, nonPartyName: doc.nonPartyName!.trim() }
            : { partyId: resolvedPartyId }),
        date: doc.date,
        // NON-RST (2026-12-18): marks the sale; it carries no dispatch trip
        ...(isNonRst ? { isNonRst: true } : {}),
        ...(isNonRst
          ? {}
          : doc.vehicleId === '__out__'
          ? { vehicleNo: doc.outsourcedNo.trim().toUpperCase() }
          : { vehicleId: doc.vehicleId }),
        // SELECT DRIVER (2026-12-17): the explicit driver choice — one of the
        // vehicle's day/night drivers, or '' for a driver-less trip (never
        // the day fallback). Outsourced rows carry no fleet driver at all.
        ...((isNonRst || doc.vehicleId === '__out__' || !doc.vehicleId) ? {} : { driverId: doc.driverId || '' }),
        // ONE common load weight for the whole document (rides the sale master;
        // the trip slip's load derives from it — no per-line splitting)
        weightTonnes: isNonRst ? undefined : Number(doc.weight) || undefined,
        siteAddress: isNonRst ? undefined : doc.siteAddress.trim() || undefined,
        distanceKm: isNonRst ? undefined : Number(doc.distanceKm) || undefined,
        // Fleet cost: added to the document ONLY when the include-toggle is
        // on (never for an outsourced vehicle); the RATE + GST are ALWAYS
        // saved with the sale — the toggle gates the amount, not the pricing
        transportCharges: isNonRst ? 0 : fleetCostOf(doc),
        freightRatePerTonne: (isNonRst || isOutsourcedDoc(doc)) ? 0 : (Number(doc.freightRate) || undefined),
        freightGstRate: (isNonRst || isOutsourcedDoc(doc)) ? 0 : (Number(doc.freightGst) >= 0 ? Number(doc.freightGst) : undefined),
        items: itemsList,
        subtotal,
        taxAmount,
        totalAmount: docGrand(doc),
        stage: {
          stageType: doc.stage,
          stageNumber: finalNumbers[i],
          date: doc.date,
          // 2026-10-28 client rule: forced dispatch + forced credit at the
          // money stages; quotation carries no flow. NON-PARTY rows (2026-12-18)
          // are the one exception: their money books straight into the chosen
          // bank account (never credit — the server refuses anything else).
          updateInventory,
          updateCash: moneyStage,
          settlementType: moneyStage ? (isNonPartyRow ? 'account' : 'credit') : undefined,
          settlementAccountId: moneyStage && isNonPartyRow ? doc.paymentValue : undefined,
          paymentMode: moneyStage && isNonPartyRow
            ? (activeAccounts.find((a) => a.id === doc.paymentValue)?.type === 'cash' ? 'cash' : 'bank_transfer')
            : undefined,
        },
      });
      // AUTO PAYMENT-IN: money-stage documents only — one voucher into THIS
      // document's chosen account for its grand total (the credit receivable
      // is booked by the sale, this books the receipt against it). Location
      // transfers never settle: always on credit (user rule). NON-PARTY rows
      // skip it — the SERVER posts their party-less receipt voucher from the
      // stage flow (there is no party for the client-side voucher to carry).
      const docPay = doc.partyKind !== 'location' && doc.partyKind !== 'nonparty' && doc.paymentValue !== 'credit' ? activeAccounts.find((a) => a.id === doc.paymentValue) : null;
      if (moneyStage && docPay && onAutoPaymentIn) {
        onAutoPaymentIn({
          partyId: resolvedPartyId,
          amount: docGrand(doc),
          date: doc.date,
          accountId: docPay.id,
          paymentMode: docPay.type === 'cash' ? 'cash' : 'bank_transfer',
          saleNumber: finalNumbers[i],
        });
      }
    });

    onClose();
  };

  if (!isOpen) return null;

  const docGrand = (d: BulkDoc) => round2(calcDoc(d).totalAmount + fleetCostOf(d) + fleetGstOf(d));
  const batchTotal = docs.reduce((sum, d) => sum + docGrand(d), 0);
  const stageCounts = STAGE_CHOICES.map((s) => {
    const count = docs.filter((d) => d.stage === s.id).length;
    return count > 0 ? `${count} ${s.label.toLowerCase()}${count !== 1 ? 's' : ''}` : null;
  }).filter(Boolean).join(' · ');
  const totalLines = docs.reduce((sum, d) => sum + d.items.length, 0);

  return (
    <div
      className="fixed inset-0 z-50 bg-[var(--color-scrim)]/40 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        className="bg-[var(--color-surface)] rounded-3xl w-full max-w-7xl max-h-[92vh] overflow-hidden flex flex-col shadow-2xl border border-[var(--color-outline-variant)] animate-in fade-in zoom-in-95 duration-150"
        onPaste={handleGridPaste}
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-[var(--color-outline-variant)] flex items-center justify-between bg-[var(--color-surface-container)]">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl flex items-center justify-center font-bold bg-[var(--color-success-container)] text-[var(--color-on-success-container)]">
              <Layers className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[var(--color-on-surface)]">{isNonRst ? 'Bulk Create Non-RST Sales' : 'Bulk Create RST Sales'}</h3>
              
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container-high)] rounded-full transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {error && (
            <div className="p-3 rounded-2xl bg-[var(--color-error-container)]/40 border border-[var(--color-error)]/40 flex items-center justify-between text-[13px] text-[var(--color-error)] font-medium">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
              <button type="button" onClick={() => setError(null)} className="p-1 hover:opacity-70">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          

          {/* CREATE CANCELLED RST (2026-12-17) — batch-level toggle, off by
              default. ON: every row records a plain cancelled RST (type fixed
              Sales Order; only RST number + date captured; no party/items/
              vehicle/ledger/stock; the entry is frozen forever). */}
          {!isNonRst && (
          <div className={`rounded-2xl border px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${cancelledRstMode ? 'border-[var(--color-error)]/40 bg-[var(--color-error-container)]/30' : 'border-[var(--color-outline-variant)] bg-[var(--color-surface-container-lowest)]'}`}>
            <div className="flex items-center gap-2.5">
              <span className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-black uppercase tracking-wider ${cancelledRstMode ? 'bg-[var(--color-error)] text-[var(--color-on-error)]' : 'bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)]'}`}>
                <Ban className="w-3.5 h-3.5" />
                {cancelledRstMode ? 'Cancelled RST — ON' : 'Create Cancelled RST'}
              </span>
              <p className="text-[11px] text-[var(--color-on-surface-variant)] font-medium">
                {cancelledRstMode
                  ? 'Every row records a plain cancelled RST — only Type (Sales Order), RST number and Date. No ledger, no stock, frozen forever.'
                  : 'Toggle on to record plain cancelled RST entries (no party, items, ledger or stock movement).'}
              </p>
            </div>
            <button
              type="button"
              onClick={toggleCancelledRst}
              className={`relative shrink-0 w-12 h-6 rounded-full transition-colors ${cancelledRstMode ? 'bg-[var(--color-error)]' : 'bg-[var(--color-surface-container-highest)]'}`}
              title={cancelledRstMode ? 'Recording CANCELLED RST entries — click to record normal documents' : 'Record CANCELLED RST entries'}
            >
              <span className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-[var(--color-surface-container-lowest)] shadow transition-transform ${cancelledRstMode ? 'translate-x-6' : ''}`} />
            </button>
          </div>
          )}

          {/* CREATE CANCELLED RST (2026-12-17) — the simplified grid: one row
              per RST, only Type (fixed to Sales Order) / REF-RST / Date. */}
          {cancelledRstMode && (
            <div className="border border-[var(--color-outline-variant)] rounded-2xl bg-[var(--color-surface-container)] overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left min-w-[620px]">
                  <thead>
                    <tr className="bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)] font-bold text-[11px] uppercase border-b border-[var(--color-outline-variant)]">
                      <th className="py-2.5 px-2 w-12 text-center">#</th>
                      <th className="py-2.5 px-2 w-56">Type</th>
                      <th className="py-2.5 px-3 min-w-[224px]">RST Number</th>
                      <th className="py-2.5 px-3 w-56">Date</th>
                      <th className="py-2.5 px-2 w-16"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--color-outline-variant)]/60">
                    {docs.map((doc, di) => (
                      <tr key={doc.id} className="bg-[var(--color-surface-container-lowest)]">
                        <td className="py-2 px-2 text-center">
                          <span className="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-[var(--color-surface-container-high)] text-[11px] font-black text-[var(--color-on-surface-variant)]">
                            {di + 1}
                          </span>
                        </td>
                        <td className="py-2 px-2">
                          {/* Type is FIXED to Sales Order */}
                          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--color-success-container)] text-[var(--color-on-success-container)] text-xs font-bold">
                            <Layers className="w-3.5 h-3.5" />
                            Sales Order
                          </span>
                          <p className="mt-1 text-[9px] font-semibold text-[var(--color-on-surface-variant)]">
                            Cancelled RST — plain registration
                          </p>
                        </td>
                        <td className="py-2 px-3">
                          {/* RST number: prefilled with the batch's RST serial,
                              editable; cleared = the server mints the next one */}
                          <input
                            type="text"
                            value={doc.number ?? (docNumbers[di] || '')}
                            onChange={(e) => patchDoc(doc.id, { number: e.target.value })}
                            placeholder={docNumbers[di] || '—'}
                            title="RST number — prefilled, editable"
                            className={`w-full px-2 py-1.5 bg-[var(--color-surface-container)] border rounded-lg text-[13px] font-black text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)] ${doc.number !== undefined && doc.number.trim() && doc.number.trim() !== docNumbers[di] ? 'border-[var(--color-primary)]' : 'border-[var(--color-outline-variant)]'}`}
                          />
                          <span className="block text-[9px] text-[var(--color-on-surface-variant)] font-semibold mt-0.5">
                            No items · no party · no ledger · no stock
                          </span>
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="date"
                            value={doc.date}
                            onChange={(e) => patchDoc(doc.id, { date: e.target.value })}
                            className="w-full px-2 py-1.5 bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)] rounded-lg text-[13px] font-medium text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                          />
                        </td>
                        <td className="py-2 px-2">
                          <button
                            type="button"
                            onClick={() => removeDoc(doc.id)}
                            disabled={docs.length === 1}
                            className="p-2 text-[var(--color-on-surface-variant)] hover:text-[var(--color-error)] hover:bg-[var(--color-error-container)] rounded-xl transition-colors disabled:opacity-30 disabled:pointer-events-none"
                            title="Remove row"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex items-center justify-between gap-2 px-4 py-3 border-t border-[var(--color-outline-variant)] bg-[var(--color-surface-container)]">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => addDocument(1)}
                    className="inline-flex items-center gap-1 px-4 py-1.5 bg-[var(--color-primary)] text-[var(--color-on-primary)] rounded-full text-xs font-bold hover:opacity-90 transition-all"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Row
                  </button>
                  <button
                    type="button"
                    onClick={() => addDocument(5)}
                    className="inline-flex items-center gap-1 px-4 py-1.5 border border-[var(--color-outline-variant)] text-[var(--color-on-surface)] rounded-full text-xs font-bold hover:bg-[var(--color-surface-container-high)] transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add 5 Rows
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* The grid — one ROW per item line; a document's lines sit together,
              its document-level columns spanning them. SUPPRESSED while the
              cancelled-RST toggle is ON (only Type / RST number / Date apply). */}
          {!cancelledRstMode && (
          <div className="border border-[var(--color-outline-variant)] rounded-2xl bg-[var(--color-surface-container)] overflow-hidden">
            <div className="overflow-x-auto">
              <table className={`w-full text-left ${isNonRst ? 'min-w-[2300px]' : 'min-w-[3512px]'}`}>
                <thead>
                  <tr className="bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)] font-bold text-[11px] uppercase border-b border-[var(--color-outline-variant)]">
                    <th className="py-2.5 px-2 w-12 text-center">#</th>
                    <th className="py-2.5 px-2 w-32">Type</th>
                    <th className="py-2.5 px-3 w-24 min-w-[96px]">{isNonRst ? 'SO No.' : 'REF/RST'}</th>
                    <th className="py-2.5 px-3 w-40">Date</th>
                    <th className="py-2.5 px-3 min-w-[230px]">Party</th>
                    <th className="py-2.5 px-3 min-w-[260px]">Item / Product</th>
                    <th className="py-2.5 px-2 w-20 text-center">Produce</th>
                    <th className="py-2.5 px-2 w-20 text-center">Purchase</th>
                    <th className="py-2.5 px-2 w-16"></th>
                    <th className="py-2.5 px-3 min-w-[200px]">Location</th>
                    <th className="py-2.5 px-3 w-24">Qty</th>
                    <th className="py-2.5 px-3 w-32">Rate ({settings.currency?.symbol || '₹'})</th>
                    <th className="py-2.5 px-3 w-24">GST</th>
                    <th className="py-2.5 px-3 w-40 text-right">Line Amount</th>
                    {/* The FIRST Doc Total column REMOVED (user request
                        2026-12-18) — redundant: the tail Doc Total (after the
                        transport gate) and the per-line Amount already read */}
                    {/* NON-RST (2026-12-18): no dispatch trip — the vehicle,
                        driver, weight, distance, fleet cost, site and transport
                        columns are RST-only */}
                    {!isNonRst && (<>
                    <th className="py-2.5 px-3 min-w-[240px]">Vehicle *</th>
                    <th className="py-2.5 px-3 min-w-[220px]">Driver</th>
                    <th className="py-2.5 px-3 w-36">Weight (MT)</th>
                    <th className="py-2.5 px-3 w-36">Distance (km)</th>
                    <th className="py-2.5 px-3 min-w-[190px]">Fleet Cost (₹/T-km)</th>
                    {/* SITE rides AFTER the fleet cost (user request 2026-12-18):
                        the trip columns read together */}
                    <th className="py-2.5 px-3 min-w-[240px]">Site / Drop Address</th>
                    <th className="py-2.5 px-2 w-24 text-center">Add Transport Cost</th>
                    </>)}
                    <th className="py-2.5 px-3 w-32 text-right">Doc Total</th>
                    <th className="py-2.5 px-3 min-w-[180px]">Payment</th>
                    <th className="py-2.5 px-2 w-12"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--color-outline-variant)]/60">
                  {docs.map((doc, di) => {
                    const docNum = docNumbers[di];
                    const lines = doc.items;
                    // Produce-direct lines emit an extra config row each — the
                    // document-level rowSpan cells must span them all too
                    const expandedRows = lines.filter(
                      (l) => l.produceDirect && activeMixByItem.get(l.itemId)
                    ).length;
                    const docRowSpan = lines.length + expandedRows;
                    return lines.map((line, li) => {
                      const isGroupStart = li === 0;
                      const isGroupEnd = li === lines.length - 1;
                      const lineProd = productItems.find((p) => p.id === line.itemId);
                      const calc = calcLine(line);
                      const itemUnmatched = !line.itemId && Boolean(line.itemRaw);
                      // NEW-PARTY MODE: no picker selection + partyRaw holding
                      // the typed legal name (set via "Create New Party…" or
                      // an unmatched pasted row). The party is created at SAVE.
                      const isNewPartyName = !doc.partyId && doc.partyRaw !== undefined;
                      const partyDup = isNewPartyName && doc.partyRaw.trim()
                        ? parties.find((p) => p.name.trim().toLowerCase() === doc.partyRaw!.trim().toLowerCase())
                        : undefined;
                      const docCalc = calcDoc(doc);
                      const lineMix = line.produceDirect ? activeMixByItem.get(line.itemId) : undefined;
                      return (
                        <React.Fragment key={line.id}>
                        <tr
                          className={`bg-[var(--color-surface-container-lowest)] ${isGroupStart && di > 0 ? 'border-t-2 border-t-[color:var(--color-outline-variant)]' : ''}`}
                        >
                          {/* Document-level cells span the document's item rows
                              (plus each produce-direct line's config row) */}
                          {isGroupStart && (
                            <>
                              <td rowSpan={docRowSpan} className="py-2 px-2 text-center align-top">
                                <div className="pt-1">
                                  <span className="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-[var(--color-surface-container-high)] text-[11px] font-black text-[var(--color-on-surface-variant)]">
                                    {di + 1}
                                  </span>
                                </div>
                              </td>
                              <td rowSpan={docRowSpan} className="py-2 px-2 align-top">
                                {isNonRst ? (
                                  /* NON-RST (2026-12-18): Sales Order ONLY — fixed chip */
                                  <span className="inline-flex px-2 py-1.5 rounded-lg bg-[var(--color-success-container)] text-[var(--color-on-success-container)] text-xs font-bold">
                                    Sales Order
                                  </span>
                                ) : (
                                <select
                                  value={doc.stage}
                                  onChange={(e) => setDocStage(doc, e.target.value as SalesStage)}
                                  className="w-full px-2 py-1.5 bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)] rounded-lg text-xs font-bold text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                                >
                                  {STAGE_CHOICES.map((s) => (
                                    <option
                                      key={s.id}
                                      value={s.id}
                                      // SALE TO A LOCATION: records at the sales
                                      // order ONLY (the GRN issues on the save)
                                      disabled={doc.partyKind === 'location' && s.id === 'quotation'}
                                    >
                                      {s.id === 'quotation' && doc.partyKind === 'location' ? `${s.label} — not for location transfers` : s.label}
                                    </option>
                                  ))}
                                </select>
                                )}
                              </td>
                              <td rowSpan={docRowSpan} className="py-2 px-3 align-top">
                                {/* REF/RST is PREFILLED but EDITABLE (2026-11-16):
                                    typed value wins; clearing falls back to the
                                    auto suggestion at save time */}
                                <input
                                  type="text"
                                  value={doc.number ?? (docNum || '')}
                                  onChange={(e) => patchDoc(doc.id, { number: e.target.value })}
                                  placeholder={docNum || '—'}
                                  title="Reference number — prefilled, editable"
                                  className={`w-full px-2 py-1.5 bg-[var(--color-surface-container)] border rounded-lg text-[13px] font-black text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)] ${doc.number !== undefined && doc.number.trim() && doc.number.trim() !== docNum ? 'border-[var(--color-primary)]' : 'border-[var(--color-outline-variant)]'}`}
                                />
                                <span className="block text-[9px] text-[var(--color-on-surface-variant)] font-semibold mt-0.5">
                                  {lines.length} item{lines.length !== 1 ? 's' : ''}
                                </span>
                              </td>
                              <td rowSpan={docRowSpan} className="py-2 px-3 align-top">
                                <input
                                  type="date"
                                  value={doc.date}
                                  onChange={(e) => patchDoc(doc.id, { date: e.target.value })}
                                  className="w-full mt-0.5 px-2 py-1.5 bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)] rounded-lg text-[13px] font-medium text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                                />
                              </td>
                              <td rowSpan={docRowSpan} className="py-2 px-3 align-top">
                                {doc.partyKind === 'location' ? (
                                  /* SALE TO A LOCATION (2026-12-15): the row's
                                     recipient is a stock location — the picker
                                     keeps every choice reachable (switch back
                                     to a party or the inline create mode). */
                                  <div>
                                    <SearchableSelect
                                      value={locationToken(doc.locationId)}
                                      onChange={(v) => {
                                        if (isLocationToken(v)) {
                                          patchDoc(doc.id, { locationId: locationFromToken(v), partyId: '', partyRaw: undefined });
                                        } else if (v === '__create_new__') {
                                          patchDoc(doc.id, { partyKind: 'party', locationId: '', partyId: '', partyRaw: '' });
                                        } else if (v === '__nonparty__') {
                                          patchDoc(doc.id, { partyKind: 'nonparty', locationId: '', partyId: '', partyRaw: undefined, nonPartyName: '' });
                                        } else {
                                          patchDoc(doc.id, { partyKind: 'party', locationId: '', partyId: v, partyRaw: undefined });
                                        }
                                      }}
                                      placeholder="Type location name..."
                                      closedDisplay={(() => {
                                        const loc = locations.find((l) => l.id === doc.locationId);
                                        return loc ? loc.name : '';
                                      })()}
                                      options={[
                                        // THE SPECIALS LEAD (user rule, 2026-12-18)
                                        { value: '__nonparty__', label: '➕ Non-Party Name…', sub: 'type an entity not in the parties (no ledger; bank account required)' },
                                        ...(onQuickCreateParty ? [{ value: '__create_new__', label: '➕ Create New Party…' }] : []),
                                        ...locations.map((loc) => ({
                                          value: locationToken(loc.id),
                                          label: loc.name,
                                          sub: `${loc.type || 'stock'} · internal transfer destination`,
                                        })),
                                        ...parties.map((p) => ({
                                          value: p.id,
                                          label: p.name,
                                          sub: 'Switch to a party sale',
                                        })),
                                      ]}
                                    />
                                    <p className="mt-1 text-[9px] font-bold text-[var(--color-primary)] leading-tight">
                                      Internal transfer — stock moves from each line's location here · booked on credit · GRN auto-issued
                                    </p>
                                  </div>
                                ) : doc.partyKind === 'nonparty' ? (
                                  /* NON-PARTY (2026-12-18): the recipient is a
                                     TYPED entity that is not a party in the
                                     database — a bill-to name for invoicing
                                     only (no party row, no ledger). The doc's
                                     money settles into a chosen bank account:
                                     credit is never legal here. */
                                  <div>
                                    <div className="relative">
                                      <input
                                        type="text"
                                        value={doc.nonPartyName || ''}
                                        onChange={(e) => patchDoc(doc.id, { nonPartyName: e.target.value })}
                                        onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }}
                                        placeholder="Non-party entity name…"
                                        title="A bill-to name with no ledger — this sale cannot be booked on credit; a bank account is compulsory"
                                        className="w-full pr-6 px-2 py-1.5 bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)] rounded-lg text-[13px] font-medium text-[var(--color-on-surface)] placeholder:text-[var(--color-outline)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                                      />
                                      <button
                                        type="button"
                                        onClick={() => patchDoc(doc.id, { partyKind: 'party', nonPartyName: undefined })}
                                        title="Back to the party list"
                                        className="absolute right-0.5 top-1/2 -translate-y-1/2 p-1 text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container-high)] rounded-full transition-colors"
                                      >
                                        <X className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                    <p className="mt-1 text-[9px] font-bold text-[var(--color-warning)] leading-tight">
                                      Non-party sale — booked against a bank account (credit not allowed)
                                    </p>
                                  </div>
                                ) : isNewPartyName ? (
                                  /* INLINE NEW PARTY (2026-12-02, replaces the
                                     dialog): typed like the outsourced-vehicle
                                     column — the party is created at SAVE,
                                     party first, then this row's document. */
                                  <div>
                                    <div className={`relative ${partyDup ? 'rounded-lg ring-1 ring-[var(--color-error)]/60' : ''}`}>
                                      <input
                                        type="text"
                                        value={doc.partyRaw || ''}
                                        onChange={(e) => patchDoc(doc.id, { partyRaw: e.target.value })}
                                        onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }}
                                        placeholder="New party legal name…"
                                        autoFocus={!doc.partyRaw}
                                        title="The party is created when the documents are saved — party first, then its sales order"
                                        className="w-full pr-6 px-2 py-1.5 bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)] rounded-lg text-[13px] font-medium text-[var(--color-on-surface)] placeholder:text-[var(--color-outline)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                                      />
                                      <button
                                        type="button"
                                        onClick={() => patchDoc(doc.id, { partyRaw: undefined })}
                                        title="Back to the party list"
                                        className="absolute right-0.5 top-1/2 -translate-y-1/2 p-1 text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container-high)] rounded-full transition-colors"
                                      >
                                        <X className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                    {/* INLINE DUPLICATE FLAG (user rule: block — the
                                        save is refused, never silently reused) */}
                                    {partyDup && (
                                      <p className="mt-1 text-[9px] font-semibold text-[var(--color-error)] leading-tight break-words">
                                        Party "{partyDup.name}" already exists — pick it from the list.
                                      </p>
                                    )}
                                  </div>
                                ) : (
                                  <div>
                                    <SearchableSelect
                                      value={doc.partyId}
                                      onChange={(v) => {
                                        // LOCATION SELECTION (2026-12-15): a
                                        // 'loc:' token flips the row into the
                                        // internal-transfer mode
                                        if (isLocationToken(v)) {
                                          const locId = locationFromToken(v);
                                          patchDoc(doc.id, { partyKind: 'location', locationId: locId, partyId: '', partyRaw: undefined });
                                          if (doc.stage === 'quotation') setDocStage(doc, 'sales_order');
                                          return;
                                        }
                                        if (v === '__create_new__') {
                                          // NEW-PARTY MODE — switch the row to
                                          // the inline legal-name input (raw ''
                                          // = blank)
                                          patchDoc(doc.id, { partyId: '', partyRaw: '' });
                                          return;
                                        }
                                        if (v === '__nonparty__') {
                                          patchDoc(doc.id, { partyKind: 'nonparty', locationId: '', partyId: '', partyRaw: undefined, nonPartyName: '' });
                                          return;
                                        }
                                        patchDoc(doc.id, { partyId: v, partyRaw: undefined });
                                        // Pre-fill the drop site from the party's
                                        // address once (still editable per document)
                                        if (!doc.siteAddress.trim()) {
                                          const p = parties.find((pp) => pp.id === v);
                                          if (p?.address) {
                                            patchDoc(doc.id, {
                                              siteAddress: [
                                                p.address.street, p.address.city,
                                                `${p.address.state} ${p.address.pincode}`.trim(),
                                              ].filter(Boolean).join(', '),
                                            });
                                          }
                                        }
                                      }}
                                      placeholder="Type party or location..."
                                      closedDisplay={(() => {
                                        const p = parties.find((pp) => pp.id === doc.partyId);
                                        return p ? p.name : '';
                                      })()}
                                      options={[
                                        // THE SPECIALS LEAD (user rule, 2026-12-18):
                                        // the non-party + create-new actions sit at
                                        // the TOP of the recipient list
                                        { value: '__nonparty__', label: '➕ Non-Party Name…', sub: 'type an entity not in the parties (no ledger; bank account required)' },
                                        ...(onQuickCreateParty ? [{ value: '__create_new__', label: '➕ Create New Party…' }] : []),
                                        ...parties.map((p) => ({
                                          value: p.id,
                                          label: p.name,
                                          sub: p.tradeName ? `(${p.tradeName})` : undefined,
                                        })),
                                        // LOCATIONS IN THE SAME LIST (2026-12-15):
                                        // a stock location = internal transfer
                                        ...locations.map((loc) => ({
                                          value: locationToken(loc.id),
                                          label: loc.name,
                                          sub: `${loc.type || 'stock'} · sale to location (transfer)`,
                                        })),
                                      ]}
                                    />
                                  </div>
                                )}
                              </td>
                            </>
                          )}

                          {/* Item line cells */}
                          <td className="py-1.5 px-3">
                            {line.nonInventoryName !== undefined ? (
                              <div className="relative">
                                <input
                                  type="text"
                                  value={line.nonInventoryName || ''}
                                  onChange={(e) => patchLine(doc.id, line.id, { nonInventoryName: e.target.value })}
                                  onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }}
                                  placeholder="Non-inventory item name…"
                                  autoFocus={!line.nonInventoryName}
                                  title="A typed item NOT in the inventory — the sale records it for invoicing only (no stock, no ledger)"
                                  className="w-full pr-6 px-2 py-1.5 bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)] rounded-lg text-[13px] font-medium text-[var(--color-on-surface)] placeholder:text-[var(--color-outline)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                                />
                                <button
                                  type="button"
                                  // NON-INVENTORY back-out (2026-12-18): the reset
                                  // MUST clear the flag explicitly — a spread over
                                  // the empty line would keep nonInventoryName
                                  // defined and the row would stay in the typed
                                  // mode forever.
                                  onClick={() => patchLine(doc.id, line.id, { ...emptyItemLine(), id: line.id, nonInventoryName: undefined })}
                                  title="Back to the catalog item list"
                                  className="absolute right-0.5 top-1/2 -translate-y-1/2 p-1 text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container-high)] rounded-full transition-colors"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ) : (
                            <div className={itemUnmatched ? 'rounded-lg ring-1 ring-[var(--color-error)]/60' : ''}>
                              <SearchableSelect
                                value={line.itemId}
                                onChange={(v) => handleLineChange(doc, line, 'itemId', v)}
                                placeholder={itemUnmatched ? `"${line.itemRaw}" — not found` : 'Type item code or name...'}
                                closedDisplay={(() => {
                                  if (itemUnmatched) return `"${line.itemRaw}" — not found`;
                                  return lineProd ? `${lineProd.code} (${lineProd.name})` : '';
                                })()}
                                options={[
                                  // THE SPECIAL LEADS (user rule, 2026-12-18):
                                  // the non-inventory action sits at the TOP
                                  { value: '__nonitem__', label: '➕ Non-Inventory Item…', sub: 'type a name + rate — records the sale without a stock ledger' },
                                  ...productItems.map((p) => ({
                                    value: p.id,
                                    label: p.code,
                                    sub: `(${p.name}) · Qty: ${p.currentStock || 0} ${p.unit}`,
                                  })),
                                ]}
                              />
                            </div>
                            )}
                          </td>

                          {/* PRODUCE & SELL DIRECTLY — the run toggle for this
                              line: ON binds a production run to the eventual
                              sale (DEFAULTS ON when the item has its own
                              recipe, 2026-11-19); a recipe-less item renders
                              a plain "—" */}
                          <td className="py-1.5 px-1.5 text-center align-center">
                            {(() => {
                              // SALE TO A LOCATION: transfers move existing
                              // stock only — produced-on-demand lines are
                              // party-sale exclusive (the save refuses too).
                              // NON-INVENTORY lines record invoicing only —
                              // nothing is produced for them either.
                              if (doc.partyKind === 'location' || isBulkAssetLine(line.itemId) || line.nonInventoryName !== undefined) {
                                return <span className="text-[11px] font-semibold text-[var(--color-on-surface-variant)]">—</span>;
                              }
                              const lineMix = activeMixByItem.get(line.itemId);
                              if (line.itemId && !lineMix) {
                                return <span className="text-[11px] font-semibold text-[var(--color-on-surface-variant)]">—</span>;
                              }
                              return (
                                <div className="flex flex-col items-center gap-1">
                                  <button
                                    type="button"
                                    role="switch"
                                    aria-checked={Boolean(line.produceDirect)}
                                    title={line.produceDirect
                                      ? 'Produce & sell directly is ON — the run ships straight to the party'
                                      : 'Produce this item in a production run bound to the sale'}
                                    onClick={() => toggleLineProduce(doc, line)}
                                    className={`relative w-9 h-5 rounded-full transition-colors ${line.produceDirect ? 'bg-[var(--color-primary)]' : 'bg-[var(--color-outline-variant)]'}`}
                                  >
                                    <span className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${line.produceDirect ? 'translate-x-4' : ''}`} />
                                  </button>
                                </div>
                              );
                            })()}
                          </td>

                          {/* PURCHASE ON SALE (2026-12-18) — this line's toggle,
                              mirrored beside Produce: ON mints the item's
                              configured purchase GRN with the eventual sale
                              (DEFAULTS ON when the item carries the enabled
                              toggle + config, user decision); OFF is the
                              line's explicit opt-out. An unconfigured item,
                              a produce-direct line and a location-transfer
                              row all render a plain "—" (no GRN either way). */}
                          <td className="py-1.5 px-1.5 text-center align-center">
                            {(() => {
                              // NO ITEM YET: the toggle shows like Produce's does
                              // (a click no-ops through the guards below until an
                              // item is picked).
                              // SALE TO A LOCATION: transfers book their own
                              // internal GRNs — a purchase-on-sale GRN never
                              // rides them (the server refuses either way).
                              // A NON-INVENTORY line purchases nothing either.
                              if (line.nonInventoryName !== undefined) {
                                return <span className="text-[11px] font-semibold text-[var(--color-on-surface-variant)]">—</span>;
                              }
                              if (line.itemId &&
                                  (doc.partyKind === 'location' || isBulkAssetLine(line.itemId))) {
                                return <span className="text-[11px] font-semibold text-[var(--color-on-surface-variant)]">—</span>;
                              }
                              // PICKED ITEM, NOT CONFIGURED: no GRN either way
                              if (line.itemId && !posConfigured(line.itemId)) {
                                return <span className="text-[11px] font-semibold text-[var(--color-on-surface-variant)]">—</span>;
                              }
                              // A PRODUCE-DIRECT line manufactures its goods —
                              // nothing is purchased for it, the toggle is inert
                              if (line.produceDirect) {
                                return <span className="text-[11px] font-semibold text-[var(--color-on-surface-variant)]" title="Produced by its own run — this line purchases nothing">—</span>;
                              }
                              const wanted = line.purchaseOnSale === false ? false : true;
                              return (
                                <div className="flex flex-col items-center gap-1">
                                  <button
                                    type="button"
                                    role="switch"
                                    aria-checked={wanted}
                                    title={wanted
                                      ? 'Purchase on sale is ON — this sale auto-creates a purchase GRN from the item\'s configured vendor'
                                      : 'Purchase on sale is OFF — no GRN is created for this line'}
                                    onClick={() => toggleLinePurchase(doc, line)}
                                    className={`relative w-9 h-5 rounded-full transition-colors ${wanted ? 'bg-[var(--color-primary)]' : 'bg-[var(--color-outline-variant)]'}`}
                                  >
                                    <span className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${wanted ? 'translate-x-4' : ''}`} />
                                  </button>
                                </div>
                              );
                            })()}
                          </td>

                          {/* Item-line actions — ＋ Item on the group's last line,
                              ✕ per line — right after the item column */}
                          <td className="py-1.5 px-1.5 text-center align-middle w-16">
                            <div className="flex items-center justify-center gap-0.5">
                              {isGroupEnd && (
                                <button
                                  type="button"
                                  title={`Add another item to document ${di + 1}`}
                                  onClick={() => addLineToDoc(doc.id)}
                                  className="p-1 text-[var(--color-primary)] hover:bg-[var(--color-primary-container)]/40 rounded-full transition-colors"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={lines.length === 1 && docs.length === 1}
                                onClick={() => removeLine(doc.id, line.id)}
                                title={lines.length === 1 ? 'Removes the whole document (last item line)' : 'Remove this item line'}
                                className="p-1 text-[var(--color-error)]/70 hover:text-[var(--color-error)] hover:bg-[var(--color-error-container)]/30 disabled:opacity-20 rounded-full transition-colors"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                          {/* Dispatch location — the item bucket this line's
                              qty deducts from at the money stage (the same
                              picker as the single-create form, per-location
                              availability shown; produce-direct & asset lines
                              post no yard dispatch → plain "—" */}
                          <td className="py-1.5 px-3">
                            {(() => {
                              // NON-INVENTORY LINE (2026-12-18): no stock moves
                              // — there is no location to dispatch from.
                              if (line.nonInventoryName !== undefined) {
                                return <span className="text-[11px] font-semibold text-[var(--color-on-surface-variant)]">—</span>;
                              }
                              if (!lineProd || itemUnmatched) {
                                return <SearchableSelect value="" onChange={() => {}} disabledText="-- Select Item First --" />;
                              }
                              if (lineMix || isBulkAssetLine(line.itemId)) {
                                return <span className="text-[11px] font-semibold text-[var(--color-on-surface-variant)]">—</span>;
                              }
                              const locs = itemLocationsWithStock(lineProd);
                              if (locs.length === 0) {
                                return <SearchableSelect value="" onChange={() => {}} disabledText="No location added" />;
                              }
                              // LOCATION IS A DELIBERATE PICK (2026-12-03): an
                              // unset selection stays unset — the closed state
                              // prompts instead of silently falling back to
                              // the first bucket.
                              const chosenName = line.locationName?.trim() || '';
                              const chosenLoc = locs.find(
                                (l) => l.locationName.toLowerCase() === chosenName.toLowerCase()
                              );
                              const insufficient = Boolean(chosenLoc) && Number(line.quantity) > Number(chosenLoc!.currentStock || 0);
                              return (
                                <>
                                  <SearchableSelect
                                    value={chosenName}
                                    onChange={(v) => patchLine(doc.id, line.id, { locationName: v })}
                                    placeholder="Type location name..."
                                    closedDisplay={chosenLoc
                                      ? `${chosenLoc.locationName} · Avail: ${chosenLoc.currentStock ?? 0} ${lineProd.unit}`
                                      : 'Please select a location'}
                                    options={locs.map((loc) => ({
                                      value: loc.locationName,
                                      label: loc.locationName,
                                      sub: `Avail: ${loc.currentStock ?? 0} ${lineProd.unit}`,
                                    }))}
                                  />
                                  {insufficient && (
                                    <p className="text-[10px] text-[var(--color-error)] font-bold mt-0.5">
                                      ⚠️ Stock at {chosenLoc!.locationName} ({chosenLoc!.currentStock} {lineProd.unit}) is less than order qty
                                    </p>
                                  )}
                                </>
                              );
                            })()}
                          </td>
                          <td className="py-1.5 px-3">
                            <div className="flex items-center gap-1">
                              <input
                                type="number"
                                step="any"
                                placeholder="0"
                                value={line.quantity}
                                onChange={(e) => handleLineChange(doc, line, 'quantity', e.target.value)}
                                className="w-full px-2 py-1.5 bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)] rounded-lg text-[13px] font-bold text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                              />
                              {/* The chosen item's unit rides the quantity input */}
                              {(() => {
                                const unitProd = items.find((it) => it.id === line.itemId);
                                return unitProd ? <span className="text-[11px] text-[var(--color-on-surface-variant)] font-semibold whitespace-nowrap">{unitProd.unit}</span> : null;
                              })()}
                            </div>
                          </td>
                          <td className="py-1.5 px-3">
                            <input
                              type="number"
                              step="any"
                              placeholder="0.00"
                              value={line.rate}
                              onChange={(e) => handleLineChange(doc, line, 'rate', e.target.value)}
                              className="w-full px-2 py-1.5 bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)] rounded-lg text-[13px] font-bold text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                            />
                          </td>
                          <td className="py-1.5 px-3">
                            {/* GST picker IN A CONTAINER (user request 2026-12-18):
                                the bordered cell reads as selectable like the
                                other inputs in the grid */}
                            <div className="w-full bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)] rounded-lg px-2 py-0.5">
                              <SearchableSelect
                                value={line.gstRate}
                                onChange={(v) => handleLineChange(doc, line, 'gstRate', v)}
                                // NON-INVENTORY lines (2026-12-18) pick their OWN
                                // slab — there is no catalog master to default
                                // from, so every slab stays selectable.
                                disabledText={(!lineProd && line.nonInventoryName === undefined) ? '--' : undefined}
                                closedDisplay={line.gstRate === '' ? (line.nonInventoryName !== undefined ? '0%' : '--') : undefined}
                                options={[
                                  { value: '', label: '--' },
                                  { value: '0', label: '0%' },
                                  { value: '5', label: '5%' },
                                  { value: '12', label: '12%' },
                                  { value: '18', label: '18%' },
                                  { value: '28', label: '28%' },
                                  ...(line.gstRate !== '' && !['0', '5', '12', '18', '28'].includes(line.gstRate)
                                    ? [{ value: line.gstRate, label: `${line.gstRate}% (Item Default)` }]
                                    : []),
                                ]}
                              />
                            </div>
                          </td>
                          <td className="py-1.5 px-3 text-right text-[13px] font-bold text-[var(--color-on-surface)] whitespace-nowrap">
                            {formatCurrency2(calc.totalAmount)}
                          </td>

                          {/* The FIRST Doc Total cell REMOVED (user request
                              2026-12-18) — the per-line Amount + the tail Doc
                              Total already cover the read */}

                          {isGroupStart && (
                            <>
                              {/* Update Stock + Payment Settlement cells REMOVED
                                  (2026-10-28 — forced at the money stages) */}

                              {/* NON-RST (2026-12-18): no dispatch trip cells */}
                              {!isNonRst && (<>
                              {/* Dispatch & trip: vehicle (compulsory, same rule
                                  as the Add Sale form — own fleet or OUTSOURCED)
                                  + ONE common doc weight + distance + drop site
                                  — the auto-derived trip slip derives from these */}
                              <td rowSpan={docRowSpan} className="py-2 px-3 align-top">
                                {doc.vehicleId === '__out__' ? (
                                  <div className="space-y-1">
                                    <input
                                      type="text"
                                      autoFocus
                                      placeholder="RJ-14-AB-9012"
                                      value={doc.outsourcedNo}
                                      onChange={(e) => patchDoc(doc.id, { outsourcedNo: e.target.value.toUpperCase() })}
                                      className="w-full mt-0.5 px-2 py-1.5 bg-[var(--color-surface-container)] border border-[var(--color-primary)] rounded-lg text-xs font-mono font-bold text-[var(--color-on-surface)] focus:outline-none"
                                      title="Outsourced / market vehicle — type the plate yourself"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => patchDoc(doc.id, { vehicleId: '', outsourcedNo: '', driverId: '' })}
                                      className="text-[9px] font-bold text-[var(--color-primary)] hover:opacity-80"
                                    >
                                      Use fleet list
                                    </button>
                                  </div>
                                ) : (
                                  <div className="mt-0.5">
                                    <SearchableSelect
                                      value={doc.vehicleId}
                                      onChange={(v) => patchDoc(doc.id, { vehicleId: v, outsourcedNo: v === '__out__' ? '' : doc.outsourcedNo, driverId: '' })}
                                      placeholder="Type vehicle number..."
                                      closedDisplay={(() => {
                                        const v = fleetVehicles.find((vv) => vv.id === doc.vehicleId);
                                        return v ? v.vehicleNo : '';
                                      })()}
                                      options={[
                                        { value: '__out__', label: 'Outsourced — type number', sub: '' },
                                        ...mappedFleetVehicles.map((v) => ({
                                          value: v.id,
                                          label: v.vehicleNo,
                                          sub: `${v.type.toUpperCase()}${v.costPerKm !== undefined ? ` • ₹${v.costPerKm}/km` : ''}${v.currentDriverName ? ` • ${v.currentDriverName}` : ''}`,
                                        })),
                                      ]}
                                    />
                                  </div>
                                )}
                              </td>
                              {/* SELECT DRIVER (2026-12-17, optional): the
                                  attached vehicle's DAY or NIGHT shift driver —
                                  blank means this trip carries NO driver. */}
                              <td rowSpan={docRowSpan} className="py-2 px-3 align-top">
                                {doc.vehicleId === '__out__' || !doc.vehicleId ? (
                                  <span className="text-[var(--color-outline)] font-semibold">—</span>
                                ) : (() => {
                                  const opts = vehicleDriverOptions(doc);
                                  if (opts.length === 0) {
                                    return <span className="text-[var(--color-outline)] font-semibold text-[11px]">no driver mapped</span>;
                                  }
                                  return (
                                    <div className="mt-0.5">
                                      <SearchableSelect
                                        value={doc.driverId}
                                        onChange={(v) => patchDoc(doc.id, { driverId: v })}
                                        placeholder="Optional — choose driver"
                                        closedDisplay={
                                          doc.driverId
                                            ? opts.find((o) => o.value === doc.driverId)?.label || ''
                                            : ''
                                        }
                                        options={opts}
                                      />
                                      <p className="mt-1 text-[9px] font-semibold text-[var(--color-on-surface-variant)]">
                                        {doc.driverId ? (opts.find((o) => o.value === doc.driverId)?.sub || 'Driver selected') : 'Blank = no driver on the trip'}
                                      </p>
                                    </div>
                                  );
                                })()}
                              </td>
                              <td rowSpan={docRowSpan} className="py-2 px-3 align-top">
                                <input
                                  type="number"
                                  step="any"
                                  placeholder="e.g. 24.5"
                                  value={doc.weight}
                                  onChange={(e) => patchDoc(doc.id, { weight: e.target.value })}
                                  className="w-full mt-0.5 px-2 py-1.5 bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)] rounded-lg text-[13px] font-bold text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                                  title="Load weight of the WHOLE document in metric tonnes (one common value for all its items) — rides the dispatch trip slip"
                                />
                              </td>
                              <td rowSpan={docRowSpan} className="py-2 px-3 align-top">
                                <input
                                  type="number"
                                  step="any"
                                  placeholder="e.g. 42"
                                  value={doc.distanceKm}
                                  onChange={(e) => patchDoc(doc.id, { distanceKm: e.target.value })}
                                  className="w-full mt-0.5 px-2 py-1.5 bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)] rounded-lg text-[13px] font-bold text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                                />
                              </td>

                              {/* Fleet cost (per-sale): rate + GST are ALWAYS
                                  captured (saved with the sale even when the
                                  include-toggle is off). For an OUTSOURCED
                                  vehicle the cell is left EMPTY. */}
                              <td rowSpan={docRowSpan} className="py-2 px-3 align-top">
                                {isOutsourcedDoc(doc) ? (
                                  <span className="text-[var(--color-on-surface-variant)] font-semibold">—</span>
                                ) : (
                                  <div className="flex items-center gap-1.5 mt-0.5 flex-nowrap min-w-[160px]">
                                    <input
                                      type="number"
                                      step="any"
                                      placeholder="₹/T-km"
                                      value={doc.freightRate}
                                      onChange={(e) => patchDoc(doc.id, { freightRate: e.target.value })}
                                      className="w-16 px-1.5 py-1 bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)] rounded-lg text-[11px] font-mono font-bold text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                                      title="Rate per tonne per KM"
                                    />
                                    <select
                                      value={doc.freightGst}
                                      onChange={(e) => patchDoc(doc.id, { freightGst: e.target.value })}
                                      className="py-1 pl-1 pr-0.5 bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)] rounded-lg text-[11px] font-bold text-[var(--color-on-surface)] focus:outline-none"
                                      title="GST on the fleet-cost row"
                                    >
                                      <option value="0">0%</option>
                                      <option value="5">5%</option>
                                      <option value="12">12%</option>
                                      <option value="18">18%</option>
                                      <option value="28">28%</option>
                                    </select>
                                  </div>
                                )}
                                {/* GST calculations show ONLY when the include
                                    toggle is ON — never a zero/excluded line */}
                                {doc.includeTransport && !isOutsourcedDoc(doc) && (
                                  Number(doc.weight) > 0 && Number(doc.distanceKm) > 0 && Number(doc.freightRate) > 0 ? (
                                    <p className="text-[11px] font-black text-[var(--color-primary)] whitespace-nowrap mt-1">
                                      {fleetCostOf(doc).toFixed(2)}
                                      {toNum(doc.freightGst) > 0 && (
                                        <span className="font-bold"> +{fleetGstOf(doc).toFixed(2)} GST</span>
                                      )}
                                    </p>
                                  ) : (
                                    null
                                  )
                                )}
                              </td>

                              {/* SITE / DROP ADDRESS rides AFTER the fleet cost
                                  column (user request 2026-12-18): the trip
                                  columns read together */}
                              <td rowSpan={docRowSpan} className="py-2 px-3 align-top">
                                <input
                                  type="text"
                                  placeholder="e.g. NH-48 Site, Km 42"
                                  value={doc.siteAddress}
                                  onChange={(e) => patchDoc(doc.id, { siteAddress: e.target.value })}
                                  className="w-full mt-0.5 px-2 py-1.5 bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)] rounded-lg text-[13px] font-medium text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                                />
                              </td>

                              {/* INCLUDE TRANSPORT COST — the gate: ON adds the
                                  fleet cost + its GST to the document; OFF adds
                                  nothing. For an OUTSOURCED vehicle the cell is
                                  left EMPTY. */}
                              <td rowSpan={docRowSpan} className="py-2 px-2 align-top text-center">
                                {isOutsourcedDoc(doc) ? (
                                  <span className="text-[var(--color-on-surface-variant)] font-semibold">—</span>
                                ) : (
                                  <button
                                    type="button"
                                    role="switch"
                                    aria-checked={doc.includeTransport}
                                    title={doc.includeTransport ? 'Transport cost included in the document total' : 'Transport cost not added (rate/GST still saved)'}
                                    onClick={() => patchDoc(doc.id, { includeTransport: !doc.includeTransport })}
                                    className={`relative inline-flex h-5 w-9 shrink-0 mt-1 rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none cursor-pointer ${
                                      doc.includeTransport ? 'bg-[var(--color-primary)]' : 'bg-[var(--color-surface-container-highest)]'
                                    }`}
                                  >
                                    <span
                                      className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                                        doc.includeTransport ? 'translate-x-4' : 'translate-x-0'
                                      }`}
                                    />
                                  </button>
                                )}
                              </td>
                              </>)}

                              {/* Document total repeated right after the Fleet
                                  Cost column so the dispatch columns read
                                  together (incl. fleet cost + its GST) */}
                              <td rowSpan={docRowSpan} className="py-2 px-3 align-top text-right">
                                <span className="block pt-1 text-[13px] font-black text-[var(--color-primary)] whitespace-nowrap">
                                  {formatCurrency2(docGrand(doc))}
                                </span>
                              </td>

                              {/* PER-DOC PAYMENT (2026-12-02, column moved to the
                                  grid's tail so settlement reads last): Book on
                                  Credit (default, plain credit flow) or one
                                  Cash/Bank account — selecting an account keeps
                                  the credit flow and adds one payment-in voucher
                                  for this doc's grand total into it at save. */}
                              <td rowSpan={docRowSpan} className="py-2 px-3 align-top">
                                {doc.partyKind === 'location' ? (
                                  /* ALWAYS ON CREDIT (user rule): a transfer to
                                     a location carries no Cash/Bank settlement */
                                  <div>
                                    <span className="block px-2 py-1.5 bg-[var(--color-surface-container)] text-[10px] font-bold text-[var(--color-on-surface-variant)] cursor-not-allowed select-none">
                                      Book on Credit
                                    </span>
                                    <p className="mt-1 text-[9px] font-semibold text-[var(--color-on-surface-variant)] leading-tight">
                                      Internal — credit only
                                    </p>
                                  </div>
                                ) : doc.partyKind === 'nonparty' ? (
                                  /* NON-PARTY (2026-12-18): a bank account is
                                     COMPULSORY (the money settles into it —
                                     credit is never legal for a sale without a
                                     party ledger; the row isn't preselected) */
                                  <div>
                                    {doc.stage === 'quotation' ? (
                                      <SearchableSelect
                                        value={doc.paymentValue}
                                        onChange={(v) => patchDoc(doc.id, { paymentValue: v || 'credit' })}
                                        closedDisplay={doc.paymentValue === 'credit'
                                          ? 'Book on Credit'
                                          : (activeAccounts.find((a) => a.id === doc.paymentValue)?.name || '')}
                                        placeholder="Bank account…"
                                        options={[
                                          ...activeAccounts.map((a) => ({
                                            value: a.id,
                                            label: a.name,
                                            sub: a.type === 'bank' ? 'Bank account' : 'Cash account',
                                          })),
                                        ]}
                                      />
                                    ) : (
                                      <SearchableSelect
                                        value={doc.paymentValue}
                                        onChange={(v) => patchDoc(doc.id, { paymentValue: v || 'credit' })}
                                        closedDisplay={activeAccounts.find((a) => a.id === doc.paymentValue)?.name || ''}
                                        placeholder="Select bank account…"
                                        options={[
                                          ...activeAccounts.map((a) => ({
                                            value: a.id,
                                            label: a.name,
                                            sub: a.type === 'bank' ? 'Bank account' : 'Cash account',
                                          })),
                                        ]}
                                      />
                                    )}
                                    <p className="mt-1 text-[9px] font-semibold text-[var(--color-warning)] leading-tight">
                                      Non-party — bank account required, no credit
                                    </p>
                                  </div>
                                ) : (
                                  <SearchableSelect
                                    value={doc.paymentValue}
                                    onChange={(v) => patchDoc(doc.id, { paymentValue: v || 'credit' })}
                                    closedDisplay={doc.paymentValue === 'credit'
                                      ? 'Book on Credit'
                                      : (activeAccounts.find((a) => a.id === doc.paymentValue)?.name || '')}
                                    placeholder="Book on Credit…"
                                    options={[
                                      { value: 'credit', label: 'Book on Credit' },
                                      ...activeAccounts.map((a) => ({
                                        value: a.id,
                                        label: a.name,
                                        sub: a.type === 'bank' ? 'Bank account' : 'Cash account',
                                      })),
                                    ]}
                                  />
                                )}
                              </td>
                            </>
                          )}

                          {/* Whole-document remove — spans the document's rows */}
                          {isGroupStart && (
                            <td rowSpan={docRowSpan} className="py-2 px-2 text-center align-top">
                              <button
                                type="button"
                                disabled={docs.length === 1}
                                onClick={() => removeDoc(doc.id)}
                                title={docs.length === 1 ? 'The batch needs at least one document' : `Remove whole document ${di + 1} (all its items)`}
                                className="p-1 mt-1.5 text-[var(--color-error)]/70 hover:text-[var(--color-error)] hover:bg-[var(--color-error-container)]/30 disabled:opacity-20 rounded-full transition-colors"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          )}
                        </tr>

                        {/* PRODUCE & SELL DIRECTLY: the run config row —
                            minimum-space ingredient sourcing. It spans the
                            line-level cells Item → Qty (Item / Produce /
                            Purchase / ✕ / Location / Qty — SIX since the
                            Purchase toggle joined the grid; the doc-level
                            cells span the rest) — never under Rate/GST/Amount */}
                        {lineMix && (
                          <tr>
                            <td colSpan={6} className="px-3 pb-1.5">
                              <table className="table-fixed text-left text-[9px] align-middle">
                                <colgroup>
                                  <col className="w-20" />
                                  <col className="w-20" />
                                  <col className="w-40" />
                                </colgroup>
                                <tbody>
                                  {lineMix.ingredients.map((ing) => {
                                    const ingItem = items.find((it) => it.id === ing.itemId);
                                    const basis = ing.basis || 'quantity';
                                    const runQty = Number(line.quantity) || 0;
                                    const refQty = Number(lineMix.referenceOutputQty) || 0;
                                    const est = basis === 'percentage'
                                      ? (Number(ing.percentage) || 0) * runQty / 100
                                      : refQty > 0
                                        ? (Number(ing.quantity) || 0) * runQty / refQty
                                        : 0;
                                    const isService = ingItem?.type === 'service';
                                    const ingLocs = itemLocationChoices(ingItem);
                                    return (
                                      <tr key={ing.itemId}>
                                        <td className="py-0.5 pr-2 font-semibold text-[var(--color-on-surface-variant)] truncate">
                                          {ingItem ? ingItem.code : '—'}
                                        </td>
                                        <td className="py-0.5 pr-2 font-semibold text-[var(--color-on-surface-variant)] whitespace-nowrap">
                                          {isService ? 'service' : `${Number(est.toFixed(4))} ${ingItem?.unit || ''}`}
                                        </td>
                                        <td className="py-0.5">
                                          {isService ? (
                                            <span className="py-0.5 font-semibold text-[var(--color-on-surface-variant)]">no stock post</span>
                                          ) : ingLocs.length === 0 ? (
                                            <span className="py-0.5 font-semibold text-[var(--color-on-surface-variant)]">no location</span>
                                          ) : (
                                            <SearchableSelect
                                              value={line.production?.sources?.[ing.itemId] || ''}
                                              onChange={(v) => setLineIngredientSource(doc, line, ing.itemId, v)}
                                              placeholder="Source location..."
                                              closedDisplay={(line.production?.sources?.[ing.itemId] || '').trim() || 'Please select a location'}
                                              inputClass="text-[9px] font-semibold"
                                              options={ingLocs.map((locName) => ({ value: locName, label: locName }))}
                                            />
                                          )}
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </td>
                          </tr>
                        )}
                        </React.Fragment>
                      );
                    });
                  })}
                </tbody>
              </table>
            </div>

            {/* Add Row / Add 5 Rows — new independent documents */}
            <div className="flex items-center justify-between gap-2 px-4 py-3 border-t border-[var(--color-outline-variant)] bg-[var(--color-surface-container)]">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => addDocument(1)}
                  className="inline-flex items-center gap-1 px-4 py-1.5 bg-[var(--color-primary)] text-[var(--color-on-primary)] rounded-full text-xs font-bold hover:opacity-90 transition-all"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Row
                </button>
                <button
                  type="button"
                  onClick={() => addDocument(5)}
                  className="inline-flex items-center gap-1 px-4 py-1.5 border border-[var(--color-outline-variant)] text-[var(--color-on-surface)] rounded-full text-xs font-bold hover:bg-[var(--color-surface-container-high)] transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" /> Add 5 Rows
                </button>

              </div>

            </div>
          </div>
          )}
        
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-[var(--color-outline-variant)] bg-[var(--color-surface-container)]">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2.5 border border-[var(--color-outline-variant)] text-[var(--color-on-surface-variant)] rounded-full text-[13px] font-semibold hover:bg-[var(--color-surface-container-high)] transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSubmitBatch}
            className="px-6 py-2.5 bg-[var(--color-primary)] text-[var(--color-on-primary)] rounded-full text-[13px] font-semibold hover:opacity-90 transition-all shadow-xs"
          >
            {cancelledRstMode
              ? `Create ${docs.length} Cancelled RST${docs.length !== 1 ? 's' : ''}`
              : `Create ${docs.length} Document${docs.length !== 1 ? 's' : ''}`}
          </button>
        </div>
      </div>

    </div>
  );
}