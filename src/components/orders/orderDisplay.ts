import {
  FileText,
  ClipboardList,
  Receipt,
  Truck,
  FileCheck,
  Layers,
} from 'lucide-react';
import { Order, OrderItem, SalesStage, PurchaseStage, Sale, Purchase } from '../../types';

// Sales stage document meta (labels + icons for tabs/cards)
export const SALES_STAGE_META: Record<string, { label: string; icon: any; tone: string }> = {
  quotation: { label: 'Quotation', icon: FileText, tone: 'text-[var(--color-secondary)]' },
  sales_order: { label: 'Sales Order', icon: ClipboardList, tone: 'text-[var(--color-success)]' },
  proforma_invoice: { label: 'Proforma Invoice (legacy)', icon: Receipt, tone: 'text-[var(--color-primary)]' },
  delivery_note: { label: 'Delivery Note (legacy)', icon: Truck, tone: 'text-[var(--color-warning)]' },
  sales_invoice: { label: 'GST Tax Invoice', icon: FileCheck, tone: 'text-[var(--color-success)]' },
};

// Purchase stage document meta (labels + icons for detail tabs/cards — mirror
// of the sales detail modal's Stage Documents section)
export const PURCHASE_STAGE_META: Record<string, { label: string; icon: any; tone: string }> = {
  rfq: { label: 'Request Quotation', icon: FileText, tone: 'text-[var(--color-secondary)]' },
  purchase_order: { label: 'Purchase Order', icon: ClipboardList, tone: 'text-[var(--color-primary)]' },
  goods_receipt: { label: 'Goods Receiving', icon: FileCheck, tone: 'text-[var(--color-success)]' },
};

// Purchase stage document as shown in the detail modal (per-stage totals;
// items live on the master so they render from the purchase's own rows)
export interface PurchaseStageDocDisplay {
  stageType: PurchaseStage;
  stageNumber: string;
  date: string;
  notes?: string;
  subtotal: number;
  taxAmount: number;
  totalAmount: number;
}

/**
 * The master row's primary key, shortened to `<prefix>-<timestamp>` (`sale-…`
 * / `purc-…`): the trailing random suffix is storage noise (user rule) and is
 * stripped for display. Ids with fewer segments pass through unchanged.
 */
export function masterPkShort(orderId?: string): string {
  if (!orderId) return '';
  const parts = orderId.split('-');
  // Drop the trailing random segment (`-37agq5`): ids mint as
  // `sale|purc-<timestamp>-<random>` (and legacy variants carry one too).
  return parts.length >= 3 ? parts.slice(0, -1).join('-') : orderId;
}

export interface StageDocDisplay {
  stageType: SalesStage;
  stageNumber: string;
  date: string;
  notes?: string;
  subtotal: number;
  taxAmount: number;
  totalAmount: number;
  items: OrderItem[];
}

export interface OrderDisplay extends Order {
  inventoryApplied: boolean;
  cashApplied: boolean;
  /** SALE TO A LOCATION (2026-12-15): internal transfer destination FK + live view */
  soldToLocationId?: string;
  soldToLocationName?: string;
  /** INTERNAL TRANSFER GRN (2026-12-15): the system purchase auto-issued by a
   *  location sale — never editable/deletable from the Purchases module */
  isInternal?: boolean;
  /** PURCHASE ON SALE GRN (2026-12-18): the system purchase auto-issued beside
   *  a sale line whose item carries "purchase on sale" — the item bought from
   *  its fixed configured vendor then sold; also never editable from Purchases */
  isPurchaseOnSale?: boolean;
  /** NON-PARTY SALE (2026-12-18): the typed bill-to name of a sale booked
   *  against an entity that is NOT a party — no ledger; bank-settled only. */
  nonPartyName?: string;
  sourceSaleId?: string;
  sourceSaleNumber?: string;
  /** Member of a consolidated sales invoice (locked + completed) */
  isInvoiced?: boolean;
  /** CREATE CANCELLED RST (2026-12-17): a frozen plain registration —
   *  no edit, no stages, no delete (recorded born-cancelled) */
  isCancelledRst?: boolean;
  /** NON-RST SALE (2026-12-18): SO-numbered, no dispatch trip */
  isNonRst?: boolean;
  /** Total line weight in tonnes (sales dispatch planning — hydrated sum) */
  weightTonnes?: number;
  // Which payment flow was applied: 'credit' (party ledger, no cash) /
  // 'account' (Cash/Bank); undefined = never applied.
  settlementType?: 'credit' | 'account';
  // Cash & Bank settlement (hydrated sale/purchase master fields)
  settlementAccountId?: string;
  settlementAccountName?: string;
  invoiceVoucherNumber?: string;
  settlementVoucherNumber?: string;
  settledAmount?: number;
  settledDate?: string;
  /** paymentMode: inherited from Order (kept for the settlement record) */
  /** Stage document numbers as issued (chronological) */
  stageNumbers?: Array<{ type: string; number: string; date: string }>;
  /** Purchase per-stage documents (RFQ / PO / GRN with their own totals) */
  purchaseStageDocs?: PurchaseStageDocDisplay[];
  /** Full stage documents with their OWN line values (quotation vs order...) */
  stageDocs?: StageDocDisplay[];
  // DONE-BY AUDIT (2026-11-21): hydrated read-time view of the users master
  createdByName?: string;
  updatedByName?: string;
}

