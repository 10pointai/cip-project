import React, { useState, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
  Lock,
  MoreVertical,
  FileText,
  Plus,
  Search,
  ArrowUpRight,
  ArrowDownLeft,
  Trash2,
  Edit3,
  X,
  CheckCircle2,
  Clock,
  AlertTriangle,
  Ban,
  Layers,
  TrendingUp,
  Boxes,
  Truck,
  Building,
  User,
  UserPlus,
  Printer,
  Download,
  Check,
  ChevronRight,
  FileCheck,
  FileSpreadsheet,
  ClipboardList,
  Database,
  Cloud,
  Landmark,
  CreditCard,
  Wallet,
} from 'lucide-react';
import { Order, OrderItem, OrderType, SalesStage, PurchaseStage, Party, Item, ItemLocation, CompanySettings, Sale, SaleInvoice, Purchase, PaymentMode, InventoryUnit, BatchMix, ProductionBatchRun, isTyreItemName, isInternalParty } from '../../types';
import { cloudStore as localDb } from '../../services/cloudStore';
import { AddPurchaseModal } from './AddPurchaseModal';
import { BulkSalesCreateModal } from './BulkSalesCreateModal';
import { OrderDocumentsSection, StagedDocument } from './OrderDocumentsSection';
import { SearchableSelect } from './SearchableSelect';
import { SaleInvoicesView } from './SaleInvoicesView';
import {
  OrderDisplay,
  saleToDisplay,
  purchaseToDisplay,
  salesStageActionMenu,
  purchaseStageActionMenu,
  isSaleLocked,
  isPurchaseLocked,
  editLabelFor,
  purchaseEditLabelFor,
} from './orderDisplay';
import { OrderDetailModal } from './OrderDetailModal';
import { OrderDocumentPreviewModal } from './OrderDocumentPreviewModal';
import { formatDateTime } from '../../utils/formatters';

function numberToWords(num: number): string {
  if (num === 0) return 'Zero Rupees Only';
  
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  
  const convert = (n: number): string => {
    if (n < 20) return ones[n];
    if (n < 100) return tens[Math.floor(n / 10)] + (n % 10 !== 0 ? ' ' + ones[n % 10] : '');
    if (n < 1000) return ones[Math.floor(n / 100)] + ' Hundred' + (n % 100 !== 0 ? ' and ' + convert(n % 100) : '');
    if (n < 100000) return convert(Math.floor(n / 1000)) + ' Thousand' + (n % 1000 !== 0 ? ' ' + convert(n % 1000) : '');
    if (n < 10000000) return convert(Math.floor(n / 100000)) + ' Lakh' + (n % 100000 !== 0 ? ' ' + convert(n % 100000) : '');
    return convert(Math.floor(n / 10000000)) + ' Crore' + (n % 10000000 !== 0 ? ' ' + convert(n % 10000000) : '');
  };
  
  try {
    const whole = Math.floor(num);
    const fraction = Math.round((num - whole) * 100);
    let words = convert(whole) + ' Rupees';
    if (fraction > 0) {
      words += ' and ' + convert(fraction) + ' Paise';
    }
    return words + ' Only';
  } catch {
    return 'Rupees ' + num.toLocaleString('en-IN') + ' Only';
  }
}

/**
 * Produce-&-sell-directly run config captured per sales line (client draft).
 * The server persists these on the production_batches run row (sale FKs) —
 * never on the sale line itself. `sources` maps ingredient itemId → the
 * stock location its consumption leaves from.
 */
interface DirectRunConfig {
  date: string;
  supervisorName: string;
  temperature: string;
  notes: string;
  sources: Record<string, string>;
}

interface OrdersViewProps {
  sales: Sale[];
  /** Consolidated sales invoices (one invoice = N sales orders) */
  saleInvoices?: SaleInvoice[];
  /** @deprecated legacy `orders` rows — shown alongside for continuity */
  purchaseOrders: Purchase[];
  parties: Party[];
  items: Item[];
  /** Stockyard location masters (§2) — recipients of a sale-to-location
   *  (internal transfer) in the bulk-create grid */
  locations?: ItemLocation[];
  /** Trackable register (asset items' units) — the sale-line unit selector reads it */
  inventoryUnits?: InventoryUnit[];
  settings: CompanySettings;
  onAddSale: (payload: any) => any;
  onUpdateSale: (id: string, updates: any) => any;
  onAddSaleStage: (id: string, stageInput: any) => any;
  onDeleteSale: (id: string) => boolean;
  /** Open the global Create-Invoice flow (party preset when given) */
  onOpenCreateInvoice?: (partyId?: string) => void;
  /** QUICK PARTY CREATE (2026-12-02): minimal legal-name-only party
   *  creation from the sales form's party dropdown; resolves with the
   *  server-minted party (caller reloads the parties cache). Omitted when
   *  the operator lacks manage_parties — the option does not render. */
  onQuickCreateParty?: (legalName: string) => Promise<{ party?: Party; error?: string }>;
  /** AUTO PAYMENT-IN (2026-12-02): posts one payment_in voucher into the
   *  chosen Cash/Bank account for a money-stage document's grand total
   *  (bulk-create batch settlement — the sale itself stays credit-flow). */
  onAutoPaymentIn?: (pay: { partyId: string; amount: number; date: string; accountId: string; paymentMode?: string; saleNumber?: string }) => void;
  onAddPurchase: (payload: any) => any;
  onUpdatePurchase: (id: string, updates: any) => any;
  onAddPurchaseStage: (id: string, stageInput: any) => any;
  onDeletePurchase: (id: string) => boolean;
  fixedType?: OrderType;
  /** Deep link from another module (party statement): open this order's
   *  edit form or issue-stage flow on arrival (nonce re-triggers it) */
  deepLink?: { orderId: string; action: string; nonce: number } | null;
  onDeepLinkHandled?: () => void;
}