/**
 * Adapter: shapes the relational Sale/Purchase models (masters + items +
 * stage-history child tables) into the Order-shaped view used by the card
 * list, the detail panel and the print preview. The LATEST stage drives the
 * displayed document stage; totals fall back to per-line math when a stage
 * has no figures (RFQ).
 */
export function saleToDisplay(s: Sale): OrderDisplay {
  const items: OrderItem[] = (s.items || []).map((li) => ({
    itemId: li.itemId,
    itemName: li.itemName || '',
    itemCode: (li as any).itemCode,
    quantity: li.quantity,
    unit: li.unit || '',
    rate: li.rate,
    amount: (li.amount ?? li.quantity * li.rate),
    gstRate: li.gstRate,
    location: li.location,
    weightTonnes: (li as any).weightTonnes,
    produceDirect: (li as any).produceDirect,
    purchaseOnSale: (li as any).purchaseOnSale,
  }));
  const subtotal = items.reduce((sum, i) => sum + i.quantity * i.rate, 0);
  const taxAmount = items.reduce((sum, i) => sum + (i.quantity * i.rate * (i.gstRate || 0)) / 100, 0);
  const transportCharges = s.transportCharges || 0;
  const latestStage = (s.stages || []).length > 0 ? s.stages[s.stages.length - 1] : undefined;
  const stageDocs: StageDocDisplay[] = (s.stages || []).map((st) => ({
    stageType: st.stageType,
    stageNumber: st.stageNumber,
    date: st.date,
    notes: st.notes,
    subtotal: st.subtotal,
    taxAmount: st.taxAmount,
    totalAmount: st.totalAmount,
    items: (st.items || []).map((li) => ({
      itemId: li.itemId,
      itemName: li.itemName || '',
      itemCode: (li as any).itemCode,
      quantity: li.quantity,
      unit: li.unit || '',
      rate: li.rate,
      amount: li.amount ?? li.quantity * li.rate,
      gstRate: li.gstRate,
      location: li.location,
      weightTonnes: (li as any).weightTonnes,
      produceDirect: (li as any).produceDirect,
      purchaseOnSale: (li as any).purchaseOnSale,
    }) as OrderItem),
  }));
  return {
    id: s.id,
    orderNumber: s.saleNumber,
    type: 'sales',
    partyId: s.partyId,
    partyName: s.partyName,
    // NON-PARTY SALE (2026-12-18): the typed bill-to name (no party ledger)
    nonPartyName: (s as any).nonPartyName,
    soldToLocationId: (s as any).soldToLocationId,
    soldToLocationName: (s as any).soldToLocationName,
    date: s.date,
    status: s.status,
    stage: latestStage?.stageType || 'sales_order',
    accountId: '',
    items,
    taxRateGst: subtotal > 0 ? Math.round((taxAmount / subtotal) * 100) / 100 : 0,
    taxAmount: latestStage?.taxAmount ?? taxAmount,
    totalAmount: latestStage?.totalAmount ?? subtotal + taxAmount + transportCharges,
    notes: s.notes,
    vehicleId: (s as any).vehicleId,
    siteAddress: (s as any).siteAddress,
    distanceKm: (s as any).distanceKm,
    vehicleNo: s.vehicleNo,
    driverName: s.driverName,
    transportCharges,
    freightRatePerTonne: (s as any).freightRatePerTonne,
    freightGstRate: (s as any).freightGstRate,
    // Order-level load weight (ONE common value; persisted on the sale master)
    ...(s.weightTonnes !== undefined ? { weightTonnes: s.weightTonnes } : {}),
    inventoryApplied: s.inventoryApplied,
    cashApplied: s.cashApplied,
    isInvoiced: Boolean((s as any).isInvoiced),
    // CREATE CANCELLED RST (2026-12-17): the frozen plain-registration marker
    isCancelledRst: Boolean((s as any).isCancelledRst) || undefined,
    // NON-RST SALE (2026-12-18): SO-numbered, no dispatch trip
    isNonRst: Boolean((s as any).isNonRst) || undefined,
    settlementType: (s as any).settlementType || undefined,
    settlementAccountId: (s as any).settlementAccountId || undefined,
    settlementAccountName: (s as any).settlementAccountName || undefined,
    paymentMode: (s as any).paymentMode,
    invoiceVoucherNumber: (s as any).invoiceVoucherNumber,
    settlementVoucherNumber: (s as any).settlementVoucherNumber,
    settledAmount: (s as any).settledAmount,
    settledDate: (s as any).settledDate,
    stageNumbers: (s.stages || []).map((st) => ({ type: st.stageType, number: st.stageNumber, date: st.date })),
    stageDocs,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    // DONE-BY AUDIT (2026-11-21)
    createdByName: (s as any).createdByName,
    updatedByName: (s as any).updatedByName,
  } as OrderDisplay;
}

export function purchaseToDisplay(p: Purchase): OrderDisplay {
  const items: OrderItem[] = (p.items || []).map((li) => ({
    itemId: li.itemId,
    itemName: li.itemName || '',
    itemCode: (li as any).itemCode,
    quantity: li.quantity,
    unit: li.unit || '',
    rate: li.rate,
    amount: li.amount ?? li.quantity * li.rate,
    gstRate: li.gstRate,
    location: li.location,
    receivedQuantity: li.receivedQuantity,
    shortageQuantity: li.shortageQuantity,
    overageQuantity: li.overageQuantity,
    // SERIALIZED line (2026-11-16): the unit entry rides the display rows so
    // edit/GRN forms prefill the serial + declared keys
    unitEntry: (li as any).unitEntry,
  }));
  const isRfqOnly = !(p.stages || []).some((st) => st.stageType !== 'rfq');
  const subtotal = items.reduce((sum, i) => sum + i.quantity * i.rate, 0);
  const taxAmount = items.reduce((sum, i) => sum + (i.quantity * i.rate * (i.gstRate || 0)) / 100, 0);
  const latestStage = (p.stages || []).length > 0 ? p.stages[p.stages.length - 1] : undefined;
  const byType = (t: string) => (p.stages || []).find((st) => st.stageType === t);
  return {
    id: p.id,
    orderNumber: p.purchaseNumber,
    type: 'purchase',
    partyId: p.partyId || 'unassigned',
    partyName: p.partyName || (p.partyId ? undefined : 'Unassigned (RFQ Ingestion)'),
    isInternal: Boolean((p as any).isInternal),
    // PURCHASE ON SALE GRN (2026-12-18): a sale-line's auto-minted purchase
    // (the item's configured vendor, fixed rate/slab) — also system-owned
    isPurchaseOnSale: Boolean((p as any).isPurchaseOnSale),
    sourceSaleId: (p as any).sourceSaleId,
    sourceSaleNumber: (p as any).sourceSaleNumber,
    // TRANSPORT MIRROR (2026-12-18): the primary internal GRN carries its
    // sale's fleet-cost row verbatim — rendered on the GRN stage document
    // card like the sale-side transport row (charges + own GST slab)
    transportCharges: (p as any).transportCharges || 0,
    freightRatePerTonne: (p as any).freightRatePerTonne,
    freightGstRate: (p as any).freightGstRate,
    distanceKm: (p as any).distanceKm,
    weightTonnes: (p as any).weightTonnes ?? (p as any).items?.reduce?.((s2: number, x2: any) => s2 + (Number(x2.weightTonnes) || 0), 0),
    date: p.date,
    status: p.status,
    purchaseStage: latestStage?.stageType,
    rfqDetails: byType('rfq') ? { rfqNumber: byType('rfq')!.stageNumber, ...((byType('rfq') as any).rfqDetails || {}) } as any : undefined,
    poDetails: byType('purchase_order') ? { poNumber: byType('purchase_order')!.stageNumber, ...((byType('purchase_order') as any).poDetails || {}) } as any : undefined,
    receiptDetails: byType('goods_receipt') ? { grnNumber: byType('goods_receipt')!.stageNumber, ...((byType('goods_receipt') as any).receiptDetails || {}) } as any : undefined,
    items,
    taxRateGst: subtotal > 0 ? Math.round((taxAmount / subtotal) * 100) / 100 : 0,
    taxAmount: isRfqOnly ? 0 : (latestStage?.taxAmount ?? taxAmount),
    totalAmount: isRfqOnly ? 0 : (latestStage?.totalAmount ?? subtotal + taxAmount),
    notes: p.notes,
    inventoryApplied: p.inventoryApplied,
    cashApplied: p.cashApplied,
    settlementType: (p as any).settlementType || undefined,
    settlementAccountId: (p as any).settlementAccountId || undefined,
    settlementAccountName: (p as any).settlementAccountName || undefined,
    paymentMode: (p as any).paymentMode,
    invoiceVoucherNumber: (p as any).invoiceVoucherNumber,
    settlementVoucherNumber: (p as any).settlementVoucherNumber,
    settledAmount: (p as any).settledAmount,
    settledDate: (p as any).settledDate,
    stageNumbers: (p.stages || []).map((st) => ({ type: st.stageType, number: st.stageNumber, date: st.date })),
    purchaseStageDocs: (p.stages || []).map((st) => ({
      stageType: st.stageType,
      stageNumber: st.stageNumber,
      date: st.date,
      notes: st.notes,
      subtotal: st.subtotal,
      taxAmount: st.taxAmount,
      totalAmount: st.totalAmount,
    })),
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    // DONE-BY AUDIT (2026-11-21)
    createdByName: (p as any).createdByName,
    updatedByName: (p as any).updatedByName,
  } as OrderDisplay;
}