export function OrdersView({
  sales,
  saleInvoices,
  purchaseOrders,
  parties,
  items,
  locations = [],
  inventoryUnits = [],
  settings,
  onAddSale,
  onUpdateSale,
  onAddSaleStage,
  onDeleteSale,
  onOpenCreateInvoice,
  onQuickCreateParty,
  onAutoPaymentIn,
  onAddPurchase,
  onUpdatePurchase,
  onAddPurchaseStage,
  onDeletePurchase,
  fixedType,
  deepLink,
  onDeepLinkHandled,
}: OrdersViewProps) {
  const [searchTerm, setSearchTerm] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | OrderType>('all');
  // Sales page sub-tab: the orders list vs the consolidated-invoices list
  // NON-RST SALES (2026-12-18): 'orders' = RST sales, 'nonrst' = Non-RST sales
  const [salesPageTab, setSalesPageTab] = useState<'orders' | 'nonrst' | 'invoices'>('orders');
  // Modals state
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [isStageMenuOpen, setIsStageMenuOpen] = useState(false);
  const stageMenuRef = React.useRef<HTMLDivElement | null>(null);
  const [editingOrder, setEditingOrder] = useState<OrderDisplay | null>(null);
  // Documents staged while CREATING a brand-new sale (S3-uploaded + registered;
  // carried as documentIds on the create payload — the server links them)
  const [stagedSaleDocs, setStagedSaleDocs] = useState<StagedDocument[]>([]);
  const [isPurchaseModalOpen, setIsPurchaseModalOpen] = useState(false);
  // Bulk create: one batch of independent sales documents (same stage type,
  // auto-sequential numbers) created in one go from the stage popover
  const [isBulkCreateOpen, setIsBulkCreateOpen] = useState(false);
  const [editingPurchaseOrder, setEditingPurchaseOrder] = useState<OrderDisplay | null>(null);
  // Purchase mirror of the sales stage machinery: the stage the Add-Purchase
  // popover picked (new purchase) and the successive stage the row ⋮ menu is
  // advancing an existing purchase to (RFQ → PO → GRN, never backwards).
  const [purchaseCreateStage, setPurchaseCreateStage] = useState<PurchaseStage | undefined>('rfq');
  const [purchaseOpenStage, setPurchaseOpenStage] = useState<PurchaseStage | undefined>(undefined);
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const [selectedOrder, setSelectedOrder] = useState<OrderDisplay | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // QUICK CREATE PARTY (2026-12-02): the sales form's "Create New Party"
  // dialog — legal name only; live-flags an exact-name duplicate on the
  // parties master instead of creating it.
  const [isQuickPartyOpen, setIsQuickPartyOpen] = useState(false);
  const [quickPartyName, setQuickPartyName] = useState('');
  const [quickPartyBusy, setQuickPartyBusy] = useState(false);
  const [quickPartyError, setQuickPartyError] = useState<string | null>(null);
  const quickPartyFlag = useMemo(() => {
    const n = quickPartyName.trim().toLowerCase();
    if (!n) return null;
    return parties.find((p) => p.name.trim().toLowerCase() === n) || null;
  }, [quickPartyName, parties]);
  const openQuickParty = () => {
    setQuickPartyName('');
    setQuickPartyError(null);
    setIsQuickPartyOpen(true);
  };
  const closeQuickParty = () => {
    setIsQuickPartyOpen(false);
    setQuickPartyError(null);
  };
  const handleQuickPartyConfirm = async () => {
    const name = quickPartyName.trim();
    if (!name || quickPartyFlag || quickPartyBusy || !onQuickCreateParty) return;
    setQuickPartyBusy(true);
    setQuickPartyError(null);
    const res = await onQuickCreateParty(name);
    setQuickPartyBusy(false);
    if (res?.error) {
      setQuickPartyError(res.error);
      return;
    }
    if (res?.party?.id) {
      // The freshly minted party is pre-selected in the sales form
      setFormPartyId(res.party.id);
      setIsQuickPartyOpen(false);
    }
  };
  const [formType, setFormType] = useState<OrderType>(fixedType || 'sales');

  // Form states
  const [formDate, setFormDate] = useState(new Date().toISOString().split('T')[0]);
  const [formPartyId, setFormPartyId] = useState('');
  const [formItems, setFormItems] = useState<Array<{
    itemId: string; quantity: string; rate: string; location: string; gstRate: string; unitIds?: string[];
    /** PRODUCE & SELL DIRECTLY: run config captured per line (draft — the
     *  server persists it on the production_batches run row, not the line) */
    produceDirect?: boolean;
    production?: DirectRunConfig;
    /** PURCHASE ON SALE (2026-12-18): carried THROUGH this form (no toggle
     *  here — the bulk modal owns the choice) so an edited sale's lines keep
     *  their persisted mint / opt-out states verbatim; new lines leave it
     *  undefined (the item's configured default applies server-side). */
    purchaseOnSale?: boolean;
  }>>([
    { itemId: '', quantity: '', rate: '', location: '', gstRate: '' },
  ]);
  const [formNotes, setFormNotes] = useState('');
  const [formOrderNumber, setFormOrderNumber] = useState('');
  const [formStage, setFormStage] = useState<SalesStage>('sales_order');
  // Dispatch & Trip Details (sales): the vehicle is COMPULSORY (every sale
  // carries its own dispatch trip slip, auto-kept in step by the server on
  // every save); the load weight is ONE common value for all items; distance
  // + drop site address plan the trip.
  const [formVehicleId, setFormVehicleId] = useState('');
  const [vehPickerOpen, setVehPickerOpen] = useState(false);
  const [vehPickerQuery, setVehPickerQuery] = useState('');
  const vehPickerRef = React.useRef<HTMLDivElement | null>(null);
  // Outsourced (market) vehicle: operator types the plate instead of picking
  // a registered fleet vehicle — still auto-derives its trip slip (no FK)
  const [vehOutsourced, setVehOutsourced] = useState(false);
  const [formOutsourcedNo, setFormOutsourcedNo] = useState('');
  const [formWeightTonnes, setFormWeightTonnes] = useState('');
  const [formDistanceKm, setFormDistanceKm] = useState('');
  const [formSiteAddress, setFormSiteAddress] = useState('');
  // Fleet cost (priced PER SALE): rate ₹/tonne-km + GST slab are ALWAYS
  // captured (saved with the sale); the INCLUDE TRANSPORT COST toggle gates
  // whether the computed cost is added to the document. Outsourced vehicle
  // disables all three (0 rate / 0 GST / toggle locked off).
  const [includeTransportCost, setIncludeTransportCost] = useState(false);
  const [formFreightRate, setFormFreightRate] = useState('');
  const [formFreightGst, setFormFreightGst] = useState('0');
  const [formPaymentMode, setFormPaymentMode] = useState<any>('bank_transfer');
  const [formAccountId, setFormAccountId] = useState<string>('');

  // Per-stage save toggle: apply the one-shot stockyard inventory update.
  // Inventory/cash post ONCE per order — the server guards on the master flags.
  const [updateInventory, setUpdateInventory] = useState<boolean>(false);
  const [updateCash, setUpdateCash] = useState<boolean>(false);

  // Payment-flow toggle: 'none' = Don't touch payment settlement (nothing
  // posts — no voucher, no party ledger move, no cash move); 'credit' = book
  // on credit (party ledger only, no cash); 'account' = full flow (journal +
  // payment voucher into formAccountId). Once applied the section locks ON.
  const [formSettlementType, setFormSettlementType] = useState<'none' | 'credit' | 'account'>('none');

  // Fetch available accounts, vehicles & storage locations for dropdown selection
  const accounts = useMemo(() => localDb.getAccounts(), [isFormOpen]);
  const registeredVehicles = useMemo(() => localDb.getVehicles(), [isFormOpen]);
  // Driver-mapped vehicles ONLY (2026-11-30 client rule): a sales order's
  // dispatch vehicle must carry a mapped driver — unmapped trucks never
  // appear in the picker and the save refuses them.
  const dispatchableVehicles = useMemo(
    () => registeredVehicles.filter((v) => !!v.currentDriverId),
    [registeredVehicles]
  );
  const availableLocations = useMemo(() => localDb.getLocations(), [isFormOpen]);

  // --- PRODUCE & SELL DIRECTLY (2026-11-16) ---
  // A sales line may be produced by a production run BOUND to this sale: the
  // recipe resolves to the item's OWN batch mix (one recipe per output item is
  // strict — the Production module enforces it), the run quantity stays locked
  // to the line quantity, and the output never enters stockyard stock (raw
  // materials still consume FIFO; the sale posts no dispatch outward).
  const batchMixes = useMemo(() => localDb.getBatchMixes(), [isFormOpen, editingOrder]);
  const activeMixByItem = useMemo(() => {
    const map = new Map<string, BatchMix>();
    for (const m of batchMixes) {
      if (m.isActive !== false) map.set(m.outputItemId, m);
    }
    return map;
  }, [batchMixes]);
  // Direct-sale runs keyed by sale id — the edit form prefills run configs
  // from the sale's existing bound runs (the run row is the config record).
  const directRunsBySale = useMemo(() => {
    const map = new Map<string, ProductionBatchRun[]>();
    for (const b of localDb.getProductionBatches()) {
      if (!b.directSale || !b.saleId) continue;
      const list = map.get(b.saleId) || [];
      list.push(b);
      map.set(b.saleId, list);
    }
    return map;
  }, [isFormOpen, editingOrder]);

  /** Seed a run config for an item: the item's recipe. SALES (2026-12-03):
   *  NO location is pre-selected anywhere — each ingredient's sourcing
   *  location is a deliberate pick and save blocks until chosen. The
   *  purchase form keeps its legacy first-assigned auto-fill. */
  const defaultRunConfig = (itemId: string, date: string): DirectRunConfig | undefined => {
    const mix = activeMixByItem.get(itemId);
    if (!mix) return undefined;
    const sources: Record<string, string> = {};
    for (const ing of mix.ingredients || []) {
      const ingItem = items.find((it) => it.id === ing.itemId);
      if (!ingItem || ingItem.type === 'service') continue; // services carry no stock
      if (formType === 'sales') {
        sources[ing.itemId] = '';
        continue;
      }
      const rawLocs = ingItem.locations && ingItem.locations.length > 0
        ? ingItem.locations.map((l) => l.locationName?.trim() || '')
        : (ingItem.stockLocation || '').split(',').map((s) => s.trim());
      sources[ing.itemId] = rawLocs.filter(Boolean)[0] || '';
    }
    return { date, supervisorName: '', temperature: '', notes: '', sources };
  };

  const toggleProduceDirect = (idx: number) => {
    const row = formItems[idx];
    if (!row) return;
    const updated = [...formItems];
    if (row.produceDirect) {
      updated[idx] = { ...row, produceDirect: false, production: undefined };
    } else {
      const cfg = defaultRunConfig(row.itemId, formDate);
      if (!cfg) return; // recipe-less item — the toggle renders disabled
      updated[idx] = { ...row, produceDirect: true, production: cfg };
    }
    setFormItems(updated);
  };

  const setRowIngredientSource = (idx: number, ingredientItemId: string, locationName: string) => {
    const row = formItems[idx];
    if (!row) return;
    const base: DirectRunConfig = row.production || defaultRunConfig(row.itemId, formDate) || { date: formDate, supervisorName: '', temperature: '', notes: '', sources: {} };
    const sources = { ...base.sources, [ingredientItemId]: locationName };
    const updated = [...formItems];
    updated[idx] = { ...row, production: { ...base, sources } };
    setFormItems(updated);
  };

  /** Assigned locations of an item (display-resolved like the row's own picker). */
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

  // Close the vehicle picker popover when clicking outside it
  React.useEffect(() => {
    if (!vehPickerOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (vehPickerRef.current && !vehPickerRef.current.contains(e.target as Node)) {
        setVehPickerOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [vehPickerOpen]);

  // Preview modal states
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [previewOrder, setPreviewOrder] = useState<OrderDisplay | null>(null);
  const [previewStage, setPreviewStage] = useState<SalesStage>('sales_order');

  // Add-Stage modal (issue a new stage document against an existing sale)
  // Sales detail stage tabs: which issued stage document to display
  // (null = show the CURRENT/latest stage on open)
  const [detailStageTab, setDetailStageTab] = useState<string | null>(null);

  // Stage-issue mode: the ⋮ popover's "Create Sales Order"/"Issue GST Tax
  // Invoice" opens the SAME full form modal (edit-dialog style), pre-seeded
  // with the sale's current-stage lines; submitting issues that stage doc.
  const [stageIssueCtx, setStageIssueCtx] = useState<{
    saleId: string;
    saleNumber: string;
    stageType: SalesStage;
    inventoryApplied: boolean;
    cashApplied: boolean;
    transportCharges: number;
    // Cash & Bank settlement already recorded on the sale (invoice stage)
    settlementAccountId?: string;
    settledAmount?: number;
    settledDate?: string;
    // Which payment flow was applied (echoed verbatim on locked saves)
    settlementType?: 'credit' | 'account';
    /** Existing dispatch attachment — the SO-issue dialog shows the dispatch
     *  section only when this is MISSING (quotation-stage creations ship no
     *  vehicle; the first money stage must collect it). */
    vehicleId?: string;
    vehicleNo?: string;
  } | null>(null);

  // Payment-flow section locks: once a flow was applied it shows disabled ON
  // (every save echoes the stored flow); an EDIT whose sale never applied the
  // flow keeps the toggle ENABLED so the user can book the flow right from the
  // edit save (the server applies it at the current stage, one-shot).
  const settleSectionLocked = Boolean(stageIssueCtx?.cashApplied || (editingOrder as any)?.cashApplied);
  // NON-RST SALE (2026-12-18): edits carry no dispatch trip — no vehicle,
  // transport or trip-plan section and no vehicle validation
  const editingNonRst = Boolean((editingOrder as any)?.isNonRst);
  // A payment flow is COMPULSORY at the invoice stage (final document) —
  // the switch locks ON there and Don't-touch is not offered. 'credit'
  // applies the flow at applying stage; user can still pick an account.
  const settleFinalStage = (stageIssueCtx?.stageType || formStage) === 'sales_invoice';
  // 2026-10-28 (CLIENT RULE, no choice): the sales-order + direct-invoice
  // stages ALWAYS book the money flow as CREDIT — the receivable posts to the
  // party ledger at the save; no Cash/Bank account can be chosen. The legacy
  // chooser renders only for older flows shown locked (settleSectionLocked).
  const creditOnly = formType === 'sales' && (formStage === 'sales_order' || formStage === 'sales_invoice');

  // Row-level ⋮ action popover (sales list). Rendered via PORTAL (fixed
  // position above the page) so the list container's overflow-x-auto /
  // overflow-hidden can never clip it.
  const [rowActionMenuFor, setRowActionMenuFor] = useState<string | null>(null);
  const [rowActionMenuPos, setRowActionMenuPos] = useState<{ top: number; right: number; flip: boolean } | null>(null);
  const rowActionRef = React.useRef<HTMLDivElement | null>(null);
  const rowMenuRef = React.useRef<HTMLDivElement | null>(null);

  const closeRowActionMenu = () => {
    setRowActionMenuFor(null);
    setRowActionMenuPos(null);
  };

  React.useEffect(() => {
    if (!rowActionMenuFor) return;
    const handleClickOutside = (e: MouseEvent) => {
      const t = e.target as Node;
      if (rowActionRef.current && !rowActionRef.current.contains(t) &&
          rowMenuRef.current && !rowMenuRef.current.contains(t)) {
        closeRowActionMenu();
      }
    };
    const handleMove = () => closeRowActionMenu();
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('scroll', handleMove, true);
    window.addEventListener('resize', handleMove);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('scroll', handleMove, true);
      window.removeEventListener('resize', handleMove);
    };
  }, [rowActionMenuFor]);


  /**
   * Opens the full sales form modal in STAGE-ISSUE mode: lines are seeded as
   * an editable copy of the sale's current-stage items; submit issues the
   * stage document (server stores these rows against the new stage).
   */
  const openIssueStageForm = (order: OrderDisplay, stageType: SalesStage) => {
    // The stage-issue form modal opens on top — close the detail view so the
    // user never has to dismiss it manually afterwards.
    setIsDetailOpen(false);
    const sale = sales.find((s) => s.id === order.id);
    const display = sale ? saleToDisplay(sale) : order;
    setStageIssueCtx({
      saleId: order.id,
      saleNumber: order.orderNumber,
      stageType,
      inventoryApplied: order.inventoryApplied,
      cashApplied: order.cashApplied,
      transportCharges: Number(order.transportCharges) || 0,
      settlementAccountId: order.settlementAccountId,
      settledAmount: order.settledAmount,
      settledDate: order.settledDate,
      settlementType: order.cashApplied ? (order.settlementType || 'account') : undefined,
      vehicleId: (order as any).vehicleId || undefined,
      vehicleNo: (order as any).vehicleNo || undefined,
    });
    setEditingOrder(null);
    setFormType('sales');
    setFormStage(stageType);
    setFormDate(new Date().toISOString().split('T')[0]);
    setFormPartyId(order.partyId === 'unassigned' ? '' : (order.partyId || ''));
    setFormOrderNumber(suggestStageNumber('sales', stageType));
    setFormNotes('');
    // Stage-issue form: fleet-cost states are MASTER-level — reset so leftover
    // values from a previous open can't paint phantom rows into the summary
    setIncludeTransportCost(false);
    setFormFreightRate('');
    setFormFreightGst('0');
    setFormWeightTonnes('');
    setFormDistanceKm('');
    setFormSiteAddress('');
    // Dispatch attach states mirror the sale's existing attachment: a
    // quotation-stage creation ships NO vehicle, so issuing the sales_order
    // stage shows the dispatch section (vehicle required) pre-filled from it
    const outsourced = !order.vehicleId && !!order.vehicleNo;
    setVehOutsourced(Boolean(outsourced));
    setFormOutsourcedNo(outsourced ? (order.vehicleNo || '') : '');
    setFormVehicleId(order.vehicleId || '');
    // Payment flow: once applied, the section locks ON and every later save
    // echoes the stored flow verbatim (never 'none' — the final-stage journal
    // voucher must keep upserting). A payment flow is COMPULSORY at the
    // invoice stage, so issuing one defaults to Book on credit.
    // Flow state legacy echo: an applied flow locks its stored type; an
    // unapplied legacy sale renders the forced-credit strip
    setFormSettlementType(order.cashApplied ? (order.settlementType || 'account') : 'credit');
    setFormAccountId(order.settlementAccountId || '');
    setFormPaymentMode((order.paymentMode as any) || 'bank_transfer');
    // 2026-10-28 client rule: SO/invoice issuance always applies the dispatch
    setUpdateInventory(!order.inventoryApplied);
    setUpdateCash(false);
    setFormItems(
      display.items.map((i) => {
        const prod = items.find((it) => it.id === i.itemId);
        return {
          itemId: i.itemId,
          quantity: String(i.quantity),
          rate: String(i.rate),
          location: i.location || '',
          gstRate: String(i.gstRate ?? prod?.taxRateGst ?? 0),
          unitIds: i.unitIds || [],
          produceDirect: i.produceDirect,
          purchaseOnSale: i.purchaseOnSale,
          production: i.produceDirect ? defaultRunConfig(i.itemId, formDate) : undefined,
        };
      })
    );
    setFormError(null);
    setStagedSaleDocs([]); // fresh document staging per create/edit dialog
    setIsFormOpen(true);
  };

  // Currency Formatter
  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: settings.currency?.code || 'INR',
      maximumFractionDigits: 0,
    }).format(amount);
  };

  // Amounts are approximated to 2 decimal places (paise) across the modal:
  // math keeps floats, but every figure displayed / saved is rounded to 2dp.
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const formatCurrency2 = (amount: number) => {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: settings.currency?.code || 'INR',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(round2(amount));
  };

  const currentOrders = useMemo(() => {
    const saleDisplays = sales.map(saleToDisplay);
    const purchaseDisplays = purchaseOrders.map(purchaseToDisplay);
    if (fixedType) {
      return (fixedType === 'sales' ? saleDisplays : purchaseDisplays).filter((o) => o.type === fixedType);
    }
    return [...saleDisplays, ...purchaseDisplays];
  }, [sales, purchaseOrders, fixedType]);

  // Filter physical items: PRODUCTS always; ASSET (trackable) items join for
  // sales — their units ride the sale lines and flip to sold at the money
  // stage. Purchases of asset items arrive via GRN serial capture instead.
  const productItems = useMemo(() => {
    return items.filter((i) => i.isActive && (i.type === 'product' || (formType === 'sales' && i.type === 'asset')));
  }, [items, formType]);

  // Calculate Order statistics
  const stats = useMemo(() => {
    let salesTotal = 0;
    let purchaseTotal = 0;
    let pendingCount = 0;
    let completedCount = 0;

    currentOrders.forEach((o) => {
      const st = o.status ?? 'pending';
      if (st === 'cancelled') return;
      if (o.type === 'sales') {
        salesTotal += o.totalAmount;
      } else if (o.purchaseStage !== 'rfq') {
        purchaseTotal += o.totalAmount;
      }

      if (st === 'pending' || st === 'partially_delivered') {
        pendingCount++;
      } else if (st === 'completed') {
        completedCount++;
      }
    });

    return { salesTotal, purchaseTotal, pendingCount, completedCount };
  }, [currentOrders]);

  // Filter and search orders
  const filteredOrders = useMemo(() => {
    const matches = currentOrders.filter((o) => {
      const matchesSearch =
        (o.orderNumber || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
        (o.partyName || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
        o.items.some((item) => (item.itemName || '').toLowerCase().includes(searchTerm.toLowerCase()));

      const matchesType = fixedType ? true : (typeFilter === 'all' || o.type === typeFilter);
      // NON-RST SALES (2026-12-18): the RST tab lists RST sales, the Non-RST
      // tab lists Non-RST sales (purchases are unaffected)
      const matchesSaleKind = fixedType !== 'sales'
        ? true
        : salesPageTab === 'nonrst' ? Boolean(o.isNonRst) : !o.isNonRst;

      return matchesSearch && matchesType && matchesSaleKind;
    });
    // Newest registration first — createdAt is the row's master-creation
    // timestamp (legacy rows without it fall to the bottom).
    return matches.sort((a, b) => {
      const ta = Date.parse(a.createdAt || '') || 0;
      const tb = Date.parse(b.createdAt || '') || 0;
      return tb - ta;
    });
  }, [currentOrders, searchTerm, typeFilter, fixedType, salesPageTab]);

  // Next document number suggestion per stage type (client-side hint only;
  // server enforces uniqueness on the issued number).
  const suggestStageNumber = (kind: 'sales' | 'purchase', stageType?: string): string => {
    // RST (2026-10-28): the sales-order document number is a SIMPLE SERIAL
    // stored bare ('0001') — next = highest bare-serial number in use + 1
    // (the RST term appears only as the field/column label). The server is
    // the minting authority (GET /api/sales/next-rst refreshes this prefill;
    // empty overrides mint server-side; serials are guarded against reuse).
    if (stageType === 'sales_order') {
      let max = 0;
      for (const s of sales) {
        if (!/^\d+$/.test(String(s.saleNumber || ''))) continue;
        const n = parseInt(String(s.saleNumber), 10);
        if (Number.isFinite(n) && n > max) max = n;
      }
      return String(max + 1).padStart(4, '0');
    }
    const year = new Date().getFullYear();
    const prefixMap: Record<string, string> = {
      quotation: 'QUO',
      proforma_invoice: 'PROF',
      delivery_note: 'DC',
      sales_invoice: 'INV',
      rfq: 'RFQ',
      purchase_order: 'PO',
      goods_receipt: 'GRN',
    };
    const prefix = prefixMap[stageType || ''] || (kind === 'sales' ? 'SO' : 'PO');
    const known = new Set<string>([
      ...sales.map((s) => s.saleNumber),
      ...purchaseOrders.map((p) => p.purchaseNumber),
      ...sales.flatMap((s) => (s.stages || []).map((st) => st.stageNumber)),
      ...purchaseOrders.flatMap((p) => (p.stages || []).map((st) => st.stageNumber)),
    ]);
    let num = 1;
    while (num < 9999) {
      const candidate = `${prefix}-${year}-${String(num).padStart(4, '0')}`;
      if (!known.has(candidate)) return candidate;
      num++;
    }
    return `${prefix}-${year}-${Date.now().toString().slice(-4)}`;
  };

  // Every document number already in use (masters + issued stage documents,
  // sales and purchases) — feeds the bulk-create batch's auto-sequential
  // numbering so generated numbers never collide with live ones.
  const knownDocNumbers = useMemo(
    () => [
      ...sales.map((s) => s.saleNumber),
      ...purchaseOrders.map((p) => p.purchaseNumber),
      ...sales.flatMap((s) => (s.stages || []).map((st) => st.stageNumber)),
      ...purchaseOrders.flatMap((p) => (p.stages || []).map((st) => st.stageNumber)),
    ].filter(Boolean),
    [sales, purchaseOrders]
  );

  // Handle open Form Modal for Create
  const handleOpenCreate = (type: OrderType, stage?: SalesStage | PurchaseStage) => {
    const resolvedType = fixedType || type;
    if (resolvedType === 'purchase') {
      setPurchaseCreateStage((stage as PurchaseStage) || 'rfq');
      setPurchaseOpenStage(undefined);
      setEditingPurchaseOrder(null);
      setIsPurchaseModalOpen(true);
      return;
    }

    setFormType(resolvedType);
    setEditingOrder(null);
    setStageIssueCtx(null);
    setFormDate(new Date().toISOString().split('T')[0]);
    setFormPartyId('');
    setFormItems([{ itemId: '', quantity: '', rate: '', location: '', gstRate: '' }]);
    setFormNotes('');
    setFormStage(stage || 'quotation');
    // Dispatch & Trip Details reset (sales): vehicle is picked per sale;
    // the drop site pre-fills from the party once one is selected
    setFormVehicleId('');
    setVehPickerOpen(false);
    setVehPickerQuery('');
    setVehOutsourced(false);
    setFormOutsourcedNo('');
    setFormWeightTonnes('');
    setFormDistanceKm('');
    setFormSiteAddress('');
    setIncludeTransportCost(false);
    setFormFreightRate('');
    setFormFreightGst('0');
    setUpdateInventory(false);
    setUpdateCash(false);
    // The flow is FORCED CREDIT at the money stages (2026-10-28 client rule —
    // no account option exists); the strip ignores this state but keeps it sane
    setFormSettlementType((stage === 'sales_order' || stage === 'sales_invoice') ? 'credit' : 'none');
    setFormAccountId('');
    setFormPaymentMode('bank_transfer' as any);


    // Document number suggested per the chosen starting stage
    const suggested = suggestStageNumber('sales', stage || 'quotation');
    setFormOrderNumber(suggested);
    // RST prefill from the minting authority: the server counts numbers on
    // rows the client can't see (soft-deleted) — adopt it while the field
    // still holds the unedited client-side suggestion.
    if ((stage || 'quotation') === 'sales_order') {
      localDb.getNextRst().then((next) => {
        if (next && next !== suggested) {
          setFormOrderNumber((cur) => (cur === suggested ? next : cur));
        }
      }).catch(() => { /* prefill is best-effort — the server mints on empty */ });
    }
    setFormError(null);

    setStagedSaleDocs([]); // fresh document staging per create/edit dialog
    setIsFormOpen(true);
  };

  React.useEffect(() => {
    const handleHeaderAction = (e: Event) => {
      const customEvent = e as CustomEvent;
      if (fixedType === 'purchase' && customEvent.detail === 'create-po') {
        handleOpenCreate('purchase');
      }
    };
    window.addEventListener('app-header-action', handleHeaderAction);
    return () => window.removeEventListener('app-header-action', handleHeaderAction);
  }, [fixedType, sales.length + purchaseOrders.length]);

  // Close the stage-selection popover when clicking outside it
  React.useEffect(() => {
    if (!isStageMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (stageMenuRef.current && !stageMenuRef.current.contains(e.target as Node)) {
        setIsStageMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isStageMenuOpen]);

  // Handle the AddPurchaseModal response (server-minted record already swaps
  // into cloudStore; the detail view follows via sync — nothing to route here).

  // Handle cancel from AddPurchaseModal
  const handleCancelPurchaseOrder = (orderId: string) => {
    onUpdatePurchase(orderId, { status: 'cancelled' });
    if (selectedOrder && selectedOrder.id === orderId) {
      setSelectedOrder((prev) => (prev ? { ...prev, status: 'cancelled' } : null));
    }
  };

  // Deep link from another module (e.g. the party statement "Issue stage"/
  // "Edit" actions): on arrival, resolve the order and open the requested
  // flow directly. onDeepLinkHandled clears the request app-side.
  React.useEffect(() => {
    if (!deepLink || !deepLink.orderId) return;
    const sale = sales.find((s) => s.id === deepLink.orderId);
    const purchase = purchaseOrders.find((p) => p.id === deepLink.orderId);
    const target = purchase ? purchaseToDisplay(purchase) : sale ? saleToDisplay(sale) : null;
    closeRowActionMenu();
    setIsDetailOpen(false);
    if (!target) {
      onDeepLinkHandled?.();
      return;
    }
    if (deepLink.action === 'edit') {
      handleOpenEdit(target);
    } else if (deepLink.action) {
      if (target.type === 'purchase') {
        setPurchaseOpenStage(deepLink.action as PurchaseStage);
        setPurchaseCreateStage('rfq');
        setEditingPurchaseOrder(target);
        setIsPurchaseModalOpen(true);
      } else {
        openIssueStageForm(target, deepLink.action as SalesStage);
      }
    } else {
      // No explicit action: open the order details modal
      setDetailStageTab(null);
      setSelectedOrder(target);
      setIsDetailOpen(true);
    }
    onDeepLinkHandled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLink?.nonce]);

  // Handle open Form Modal for Edit
  const handleOpenEdit = (order: OrderDisplay, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setStageIssueCtx(null);
    if (order.type === 'purchase') {
      // Edit opens the modal at the order's CURRENT stage: no create stage
      // (the modal falls back to the purchase's own latest stage)
      setPurchaseCreateStage(undefined);
      setPurchaseOpenStage(undefined);
      setEditingPurchaseOrder(order);
      setIsPurchaseModalOpen(true);
      return;
    }
    setEditingOrder(order);
    setFormType(order.type);
    setFormDate(order.date);
    setFormPartyId(order.partyId);
    setFormNotes(order.notes || '');
    // Dispatch & Trip Details prefill — the vehicle picker shows the CURRENT
    // attachment (its own row stays selectable even when another sale uses it);
    // a sale with a typed plate and no FK is in OUTSOURCED mode
    setFormVehicleId(order.vehicleId || '');
    setVehPickerOpen(false);
    setVehPickerQuery('');
    setVehOutsourced(!order.vehicleId && Boolean(order.vehicleNo));
    setFormOutsourcedNo(order.vehicleNo || '');
    setFormWeightTonnes(order.weightTonnes !== undefined ? String(order.weightTonnes) : '');
    setFormDistanceKm(order.distanceKm !== undefined ? String(order.distanceKm) : '');
    setFormSiteAddress(order.siteAddress || '');
    // Fleet-cost prefill: a sale carrying transport charges (or a saved rate)
    // opens with the checkbox ON and the stored rate/slab. Legacy rows without
    // a stored rate back-compute it from their charge ÷ (weight × distance).
    // NOTE: freight fields can arrive as null on the wire — String(null) would
    // poison the numeric states into "NaN", so coerce through toNumStr.
    const toNumStr = (v: any): string => {
      const n = Number(v);
      return v === undefined || v === null || !Number.isFinite(n) ? '' : String(n);
    };
    const lcW = Number(order.weightTonnes) || 0;
    const lcD = Number(order.distanceKm) || 0;
    const lcRate = toNumStr(order.freightRatePerTonne);
    setIncludeTransportCost(Number(order.transportCharges) > 0 || lcRate !== '');
    setFormFreightRate(lcRate || (Number(order.transportCharges) > 0 && lcW > 0 && lcD > 0
      ? String(Math.round(Number(order.transportCharges) / (lcW * lcD) * 100) / 100)
      : ''));
    setFormFreightGst(toNumStr(order.freightGstRate) || '0');
    // Prefill with the CURRENT stage's document number (sales-order number
    // at SO stage, quotation number at quotation stage) — number is immutable
    setFormOrderNumber((order.stageNumbers || [])[((order.stageNumbers || []).length) - 1]?.number || order.orderNumber);
    setFormStage((order.stage || 'sales_order') as SalesStage);
    // Inventory switch defaults OFF on create AND edit (user rule) — the
    // user enables it when they want the one-shot dispatch/inward to post.
    setUpdateInventory(false);
    setUpdateCash(false);
    // Payment flow mirrors the sale on edit: an applied flow shows locked ON
    // (echoes its stored type); an unapplied sale starts unchecked but the
    // toggle stays enabled — the edit save can book the flow at this stage.
    setFormSettlementType(order.cashApplied ? (order.settlementType || 'account') : 'none');
    setFormAccountId(order.settlementAccountId || '');
    setFormPaymentMode((order.paymentMode as any) || 'bank_transfer');
    // Direct-sale run configs prefill from the sale's BOUND RUNS (the run row
    // is the config record); a same-item line pool keeps the mapping stable
    // when a sale has several produce-direct lines of one item.
    const runPoolForEdit = new Map<string, ProductionBatchRun[]>();
    for (const b of directRunsBySale.get(order.id || '') || []) {
      const pool = runPoolForEdit.get(b.targetItemId) || [];
      pool.push(b);
      runPoolForEdit.set(b.targetItemId, pool);
    }
    const takeRunFor = (itemId: string, qty: number) => {
      const exact = (runPoolForEdit.get(itemId) || []).find(
        (b) => Math.abs(b.targetQuantity - qty) <= 0.0001
      );
      const pool = runPoolForEdit.get(itemId) || [];
      const idx2 = exact ? pool.indexOf(exact) : 0;
      return idx2 >= 0 && idx2 < pool.length ? pool.splice(idx2, 1)[0] : undefined;
    };
    const runConfigFrom = (run: ProductionBatchRun): DirectRunConfig => ({
      date: run.date || order.date,
      supervisorName: run.supervisorName === 'Plant Supervisor' ? '' : (run.supervisorName || ''),
      temperature: run.mixTemperatureCelsius !== undefined && run.mixTemperatureCelsius !== null ? String(run.mixTemperatureCelsius) : '',
      notes: '',
      sources: Object.fromEntries(
        (run.rawMaterialsConsumed || []).map((c) => [c.itemId, c.locationName || ''])
      ),
    });
    setFormItems(
      order.items.map((i) => {
        const prod = items.find((it) => it.id === i.itemId);
        const boundRun = i.produceDirect ? takeRunFor(i.itemId, Number(i.quantity) || 0) : undefined;
        return {
          itemId: i.itemId,
          quantity: String(i.quantity),
          rate: String(i.rate),
          location: i.location || '',
          gstRate: String(i.gstRate ?? prod?.taxRateGst ?? 0),
          unitIds: i.unitIds || [],
          produceDirect: i.produceDirect,
          purchaseOnSale: i.purchaseOnSale,
          production: i.produceDirect
            ? (boundRun
                ? runConfigFrom(boundRun)
                : defaultRunConfig(i.itemId, order.date))
            : undefined,
        };
      })
    );
    setFormError(null);
    setStagedSaleDocs([]); // fresh document staging per create/edit dialog
    setIsFormOpen(true);
  };

  // Handle row addition in items form
  const handleAddFormItemRow = () => {
    setFormItems([...formItems, { itemId: '', quantity: '', rate: '', location: '', gstRate: '', unitIds: [] }]);
  };

  // TRACKABLE unit picker — one modal per line row (idx); toggling a serial
  // updates the row (and the row's quantity state keeps the validators happy)
  const [unitsPickerRow, setUnitsPickerRow] = useState<number | null>(null);
  const [unitsPickerQuery, setUnitsPickerQuery] = useState('');
  const toggleRowUnit = (idx: number, unitId: string) => {
    const row = formItems[idx];
    if (!row) return;
    const picked = row.unitIds || [];
    const next = picked.includes(unitId) ? picked.filter((u) => u !== unitId) : [...picked, unitId];
    const updated = [...formItems];
    updated[idx] = { ...row, unitIds: next, quantity: String(next.length) };
    setFormItems(updated);
  };
  const setRowUnits = (idx: number, unitIdList: string[]) => {
    const row = formItems[idx];
    if (!row) return;
    const updated = [...formItems];
    updated[idx] = { ...row, unitIds: unitIdList, quantity: String(unitIdList.length) };
    setFormItems(updated);
  };

  // Handle row removal in items form
  const handleRemoveFormItemRow = (index: number) => {
    if (formItems.length === 1) return;
    setFormItems(formItems.filter((_, idx) => idx !== index));
  };

  const handlePrint = () => {
    window.print();
  };

  // Handle field change inside items rows
  const handleFormItemChange = (index: number, field: 'itemId' | 'quantity' | 'rate' | 'location' | 'gstRate', value: string) => {
    const updated = [...formItems];
    updated[index][field] = value;

    // If item changed, auto-fill default rate and location
    if (field === 'itemId') {
      const selectedProduct = productItems.find((p) => p.id === value);
      // TRACKABLE line reset: no storage location (the register unit carries
      // its own context); unit selection starts empty (Units column).
      if (selectedProduct?.type === 'asset') {
        updated[index].rate = String(selectedProduct.salePrice);
        updated[index].location = '';
        updated[index].gstRate = String(selectedProduct.taxRateGst ?? 0);
        updated[index].unitIds = [];
        // Asset lines ship register units — production runs don't apply to them.
        updated[index].produceDirect = false;
        updated[index].production = undefined;
        setFormItems(updated);
        return;
      }
      updated[index].unitIds = undefined;
      // Produce-direct DEFAULTS ON when the item has its own recipe (user
      // directive 2026-11-19) — the run config seeds from the recipe; a
      // recipe-less item drops the toggle entirely (the server refuses
      // produce-direct lines with no recipe outright).
      const cfg = defaultRunConfig(value, formDate);
      updated[index].produceDirect = Boolean(cfg);
      updated[index].production = cfg;
      if (selectedProduct) {
        updated[index].rate = String(
          formType === 'sales'
            ? selectedProduct.salePrice
            : selectedProduct.purchasePrice || selectedProduct.salePrice || 0
        );
        // LOCATION IS A DELIBERATE PICK (2026-12-03, sales): no default
        // location is pre-selected — the cell prompts and the save refuses
        // to book a stock-moving line without one (SALES paths only; the
        // purchase form keeps its legacy auto-fill).
        updated[index].location =
          formType === 'purchase'
            ? (() => {
                const rawLocs = selectedProduct.locations && selectedProduct.locations.length > 0
                  ? selectedProduct.locations
                  : selectedProduct.stockLocation
                    ? selectedProduct.stockLocation.split(',').map((s) => ({ locationName: s.trim() }))
                    : [];
                const seenLocNames = new Set<string>();
                const prodLocs = rawLocs.filter((l) => {
                  const name = l.locationName?.trim();
                  if (!name || seenLocNames.has(name.toLowerCase())) return false;
                  seenLocNames.add(name.toLowerCase());
                  return true;
                });
                return prodLocs[0]?.locationName ?? availableLocations[0]?.name ?? '';
              })()
            : '';
        // Auto-reflect the GST slab configured on this inventory item
        updated[index].gstRate = String(selectedProduct.taxRateGst ?? 0);
      } else {
        updated[index].location = '';
      }
    }
    setFormItems(updated);
  };

  // Calculate dynamic subtotals for form (tax is per-item, so it is summed row by row)
  const formCalculations = useMemo(() => {
    let subtotal = 0;
    let taxAmount = 0;
    formItems.forEach((row) => {
      const qty = Number(row.quantity) || 0;
      const rate = Number(row.rate) || 0;
      const gstRate = Number(row.gstRate) || 0;
      const lineTotal = qty * rate;
      subtotal += lineTotal;
      taxAmount += (lineTotal * gstRate) / 100;
    });

    // Legacy rows may already carry transport charges — an edit keeps them
    // verbatim ONLY when the fleet-cost switch is off; with it on, the freight
    // is recomputed from weight × distance × rate (priced PER SALE).
    // toNum never lets a null/garbage state produce NaN anywhere downstream
    // (the wire can carry null freight fields — string states must sanitize).
    const toNum = (v: any): number => {
      const n = Number(v);
      return Number.isFinite(n) ? n : 0;
    };
    const roundCost = (n: number) => Math.round(n * 100) / 100;
    const fleetCost = includeTransportCost && !vehOutsourced
      ? roundCost(toNum(formWeightTonnes) * toNum(formDistanceKm) * toNum(formFreightRate))
      : 0;
    // Fleet-cost row carries its OWN GST slab (its own document row)
    const freightGstAmount = includeTransportCost && !vehOutsourced
      ? roundCost(fleetCost * toNum(formFreightGst) / 100)
      : 0;
    // Weighted-average slab kept on the order row for single-rate consumers
    // (detail view / print); individual slabs live on each item row.
    // All figures are approximated to 2 decimal places (paise).
    const subtotal2 = round2(subtotal);
    const taxAmount2 = round2(taxAmount);
    const blendedGstRate = subtotal2 > 0 ? Math.round((taxAmount2 / subtotal2) * 10000) / 100 : 0;
    const totalAmount = round2(subtotal2 + taxAmount2 + fleetCost + freightGstAmount);

    return { subtotal: subtotal2, taxAmount: taxAmount2, totalAmount, transportCharges: fleetCost, blendedGstRate, fleetGstAmount: freightGstAmount, fleetCost };
  }, [formItems, includeTransportCost, vehOutsourced, formWeightTonnes, formDistanceKm, formFreightRate, formFreightGst, editingOrder?.transportCharges]);

  // Save/Submit order form (SALES — create master+first stage, or master edit)
  const handleSubmitOrder = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formPartyId) {
      setFormError('Please select a Party.');
      return;
    }

    if ((formStage === 'sales_invoice' || formStage === 'sales_order') && formSettlementType === 'account') {
      if (!formPaymentMode) {
        setFormError('Please select a Payment Mode.');
        return;
      }
      if (!formAccountId) {
        setFormError(`Please select a ${formType === 'sales' ? 'Deposit / Settlement Account (where money will be credited)' : 'Disbursement Account (where money will be debited)'}.`);
        return;
      }
      if (!accounts.find((a) => a.id === formAccountId)) {
        setFormError('The selected Cash/Bank account is invalid. Please select an active account from the list.');
        return;
      }
    }

    // Validate rows
    const validRows = formItems.filter((row) => row.itemId && Number(row.quantity) > 0 && Number(row.rate) > 0);
    if (validRows.length === 0) {
      setFormError('Please add at least one valid item with a quantity greater than zero.');
      return;
    }
    // TRACKABLE lines must ride their serial units
    const missingUnits = validRows.find((row) => {
      const item = items.find((i) => i.id === row.itemId);
      return item?.type === 'asset' && (row.unitIds || []).length === 0;
    });
    if (missingUnits) {
      setFormError(`Select the serial unit(s) for "${items.find((i) => i.id === missingUnits.itemId)?.name}" — a trackable item is sold per physical unit.`);
      return;
    }

    // PRODUCE & SELL DIRECTLY: every produce-direct line needs its recipe (the
    // toggle renders disabled without one) and every material ingredient needs
    // a sourcing location when the ingredient item tracks assigned locations.
    for (const row of validRows) {
      if (!row.produceDirect) continue;
      const lineItem = items.find((i) => i.id === row.itemId);
      const mix = activeMixByItem.get(row.itemId);
      if (!mix) {
        setFormError(`No recipe (batch mix) exists for "${lineItem?.name || 'this item'}" — create one in the Production module first (one recipe per item).`);
        return;
      }
      for (const ing of mix.ingredients || []) {
        const ingItem = items.find((it) => it.id === ing.itemId);
        if (!ingItem || ingItem.type === 'service') continue;
        const ingLocs = itemLocationChoices(ingItem);
        // Ingredient sourcing is a stock decision — demanded with the same
        // stage rule as the dispatch location (SALES: quotation touches no
        // stock, so its sources stay optional until the SO stage issues).
        if (formStage !== 'quotation'
          && !row.production?.sources?.[ing.itemId]?.trim()
          && ingLocs.length > 0) {
          setFormError(`Please select a source location for ${ingItem.name} on the "${lineItem?.name}" production run.`);
          return;
        }
      }
    }

    // LOCATION IS COMPULSORY (2026-12-03, sales SO stages): nothing is
    // pre-selected anymore, so the user must choose where every stock-moving
    // line deducts from. Quotation documents dispatch nothing — location
    // there stays optional (the picks happen when the SO stage issues).
    // Produce-direct lines post no outward dispatch; asset lines ship
    // register units — both are exempt.
    if (formType === 'sales' && formStage !== 'quotation') {
      const missingLocRow = validRows.find((row) => {
        const item = items.find((i) => i.id === row.itemId);
        return item?.type !== 'asset' && !row.produceDirect && !row.location?.trim();
      });
      if (missingLocRow) {
        const nm = items.find((i) => i.id === missingLocRow.itemId)?.name || 'an item';
        setFormError(`Please select a location for "${nm}" — no location is pre-filled; choose the stock location this line dispatches from.`);
        return;
      }
    }

    // Dispatch & trip details (sales): every dispatched sale carries a trip —
    // an own fleet vehicle (FK) or an OUTSOURCED one (typed plate).
    // Not required: quotation-stage creations (no dispatch section) and
    // stage-issue saves on a sale that ALREADY has its attachment.
    if (formType === 'sales' && !editingNonRst && (!stageIssueCtx
      ? formStage !== 'quotation'
      : (formStage === 'sales_order' && !stageIssueCtx.vehicleId && !stageIssueCtx.vehicleNo))) {
      if (vehOutsourced) {
        if (!formOutsourcedNo.trim()) {
          setFormError('Please enter the outsourced vehicle number.');
          return;
        }
      } else {
        const attachedVeh = registeredVehicles.find((v) => v.id === formVehicleId);
        if (!attachedVeh) {
          setVehPickerOpen(true);
          setFormError('Please attach a fleet vehicle or switch to an outsourced vehicle — sales orders always carry a dispatch trip.');
          return;
        }
        // DRIVER MAPPING IS COMPULSORY (2026-11-30): the dispatch vehicle must
        // carry a mapped driver (its trip slip and the driver's ledger flow on)
        if (!attachedVeh.currentDriverId) {
          setVehPickerOpen(true);
          setFormError(`Vehicle ${attachedVeh.vehicleNo} has no driver mapped — map a driver under Logistics → Vehicles & Machinery, or attach a driver-mapped vehicle.`);
          return;
        }
      }
    }

    // Fleet cost needs its computation basis: load weight, distance and rate
    if (formType === 'sales' && !editingNonRst && !stageIssueCtx && includeTransportCost && !vehOutsourced) {
      if (!(Number(formWeightTonnes) > 0) || !(Number(formDistanceKm) > 0)) {
        setFormError('Fleet Cost needs the load weight (MT) and trip distance (km) to compute weight × distance × rate.');
        return;
      }
      if (!(Number(formFreightRate) > 0)) {
        setFormError('Please enter the Fleet Cost rate per tonne per KM.');
        return;
      }
    }

    const party = parties.find((p) => p.id === formPartyId);
    if (!party) return;

    // Map rows to item-input format (server resolves FKs: item/unit/location)
    const itemsList = validRows.map((row) => {
      const product = items.find((i) => i.id === row.itemId)!;
      // TRACKABLE lines: quantity IS the picked unit count; no storage
      // location applies (the register unit carries its own context).
      if (product.type === 'asset') {
        const unitIds = (row.unitIds || []).filter(Boolean);
        return {
          itemId: row.itemId,
          quantity: unitIds.length,
          rate: Number(row.rate),
          gstRate: Number(row.gstRate) || 0,
          unitIds,
        };
      }
      const qty = Number(row.quantity);
      const rate = Number(row.rate);
      const prodLocs = product.locations && product.locations.length > 0
        ? product.locations
        : product.stockLocation
          ? product.stockLocation.split(',').map((s) => ({ locationName: s.trim() }))
          : [];
      // LOCATION IS A DELIBERATE PICK (2026-12-03, sales): only an explicit
      // selection rides the payload — the old first-location fallback is
      // gone (validation refuses unset locations on stock-moving stages,
      // so an undefined here can't reach the server for sales). Purchase
      // keeps its legacy auto-fill fallback.
      const assignedLoc = row.location?.trim() || (formType === 'purchase' ? prodLocs[0]?.locationName : undefined) || undefined;
      // PRODUCE & SELL DIRECTLY: the run config rides the payload once — the
      // server records it on the run (recipe, locked qty, sourcing locations)
      const runMix = row.produceDirect ? activeMixByItem.get(row.itemId) : undefined;
      const runSources: Record<string, string> = row.production?.sources || {};
      const runLocations = Object.entries(runSources)
        .filter(([, loc]) => loc && loc.trim())
        .map(([ingredientItemId, loc]) => ({ itemId: ingredientItemId, locationName: loc }));
      return {
        itemId: row.itemId,
        quantity: qty,
        rate: rate,
        gstRate: Number(row.gstRate) || 0,
        locationName: assignedLoc,
        receivedQuantity: (formType === 'purchase') ? qty : undefined,
        produceDirect: runMix ? true : undefined,
        // PURCHASE ON SALE (2026-12-18): carried through verbatim (the bulk
        // modal owns the toggle) — a produced line posts no purchase either.
        purchaseOnSale: runMix ? undefined : row.purchaseOnSale,
        production: runMix
          ? {
              date: row.production?.date || formDate,
              supervisorName: row.production?.supervisorName?.trim() || undefined,
              mixTemperatureCelsius: Number(row.production?.temperature) > 0
                ? Number(row.production!.temperature)
                : undefined,
              notes: row.production?.notes?.trim() || undefined,
              itemLocations: runLocations,
            }
          : undefined,
      };
    });

    const { taxAmount, totalAmount } = formCalculations;

    // Payment-flow stage fields: 'none' → Don't touch (nothing posts), 'credit'
    // → book on credit (party ledger only), 'account' → journal + receipt into
    // formAccountId. Once applied the section locks ON and prefills the stored
    // flow, so every save echoes it verbatim (never 'none' — the final-stage
    // journal voucher must keep upserting). At the invoice stage the flow is
    // COMPULSORY: an un-decided choice falls back to Book on credit.
    const settleStageFields = () => {
      // Forced-credit stages always book credit regardless of the toggle state
      const effType = creditOnly
        ? ('credit' as const)
        : (formSettlementType === 'none' && settleFinalStage ? ('credit' as const) : formSettlementType);
      return {
        updateCash: effType !== 'none',
        settlementType: effType,
        settlementAccountId: effType === 'account' ? (formAccountId || undefined) : undefined,
        paymentMode: effType === 'account' ? formPaymentMode : undefined,
      };
    };

    if (stageIssueCtx) {
      // STAGE-ISSUE mode: submit issues the new stage document; the lines
      // become that stage's own rows (editable copy of the current stage).
      // Issuing the sales_order stage on a VEHICLE-LESS sale attaches the
      // collected dispatch (the quotation-stage creation shipped none).
      onAddSaleStage(stageIssueCtx.saleId, {
        stageType: stageIssueCtx.stageType,
        stageNumber: formOrderNumber.trim(),
        date: formDate,
        notes: formNotes.trim() || undefined,
        partyId: formPartyId || undefined,
        // 2026-10-28 client rule: the sales-order / invoice rung ALWAYS applies
        // the dispatch (server forces as well)
        updateInventory: (stageIssueCtx.stageType === 'sales_order' || stageIssueCtx.stageType === 'sales_invoice') ? true : updateInventory,
        ...settleStageFields(),
        items: itemsList,
        ...(stageIssueCtx.stageType === 'sales_order' && !stageIssueCtx.vehicleId && !stageIssueCtx.vehicleNo
          ? {
              vehicleId: vehOutsourced ? '' : formVehicleId,
              vehicleNo: vehOutsourced ? formOutsourcedNo.trim().toUpperCase() : '',
              siteAddress: formSiteAddress.trim() || undefined,
              distanceKm: Number(formDistanceKm) || undefined,
              weightTonnes: Number(formWeightTonnes) || undefined,
            }
          : {}),
      });
      setStageIssueCtx(null);
      setIsFormOpen(false);
      return;
    }

    if (editingOrder) {
      // Master edit: items/notes/logistics/date — stages stay untouched. The
      // one-shot inventory switch rides along (default OFF; applied on save
      // only while the dispatch has never posted). The payment-flow toggle is
      // enabled while the flow was never applied — the edit save can book the
      // flow at the current stage; an applied flow is locked and never resent.
      onUpdateSale(editingOrder.id, {
        partyId: formPartyId,
        date: formDate,
        notes: formNotes.trim(),
        // Dispatch attachment (FK authority): the server re-derives the trip
        // slip from this — vehicle change moves the slip, weight/distance/
        // site mirror the sale. An OUTSOURCED sale clears the FK and stores
        // the typed plate instead (vehicleNo).
        vehicleId: vehOutsourced ? '' : formVehicleId,
        vehicleNo: vehOutsourced ? formOutsourcedNo.trim().toUpperCase() : '',
        siteAddress: formSiteAddress.trim() || undefined,
        distanceKm: Number(formDistanceKm) || undefined,
        // ONE common load weight for the whole order (rides the sale master)
        weightTonnes: Number(formWeightTonnes) || undefined,
        // Fleet cost (per-sale): computed as weight × distance × rate; the
        // cost row carries its own GST slab on the document
        transportCharges: formCalculations.transportCharges,
        freightRatePerTonne: vehOutsourced ? 0 : (Number(formFreightRate) || undefined),
        freightGstRate: vehOutsourced ? 0 : (Number(formFreightGst) >= 0 ? Number(formFreightGst) : undefined),
        items: itemsList,
        subtotal: formCalculations.subtotal,
        taxAmount,
        totalAmount,
        updateInventory: formStage !== 'quotation' ? updateInventory : false,
        ...(formStage !== 'quotation' && !(editingOrder as any).cashApplied ? settleStageFields() : {}),
      });
    } else {
      // Create: master + first stage document (+ toggles for the ONE-SHOT
      // inventory / cash application). Staged documents ride along as
      // documentIds — the server links them in the same flow as the sale.
      onAddSale({
        saleNumber: formOrderNumber.trim(),
        partyId: formPartyId,
        date: formDate,
        notes: formNotes.trim(),
        // Dispatch attachment — own fleet (FK) or OUTSOURCED (typed plate)
        vehicleId: vehOutsourced ? '' : formVehicleId,
        vehicleNo: vehOutsourced ? formOutsourcedNo.trim().toUpperCase() : '',
        siteAddress: formSiteAddress.trim() || undefined,
        distanceKm: Number(formDistanceKm) || undefined,
        // ONE common load weight for the whole order (rides the sale master)
        weightTonnes: Number(formWeightTonnes) || undefined,
        // Fleet cost (per-sale): computed as weight × distance × rate; the
        // cost row carries its own GST slab on the document
        transportCharges: formCalculations.transportCharges,
        freightRatePerTonne: vehOutsourced ? 0 : (Number(formFreightRate) || undefined),
        freightGstRate: vehOutsourced ? 0 : (Number(formFreightGst) >= 0 ? Number(formFreightGst) : undefined),
        items: itemsList,
        subtotal: formCalculations.subtotal,
        taxAmount,
        totalAmount,
        documentIds: stagedSaleDocs.map((d) => d.id),
        stage: {
          stageType: formStage,
          stageNumber: formOrderNumber.trim(),
          date: formDate,
          notes: formNotes.trim(),
          // 2026-10-28 client rule: sales-order / direct-invoice creations
          // ALWAYS apply the dispatch (server forces as well)
          updateInventory: formStage === 'sales_order' || formStage === 'sales_invoice',
          ...settleStageFields(),
        },
      });
      setStagedSaleDocs([]);
    }

    setIsFormOpen(false);
  };

  const handleOpenDetail = (order: OrderDisplay) => {
    setDetailStageTab(null); // default: show the current stage's document
    setSelectedOrder(order);
    setIsDetailOpen(true);
  };

  // Keep the open detail view in step with fresh data (resync) — e.g. after
  // issuing a stage from within the detail modal, its stage list updates.
  React.useEffect(() => {
    if (!isDetailOpen || !selectedOrder) return;
    if (selectedOrder.type === 'purchase') {
      const fresh = purchaseOrders.find((p) => p.id === selectedOrder.id);
      if (fresh) setSelectedOrder(purchaseToDisplay(fresh));
      return;
    }
    const freshSale = sales.find((sc) => sc.id === selectedOrder.id);
    if (freshSale) setSelectedOrder(saleToDisplay(freshSale));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ sales, purchaseOrders ]);

  // Dynamic lookup for linked Trip Slip if any
  const linkedTripSlip = useMemo(() => {
    if (!previewOrder) return null;
    return localDb.getTripSlips().find(s => s.orderId === previewOrder.id || s.orderNumber === previewOrder.orderNumber);
  }, [previewOrder, isPreviewOpen]);

  // Explicitly compute calculations to be 100% accurate for printable template.
  // A goods-receipt doc bills RECEIVED quantities at the PO rates (user rule).
  const previewCalculations = useMemo(() => {
    if (!previewOrder) return { subtotal: 0, taxAmount: 0, transportCharges: 0, grandTotal: 0 };
    const grnPreview = previewOrder.type === 'purchase' && previewOrder.purchaseStage === 'goods_receipt';
    const subtotal = previewOrder.items.reduce((sum, item) => {
      const q =
        grnPreview && item.receivedQuantity !== undefined && item.receivedQuantity !== null
          ? Number(item.receivedQuantity)
          : item.quantity;
      return sum + q * item.rate;
    }, 0);
    const transportCharges = previewOrder.transportCharges || 0;
    const taxAmount = (subtotal * (previewOrder.taxRateGst || 0)) / 100;
    const grandTotal = subtotal + taxAmount + transportCharges;
    return { subtotal, taxAmount, transportCharges, grandTotal };
  }, [previewOrder]);

  return (
    <div className="space-y-6" id="orders-management-container">
      {/* KPI Stats Banner commented out, keep them commented will work on this later */}
      {/* <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {fixedType === 'sales' ? (
          <>
            <div className="p-4 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-2xl flex items-center justify-between shadow-xs">
              <div>
                <p className="text-[10px] font-bold text-[var(--color-on-surface-variant)] uppercase tracking-wider">Total Sales Booked</p>
                <p className="text-lg font-black text-[var(--color-on-surface)] mt-1">{formatCurrency(stats.salesTotal)}</p>
                <p className="text-[10px] text-[var(--color-success)] font-medium mt-0.5 flex items-center gap-1">
                  <TrendingUp className="w-3 h-3" /> Real-time outward volume
                </p>
              </div>
              <div className="w-10 h-10 rounded-xl bg-[var(--color-success-container)] text-[var(--color-on-success-container)] flex items-center justify-center">
                <ArrowUpRight className="w-5 h-5" />
              </div>
            </div>

            <div className="p-4 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-2xl flex items-center justify-between shadow-xs">
              <div>
                <p className="text-[10px] font-bold text-[var(--color-on-surface-variant)] uppercase tracking-wider">Pending Dispatches</p>
                <p className="text-lg font-black text-[var(--color-warning)] mt-1">{stats.pendingCount} Orders</p>
                <p className="text-[10px] text-[var(--color-on-surface-variant)] mt-0.5">Awaiting outward weighment challan</p>
              </div>
              <div className="w-10 h-10 rounded-xl bg-[var(--color-warning-container)] text-[var(--color-on-warning-container)] flex items-center justify-center">
                <Clock className="w-5 h-5" />
              </div>
            </div>

            <div className="p-4 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-2xl flex items-center justify-between shadow-xs">
              <div>
                <p className="text-[10px] font-bold text-[var(--color-on-surface-variant)] uppercase tracking-wider">Completed Deliveries</p>
                <p className="text-lg font-black text-[var(--color-success)] mt-1">{stats.completedCount} Dispatched</p>
                <p className="text-[10px] text-[var(--color-on-surface-variant)] mt-0.5">Silo inventory cleared out</p>
              </div>
              <div className="w-10 h-10 rounded-xl bg-[var(--color-success-container)] text-[var(--color-on-success-container)] flex items-center justify-center">
                <CheckCircle2 className="w-5 h-5" />
              </div>
            </div>

            <div className="p-4 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-2xl flex items-center justify-between shadow-xs">
              <div>
                <p className="text-[10px] font-bold text-[var(--color-on-surface-variant)] uppercase tracking-wider">Total Parties</p>
                <p className="text-lg font-black text-[var(--color-primary)] mt-1">
                  {parties.length} Parties
                </p>
                <p className="text-[10px] text-[var(--color-on-surface-variant)] mt-0.5">Registered party directory</p>
              </div>
              <div className="w-10 h-10 rounded-xl bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)] flex items-center justify-center">
                <User className="w-5 h-5" />
              </div>
            </div>
          </>
        ) : fixedType === 'purchase' ? (
          <>
            <div className="p-4 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-2xl flex items-center justify-between shadow-xs">
              <div>
                <p className="text-[10px] font-bold text-[var(--color-on-surface-variant)] uppercase tracking-wider">Total Purchases Booked</p>
                <p className="text-lg font-black text-[var(--color-on-surface)] mt-1">{formatCurrency(stats.purchaseTotal)}</p>
                <p className="text-[10px] text-[var(--color-primary)] font-medium mt-0.5">Aggregate & bitumen materials</p>
              </div>
              <div className="w-10 h-10 rounded-xl bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)] flex items-center justify-center">
                <ArrowDownLeft className="w-5 h-5" />
              </div>
            </div>

            <div className="p-4 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-2xl flex items-center justify-between shadow-xs">
              <div>
                <p className="text-[10px] font-bold text-[var(--color-on-surface-variant)] uppercase tracking-wider">Awaiting Inbound</p>
                <p className="text-lg font-black text-[var(--color-warning)] mt-1">{stats.pendingCount} POs</p>
                <p className="text-[10px] text-[var(--color-on-surface-variant)] mt-0.5">Pending raw feedstock reception</p>
              </div>
              <div className="w-10 h-10 rounded-xl bg-[var(--color-warning-container)] text-[var(--color-on-warning-container)] flex items-center justify-center">
                <Clock className="w-5 h-5" />
              </div>
            </div>

            <div className="p-4 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-2xl flex items-center justify-between shadow-xs">
              <div>
                <p className="text-[10px] font-bold text-[var(--color-on-surface-variant)] uppercase tracking-wider">Completed Receipts</p>
                <p className="text-lg font-black text-[var(--color-success)] mt-1">{stats.completedCount} Completed</p>
                <p className="text-[10px] text-[var(--color-on-surface-variant)] mt-0.5">Yard stocks credited successfully</p>
              </div>
              <div className="w-10 h-10 rounded-xl bg-[var(--color-success-container)] text-[var(--color-on-success-container)] flex items-center justify-center">
                <CheckCircle2 className="w-5 h-5" />
              </div>
            </div>

            <div className="p-4 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-2xl flex items-center justify-between shadow-xs">
              <div>
                <p className="text-[10px] font-bold text-[var(--color-on-surface-variant)] uppercase tracking-wider">Active Suppliers</p>
                <p className="text-lg font-black text-[var(--color-primary)] mt-1">
                  {parties.filter(p => p.type === 'vendor' || p.type === 'both').length} Vendors
                </p>
                <p className="text-[10px] text-[var(--color-on-surface-variant)] mt-0.5">Quarries, refineries & transport leads</p>
              </div>
              <div className="w-10 h-10 rounded-xl bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)] flex items-center justify-center">
                <User className="w-5 h-5" />
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="p-4 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-2xl flex items-center justify-between shadow-xs">
              <div>
                <p className="text-[10px] font-bold text-[var(--color-on-surface-variant)] uppercase tracking-wider">Total Sales Booked</p>
                <p className="text-lg font-black text-[var(--color-on-surface)] mt-1">{formatCurrency(stats.salesTotal)}</p>
                <p className="text-[10px] text-[var(--color-success)] font-medium mt-0.5 flex items-center gap-1">
                  <TrendingUp className="w-3 h-3" /> Real-time outward volume
                </p>
              </div>
              <div className="w-10 h-10 rounded-xl bg-[var(--color-success-container)] text-[var(--color-on-success-container)] flex items-center justify-center">
                <ArrowUpRight className="w-5 h-5" />
              </div>
            </div>

            <div className="p-4 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-2xl flex items-center justify-between shadow-xs">
              <div>
                <p className="text-[10px] font-bold text-[var(--color-on-surface-variant)] uppercase tracking-wider">Total Purchases Booked</p>
                <p className="text-lg font-black text-[var(--color-on-surface)] mt-1">{formatCurrency(stats.purchaseTotal)}</p>
                <p className="text-[10px] text-[var(--color-primary)] font-medium mt-0.5">Procured feedstocks & bitumen</p>
              </div>
              <div className="w-10 h-10 rounded-xl bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)] flex items-center justify-center">
                <ArrowDownLeft className="w-5 h-5" />
              </div>
            </div>

            <div className="p-4 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-2xl flex items-center justify-between shadow-xs">
              <div>
                <p className="text-[10px] font-bold text-[var(--color-on-surface-variant)] uppercase tracking-wider">Pending Fulfillment</p>
                <p className="text-lg font-black text-[var(--color-warning)] mt-1">{stats.pendingCount} Orders</p>
                <p className="text-[10px] text-[var(--color-on-surface-variant)] mt-0.5">Awaiting physical delivery / dispatch</p>
              </div>
              <div className="w-10 h-10 rounded-xl bg-[var(--color-warning-container)] text-[var(--color-on-warning-container)] flex items-center justify-center">
                <Clock className="w-5 h-5" />
              </div>
            </div>

            <div className="p-4 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-2xl flex items-center justify-between shadow-xs">
              <div>
                <p className="text-[10px] font-bold text-[var(--color-on-surface-variant)] uppercase tracking-wider">Fulfilled Orders</p>
                <p className="text-lg font-black text-[var(--color-success)] mt-1">{stats.completedCount} Completed</p>
                <p className="text-[10px] text-[var(--color-on-surface-variant)] mt-0.5">Stock successfully adjusted in silos</p>
              </div>
              <div className="w-10 h-10 rounded-xl bg-[var(--color-success-container)] text-[var(--color-on-success-container)] flex items-center justify-center">
                <CheckCircle2 className="w-5 h-5" />
              </div>
            </div>
          </>
        )}
      </div> */}

      {/* Search and Filters Layout */}
      <div className="p-4 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-2xl flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-xs">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--color-outline)]" />
          <input
            type="text"
            placeholder="Search by order #, party name, or material..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full pl-10 pr-4 py-2 bg-[var(--color-surface-container)] text-xs font-semibold text-[var(--color-on-surface)] placeholder:text-[var(--color-on-surface-variant)] border border-[var(--color-outline-variant)] rounded-full focus:outline-none focus:bg-[var(--color-surface)] focus:border-[var(--color-primary)] transition-all"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Order Type Filter */}
          {!fixedType && (
            <div className="flex items-center gap-1 bg-[var(--color-surface-container)] p-1 rounded-full border border-[var(--color-outline-variant)]">
              <button
                type="button"
                onClick={() => setTypeFilter('all')}
                className={`px-3 py-1 rounded-full text-[11px] font-bold transition-all ${
                  typeFilter === 'all' ? 'bg-[var(--color-surface-container-lowest)] text-[var(--color-primary)] shadow-xs' : 'text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)]'
                }`}
              >
                All Types
              </button>
              <button
                type="button"
                onClick={() => setTypeFilter('sales')}
                className={`px-3 py-1 rounded-full text-[11px] font-bold transition-all ${
                  typeFilter === 'sales' ? 'bg-[var(--color-success)] text-[var(--color-on-success)] shadow-xs' : 'text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)]'
                }`}
              >
                Sales
              </button>
              <button
                type="button"
                onClick={() => setTypeFilter('purchase')}
                className={`px-3 py-1 rounded-full text-[11px] font-bold transition-all ${
                  typeFilter === 'purchase' ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)] shadow-xs' : 'text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)]'
                }`}
              >
                Purchase
              </button>
            </div>
          )}

          {/* Sales sub-tabs: Orders | Invoices (consolidated GST invoices) */}
          {fixedType === 'sales' && (
            <div className="flex items-center gap-1 bg-[var(--color-surface-container)] p-1 rounded-full border border-[var(--color-outline-variant)]">
              <button
                type="button"
                onClick={() => setSalesPageTab('orders')}
                className={`px-3 py-1 rounded-full text-[11px] font-bold transition-all ${
                  salesPageTab === 'orders' ? 'bg-[var(--color-surface-container-lowest)] text-[var(--color-success)] shadow-xs' : 'text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)]'
                }`}
              >
                RST Sales
              </button>
              <button
                type="button"
                onClick={() => setSalesPageTab('nonrst')}
                className={`px-3 py-1 rounded-full text-[11px] font-bold transition-all ${
                  salesPageTab === 'nonrst' ? 'bg-[var(--color-surface-container-lowest)] text-[var(--color-success)] shadow-xs' : 'text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)]'
                }`}
              >
                Non-RST Sales
              </button>
              <button
                type="button"
                onClick={() => setSalesPageTab('invoices')}
                className={`px-3 py-1 rounded-full text-[11px] font-bold transition-all ${
                  salesPageTab === 'invoices' ? 'bg-[var(--color-surface-container-lowest)] text-[var(--color-primary)] shadow-xs' : 'text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)]'
                }`}
              >
                Invoices
              </button>
            </div>
          )}

          {/* Create Invoice (global action — one GST invoice for N sales orders,
              selected by party + date range; sales page + party detail) */}
          {fixedType !== 'purchase' && onOpenCreateInvoice && (
            <button
              type="button"
              onClick={() => onOpenCreateInvoice(undefined)}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 bg-[var(--color-primary-container)] hover:opacity-90 text-[var(--color-on-primary-container)] font-bold text-xs rounded-full transition-all shadow-xs active:scale-95"
            >
              <FileCheck className="w-3.5 h-3.5" />
              <span>Create Invoice</span>
            </button>
          )}

          {/* New Order Button — SALES: opens the BULK grid directly (2026-10-28
              user change: no popover; each bulk row still picks its stage
              Quotation / Sales Order / Direct Invoice). PURCHASE: keeps its
              RFQ / PO / GRN stage popover. */}
          {/* NON-RST SALES (2026-12-18): RST tab → Add RST Sale, Non-RST tab →
              Add Non-RST Sale, Invoices tab → no add button */}
          {!(fixedType === 'sales' && salesPageTab === 'invoices') && (
          <div className="relative" ref={stageMenuRef}>
            <button
              type="button"
              onClick={() =>
                fixedType === 'purchase'
                  ? setIsStageMenuOpen((open) => !open)
                  : setIsBulkCreateOpen(true)
              }
              className="inline-flex items-center gap-1.5 px-4 py-1.5 bg-[var(--color-primary)] hover:opacity-90 text-[var(--color-on-primary)] font-bold text-xs rounded-full transition-all shadow-xs active:scale-95"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{fixedType === 'sales' ? (salesPageTab === 'nonrst' ? 'Add Non-RST Sale' : 'Add RST Sale') : fixedType === 'purchase' ? 'Add Purchase' : 'New Order'}</span>
            </button>

            {isStageMenuOpen && fixedType === 'purchase' && (
              <div className="absolute right-0 top-[calc(100%+6px)] z-30 w-56 rounded-2xl bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] shadow-lg overflow-hidden">
                <p className="px-3 pt-3 pb-2 text-[10px] font-bold text-[var(--color-on-surface-variant)] uppercase tracking-wider">
                  Create Purchase Document
                </p>
                {[
                  { id: 'rfq', label: 'Request Quotation', desc: 'Supplier inquiry — starts a new purchase' },
                  { id: 'purchase_order', label: 'Purchase Order', desc: 'Confirmed procurement' },
                  { id: 'goods_receipt', label: 'Goods Receiving', desc: 'Gate inward — completes the purchase' },
                ].map((step) => (
                  <button
                    key={step.id}
                    type="button"
                    onClick={() => {
                      setIsStageMenuOpen(false);
                      handleOpenCreate('purchase', step.id as PurchaseStage);
                    }}
                    className="w-full flex items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-[var(--color-surface-container)] transition-colors border-t border-[var(--color-outline-variant)]/50"
                  >
                    <div>
                      <p className="text-xs font-bold text-[var(--color-on-surface)]">{step.label}</p>
                      <p className="text-[10px] text-[var(--color-on-surface-variant)]">{step.desc}</p>
                    </div>
                    <ChevronRight className="w-3.5 h-3.5 text-[var(--color-outline)] shrink-0" />
                  </button>
                ))}
              </div>
            )}
          </div>
          )}
        </div>
      </div>

      {/* Orders Table Display — NO container scroll: the page scrolls and
          the header rides sticky beneath the app header (h-16), matching the
          parties ledger table. overflow-clip keeps the rounded corners while
          letting the sticky header anchor to the viewport (an overflow-
          hidden/auto ancestor would turn it into its own scroll container).
          Hidden while the Invoices sub-tab is open (sales page). */}
      {salesPageTab !== 'invoices' && (
      <div className="bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-2xl overflow-clip shadow-xs">
        <div>
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-16 z-20">
              <tr className="border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container)] text-[var(--color-on-surface-variant)] font-bold uppercase tracking-wider text-[11px]">
                <th className="py-3.5 px-4">{fixedType === 'sales' ? 'Sale ID' : fixedType === 'purchase' ? 'Purchase ID' : 'Order ID'}</th>
                {!fixedType && <th className="py-3.5 px-3">Type</th>}
                {fixedType === 'sales' && <th className="py-3.5 px-3">Sales Stage</th>}
                {fixedType === 'purchase' && <th className="py-3.5 px-3">Purchase Stage</th>}
                <th className="py-3.5 px-3">Party Name</th>
                {/* Stock / Cash column REMOVED (2026-10-28) — both apply
                    automatically at the money stages now */}
                <th className="py-3.5 px-3">Materials Ordered</th>
                <th className="py-3.5 px-3 text-right">Total Amount</th>
                {/* DONE-BY AUDIT (2026-11-21): acting user resolved from the users master */}
                <th className="py-3.5 px-3">Created By</th>
                <th className="py-3.5 px-4 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-outline-variant)]/60">
              {filteredOrders.length === 0 ? (
                <tr>
                  <td colSpan={!fixedType ? 8 : 7} className="py-12 text-center text-[var(--color-on-surface-variant)]">
                    <FileText className="w-8 h-8 mx-auto text-[var(--color-outline-variant)] mb-2" />
                    <p className="text-xs font-bold">No Orders Found</p>
                    <p className="text-[10px] mt-0.5">Try widening search tags or filters.</p>
                  </td>
                </tr>
              ) : (
                filteredOrders.map((order) => {
                  const isSales = order.type === 'sales';
                  return (
                    <tr
                      key={order.id}
                      onClick={() => handleOpenDetail(order)}
                      className="hover:bg-[var(--color-surface-container-high)]/40 transition-colors cursor-pointer text-xs"
                    >
                      {/* Ref/RST number column — the row's DOCUMENT number by
                          stage: quotation rows show their QUO-… number, sales
                          orders show the RST serial (`RST 0001`), direct
                          invoices show their invoice ref number; legacy/other
                          rows fall back to the effective stage's own number.
                          The registration timestamp stays beneath it. */}
                      <td className="py-3.5 px-4">
                        {(() => {
                          const stage = order.type === 'sales'
                            ? (order.stage || 'sales_order')
                            : (order.purchaseStage || 'purchase_order');
                          const sn = (order.stageNumbers || []).find((x) => x.type === stage)?.number || order.orderNumber;
                          // RST label only for true bare-serial numbers —
                          // legacy SO-…/PO-… stage numbers show verbatim
                          const refNum = stage === 'sales_order'
                            ? (/^\d+$/.test(String(sn || '')) ? `RST ${sn}` : sn)
                            : stage === 'quotation' && order.type === 'sales'
                              ? `Quotation ${sn}`
                              : sn;
                          return (
                            <div className="font-bold text-[var(--color-on-surface)] truncate max-w-[220px]">
                              {refNum}
                            </div>
                          );
                        })()}
                        <p className="text-[10px] text-[var(--color-on-surface-variant)] mt-0.5">
                          {formatDateTime(order.createdAt, 'dash')}
                        </p>
                      </td>

                      {/* Type Badge */}
                      {!fixedType && (
                        <td className="py-3.5 px-3">
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                              isSales
                                ? 'bg-[var(--color-success-container)] text-[var(--color-on-success-container)] border border-[var(--color-success)]/20'
                                : 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)] border border-[var(--color-primary)]/20'
                            }`}
                          >
                            {isSales ? <ArrowUpRight className="w-3 h-3" /> : <ArrowDownLeft className="w-3 h-3" />}
                            {isSales ? 'Sales' : 'Purchase'}
                          </span>
                        </td>
                      )}

                      {/* Sales Stage Badge */}
                      {fixedType === 'sales' && (
                        <td className="py-3.5 px-3">
                          {(() => {
                            const stageLabels: Record<string, string> = {
                              quotation: 'Quotation',
                              sales_order: 'Sales Order',
                              proforma_invoice: 'Proforma Invoice',
                              delivery_note: 'Delivery Note',
                              sales_invoice: 'Sales Invoice',
                            };
                            const stageColors: Record<string, string> = {
                              quotation: 'bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)] border border-[var(--color-outline-variant)]',
                              sales_order: 'bg-[var(--color-success-container)] text-[var(--color-on-success-container)] border border-[var(--color-success)]/20',
                              proforma_invoice: 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)] border border-[var(--color-primary)]/20',
                              delivery_note: 'bg-[var(--color-tertiary-container)] text-[var(--color-on-tertiary-container)] border border-[var(--color-tertiary)]/20',
                              sales_invoice: 'bg-[var(--color-success-container)] text-[var(--color-on-success-container)] border border-[var(--color-success)]/20',
                            };
                            const stage = order.stage || 'sales_order';
                            // CREATE CANCELLED RST (2026-12-17): the stage chip
                            // is REPLACED by the cancelled-RST badge — a plain
                            // registration, never a live sales order
                            if (order.isCancelledRst) {
                              return (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-[var(--color-error-container)] text-[var(--color-on-error-container)] border border-[var(--color-error)]/20">
                                  <Ban className="w-3 h-3" />
                                  Cancelled RST
                                </span>
                              );
                            }
                            return (
                              <span
                                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                                  stageColors[stage] || stageColors.sales_order
                                }`}
                              >
                                {stageLabels[stage] || 'Sales Order'}
                              </span>
                            );
                          })()}
                          {(order.stage || 'sales_order') === 'sales_order' && (() => {
                            // RST (2026-10-28): show the sales order's RST
                            // serial beside its chip (bare serial, RST label)
                            const soNumber = (order.stageNumbers || []).find((sn) => sn.type === 'sales_order')?.number || order.orderNumber;
                            return null;
                          })()}
                          {order.isInvoiced && (
                            <span className="ml-1.5 inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)] border border-[var(--color-primary)]/20">
                              Invoiced ✓
                            </span>
                          )}
                        </td>
                      )}

                      {/* Purchase Stage Badge */}
                      {fixedType === 'purchase' && (
                        <td className="py-3.5 px-3">
                          {(() => {
                            const stage = order.purchaseStage || 'purchase_order';
                            const stageLabels: Record<string, string> = {
                              rfq: 'Request Quotation',
                              purchase_order: 'Purchase Order',
                              goods_receipt: 'Goods Receiving',
                            };
                            const stageColors: Record<string, string> = {
                              rfq: 'bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)] border border-[var(--color-outline-variant)]',
                              purchase_order: 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)] border border-[var(--color-primary)]/20',
                              goods_receipt: 'bg-[var(--color-success-container)] text-[var(--color-on-success-container)] border border-[var(--color-success)]/20',
                            };
                            return (
                              <div className="flex flex-col gap-1 items-start">
                                <span
                                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                                    stageColors[stage] || stageColors.purchase_order
                                  }`}
                                >
                                  {stageLabels[stage] || 'Stage 2: PO'}
                                </span>
                                
                              </div>
                            );
                          })()}
                        </td>
                      )}

                      {/* Party Name — legal name; trade name on the next line */}
                      <td className="py-3.5 px-3">
                        <div className="flex items-center gap-1.5 max-w-[200px]">
                          <div className="font-bold text-[var(--color-on-surface)] max-w-[180px] truncate">
                            {order.type === 'sales' && (order as any).nonPartyName ? (
                              /* NON-PARTY SALE (2026-12-18): the typed bill-to
                                 name — not a party in the database (no ledger) */
                              <span title="Non-party sale — booked against a bank account, no party ledger">{(order as any).nonPartyName}</span>
                            ) : order.purchaseStage === 'rfq' && (!order.partyName || order.partyName.includes('Unassigned') || order.partyId === 'unassigned') ? (
                              <span className="italic text-[var(--color-on-surface-variant)] font-semibold">Unassigned (RFQ)</span>
                            ) : (
                              parties.find((p) => p.id === order.partyId)?.name || order.partyName || '—'
                            )}
                          </div>
                          {/* NON-PARTY (2026-12-18): the chip marks a no-ledger
                              sale booked against a typed bill-to name */}
                          {order.type === 'sales' && (order as any).nonPartyName && (
                            <span
                              className="shrink-0 text-[8px] font-black uppercase tracking-wide px-1.5 py-0.5 rounded-md bg-[var(--color-warning-container)] text-[var(--color-on-warning-container)]"
                              title="Non-party sale — the recipient is not a party in the database; the money settled into a bank account"
                            >
                              Non-Party
                            </span>
                          )}
                          {/* INTERNAL TRANSFER (2026-12-15): the badge marks the
                              system GRN (purchases) and location-transfer sales */}
                          {(order.isInternal || order.soldToLocationId) && (
                            <span
                              className="shrink-0 text-[8px] font-black uppercase tracking-wide px-1.5 py-0.5 rounded-md bg-[var(--color-secondary-container)] text-[var(--color-on-secondary-container)]"
                              title={order.type === 'purchase'
                                ? `Internal transfer GRN — supplied by this location's stock (sale ${order.sourceSaleNumber || '—'}; received at the destination)`
                                : `Internal transfer — goods received at ${order.soldToLocationName || 'the location'}; GRN issued on the source location's party`}
                            >
                              Transfer
                            </span>
                          )}
                          {/* PURCHASE ON SALE GRN (2026-12-18): the auto-minted
                              purchase beside a sale line of a purchase-on-sale item */}
                          {order.type === 'purchase' && (order as any).isPurchaseOnSale && (
                            <span
                              className="shrink-0 text-[8px] font-black uppercase tracking-wide px-1.5 py-0.5 rounded-md bg-[var(--color-tertiary-container)] text-[var(--color-on-tertiary-container)]"
                              title={`Purchase GRN — auto-created with sale ${order.sourceSaleNumber || '—'} (the item's configured vendor; follows the sale)`}
                            >
                              Auto
                            </span>
                          )}
                        </div>
                        {(() => {
                          const party = parties.find((p) => p.id === order.partyId);
                          if (order.purchaseStage === 'rfq' && (!order.partyName || order.partyName.includes('Unassigned') || order.partyId === 'unassigned')) return null;
                          return party?.tradeName ? (
                            <div className="text-[10px] text-[var(--color-on-surface-variant)] font-medium mt-0.5 max-w-[180px] truncate">
                              ({party.tradeName})
                            </div>
                          ) : null;
                        })()}
                      </td>

                      {/* One-shot application flags cell REMOVED (2026-10-28) —
                          stock deducts + credit books automatically at the
                          money stages; the old flag chips added no decision */}

                      {/* Materials Summary */}
                      <td className="py-3.5 px-3">
                        <div className="space-y-0.5 max-w-[240px]">
                          {order.items.map((i, index) => (
                            <div key={index} className="text-[var(--color-on-surface)] font-medium truncate flex items-center gap-1.5">
                              <span>{i.itemName}</span>
                              <span className="text-[10px] text-[var(--color-on-surface-variant)] font-bold">
                                ({i.quantity.toLocaleString('en-IN')} {i.unit})
                              </span>
                              {i.location && (
                                <span className="text-[9px] font-semibold px-1.5 py-0.2 rounded-md bg-[var(--color-surface-container-high)] text-[var(--color-secondary)] truncate max-w-[90px]" title={i.location}>
                                  {i.location}
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      </td>

                      {/* Total Amount */}
                      <td className="py-3.5 px-3 text-right">
                        {order.purchaseStage === 'rfq' ? (
                          <div>
                            <span className="text-[11px] font-bold text-[var(--color-primary)]">Pending Rate & Tax</span>
                            <span className="block text-[9px] text-[var(--color-on-surface-variant)] font-semibold mt-0.5">
                              Request Quotation
                            </span>
                          </div>
                        ) : (
                          <div className="font-bold text-[var(--color-on-surface)]">
                            {formatCurrency(order.totalAmount)}
                            
                          </div>
                        )}
                      </td>

                      {/* DONE-BY AUDIT (2026-11-21) */}
                      <td className="py-3.5 px-3 text-[11px] font-medium text-[var(--color-on-surface)]">
                        {order.createdByName || <span className="italic text-[var(--color-outline)]">Unknown</span>}
                      </td>

                      {/* Action buttons — ⋮ opens a portal popover (fixed above the page) */}
                      <td className="py-3.5 px-4 text-center">
                        <div className="flex items-center justify-center gap-2">
                          <div className="relative" ref={rowActionRef}>
                            <button
                              type="button"
                              title="More Actions"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (rowActionMenuFor === order.id) {
                                  closeRowActionMenu();
                                  return;
                                }
                                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                                // flip above the button when nothing fits underneath
                                const flip = rect.bottom + 270 > window.innerHeight;
                                setRowActionMenuPos({
                                  top: flip ? rect.top : rect.bottom,
                                  right: window.innerWidth - rect.right,
                                  flip,
                                });
                                setRowActionMenuFor(order.id);
                              }}
                              className={`p-1.5 rounded-full transition-colors ${
                                rowActionMenuFor === order.id
                                  ? 'text-[var(--color-on-surface)] bg-[var(--color-surface-container-highest)]'
                                  : 'text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container-high)]'
                              }`}
                            >
                              <MoreVertical className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
      )}

      {/* Consolidated Invoices list (sales page sub-tab) */}
      {salesPageTab === 'invoices' && (
        <SaleInvoicesView
          invoices={saleInvoices || []}
          sales={sales}
          parties={parties}
          settings={settings}
        />
      )}

      {/* Row action popover — PORTAL: fixed on the page so the list container
          (overflow-x-auto / overflow-hidden) can never clip it */}
      {rowActionMenuFor && rowActionMenuPos && createPortal(
        <div
          ref={rowMenuRef}
          style={{
            position: 'fixed',
            top: rowActionMenuPos.flip ? rowActionMenuPos.top - 4 : rowActionMenuPos.top + 4,
            right: Math.max(8, rowActionMenuPos.right + 8),
            transform: rowActionMenuPos.flip ? 'translateY(-100%)' : 'none',
          }}
          className="z-[60] w-60 max-w-[calc(100vw-16px)] rounded-2xl bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] shadow-2xl overflow-hidden text-left"
          onClick={(e) => e.stopPropagation()}
        >
          <p className="px-3 pt-2.5 pb-1.5 text-[9px] font-bold text-[var(--color-on-surface-variant)] uppercase tracking-wider">
            Actions — {filteredOrders.find((o) => o.id === rowActionMenuFor)?.orderNumber || ''}
          </p>
          {(() => {
            const target = filteredOrders.find((o) => o.id === rowActionMenuFor);
            if (!target) return null;
            const locked = target.type === 'sales' ? isSaleLocked(target) : isPurchaseLocked(target);
            if (locked) {
              return (
                <div className="px-3 py-3 border-t border-[var(--color-outline-variant)]/50 text-[10px] font-bold text-[var(--color-error)] flex items-center gap-2">
                  <Ban className="w-3.5 h-3.5" />{' '}
                  {target.type === 'sales'
                    ? (target.isCancelledRst
                        ? 'Cancelled RST — plain registration, frozen'
                        : target.isInvoiced ? 'Sale locked — included in an invoice' : 'Legacy invoiced sale — locked')
                    : (target.isInternal
                        ? `Internal transfer GRN — system-owned by sale ${target.sourceSaleNumber || ''} (edit/cancel the sale instead)`
                        : (target as any).isPurchaseOnSale
                          ? `Purchase GRN — auto-created with sale ${target.sourceSaleNumber || ''} (the item's purchase-on-sale setup; follows the sale)`
                          : 'Purchase locked — goods received')}
                </div>
              );
            }
            // Purchase rows: edit + successive-stage actions through the
            // purchase modal (openStage), mirroring the sales ladder
            if (target.type !== 'sales') {
              return (
                <>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => {
                      closeRowActionMenu();
                      handleOpenEdit(target, e);
                    }}
                    className="w-full flex items-center gap-2 px-3 py-2 text-left text-[11px] font-bold text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container)] transition-colors border-t border-[var(--color-outline-variant)]/50"
                  >
                    <Edit3 className="w-3.5 h-3.5 text-[var(--color-primary)]" />
                    {purchaseEditLabelFor(target)}
                  </button>
                  {purchaseStageActionMenu(target).map((sa) => {
                    const StageIcon = sa.icon;
                    return (
                      <button
                        key={sa.stageType}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => {
                          closeRowActionMenu();
                          setPurchaseOpenStage(sa.stageType);
                          setPurchaseCreateStage('rfq');
                          setEditingPurchaseOrder(target);
                          setIsPurchaseModalOpen(true);
                        }}
                        className="w-full flex items-center gap-2 px-3 py-2 text-left text-[11px] font-bold text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container)] transition-colors border-t border-[var(--color-outline-variant)]/50"
                      >
                        <StageIcon className="w-3.5 h-3.5 text-[var(--color-primary)] shrink-0" />
                        <span className="flex-1">{sa.label}</span>
                      </button>
                    );
                  })}
                </>
              );
            }
            return (
              <>
                {/* Edit Sale */}
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    closeRowActionMenu();
                    handleOpenEdit(target, e);
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-left text-[11px] font-bold text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container)] transition-colors border-t border-[var(--color-outline-variant)]/50"
                >
                  <Edit3 className="w-3.5 h-3.5 text-[var(--color-primary)]" />
                  {editLabelFor(target)}
                </button>
                {/* Higher-hierarchy stage actions */}
                {salesStageActionMenu(target).map((sa) => {
                  const StageIcon = sa.icon;
                  return (
                    <button
                      key={sa.stageType}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        closeRowActionMenu();
                        openIssueStageForm(target, sa.stageType);
                      }}
                      className="w-full flex items-center gap-2 px-3 py-2 text-left text-[11px] font-bold text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container)] transition-colors border-t border-[var(--color-outline-variant)]/50"
                    >
                      <StageIcon className="w-3.5 h-3.5 text-[var(--color-primary)] shrink-0" />
                      <span className="flex-1">{sa.label}</span>
                    </button>
                  );
                })}
              </>
            );
          })()}
        </div>,
        document.body
      )}

      {/* --- FORM MODAL FOR CREATE & EDIT --- */}
      {isFormOpen && (
        <div
          className="fixed inset-0 z-50 bg-[var(--color-scrim)]/40 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={(e) => { if (e.target === e.currentTarget) { setStageIssueCtx(null); setIsFormOpen(false); } }}
        >
          <div className="bg-[var(--color-surface)] rounded-3xl w-full max-w-5xl max-h-[90vh] overflow-hidden flex flex-col shadow-2xl border border-[var(--color-outline-variant)] animate-in fade-in zoom-in-95 duration-150">
            {/* Header */}
            <div className="px-6 py-4 border-b border-[var(--color-outline-variant)] flex items-center justify-between bg-[var(--color-surface-container)]">
              <div className="flex items-center gap-2.5">
                <div
                  className={`w-10 h-10 rounded-2xl flex items-center justify-center font-bold ${
                    stageIssueCtx?.stageType === 'sales_invoice' || (formType === 'sales' && !stageIssueCtx)
                      ? 'bg-[var(--color-success-container)] text-[var(--color-on-success-container)]'
                      : 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)]'
                  }`}
                >
                  {formType === 'sales' ? <ArrowUpRight className="w-5 h-5" /> : <ArrowDownLeft className="w-5 h-5" />}
                </div>
                <div>
                  <h3 className="text-sm font-bold text-[var(--color-on-surface)]">
                    {(() => {
                      if (stageIssueCtx) {
                        return stageIssueCtx.stageType === 'sales_order'
                          ? `Create Sales Order — ${stageIssueCtx.saleNumber}`
                          : `Issue GST Tax Invoice — ${stageIssueCtx.saleNumber}`;
                      }
                      if (editingOrder) return `${editingOrder.stage === 'quotation' ? 'Edit Quotation' : 'Edit Sales Order'}: ${formOrderNumber}`;
                      const stageTitles: Record<string, string> = {
                        quotation: 'New Sales Quotation',
                        sales_order: 'New Sales Order',
                        proforma_invoice: 'New Proforma Invoice',
                        delivery_note: 'New Delivery Note / Challan',
                        sales_invoice: 'New Sales Invoice',
                      };
                      return stageTitles[formStage] || 'New Sales Order';
                    })()}
                  </h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setStageIssueCtx(null);
                  setIsFormOpen(false);
                }}
                className="p-1.5 text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container-high)] rounded-full transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Scrollable Form Body */}
            <form onSubmit={handleSubmitOrder} className="flex-1 overflow-y-auto p-6 space-y-5">
              {formError && (
                <div className="p-3 rounded-2xl bg-[var(--color-error-container)]/40 border border-[var(--color-error)]/40 flex items-center justify-between text-xs text-[var(--color-error)] font-medium">
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>{formError}</span>
                  </div>
                  <button type="button" onClick={() => setFormError(null)} className="p-1 hover:opacity-70">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Core Details Row */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                {/* RST (2026-10-28): the sales-order number is called RST everywhere */}
                <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mb-1">
                  {formType === 'sales'
                    ? (formStage === 'sales_order' ? 'RST Number' : formStage === 'sales_invoice' ? 'Invoice Number' : 'Quotation Number')
                    : 'Order Number'}
                </label>
                  <input
                    type="text"
                    required
                    disabled={Boolean(editingOrder)}
                    title={editingOrder ? 'Document number is locked for existing stage documents' : undefined}
                    value={formOrderNumber}
                    onChange={(e) => setFormOrderNumber(e.target.value)}
                    className={`w-full px-4 py-2 bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)] rounded-full text-xs font-medium text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)] ${
                      editingOrder ? 'opacity-60 cursor-not-allowed' : ''
                    }`}
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mb-1">Order Date</label>
                  <input
                    type="date"
                    required
                    value={formDate}
                    onChange={(e) => setFormDate(e.target.value)}
                    className="w-full px-4 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-full text-xs font-medium text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                  />
                </div>
              </div>

              {/* Party Selection Row (hidden entirely while issuing the invoice) */}
              <div>
                {stageIssueCtx?.stageType === 'sales_invoice' ? null : (
                <>
                <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mb-1">
                  Select Party
                </label>
                <select
                  required
                  disabled={Boolean(editingOrder) || Boolean(stageIssueCtx)}
                  title={(editingOrder || stageIssueCtx) ? 'Party is locked once the sale is created against it' : undefined}
                  value={formPartyId}
                  onChange={(e) => {
                    // QUICK CREATE PARTY flow — opens the legal-name dialog
                    // without disturbing the current selection
                    if (e.target.value === '__create_new__') {
                      openQuickParty();
                      return;
                    }
                    setFormPartyId(e.target.value);
                    // Pre-fill the drop site from the party's address once,
                    // leaving the operator free to edit it per sale
                    if (formType === 'sales' && !formSiteAddress.trim() && ! editingOrder) {
                      const sel = parties.find((p) => p.id === e.target.value);
                      if (sel?.address) {
                        setFormSiteAddress(
                          [sel.address.street, sel.address.city, `${sel.address.state} ${sel.address.pincode}`.trim()]
                            .filter(Boolean).join(', ')
                        );
                      }
                    }
                  }}
                  className={`w-full px-4 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-2xl text-xs font-medium text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)] ${
                    (editingOrder || stageIssueCtx) ? 'opacity-60 cursor-not-allowed' : ''
                  }`}
                >
                  <option value="">-- Choose Party --</option>
                  {onQuickCreateParty && !editingOrder && !stageIssueCtx && (
                    <option value="__create_new__">➕ Create New Party…</option>
                  )}
                  {parties.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}{p.tradeName ? ` (${p.tradeName})` : ''} {p.gstin ? `| GSTIN: ${p.gstin}` : ''}
                    </option>
                  ))}
                </select>
                {parties.length === 0 && (
                  <p className="text-[10px] text-[var(--color-error)] mt-1 ml-2">
                    No parties found. Please add a party under Party Directory.
                  </p>
                )}
                {(editingOrder || stageIssueCtx) && (
                  <p className="text-[10px] text-[var(--color-on-surface-variant)] mt-1 ml-2 flex items-center gap-1">
                    <Lock className="w-3 h-3" /> Party is locked — set at sale creation and cannot be changed.
                  </p>
                )}
                </>
                )}
              </div>

              {/* Items Table Sub-Form — hidden entirely while issuing the invoice:
                  order number/date -> settlement -> inventory toggles */}
              {stageIssueCtx?.stageType !== 'sales_invoice' && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold text-[var(--color-on-surface)] uppercase tracking-wider flex items-center gap-1.5">
                    <Boxes className="w-4 h-4 text-[var(--color-primary)]" /> Material Line Items
                  </h4>
                  <button
                    type="button"
                    onClick={handleAddFormItemRow}
                    className="flex items-center gap-1 text-[11px] font-bold text-[var(--color-primary)] hover:opacity-80 transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Row
                  </button>
                </div>

                {/* No overflow-hidden here: the item-search dropdown must be
                    able to escape the table; corners are rounded on the
                    thead/tbody cells instead. */}
                <div className="border border-[var(--color-outline-variant)] rounded-2xl bg-[var(--color-surface-container)]">
                  <table className="w-full text-left">
                    <thead>
                      <tr className="bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)] font-bold text-[10px] uppercase border-b border-[var(--color-outline-variant)]">
                        <th className="py-2.5 px-3 min-w-[240px] first:rounded-tl-2xl">Item / Product</th>
                        {formType === 'sales' && (
                          <th className="py-2.5 px-3 w-20 text-center">Produce</th>
                        )}
                        <th className="py-2.5 px-3 w-44">{formType === 'sales' ? 'Dispatch Location' : 'Receiving Location'}</th>
                        <th className="py-2.5 px-3 w-28">Quantity</th>
                        <th className="py-2.5 px-3 w-28">Rate ({settings.currency?.symbol || '₹'})</th>
                        <th className="py-2.5 px-3 w-24">GST Slab</th>
                        <th className="py-2.5 px-3 w-32 text-right">Line Total</th>
                        <th className="py-2.5 px-3 w-10 text-center last:rounded-tr-2xl"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--color-outline-variant)]/60 [&>tr:last-child>td:first-child]:rounded-bl-2xl [&>tr:last-child>td:last-child]:rounded-br-2xl">
                      {formItems.map((row, idx) => {
                        const selectedProd = productItems.find((p) => p.id === row.itemId);
                        const lineTotal = (Number(row.quantity) || 0) * (Number(row.rate) || 0);
                        // TRACKABLE row: units ride the line, not yard stock
                        const isAssetLine = selectedProd?.type === 'asset';
                        const rowUnitIds = (row.unitIds || []) as string[];
                        const rowUnitIdsSet = new Set(rowUnitIds);
                        const rowUnits = rowUnitIds.map((uid) => inventoryUnits.find((u) => u.id === uid)).filter(Boolean) as InventoryUnit[];

                        // Multi-location options for this product
                        const rawItemLocs = selectedProd?.locations && selectedProd.locations.length > 0
                          ? selectedProd.locations
                          : (selectedProd?.stockLocation
                              ? selectedProd.stockLocation.split(',').map((s) => ({ locationName: s.trim(), currentStock: selectedProd.currentStock || 0 }))
                              : []);
                        const seenRowLocs = new Set<string>();
                        const prodLocations = rawItemLocs.filter((l) => {
                          const n = l.locationName?.trim();
                          if (!n || seenRowLocs.has(n.toLowerCase())) return false;
                          seenRowLocs.add(n.toLowerCase());
                          return true;
                        });
                        const matchedLocStock = prodLocations.find(
                          (l) => l.locationName.toLowerCase().trim() === row.location.toLowerCase().trim()
                        );

                        const currentLocStock = matchedLocStock ? Number(matchedLocStock.currentStock || 0) : (selectedProd?.currentStock || 0);
                        const isStockInsufficient = !isAssetLine && formType === 'sales' && selectedProd && Number(row.quantity) > currentLocStock;

                        return (
                          <React.Fragment key={idx}>
                          <tr className="bg-[var(--color-surface-container-lowest)]">
                            {/* Material selection (typable, searchable by code or name) */}
                            <td className="py-2 px-3">
                              <SearchableSelect
                                value={row.itemId}
                                onChange={(v) => handleFormItemChange(idx, 'itemId', v)}
                                placeholder="Type item code or name..."
                                closedDisplay={selectedProd ? `${selectedProd.code} (${selectedProd.name})` : ''}
                                options={productItems.map((p) => ({
                                  value: p.id,
                                  label: p.code,
                                  sub: p.type === 'asset'
                                    ? (isTyreItemName(p.name)
                                        ? `(${p.name}) · Scrap: ${inventoryUnits.filter((u) => u.itemId === p.id && u.status === 'scrapped').length} scrapped unit(s) to sell`
                                        : `(${p.name}) · Register: ${inventoryUnits.filter((u) => u.itemId === p.id && (u.status === 'in_stock' || u.status === 'deployed')).length} unit(s) available`)
                                    : `(${p.name}) · Qty: ${p.currentStock || 0} ${p.unit}`,
                                }))}
                              />
                            </td>

                            {/* PRODUCE & SELL DIRECTLY (2026-11-16): the run
                                toggle — ON records a production run bound to
                                this sale (DEFAULTS ON when the item has its
                                own recipe, 2026-11-19); a recipe-less item
                                renders a plain "—" (2026-11-19 directive);
                                the output never enters stock */}
                            {formType === 'sales' && (
                              <td className="py-2 px-3 text-center align-top">
                                {(() => {
                                  if (isAssetLine) {
                                    return <span className="text-[10px] font-semibold text-[var(--color-on-surface-variant)]">—</span>;
                                  }
                                  const lineMix = row.itemId ? activeMixByItem.get(row.itemId) : undefined;
                                  if (!lineMix) {
                                    return <span className="text-[10px] font-semibold text-[var(--color-on-surface-variant)]">—</span>;
                                  }
                                  return (
                                    <div className="flex flex-col items-center gap-1">
                                      <button
                                        type="button"
                                        role="switch"
                                        aria-checked={Boolean(row.produceDirect)}
                                        title={row.produceDirect
                                          ? 'Produce & sell directly is ON — the run ships straight to the party'
                                          : 'Produce this item in a production run bound to this sale'}
                                        onClick={() => toggleProduceDirect(idx)}
                                        className={`relative w-9 h-5 rounded-full transition-colors ${row.produceDirect ? 'bg-[var(--color-primary)]' : 'bg-[var(--color-outline-variant)]'}`}
                                      >
                                        <span className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${row.produceDirect ? 'translate-x-4' : ''}`} />
                                      </button>
                                    </div>
                                  );
                                })()}
                              </td>
                            )}

                            {/* Location selection (typable, searchable) — or the
                                UNIT PICKER for trackable lines */}
                            <td className="py-2 px-3">
                              {isAssetLine ? (
                                <div className="space-y-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setUnitsPickerRow(idx)}
                                    className="px-3 py-1.5 rounded-full border border-[var(--color-outline-variant)] bg-[var(--color-surface-container)] text-[11px] font-bold text-[var(--color-primary)] hover:border-[var(--color-primary)]/50"
                                  >
                                    {rowUnitIds.length > 0 ? `Select Units (${rowUnitIds.length})` : 'Select Units'}
                                  </button>
                                  {rowUnits.length > 0 && (
                                    <div className="flex flex-wrap gap-1 max-w-[220px]">
                                      {rowUnits.map((u) => (
                                        <span key={u.id} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--color-primary-container)] text-[var(--color-primary)] text-[10px] font-bold font-mono">
                                          {u.serialNumber}
                                          <button type="button" onClick={() => toggleRowUnit(idx, u.id)} className="hover:text-[var(--color-error)]">
                                            <X className="w-3 h-3" />
                                          </button>
                                        </span>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              ) : !selectedProd ? (
                                <SearchableSelect
                                  value=""
                                  onChange={() => {}}
                                  disabledText="-- Select Item First --"
                                />
                              ) : prodLocations.length === 0 ? (
                                <SearchableSelect
                                  value=""
                                  onChange={() => {}}
                                  disabledText="No location added"
                                />
                              ) : (
                                (() => {
                                  const stockLabel = (stock: number | undefined) =>
                                    `${formType === 'sales' ? 'Avail' : 'Stock'}: ${stock ?? 0} ${selectedProd.unit}`;
                                  // LOCATION IS A DELIBERATE PICK (2026-12-03, sales):
                                  // an unset selection stays unset — the closed state
                                  // prompts instead of silently falling back to the
                                  // first bucket (purchase keeps its auto-fill look).
                                  const selectedLocName = row.location?.trim()
                                    || (formType === 'purchase' ? prodLocations[0].locationName : '');
                                  const selectedLoc = prodLocations.find(
                                    (l) => l.locationName === selectedLocName
                                  );
                                  return (
                                    <SearchableSelect
                                      value={selectedLocName}
                                      onChange={(v) => handleFormItemChange(idx, 'location', v)}
                                      placeholder="Type location name..."
                                      closedDisplay={selectedLoc
                                        ? `${selectedLoc.locationName} (${stockLabel(selectedLoc.currentStock)})`
                                        : 'Please select a location'}
                                      options={prodLocations.map((loc) => ({
                                        value: loc.locationName,
                                        label: loc.locationName,
                                        sub: stockLabel(loc.currentStock),
                                      }))}
                                    />
                                  );
                                })()
                              )}
                              {isStockInsufficient && (
                                <p className="text-[10px] text-[var(--color-error)] font-bold mt-0.5">
                                  ⚠️ Stock at {row.location || 'yard'} ({currentLocStock} {selectedProd?.unit}) is less than order qty
                                </p>
                              )}
                            </td>

                            {/* Quantity — derived from the picked units on a
                                trackable row (readonly) */}
                            <td className="py-2 px-3">
                              {isAssetLine ? (
                                <div className="flex items-center gap-1">
                                  <span className="text-xs font-black text-[var(--color-on-surface)]">{rowUnitIds.length}</span>
                                  <span className="text-[10px] text-[var(--color-on-surface-variant)] font-semibold">{selectedProd?.unit || ''}</span>
                                </div>
                              ) : (
                              <div className="flex items-center gap-1">
                                <input
                                  type="number"
                                  step="any"
                                  required
                                  placeholder="0"
                                  value={row.quantity}
                                  onChange={(e) => handleFormItemChange(idx, 'quantity', e.target.value)}
                                  className="w-full bg-transparent border-b border-transparent focus:border-[var(--color-primary)] text-xs font-bold text-[var(--color-on-surface)] focus:outline-none"
                                />
                                {selectedProd && <span className="text-[10px] text-[var(--color-on-surface-variant)] font-semibold">{selectedProd.unit}</span>}
                              </div>
                              )}
                            </td>

                            {/* Rate */}
                            <td className="py-2 px-3">
                              <input
                                type="number"
                                step="any"
                                required
                                placeholder="0.00"
                                value={row.rate}
                                onChange={(e) => handleFormItemChange(idx, 'rate', e.target.value)}
                                className="w-full bg-transparent border-b border-transparent focus:border-[var(--color-primary)] text-xs font-bold text-[var(--color-on-surface)] focus:outline-none"
                              />
                            </td>

                            {/* GST Slab (per item, typable/searchable) */}
                            <td className="py-2 px-3">
                              <SearchableSelect
                                value={row.gstRate}
                                onChange={(v) => handleFormItemChange(idx, 'gstRate', v)}
                                disabledText={!selectedProd ? '--' : undefined}
                                closedDisplay={row.gstRate === '' ? '--' : undefined}
                                options={[
                                  { value: '', label: '--' },
                                  { value: '0', label: '0% (GST Exempt)' },
                                  { value: '5', label: '5% (Transportation / Raw GSB)' },
                                  { value: '12', label: '12% (Machinery / Consumables)' },
                                  { value: '18', label: '18% (Standard Hot Asphalt / Bitumen)' },
                                  { value: '28', label: '28% (Luxury / Spares)' },
                                  ...(row.gstRate !== '' && !['0', '5', '12', '18', '28'].includes(row.gstRate)
                                    ? [{ value: row.gstRate, label: `${row.gstRate}% (Item Default Slab)` }]
                                    : []),
                                ]}
                              />
                            </td>

                            {/* Line Total */}
                            <td className="py-2 px-3 text-right text-xs font-bold text-[var(--color-on-surface)]">
                              {formatCurrency2(lineTotal)}
                            </td>

                            {/* Remove Row Button */}
                            <td className="py-2 px-3 text-center">
                              <button
                                type="button"
                                disabled={formItems.length === 1}
                                onClick={() => handleRemoveFormItemRow(idx)}
                                className="p-1 text-[var(--color-error)] hover:bg-[var(--color-error-container)]/30 disabled:opacity-30 rounded-full transition-colors"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>

                          {/* PRODUCE & SELL DIRECTLY: the run config row —
                              minimum-space ingredient sourcing (recipe resolves
                              by item; qty locked to the order qty). The row
                              spans ONLY through the Qty column — it never
                              stretches under Rate/GST/Total */}
                          {row.produceDirect && activeMixByItem.get(row.itemId) && (() => {
                            const mix = activeMixByItem.get(row.itemId)!;
                            const runQty = Number(row.quantity) || 0;
                            const refQty = Number(mix.referenceOutputQty) || 0;
                            return (
                              <tr>
                                <td colSpan={4} className="px-3 pb-1.5">
                                  <table className="table-fixed text-left text-[9px] align-middle">
                                    <colgroup>
                                      <col className="w-20" />
                                      <col className="w-20" />
                                      <col className="w-40" />
                                    </colgroup>
                                    <tbody>
                                      {mix.ingredients.map((ing) => {
                                        const ingItem = items.find((it) => it.id === ing.itemId);
                                        const basis = ing.basis || 'quantity';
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
                                                  value={row.production?.sources?.[ing.itemId] || ''}
                                                  onChange={(v) => setRowIngredientSource(idx, ing.itemId, v)}
                                                  placeholder="Source location..."
                                                  closedDisplay={
                                                    formType === 'sales'
                                                      ? ((row.production?.sources?.[ing.itemId] || '').trim() || 'Please select a location')
                                                      : (row.production?.sources?.[ing.itemId] || '').trim() || undefined}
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
                            );
                          })()}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
              )}

              {/* 2026-10-28 (client rule, simplified): the two toggle cards are
                  GONE — one line states the automatic effects at the money stages */}
              {(formStage === 'sales_order' || formStage === 'sales_invoice') && (
                <div className="p-3 rounded-2xl border border-[var(--color-primary)]/30 bg-[var(--color-primary-container)]/30 flex items-start gap-2.5 text-[11px] text-[var(--color-on-surface-variant)]">
                  <Landmark className="w-4 h-4 text-[var(--color-primary)] shrink-0 mt-0.5" />
                  <span>
                    <strong className="text-[var(--color-on-surface)]">Cash will be booked on credit</strong> on the party's ledger (the receivable moves — no cash movement) and{' '}
                    <strong className="text-[var(--color-on-surface)]">Stock will be updated</strong> (the dispatch deducts FIFO) — once the {formStage === 'sales_invoice' ? 'invoice' : 'sales order'} is created. Neither can be switched off.
                  </span>
                </div>
              )}
              {/* Dispatch & Trip Details (sales) — a fleet vehicle is
                  COMPULSORY: every sale carries its own dispatch trip slip,
                  auto-derived in the Trip Slips Log and updated in place on
                  every save. ONE common load weight for all items; distance +
                  drop site plan the trip. Hidden while CREATING a quotation
                  (the vehicle attaches when it advances) and in stage-issue
                  mode UNTIL the sales-order issuance on a vehicle-less sale —
                  the first money stage must collect the attachment. */}
              {formType === 'sales' && !editingNonRst && (!stageIssueCtx
                ? formStage !== 'quotation'
                : (formStage === 'sales_order' && !stageIssueCtx.vehicleId && !stageIssueCtx.vehicleNo)) && (
                <div className="bg-[var(--color-surface-container)] p-4 rounded-2xl border border-[var(--color-outline-variant)] space-y-3">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2">
                      <div className="p-2 rounded-xl bg-[var(--color-primary-container)] text-[var(--color-primary)]">
                        <Truck className="w-4 h-4" />
                      </div>
                      <div>
                        <h4 className="text-xs font-bold text-[var(--color-on-surface)] uppercase tracking-wider">
                          Dispatch & Trip Details
                        </h4>
                        <p className="text-[10px] text-[var(--color-on-surface-variant)]">
                          Attach the fleet vehicle — its trip slip is derived in the Trip Slips Log automatically
                        </p>
                      </div>
                    </div>
                    {Number(formDistanceKm) > 0 && (
                      <span className="text-[10px] font-bold text-[var(--color-on-surface-variant)]">
                        {(Number(formWeightTonnes) || 0).toFixed(2)} MT load • {formDistanceKm} km
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-4 gap-4 pt-1 border-t border-[var(--color-outline-variant)]/60" ref={vehPickerRef}>
                    {/* Vehicle — searchable picker (one truck may carry many open sales),
                        with an OUTSOURCED mode where the operator types the plate */}
                    <div className="relative">
                      <label className="block text-[11px] font-bold text-[var(--color-on-surface-variant)] mb-1">Fleet Vehicle *</label>
                      {vehOutsourced ? (
                        <div className="space-y-1">
                          <input
                            type="text"
                            autoFocus
                            placeholder="e.g. RJ-14-AB-9012 (outsourced)"
                            value={formOutsourcedNo}
                            onChange={(e) => setFormOutsourcedNo(e.target.value.toUpperCase())}
                            className="w-full px-3 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-primary)] rounded-lg text-xs font-mono font-bold text-[var(--color-on-surface)] focus:outline-none"
                            title="Outsourced / market vehicle — trip slip derives from this typed plate"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              setVehOutsourced(false);
                              setFormOutsourcedNo('');
                              setVehPickerOpen(true);
                            }}
                            className="text-[10px] font-bold text-[var(--color-primary)] hover:opacity-80"
                          >
                            Use a registered fleet vehicle instead
                          </button>
                        </div>
                      ) : vehPickerOpen ? (
                        <input
                          type="text"
                          autoFocus
                          placeholder="Search vehicle number, type or driver…"
                          value={vehPickerQuery}
                          onChange={(e) => setVehPickerQuery(e.target.value)}
                          className="w-full px-3 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-primary)] rounded-lg text-xs font-medium text-[var(--color-on-surface)] focus:outline-none"
                        />
                      ) : (
                        <button
                          type="button"
                          onClick={() => { setVehPickerOpen(true); setVehPickerQuery(''); }}
                          className="w-full px-3 py-2 border border-[var(--color-outline-variant)] rounded-lg text-xs text-left flex items-center justify-between gap-2 bg-[var(--color-surface-container-lowest)] transition-colors"
                        >
                          {(() => {
                            const sel = registeredVehicles.find((v) => v.id === formVehicleId);
                            return sel ? (
                              <span className="min-w-0">
                                <span className="font-mono font-black text-[var(--color-primary)] truncate">{sel.vehicleNo}</span>
                                <span className="text-[10px] text-[var(--color-on-surface-variant)] ml-1.5">{sel.type.toUpperCase()}</span>
                              </span>
                            ) : (
                              <span className="text-[var(--color-on-surface-variant)] font-medium">Search & attach a vehicle…</span>
                            );
                          })()}
                          <Truck className="w-3.5 h-3.5 text-[var(--color-outline)] shrink-0" />
                        </button>
                      )}
                      {vehPickerOpen && (
                        <div
                          className="absolute left-0 right-0 top-full z-30 max-h-48 overflow-y-auto rounded-lg border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-lowest)] divide-y divide-[var(--color-outline-variant)] shadow-lg"
                        >
                          {(() => {
                            const q = vehPickerQuery.trim().toLowerCase();
                            // Only DRIVER-MAPPED vehicles are attachable to a
                            // sales order (2026-11-30) — the rest never list.
                            const matches = dispatchableVehicles
                              .filter((v) =>
                                !q ||
                                v.vehicleNo.toLowerCase().includes(q) ||
                                v.type.toLowerCase().includes(q) ||
                                (v.currentDriverName || '').toLowerCase().includes(q));
                            if (matches.length === 0 && !/out|market|hire|ext|third/.test(q)) {
                              return (
                                <div className="p-4 text-center">
                                  <p className="text-xs font-bold text-[var(--color-on-surface)]">No driver-mapped vehicles found</p>
                                  <p className="text-[10px] text-[var(--color-on-surface-variant)] mt-0.5">
                                    Map a driver to a vehicle under Logistics → Vehicles & Machinery, or choose the Outsourced option.
                                  </p>
                                </div>
                              );
                            }
                            return (
                              <>
                              {/* OUTSOURCED — operator types the plate instead of
                                  picking a registered fleet vehicle */}
                              {(!q || /out|market|hire|ext|third/.test(q)) && (
                                <button
                                  key="__outsourced__"
                                  type="button"
                                  onClick={() => {
                                    setVehOutsourced(true);
                                    setFormVehicleId('');
                                    setFormOutsourcedNo('');
                                    setVehPickerOpen(false);
                                    setVehPickerQuery('');
                                  }}
                                  className="w-full flex items-center justify-between gap-2 px-3 py-2.5 text-left border-t border-[var(--color-outline-variant)]/50 first:border-t-0 bg-[var(--color-secondary-container)]/40 hover:bg-[var(--color-secondary-container)]/60 transition-colors"
                                >
                                  <span className="min-w-0">
                                    <span className="text-xs font-black text-[var(--color-on-surface)] block">Outsourced / Market Vehicle</span>
                                    <span className="text-[10px] text-[var(--color-on-surface-variant)] block">
                                      Type the vehicle number yourself — no fleet vehicle attached
                                    </span>
                                  </span>
                                  <Truck className="w-3.5 h-3.5 text-[var(--color-outline)] shrink-0" />
                                </button>
                              )}
                              {matches.map((v) => (
                              <button
                                key={v.id}
                                type="button"
                                onClick={() => {
                                  setFormVehicleId(v.id);
                                  setVehPickerOpen(false);
                                  setVehPickerQuery('');
                                }}
                                className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-left transition-colors ${
                                  formVehicleId === v.id ? 'bg-[var(--color-primary-container)]/40' : 'hover:bg-[var(--color-surface-container)]'
                                }`}
                              >
                                <span className="min-w-0">
                                  <span className="font-mono text-xs font-black text-[var(--color-primary)] block truncate">{v.vehicleNo}</span>
                                  <span className="text-[10px] text-[var(--color-on-surface-variant)] block truncate">
                                    {v.type.toUpperCase()}{v.costPerKm !== undefined ? ` • ₹${v.costPerKm}/km` : ''}{v.notes ? ` • ${v.notes}` : ''}
                                  </span>
                                </span>
                                <span className="text-[9px] font-bold text-[var(--color-on-surface-variant)] shrink-0 truncate max-w-[120px]">
                                  {v.currentDriverName || 'No driver'}
                                </span>
                              </button>
                            ))}
                              </>
                            );
                          })()}
                        </div>
                      )}
                      {/* Outsourced tip when no driver-mapped vehicles exist */}
                      {dispatchableVehicles.length === 0 && (
                        <p className="text-[10px] text-[var(--color-error)] mt-1">
                          No driver-mapped vehicles yet — map a driver under Logistics → Vehicles & Machinery, or open the picker and choose the Outsourced option to type a vehicle number.
                        </p>
                      )}
                    </div>

                    {/* Trip plan: ONE common load weight + distance + drop site (pre-filled from the party) */}
                    <div>
                      <label className="block text-[11px] font-bold text-[var(--color-on-surface-variant)] mb-1">Load Weight (MT)</label>
                      <input
                        type="number"
                        step="any"
                        placeholder="e.g. 24.50"
                        value={formWeightTonnes}
                        onChange={(e) => setFormWeightTonnes(e.target.value)}
                        className="w-full px-3 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-lg text-xs font-bold text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                        title="Total load weight of this order in metric tonnes — ONE value for all its items; rides the dispatch trip slip"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-[var(--color-on-surface-variant)] mb-1">Distance (km)</label>
                      <input
                        type="number"
                        step="any"
                        placeholder="e.g. 42"
                        value={formDistanceKm}
                        onChange={(e) => setFormDistanceKm(e.target.value)}
                        className="w-full px-3 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-lg text-xs font-bold text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-[var(--color-on-surface-variant)] mb-1">Site / Drop Address</label>
                      <input
                        type="text"
                        placeholder="e.g. NH-48 Expressway Site, Km 42"
                        value={formSiteAddress}
                        onChange={(e) => setFormSiteAddress(e.target.value)}
                        className="w-full px-3 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-lg text-xs font-medium text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                      />
                    </div>
                  </div>

                  {/* FLEET COST (priced PER SALE): rate + GST are ALWAYS
                      captured (and saved with the sale); the Include Transport
                      Cost toggle adds the computed cost to the document. For an
                      OUTSOURCED vehicle the inputs lock to 0 and the toggle
                      locks off. */}
                  <div className="flex items-center justify-between flex-wrap gap-2 pt-2 border-t border-[var(--color-outline-variant)]/60">
                    <span className="text-[10px] font-medium text-[var(--color-on-surface-variant)]">
                      Transportation cost = load weight × distance × rate — shown as its own row with its own GST on the sale document
                      {vehOutsourced && <span className="text-[var(--color-error)] font-bold"> • Outsourced vehicle: transport cost not applied</span>}
                    </span>
                    <label className={`inline-flex items-center gap-2.5 select-none ${vehOutsourced ? 'opacity-60' : 'cursor-pointer'}`}>
                      <span className="text-[11px] font-extrabold text-[var(--color-on-surface)] uppercase tracking-wide">
                        Include Transport Cost
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={includeTransportCost}
                        disabled={vehOutsourced}
                        title={vehOutsourced ? 'Outsourced vehicle — transport cost not applied' : (includeTransportCost ? 'Transport cost included in the total' : 'Transport cost not added (rate/GST still saved)')}
                        onClick={() => { if (!vehOutsourced) setIncludeTransportCost(!includeTransportCost); }}
                        className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${vehOutsourced ? 'bg-[var(--color-surface-container-highest)] cursor-not-allowed' : includeTransportCost ? 'bg-[var(--color-primary)]' : 'bg-[var(--color-surface-container-highest)]'}`}
                      >
                        <span
                          className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out ${
                            includeTransportCost && !vehOutsourced ? 'translate-x-5' : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </label>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end bg-[var(--color-primary-container)]/20 p-3 rounded-2xl border border-[var(--color-outline-variant)]">
                    <div>
                      <label className="block text-[11px] font-bold text-[var(--color-on-surface-variant)] mb-1">Rate per Tonne per KM (₹)</label>
                      <input
                        type="number"
                        step="any"
                        placeholder="e.g. 18"
                        disabled={vehOutsourced}
                        value={vehOutsourced ? '0' : formFreightRate}
                        onChange={(e) => setFormFreightRate(e.target.value)}
                        className={`w-full px-3 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-lg text-xs font-mono font-bold text-[var(--color-on-surface)] focus:outline-none ${vehOutsourced ? 'text-[var(--color-outline)] cursor-not-allowed' : 'focus:ring-2 focus:ring-[var(--color-primary)]'}`}
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-[var(--color-on-surface-variant)] mb-1">GST on Transportation</label>
                      <select
                        disabled={vehOutsourced}
                        value={vehOutsourced ? '0' : formFreightGst}
                        onChange={(e) => setFormFreightGst(e.target.value)}
                        className={`w-full px-3 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-lg text-xs font-bold text-[var(--color-on-surface)] focus:outline-none ${vehOutsourced ? 'text-[var(--color-outline)] cursor-not-allowed' : 'focus:ring-2 focus:ring-[var(--color-primary)]'}`}
                      >
                        <option value="0">0% (Exempt / RCM)</option>
                        <option value="5">5%</option>
                        <option value="12">12%</option>
                        <option value="18">18%</option>
                        <option value="28">28%</option>
                      </select>
                    </div>
                    <div className="text-right">
                      {/* Calculations show ONLY when the include toggle is ON
                          — never a zero / "(excluded)" line otherwise */}
                      {includeTransportCost && !vehOutsourced && (
                        <>
                          <p className="text-[9px] font-bold text-[var(--color-on-surface-variant)] uppercase">Computed Fleet Cost</p>
                          <p className="text-sm font-black text-[var(--color-primary)]">
                            {Number(formWeightTonnes) > 0 && Number(formDistanceKm) > 0 && Number(formFreightRate) > 0
                              ? `${(Number(formWeightTonnes) * Number(formDistanceKm) * Number(formFreightRate) || 0).toFixed(2)}`
                              : '—'}
                            {' '}{settings.currency?.symbol || '₹'}
                          </p>
                          {Number(formFreightGst) > 0 && Number(formWeightTonnes) > 0 && Number(formDistanceKm) > 0 && Number(formFreightRate) > 0 && (
                            <p className="text-[10px] font-bold text-[var(--color-on-surface-variant)]">
                              + {formFreightGst}% GST = {(((Number(formWeightTonnes) || 0) * (Number(formDistanceKm) || 0) * (Number(formFreightRate) || 0) * (Number(formFreightGst) || 0)) / 100 || 0).toFixed(2)}
                            </p>
                          )}
                          {!(Number(formWeightTonnes) > 0 && Number(formDistanceKm) > 0) && (
                            <p className="text-[9px] font-bold text-[var(--color-error)] mt-0.5">
                              Needs Load Weight & Distance above
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Taxation and Notes */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                <div>
                  <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mb-1">Notes & Transport Details</label>
                  <textarea
                    rows={4}
                    value={formNotes}
                    onChange={(e) => setFormNotes(e.target.value)}
                    placeholder="e.g. Tipper driver details, delivery instructions, loading parameters..."
                    className="w-full px-4 py-2.5 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-2xl text-xs font-medium text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                  />
                </div>

                {/* Totals Summary — per-item GST summed across rows */}
                <div className="bg-[var(--color-surface-container)] p-4 rounded-2xl border border-[var(--color-outline-variant)] space-y-2 text-xs">
                  <div className="flex justify-between font-medium text-[var(--color-on-surface-variant)]">
                    <span>Material Subtotal:</span>
                    <span className="font-bold text-[var(--color-on-surface)]">{formatCurrency2(formCalculations.subtotal)}</span>
                  </div>

                  {formCalculations.transportCharges > 0 && (
                    <div className="flex justify-between font-medium text-[var(--color-on-surface-variant)]">
                      <span>Fleet Cost ({(Number(formWeightTonnes) || 0)} MT × {(Number(formDistanceKm) || 0)} km @ {Number(formFreightRate) || 0}/T-km):</span>
                      <span className="font-bold text-[var(--color-on-surface)]">{formatCurrency2(formCalculations.transportCharges)}</span>
                    </div>
                  )}

                  <div className="flex justify-between font-medium text-[var(--color-on-surface-variant)]">
                    <span>Total GST (per-item slabs):</span>
                    <span className="font-bold text-[var(--color-on-surface)]">{formatCurrency2(formCalculations.taxAmount)}</span>
                  </div>

                  {/* Fleet GST only applies while the fleet-cost switch is ON —
                      when OFF the amount would otherwise show a frozen ₹0.00
                      next to a stale slab (the checkbox gates the computation) */}
                  {formCalculations.fleetCost > 0 && (Number(formFreightGst) || 0) > 0 && (
                    <div className="flex justify-between font-medium text-[var(--color-on-surface-variant)]">
                      <span>GST on Transport ({Number(formFreightGst) || 0}%):</span>
                      <span className="font-bold text-[var(--color-on-surface)]">{formatCurrency2(formCalculations.fleetGstAmount || 0)}</span>
                    </div>
                  )}

                  <div className="h-px bg-[var(--color-outline-variant)] my-2" />

                  <div className="flex justify-between items-center text-sm font-black text-[var(--color-on-surface)]">
                    <span>Grand Total:</span>
                    <span className="text-[var(--color-primary)] text-base">{formatCurrency2(formCalculations.totalAmount)}</span>
                  </div>
                </div>
              </div>

              {/* Error/Notice */}
              {formType === 'purchase' && (
                <div className="p-3.5 bg-[var(--color-success-container)]/30 border border-[var(--color-success)]/30 rounded-2xl text-[11px] text-[var(--color-on-success-container)] flex items-start gap-2.5">
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-bold">Stock Inward notice:</span> Completing or saving this purchase order will increase the live silo/tank balances of the designated materials instantly.
                  </div>
                </div>
              )}

              {/* DOCUMENTS (S3 upload feature): attach while creating (staged),
                  editing a stage, or issuing a new stage — links to the order
                  immediately when the order already exists */}
              <OrderDocumentsSection
                feature="sale"
                entityId={editingOrder?.id || stageIssueCtx?.saleId}
                staged={editingOrder || stageIssueCtx ? undefined : stagedSaleDocs}
                onStagedChange={editingOrder || stageIssueCtx ? undefined : setStagedSaleDocs}
              />

              {/* Action Buttons */}
              <div className="flex items-center justify-end gap-3 pt-3 border-t border-[var(--color-outline-variant)]">
                <button
                  type="button"
                  onClick={() => {
                    setStageIssueCtx(null);
                    setIsFormOpen(false);
                  }}
                  className="px-5 py-2.5 border border-[var(--color-outline-variant)] text-[var(--color-on-surface-variant)] rounded-full text-xs font-semibold hover:bg-[var(--color-surface-container-high)] transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-6 py-2.5 bg-[var(--color-primary)] text-[var(--color-on-primary)] rounded-full text-xs font-semibold hover:opacity-90 transition-all shadow-xs"
                >
                  {editingOrder ? 'Save Changes' : 'Submit'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* --- TRACKABLE UNIT PICKER (one line row's serial selection) --- */}
      {unitsPickerRow !== null && (() => {
        const row = formItems[unitsPickerRow];
        if (!row) return null;
        const unitItem = items.find((i) => i.id === row.itemId);
        const rowUnitIds = (row.unitIds || []) as string[];
        const mineSet = new Set(rowUnitIds);
        const othersPicked = new Set(
          formItems.flatMap((r, i2) => (i2 === unitsPickerRow ? [] : ((r.unitIds || []) as string[])))
        );
        // Sellable units of THIS item (2026-11-17 rules): TYRE lines sell
        // ONLY their scrapped serials (scrap → sale route); every other
        // serialised item sells its in-stock/deployed serials. sold units are
        // gone for everyone; a unit picked on ANOTHER row is greyed out.
        const isTyreLineUnit = isTyreItemName(unitItem?.name);
        const candidates = inventoryUnits.filter((u) =>
          u.itemId === row.itemId &&
          (isTyreLineUnit
            ? u.status === 'scrapped'
            : (u.status === 'in_stock' || u.status === 'deployed')),
        );
        const visible = candidates.filter((u) => {
          if (!unitsPickerQuery.trim()) return true;
          const hay = [u.serialNumber, u.vehicleNo, u.locationName, u.supplierName].filter(Boolean).join(' ').toLowerCase();
          return hay.includes(unitsPickerQuery.toLowerCase().trim());
        });
        return (
          <div
            className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-[var(--color-scrim)]/60 backdrop-blur-xs"
            onClick={(e) => { if (e.target === e.currentTarget) { setUnitsPickerRow(null); setUnitsPickerQuery(''); } }}
          >
            <div className="bg-[var(--color-surface-container-lowest)] w-full max-w-lg rounded-3xl shadow-2xl border border-[var(--color-outline-variant)] flex flex-col max-h-[80vh]">
              <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container)]">
                <div>
                  <h3 className="text-sm font-bold text-[var(--color-on-surface)]">Select Units — {unitItem?.name}</h3>
                  <p className="text-[10px] text-[var(--color-on-surface-variant)] mt-0.5">
                    {isTyreItemName(unitItem?.name)
                      ? 'Tyres sell from SCRAP only — pick the scrapped serial(s) this sale disposes of'
                      : `${rowUnitIds.length} unit(s) selected for this line — each serial sells ONE physical unit`}
                  </p>
                </div>
                <button type="button" onClick={() => { setUnitsPickerRow(null); setUnitsPickerQuery(''); }} className="p-2 text-[var(--color-outline)] rounded-full hover:bg-[var(--color-surface-container-high)]"><X className="w-4.5 h-4.5" /></button>
              </div>
              <div className="px-6 pt-4">
                <input
                  type="text"
                  autoFocus
                  placeholder="Search by serial, vehicle, location..."
                  value={unitsPickerQuery}
                  onChange={(e) => setUnitsPickerQuery(e.target.value)}
                  className="w-full px-4 py-2 bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)] rounded-full text-xs font-medium text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                />
              </div>
              <div className="p-6 overflow-y-auto space-y-1.5">
                {visible.length === 0 ? (
                  <p className="text-xs text-[var(--color-on-surface-variant)] text-center py-8">
                    No eligible units. {isTyreItemName(unitItem?.name)
                      ? 'No scrapped tyres to sell — mark tyre serial(s) as Scrap in the Tyre Management module first.'
                      : `Register units for ${unitItem?.name || 'this item'} in the Trackable inventory tab first.`}
                  </p>
                ) : (
                  visible.map((u) => {
                    const mine = mineSet.has(u.id);
                    const takenElsewhere = othersPicked.has(u.id);
                    return (
                      <button
                        key={u.id}
                        type="button"
                        disabled={takenElsewhere}
                        onClick={() => toggleRowUnit(unitsPickerRow, u.id)}
                        className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border text-left transition-colors ${
                          mine
                            ? 'border-[var(--color-primary)] bg-[var(--color-primary-container)]/40'
                            : takenElsewhere
                              ? 'border-[var(--color-outline-variant)] opacity-40 cursor-not-allowed'
                              : 'border-[var(--color-outline-variant)] hover:border-[var(--color-primary)]/50'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className={`w-4.5 h-4.5 rounded-full border flex items-center justify-center shrink-0 ${mine ? 'bg-[var(--color-primary)] border-[var(--color-primary)] text-[var(--color-on-primary)]' : 'border-[var(--color-outline)]'}`}>
                            {mine && <Check className="w-3 h-3" />}
                          </div>
                          <div className="min-w-0">
                            <p className="font-mono font-bold text-[var(--color-on-surface)] text-xs truncate">{u.serialNumber}</p>
                            <p className="text-[10px] text-[var(--color-on-surface-variant)] truncate">
                              {u.status === 'deployed' ? `In use${u.vehicleNo ? ` @ ${u.vehicleNo}` : ''}` : (u.locationName || 'In stock')}
                              {u.condition ? ` · ${u.condition}` : ''}
                            </p>
                          </div>
                        </div>
                        {takenElsewhere && <span className="text-[9px] font-bold uppercase text-[var(--color-error)] shrink-0">Picked on another line</span>}
                      </button>
                    );
                  })
                )}
              </div>
              <div className="px-6 py-4 border-t border-[var(--color-outline-variant)] bg-[var(--color-surface-container)] flex items-center justify-between">
                <span className="text-[10px] font-bold text-[var(--color-on-surface-variant)]">Sold units flip to "Sold" in the register once this document reaches a money stage.</span>
                <button
                  type="button"
                  onClick={() => { setUnitsPickerRow(null); setUnitsPickerQuery(''); }}
                  className="px-5 py-2 bg-[var(--color-primary)] text-[var(--color-on-primary)] rounded-full text-xs font-bold hover:opacity-95"
                >
                  Done ({rowUnitIds.length})
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* --- ORDER DETAIL VIEW MODAL --- */}
      {/* ORDER DETAILS MODAL — shared with the party statement (same modal,
          same issue/edit actions and document preview) */}
      <OrderDetailModal
        isOpen={isDetailOpen}
        onClose={() => setIsDetailOpen(false)}
        order={selectedOrder}
        parties={parties}
        items={items}
        settings={settings}
        onIssueStage={(order, stageType) => {
          if (order.type === 'purchase') {
            setPurchaseOpenStage(stageType as PurchaseStage);
            setPurchaseCreateStage('rfq');
            setEditingPurchaseOrder(order);
            setIsPurchaseModalOpen(true);
            setIsDetailOpen(false);
          } else {
            openIssueStageForm(order, stageType as SalesStage);
          }
        }}
        onEditOrder={(order, e) => {
          setIsDetailOpen(false);
          handleOpenEdit(order, e);
        }}
      />

      {/* --- COMMERCIAL DOCUMENT PREVIEW MODAL --- */}
      {/* Commercial-document preview (shared component) */}
      <OrderDocumentPreviewModal
        isOpen={isPreviewOpen}
        onClose={() => setIsPreviewOpen(false)}
        order={previewOrder}
        stage={previewStage}
        parties={parties}
        items={items}
        settings={settings}
      />

      {/* BULK CREATE: several independent sales documents in one grid —
          one row per document with its own type/date/items/settlement and
          a per-stage auto number. One onAddSale call is issued per row. */}
      <BulkSalesCreateModal
        // NON-RST SALES (2026-12-18): the open tab picks the grid's sale kind
        saleKind={salesPageTab === 'nonrst' ? 'nonrst' : 'rst'}
        isOpen={isBulkCreateOpen}
        onClose={() => setIsBulkCreateOpen(false)}
        parties={parties}
        items={items}
        locations={locations}
        settings={settings}
        existingNumbers={knownDocNumbers}
        onAddSale={onAddSale}
        onQuickCreateParty={onQuickCreateParty}
        onAutoPaymentIn={onAutoPaymentIn}
      />

      {/* Add Purchase 3-Stage Workflow Modal */}
      {isPurchaseModalOpen && (
        <AddPurchaseModal
          isOpen={isPurchaseModalOpen}
          onClose={() => {
            setIsPurchaseModalOpen(false);
            setEditingPurchaseOrder(null);
            setPurchaseCreateStage('rfq');
            setPurchaseOpenStage(undefined);
          }}
          existingOrder={editingPurchaseOrder}
          createStage={purchaseCreateStage}
          openStage={purchaseOpenStage}
          parties={parties}
          items={items}
          settings={settings}
          onAddPurchase={onAddPurchase}
          onUpdatePurchase={onUpdatePurchase}
          onAddPurchaseStage={onAddPurchaseStage}
          onCancelOrder={handleCancelPurchaseOrder}
        />
      )}

      {/* QUICK CREATE PARTY (2026-12-02) — minimal legal-name-only party
          creation straight from the sales form's party dropdown; the new
          party lands pre-selected in the form on success. Flags an
          exact-name duplicate instead of creating it. */}
      {isQuickPartyOpen && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-[var(--color-scrim)]/40 backdrop-blur-xs animate-in fade-in duration-200"
          onClick={(e) => { if (e.target === e.currentTarget) closeQuickParty(); }}
        >
          <div className="w-full max-w-md bg-[var(--color-surface-container-lowest)] rounded-[28px] border border-[var(--color-outline-variant)] shadow-2xl p-6">
            <h3 className="text-base font-bold text-[var(--color-on-surface)] flex items-center gap-2">
              <UserPlus className="w-5 h-5 text-[var(--color-primary)]" /> Create a new Party
            </h3>
            <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mt-4 mb-1">
              Party Legal Name
            </label>
            <input
              autoFocus
              value={quickPartyName}
              onChange={(e) => setQuickPartyName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !quickPartyFlag && quickPartyName.trim()) {
                  e.preventDefault();
                  handleQuickPartyConfirm();
                }
              }}
              placeholder="Registered legal name (e.g. M/s …)"
              className="w-full px-4 py-2.5 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-2xl text-xs font-medium text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
            />
            {quickPartyFlag && (
              <div className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-[var(--color-warning-container)] bg-[var(--color-surface-container)]/70 px-3 py-2">
                <p className="text-[11px]" style={{ color: 'var(--color-warning)' }}>
                  A party named <strong>{quickPartyFlag.name}</strong> already exists.
                </p>
                <button
                  type="button"
                  onClick={() => { setFormPartyId(quickPartyFlag.id); closeQuickParty(); }}
                  className="text-[11px] font-bold text-[var(--color-primary)] hover:opacity-80 shrink-0"
                >
                  Select it
                </button>
              </div>
            )}
            {quickPartyError && (
              <p className="text-[11px] text-[var(--color-error)] mt-2">{quickPartyError}</p>
            )}
            <div className="flex justify-end gap-2 mt-5">
              <button
                type="button"
                onClick={closeQuickParty}
                className="px-4 py-2 rounded-full text-xs font-semibold text-[var(--color-on-surface-variant)] hover:bg-[var(--color-surface-container-high)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!quickPartyName.trim() || Boolean(quickPartyFlag) || quickPartyBusy}
                onClick={handleQuickPartyConfirm}
                className="px-5 py-2 bg-[var(--color-primary)] text-[var(--color-on-primary)] text-xs font-bold rounded-full shadow-xs disabled:opacity-50"
              >
                {quickPartyBusy ? 'Creating…' : 'Create & Select'}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