// --- Stage ladders & locks (PURE — shared by the orders module and the
// party statement's order details modal) ---

/**
 * Sales stage issue menu for the ⋮ popover + detail modal (2026-10-28: the
 * invoice left the ladder — GST invoices are consolidated from N sales orders
 * via the Create Invoice action, so no stage can ever issue one).
 *   quotation   -> Create Sales Order
 *   sales_order -> ladder done (invoice via Create Invoice; "View Proforma"
 *                  shows the SO as a proforma doc)
 */
export const salesStageActionMenu = (order: OrderDisplay): Array<{ stageType: SalesStage; label: string; icon: any }> => {
  const current = order.stage || 'sales_order';
  const menu: Array<{ stageType: SalesStage; label: string; icon: any }> = [];
  // Legacy invoiced rows + consolidated-invoice members are locked
  if (current === 'sales_invoice' || order.isInvoiced) return menu;
  if (current === 'quotation') {
    menu.push({ stageType: 'sales_order', label: 'Create Sales Order', icon: Layers });
  }
  return menu;
};

export const isSaleLocked = (order: OrderDisplay) =>
  (order.stage || 'sales_order') === 'sales_invoice' ||
  Boolean(order.isInvoiced) ||
  // CREATE CANCELLED RST (2026-12-17): a frozen plain registration — the
  // actions menu collapses into a "locked" notice for it
  Boolean(order.isCancelledRst);
export const editLabelFor = (order: OrderDisplay) =>
  (order.stage || 'sales_order') === 'quotation' ? 'Edit Quotation' : 'Edit Sales Order';

// Purchase stage ladder (mirror of the sales rules):
//   rfq            -> Create Purchase Order, Record Goods Receiving
//   purchase_order -> Record Goods Receiving
//   goods_receipt  -> purchase LOCKED: goods received, no edit, no stages
export const purchaseStageActionMenu = (order: OrderDisplay): Array<{ stageType: PurchaseStage; label: string; icon: any }> => {
  const current = order.purchaseStage || 'purchase_order';
  if (current === 'goods_receipt' || order.status === 'cancelled') return []; // locked
  if (current === 'rfq') {
    return [
      { stageType: 'purchase_order', label: 'Create Purchase Order', icon: Layers },
      { stageType: 'goods_receipt', label: 'Record Goods Receiving', icon: FileCheck },
    ];
  }
  return [{ stageType: 'goods_receipt', label: 'Record Goods Receiving', icon: FileCheck }];
};

export const isPurchaseLocked = (order: OrderDisplay) =>
  (order.purchaseStage || 'purchase_order') === 'goods_receipt' ||
  order.status === 'cancelled' ||
  // INTERNAL TRANSFER GRN (2026-12-15): follows its sale — no manual edits
  Boolean(order.isInternal) ||
  // PURCHASE ON SALE GRN (2026-12-18): follows its sale — no manual edits
  Boolean(order.isPurchaseOnSale);
export const purchaseEditLabelFor = (order: OrderDisplay) =>
  (order.purchaseStage || 'purchase_order') === 'rfq' ? 'Edit Request Quotation' : 'Edit Purchase Order';
export const canViewProforma = (order: OrderDisplay) => {
  const c = order.stage || 'sales_order';
  return c === 'sales_order' || c === 'proforma_invoice' || c === 'delivery_note';
};