import {
  Party,
  Transaction,
  CompanySettings,
  Item,
  ItemCategory,
  ItemUnit,
  ItemLocation,
  ItemSubLocation,
  ItemIssue,
  ItemScrapEntry,
  BatchMix,
  InventoryUnit,
  InventoryUnitEvent,
  ProductionBatchRun,
  Order,
  Vehicle,
  Driver,
  TripSlip,
  VehicleEmiEntry,
  VehicleExpenseEntry,
  Employee,
  EmployeeAttendance,
  EmployeeLeave,
  EmployeePayment,
  EmployeeLedgerTransaction,
  CashBankAccount,
  InternalTransfer,
  AccountAdjustment,
  ItemStockAdjustment,
  Sale,
  SaleInvoice,
  AppDefault,
  Purchase,
  EvidenceFolder,
  EvidenceFile,
} from '../types';
import { api } from './api';

// ---------------------------------------------------------------------------
// PER-FEATURE LOADING MAPS
// ---------------------------------------------------------------------------

/** The 25 store collections, as addressable fetch targets. */
export type CollectionName =
  | 'parties' | 'transactions' | 'settings' | 'items' | 'categories' | 'units'
  | 'locations' | 'subLocations' | 'issues' | 'scraps' | 'productionBatches' | 'batchMixes' | 'inventoryUnits' | 'orders' | 'sales' | 'saleInvoices' | 'purchases'
  | 'vehicles' | 'drivers' | 'tripSlips' | 'employees' | 'attendance'
  | 'leaves' | 'employeePayments' | 'employeeLedgerTransactions' | 'accounts'
  | 'transfers' | 'adjustments'
  | 'stockAdjustments' | 'evidenceFolders' | 'evidenceFiles' | 'vehicleEmiEntries' | 'vehicleExpenses'
  | 'appDefaults';

export interface SidebarCounts {
  parties: number;
  items: number;
  sales: number;
  purchases: number;
  orders: number;
  accounts: number;
  employees: number;
}

// Boot lookups — the small master/lookup tables that global modals (Record
// Payment, New Voucher, PartyDetail), sidebar badges and cross-tab dropdowns
// read from ANY tab. Loaded once per sign-in. Heavy browsing data
// (transactions, sales, purchases, stock adjustments, attendance, ...) is
// deliberately NOT here — it is per-feature.
const BOOT_LOOKUPS: CollectionName[] = [
  'settings', 'parties', 'items', 'categories', 'units', 'locations', 'accounts',
  'orders', 'vehicles', 'drivers', 'tripSlips', 'vehicleEmiEntries', 'vehicleExpenses',
  // defaults (diesel_rate etc.) power pre-fills in any feature's forms
  'appDefaults',
];

// Collections touched by a sale/purchase write (they can mint or compensate
// journal + settlement vouchers, move party/account balances and stock).
// 'tripSlips' rides with the sale touch list: the server auto-derives /
// updates the dispatch trip slip on every sale create/edit
const SALE_TOUCH: CollectionName[] = ['sales', 'transactions', 'parties', 'accounts', 'items', 'tripSlips'];
// Consolidated invoice writes move the member sales orders (is_invoiced) +
// mint vouchers + party/account balances.
const SALE_INVOICE_TOUCH: CollectionName[] = ['saleInvoices', 'sales', 'transactions', 'parties', 'accounts', 'items'];
const PURCHASE_TOUCH: CollectionName[] = ['purchases', 'transactions', 'parties', 'accounts', 'items'];

// Sidebar tab → the heavy collections fetched on EVERY visit to that tab
// (lookup dependencies come from BOOT_LOOKUPS). Tab ids mirror the Sidebar's
// NavigationTab union without importing a component type into the service
// layer. users/settings/design tabs need nothing here.
const FEATURE_COLLECTIONS: Record<string, CollectionName[]> = {
  dashboard: ['transactions'],
  parties: ['parties', 'transactions', 'sales', 'saleInvoices', 'purchases', 'accounts'],
  // Employee ledger rows fetch TOO (2026-12-01): bank-linked reduce_balance /
  // direct transactions render in the account ledger — without this entry the
  // rows only appeared after visiting the Employees feature (its loadFeature
  // was the sole fetcher of the collection).
  // 'sales' (2026-12-18): a non-party receipt resolves its typed bill-to name
  // from its sale when the voucher carries no name snapshot.
  'cash-bank': ['accounts', 'transfers', 'adjustments', 'transactions', 'parties', 'sales', 'employeePayments', 'employeeLedgerTransactions'],
  // subLocations: read ONLY by Manage Locations (never by sales/purchases)
  items: ['items', 'categories', 'units', 'locations', 'subLocations', 'stockAdjustments', 'inventoryUnits'],
  // 'batchMixes' + 'productionBatches' ride with sales: the produce-direct
  // run toggle in the sale form resolves each line's recipe from this
  // snapshot — fetching them only on the Production tab left the sale order
  // page recipe-blind (and hid a sale's bound runs on edit).
  sales: ['sales', 'saleInvoices', 'purchases', 'transactions', 'accounts', 'batchMixes', 'productionBatches'],
  purchases: ['purchases', 'sales', 'transactions', 'accounts', 'batchMixes'],
  production: ['productionBatches', 'batchMixes', 'items'],
  // Tyre Management (own sidebar tab) builds the serial register from
  // inventoryUnits of tyre-named asset items — without this entry
  // loadFeature fetched NOTHING on first visit and the register stayed
  // empty until the user opened Inventory/Logistics once (2026-11-20).
  'tyre-management': ['inventoryUnits'],
  // drivers are employees with role 'driver' — loaded via 'employees'.
  logistics: [
    'vehicles', 'tripSlips', 'inventoryUnits', 'items', 'locations', 'employees', 'vehicleEmiEntries', 'vehicleExpenses',
    // The Trips table's SALE ORDER column + transport figures resolve from
    // the sales master (slip.saleId) — the fleet feature must carry it
    'sales',
  ],
  // attendance reads are date-scoped (daily sheet / register fetch their own
  // window); the ledger rows carry each employee's virtual account balance,
  // and accounts ride along — recording a bank-linked payout needs them.
  employees: ['employees', 'leaves', 'employeePayments', 'employeeLedgerTransactions', 'accounts'],
  evidence: ['evidenceFolders', 'evidenceFiles', 'parties'],
  // ISSUE tab (2026-12-16): the register + what the New Issue rows pick from.
  // 'scraps' (2026-12-17) is the virtual scrap location's register tab.
  issue: ['issues', 'scraps', 'items', 'locations', 'subLocations'],
};

// Collection → REST fetch. Both evidence members of one GET /documents/evidence
// call and `settings` (single record) are handled specially in loadCollections.
const COLLECTION_FETCHERS: Partial<Record<CollectionName, () => Promise<{ success: boolean; data?: unknown[] }>>> = {
  parties: () => api.getParties(),
  transactions: () => api.getTransactions(),
  items: () => api.getItems(),
  categories: () => api.getCategories(),
  units: () => api.getUnits(),
  locations: () => api.getLocations(),
  subLocations: () => api.getSubLocations(),
  issues: () => api.getIssues(),
  scraps: () => api.getScraps(),
  productionBatches: () => api.getBatches(),
  batchMixes: () => api.getBatchMixes(),
  inventoryUnits: () => api.getInventoryUnits(),
  orders: () => api.getOrders(),
  sales: () => api.getSales(),
  saleInvoices: () => api.getSaleInvoices(),
  purchases: () => api.getPurchases(),
  vehicles: () => api.getVehicles(),
  appDefaults: () => api.getAppDefaults(),
  drivers: () => api.getDrivers(),
  tripSlips: () => api.getTripSlips(),
  vehicleEmiEntries: () => api.getVehicleEmiEntries(),
  vehicleExpenses: () => api.getVehicleExpenses(),
  employees: () => api.getEmployees(),
  attendance: () => api.getAttendance(),
  leaves: () => api.getLeaves(),
  employeePayments: () => api.getEmployeePayments(),
  employeeLedgerTransactions: () => api.getEmployeeLedgerTransactions(),
  accounts: () => api.getAccounts(),
  transfers: () => api.getTransfers(),
  adjustments: () => api.getAdjustments(),
  stockAdjustments: () => api.getStockAdjustments(),
};

const DEFAULT_CLEAN_SETTINGS: CompanySettings = {
  companyName: 'Operations Enterprise Ltd.',
  tradeName: 'Operations & Materials Plant',
  tagline: 'Operations Management System',
  gstin: '',
  pan: '',
  cin: '',
  registeredAddress: {
    street: '',
    city: '',
    state: '',
    stateCode: '',
    pincode: '',
  },
  phone: '',
  email: '',
  website: '',
  currency: {
    code: 'INR',
    symbol: '₹',
    name: 'Indian Rupee',
    format: 'indian',
  },
  defaultPaymentTermsDays: 30,
  prefixes: {
    salesInvoice: 'INV-26/',
    purchaseBill: 'PUR-26/',
    dispatchChallan: 'DC-26/',
    paymentReceipt: 'RCPT-26/',
  },
  themeColor: 'amber',
  authorizedSignatoryName: '',
  authorizedSignatoryDesignation: '',
  invoiceNotes: '',
};

/**
 * Authoritative Cloud Data Store
 * Directly connects all frontend modules to the backend REST API and Azure MySQL Flexible Server.
 * All local DB, browser localStorage persistence, and mock seed layers are completely decommissioned.
 */
class CloudStore {
  private parties: Party[] = [];
  private transactions: Transaction[] = [];
  private settings: CompanySettings = { ...DEFAULT_CLEAN_SETTINGS };
  private items: Item[] = [];
  private categories: ItemCategory[] = [];
  private units: ItemUnit[] = [];
  private locations: ItemLocation[] = [];
  private subLocations: ItemSubLocation[] = [];
  private issues: ItemIssue[] = [];
  private scraps: ItemScrapEntry[] = [];
  private productionBatches: ProductionBatchRun[] = [];
  private batchMixes: BatchMix[] = [];
  private inventoryUnits: InventoryUnit[] = [];
  private orders: Order[] = []; // legacy rows (retired table) — read-only
  private sales: Sale[] = [];
  private saleInvoices: SaleInvoice[] = [];
  private purchases: Purchase[] = [];
  private vehicles: Vehicle[] = [];
  private drivers: Driver[] = [];
  private tripSlips: TripSlip[] = [];
  private vehicleEmiEntries: VehicleEmiEntry[] = [];
  private vehicleExpenses: VehicleExpenseEntry[] = [];
  private employees: Employee[] = [];
  private attendance: EmployeeAttendance[] = [];
  private leaves: EmployeeLeave[] = [];
  private employeePayments: EmployeePayment[] = [];
  private employeeLedgerTransactions: EmployeeLedgerTransaction[] = [];
  private accounts: CashBankAccount[] = [];
  private transfers: InternalTransfer[] = [];
  private adjustments: AccountAdjustment[] = [];
  private stockAdjustments: ItemStockAdjustment[] = [];
  private evidenceFolders: EvidenceFolder[] = [];
  private evidenceFiles: EvidenceFile[] = [];
  private appDefaults: AppDefault[] = [];

  private listeners: Set<() => void> = new Set();
  private isServerOnline = true;
  private lastSyncTime = '';
  private syncInProgress = false;
  private pendingSyncFresh = false;

  constructor() {
    if (typeof window !== 'undefined') {
      setTimeout(() => {
        this.loadSettingsOnly();
      }, 50);
    }
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify() {
    this.listeners.forEach((fn) => {
      try {
        fn();
      } catch (err) {
        console.error('[CloudStore] Listener notify error:', err);
      }
    });
  }

  /**
   * Hydrates state directly from the authoritative Cloud REST API.
   */
  public async syncWithServer(fresh = false): Promise<boolean> {
    if (typeof window === 'undefined') return false;
    if (this.syncInProgress) {
      this.pendingSyncFresh = this.pendingSyncFresh || fresh;
      return false;
    }
    this.syncInProgress = true;
    try {
      const res = await api.syncAll(fresh);
      if (res && res.success && res.data) {
        const d = res.data;
        if (d.parties) this.parties = d.parties;
        if (d.transactions) {
          // NON-PARTY receipts (2026-12-18) carry partyId NULL by design (the
          // money settled straight into the account) — they stay visible; only
          // an unknown NON-NULL party id filters out.
          const validPartyIds = new Set((this.parties || []).map((p) => p.id));
          this.transactions = d.transactions.filter((t) => !t.partyId || validPartyIds.has(t.partyId));
        }
        if (d.settings) this.settings = d.settings;
        if (d.items) this.items = d.items;
        if (d.categories) this.categories = d.categories;
        if (d.units) this.units = d.units;
        if (d.locations) this.locations = d.locations;
        if (d.productionBatches) this.productionBatches = d.productionBatches;
        if (d.batchMixes) this.batchMixes = d.batchMixes;
        if (d.inventoryUnits) this.inventoryUnits = d.inventoryUnits;
        if (d.orders) this.orders = d.orders;
        if (d.sales) this.sales = d.sales;
        if (d.salesInvoices) this.saleInvoices = d.salesInvoices;
        if (d.appDefaults) this.appDefaults = d.appDefaults;
        if (d.purchases) this.purchases = d.purchases;
        if (d.vehicles) this.vehicles = d.vehicles;
        if (d.drivers) this.drivers = d.drivers;
        if (d.tripSlips) this.tripSlips = d.tripSlips;
        if (d.employees) this.employees = d.employees;
        if (d.attendance) this.attendance = d.attendance;
        if (d.leaves) this.leaves = d.leaves;
        if (d.employeePayments) this.employeePayments = d.employeePayments;
        if (d.employeeLedgerTransactions) this.employeeLedgerTransactions = d.employeeLedgerTransactions;
        if (d.accounts) this.accounts = d.accounts;
        if (d.transfers) this.transfers = d.transfers;
        if (d.adjustments) this.adjustments = d.adjustments;
        if (d.stockAdjustments) this.stockAdjustments = d.stockAdjustments;
        if (d.evidenceFolders) this.evidenceFolders = d.evidenceFolders;
        if (d.evidenceFiles) this.evidenceFiles = d.evidenceFiles;

        this.isServerOnline = true;
        this.lastSyncTime = new Date().toLocaleTimeString();
        this.notify();
        return true;
      }
      return false;
    } catch (e) {
      console.warn('[CloudStore] Cloud sync failed:', e);
      this.isServerOnline = false;
      return false;
    } finally {
      this.syncInProgress = false;
      if (this.pendingSyncFresh) {
        const nextFresh = this.pendingSyncFresh;
        this.pendingSyncFresh = false;
        setTimeout(() => {
          this.syncWithServer(nextFresh);
        }, 50);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // PER-FEATURE LOADING
  // ---------------------------------------------------------------------------
  // The app no longer rides one monolithic snapshot for every tab. Each sidebar
  // tab fetches only the collections it consumes (loadFeature), global modal /
  // dropdown dependencies load once at sign-in (BOOT_LOOKUPS), and mutations
  // refresh only the collections they actually affect (targeted
  // loadCollections calls at each write site). syncWithServer remains ONLY for
  // the explicit full-refetch affordances (BackendStatusModal "Sync Now",
  // backup restore). No view code changed — collections still land in this
  // store and reach views through the same useDatabase() getters.
  private featureLoading = false;
  private counts: SidebarCounts | null = null;

  /**
   * Fetches the given collections from their per-entity endpoints and assigns
   * them. Assignment order matters: parties MUST land before transactions so
   * the valid-party filter (getTransactions) sees the party list. Every other
   * collection is authoritative per-entity data — an empty [] overwrites what
   * was locally held, unlike syncWithServer's keep-if-absent semantics.
   */
  public async loadCollections(names: CollectionName[]): Promise<void> {
    if (typeof window === 'undefined' || names.length === 0) return;
    const unique = Array.from(new Set(names));
    this.featureLoading = true;
    this.notify();
    try {
      const arrayNames = unique.filter(
        (n) => n !== 'settings' && n !== 'evidenceFolders' && n !== 'evidenceFiles'
      );
      const settled = await Promise.all(
        arrayNames.map(async (name) => [name, await COLLECTION_FETCHERS[name]!().catch(() => null)] as const)
      );

      const loaded: Partial<Record<CollectionName, unknown[]>> = {};
      let anySuccess = false;
      for (const [name, res] of settled) {
        if (res && res.success && Array.isArray(res.data)) {
          loaded[name] = res.data;
          anySuccess = true;
        }
      }

      if (unique.includes('evidenceFolders') || unique.includes('evidenceFiles')) {
        const ev = await api.getEvidence().catch(() => null);
        if (ev && ev.success && ev.data) {
          if (unique.includes('evidenceFolders')) this.evidenceFolders = ev.data.evidenceFolders || [];
          if (unique.includes('evidenceFiles')) this.evidenceFiles = ev.data.evidenceFiles || [];
          anySuccess = true;
        }
      }

      // parties first, so the transaction filter below runs against the fresh set
      if (loaded.parties) this.parties = loaded.parties as Party[];
      if (loaded.orders) this.orders = loaded.orders as Order[];
      if (loaded.transactions) {
        // Filter by valid parties ONLY when the party list is already known
        // (fresh in this load, or previously loaded). Until then keep every
        // row — the server JOINs party names itself, so worst case the filter
        // is a client-side refinement, never a correctness requirement.
        // NON-PARTY receipts (2026-12-18) carry partyId NULL by design (the
        // money settled straight into the account) — they stay visible.
        const guardTransactions = Boolean(loaded.parties) || this.parties.length > 0;
        if (guardTransactions) {
          const validPartyIds = new Set(this.parties.map((p) => p.id));
          this.transactions = (loaded.transactions as Transaction[]).filter((t) => !t.partyId || validPartyIds.has(t.partyId));
        } else {
          this.transactions = loaded.transactions as Transaction[];
        }
      }
      if (loaded.items) this.items = loaded.items as Item[];
      if (loaded.categories) this.categories = loaded.categories as ItemCategory[];
      if (loaded.units) this.units = loaded.units as ItemUnit[];
      if (loaded.locations) this.locations = loaded.locations as ItemLocation[];
      if (loaded.subLocations) this.subLocations = loaded.subLocations as ItemSubLocation[];
      if (loaded.issues) this.issues = loaded.issues as ItemIssue[];
      if (loaded.scraps) this.scraps = loaded.scraps as ItemScrapEntry[];
      if (loaded.productionBatches) this.productionBatches = loaded.productionBatches as ProductionBatchRun[];
      if (loaded.batchMixes) this.batchMixes = loaded.batchMixes as BatchMix[];
      if (loaded.inventoryUnits) this.inventoryUnits = loaded.inventoryUnits as InventoryUnit[];
      if (loaded.sales) this.sales = loaded.sales as Sale[];
      if (loaded.saleInvoices) this.saleInvoices = loaded.saleInvoices as SaleInvoice[];
      if (loaded.appDefaults) this.appDefaults = loaded.appDefaults as AppDefault[];
      if (loaded.purchases) this.purchases = loaded.purchases as Purchase[];
      if (loaded.vehicles) this.vehicles = loaded.vehicles as Vehicle[];
      if (loaded.drivers) this.drivers = loaded.drivers as Driver[];
      if (loaded.tripSlips) this.tripSlips = loaded.tripSlips as TripSlip[];
      if (loaded.vehicleEmiEntries) this.vehicleEmiEntries = loaded.vehicleEmiEntries as VehicleEmiEntry[];
      if (loaded.vehicleExpenses) this.vehicleExpenses = loaded.vehicleExpenses as VehicleExpenseEntry[];
      if (loaded.employees) this.employees = loaded.employees as Employee[];
      if (loaded.attendance) this.attendance = loaded.attendance as EmployeeAttendance[];
      if (loaded.leaves) this.leaves = loaded.leaves as EmployeeLeave[];
      if (loaded.employeePayments) this.employeePayments = loaded.employeePayments as EmployeePayment[];
      if (loaded.employeeLedgerTransactions) this.employeeLedgerTransactions = loaded.employeeLedgerTransactions as EmployeeLedgerTransaction[];
      if (loaded.accounts) this.accounts = loaded.accounts as CashBankAccount[];
      if (loaded.transfers) this.transfers = loaded.transfers as InternalTransfer[];
      if (loaded.adjustments) this.adjustments = loaded.adjustments as AccountAdjustment[];
      if (loaded.stockAdjustments) this.stockAdjustments = loaded.stockAdjustments as ItemStockAdjustment[];
      if (loaded.evidenceFolders) this.evidenceFolders = loaded.evidenceFolders as EvidenceFolder[];
      if (loaded.evidenceFiles) this.evidenceFiles = loaded.evidenceFiles as EvidenceFile[];

      const settingsRes = unique.includes('settings') ? await api.getSettings().catch(() => null) : null;
      if (settingsRes && settingsRes.success) {
        this.settings = settingsRes.data;
        anySuccess = true;
      }

      this.isServerOnline = anySuccess;
      this.lastSyncTime = new Date().toLocaleTimeString();
    } catch (err) {
      console.warn('[CloudStore] Per-feature load failed:', err);
      this.isServerOnline = false;
    } finally {
      this.featureLoading = false;
      this.notify();
    }
  }

  /** Fetches only the tab's own (heavy) collections on each sidebar visit. */
  public async loadFeature(tab: string): Promise<void> {
    const names = FEATURE_COLLECTIONS[tab] || [];
    await this.loadCollections(names);
  }

  /**
   * One boot batch per sign-in: the small master/lookup tables that global
   * modals, dropdowns and name-resolution read from ANY tab, plus sidebar
   * counts. Heavy per-feature data is deliberately NOT here.
   */
  public async loadBootLookups(): Promise<void> {
    await this.loadCollections(BOOT_LOOKUPS);
    await this.refreshCounts();
  }

  /** Pre-login hydration: branding settings only (previously the tiered /api/sync). */
  public async loadSettingsOnly(): Promise<void> {
    try {
      const res = await api.getSettings();
      if (res && res.success) {
        this.settings = res.data;
        this.isServerOnline = true;
        this.lastSyncTime = new Date().toLocaleTimeString();
      } else {
        this.isServerOnline = false;
      }
    } catch {
      this.isServerOnline = false;
    }
    this.notify();
  }

  public async refreshCounts(): Promise<void> {
    try {
      const res = await api.getCounts();
      if (res && res.success && res.data) {
        this.counts = {
          parties: Number(res.data.parties ?? this.parties.length),
          items: Number(res.data.items ?? this.items.length),
          sales: Number(res.data.sales ?? this.sales.length),
          purchases: Number(res.data.purchases ?? this.purchases.length),
          orders: Number(res.data.orders ?? this.orders.length),
          accounts: Number(res.data.accounts ?? this.accounts.length),
          employees: Number(res.data.employees ?? this.employees.length),
        };
      }
    } catch (err) {
      console.warn('[CloudStore] Counts fetch failed:', err);
    }
    this.notify();
  }

  public getCounts(): SidebarCounts | null {
    return this.counts ? { ...this.counts } : null;
  }

  public isFeatureLoading(): boolean {
    return this.featureLoading;
  }

  /**
   * Targeted post-mutation refresh — the per-feature replacement for the old
   * post-write full snapshot. Refreshes only the collections the write can
   * affect (plus sidebar counts where they can move). Fire-and-forget,
   * matching the previous syncWithServer call-shape.
   */
  private refreshAfter(names: CollectionName[], withCounts = true): void {
    this.loadCollections(names);
    if (withCounts) this.refreshCounts();
  }

  // --- GETTERS ---
  public getParties(): Party[] { return [...this.parties]; }
  public getPartyById(id: string): Party | undefined { return this.parties.find((p) => p.id === id); }
  public getTransactions(): Transaction[] {
    // NON-PARTY vouchers (2026-12-18): a non-party sale's receipt carries NO
    // party (the money settles straight into its bank account) — it must stay
    // visible to Cash & Bank; only a real, unknown party id filters out.
    const validPartyIds = new Set(this.parties.map((p) => p.id));
    return this.transactions.filter((t) => !t.partyId || validPartyIds.has(t.partyId));
  }
  public getSettings(): CompanySettings { return { ...this.settings }; }
  public getItems(): Item[] { return [...this.items]; }
  public getCategories(): ItemCategory[] { return [...this.categories]; }
  public getUnits(): ItemUnit[] { return [...this.units]; }
  public getLocations(): ItemLocation[] { return [...this.locations]; }
  public getSubLocations(): ItemSubLocation[] { return [...this.subLocations]; }
  public getIssues(): ItemIssue[] { return [...this.issues]; }
  /** The virtual scrap location's register (2026-12-17). */
  public getScraps(): ItemScrapEntry[] { return [...this.scraps]; }
  public getProductionBatches(): ProductionBatchRun[] { return [...this.productionBatches]; }
  public getBatchMixes(): BatchMix[] { return [...this.batchMixes]; }
  /** @deprecated legacy `orders` rows (retired table) — read-only */
  public getOrders(): Order[] { return [...this.orders]; }

  /** @deprecated legacy `orders` are retired writers; this only patches the
   *  in-memory legacy mirror (e.g. logistics vehicle sync on old rows). */
  public updateLegacyOrder(id: string, updates: Partial<Order>): Order | null {
    let updated: Order | null = null;
    this.orders = this.orders.map((o) => {
      if (o.id === id) {
        updated = { ...o, ...updates };
        return updated;
      }
      return o;
    });
    if (updated) this.notify();
    return updated;
  }
  public getSales(): Sale[] { return [...this.sales]; }
  /** Next RST serial — the Add-Sale form's prefill asks the minting server. */
  public async getNextRst(): Promise<string | null> {
    try {
      const res = await api.getNextRst();
      return res && res.success ? res.data : null;
    } catch {
      return null;
    }
  }
  public getSaleInvoices(): SaleInvoice[] { return [...this.saleInvoices]; }
  public getSaleInvoiceById(id: string): SaleInvoice | undefined { return this.saleInvoices.find((i) => i.id === id); }
  public getPurchaseById(id: string) { return this.purchases.find((p) => p.id === id); }
  public getSaleById(id: string) { return this.sales.find((s) => s.id === id); }
  public getPurchases(): Purchase[] { return [...this.purchases]; }
  public getVehicles(): Vehicle[] { return [...this.vehicles]; }
  public getDrivers(): Driver[] { return [...this.drivers]; }
  public getTripSlips(): TripSlip[] { return [...this.tripSlips]; }
  public getVehicleEmiEntries(vehicleId?: string): VehicleEmiEntry[] {
    return vehicleId ? this.vehicleEmiEntries.filter((e) => e.vehicleId === vehicleId) : [...this.vehicleEmiEntries];
  }
  public getEmployees(): Employee[] { return [...this.employees]; }
  public getAttendance(): EmployeeAttendance[] { return [...this.attendance]; }
  public getLeaves(): EmployeeLeave[] { return [...this.leaves]; }
  public getEmployeePayments(): EmployeePayment[] { return [...this.employeePayments]; }
  public getEmployeeLedgerTransactions(): EmployeeLedgerTransaction[] { return [...this.employeeLedgerTransactions]; }
  public getAccounts(): CashBankAccount[] { return [...this.accounts]; }
  public getTransfers(): InternalTransfer[] { return [...this.transfers]; }
  public getAdjustments(): AccountAdjustment[] { return [...this.adjustments]; }
  public getStockAdjustments(): ItemStockAdjustment[] { return [...this.stockAdjustments]; }
  public getEvidenceFolders(): EvidenceFolder[] { return [...this.evidenceFolders]; }
  public getEvidenceFiles(): EvidenceFile[] { return [...this.evidenceFiles]; }
  public getAppDefaults(): AppDefault[] { return [...this.appDefaults]; }
  /** One default's value ('99.8' for diesel_rate, etc.) — undefined when unset */
  public getAppDefault(key: string): string | undefined {
    return this.appDefaults.find((d) => d.key === key)?.value;
  }

  /** Upsert one default (Settings gate server-side); optimistic + swap. */
  public setAppDefault(key: string, value: string): AppDefault {
    const now = new Date().toISOString();
    const optimistic: AppDefault = { key, value, updatedAt: now };
    this.appDefaults = this.appDefaults.some((d) => d.key === key)
      ? this.appDefaults.map((d) => (d.key === key ? optimistic : d))
      : [...this.appDefaults, optimistic];
    this.notify();
    api
      .upsertAppDefault(key, value)
      // diesel_rate re-prices the diesel item(=s) procured cost server-side —
      // refresh items too so every catalog price display follows immediately.
      .then(() => this.refreshAfter(key === 'diesel_rate' ? ['appDefaults', 'items'] : ['appDefaults'], false))
      .catch((err) => {
        console.error('[CloudStore] setAppDefault cloud error:', err);
        this.refreshAfter(['appDefaults'], false);
      });
    return optimistic;
  }
  public isBackendOnline(): boolean { return this.isServerOnline; }
  public getLastSyncTime(): string { return this.lastSyncTime; }
  public isSyncing(): boolean { return this.syncInProgress; }

  // --- MUTATIONS: DIRECT CLOUD REST OPERATIONS ---

  // Parties
  public addParty(partyData: Omit<Party, 'id' | 'currentBalance' | 'createdAt' | 'updatedAt'>): Party {
    // documentIds ride the create payload (staged documents — the server links
    // them once the authoritative party id is minted) but are NEVER stored on
    // the optimistic local party row.
    const { documentIds, ...storedPartyData } = partyData as typeof partyData & { documentIds?: string[] };
    const newParty: Party = {
      ...storedPartyData,
      id: `pty-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      currentBalance: partyData.openingBalance ? (partyData.openingBalanceType === 'to_receive' ? partyData.openingBalance : -partyData.openingBalance) : 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.parties.unshift(newParty);
    this.notify();
    // Capture the SERVER-minted party (authoritative ID) — the optimistic ID
    // is only a placeholder and would orphan follow-up edits before resync.
    api
      .createParty(partyData)
      .then((res) => {
        const created = res?.data;
        if (created?.id) {
          this.parties = this.parties.map((p) =>
            p.id === newParty.id ? { ...created } : p
          );
          this.notify();
        }
      })
      // Refresh AFTER adoption, so a post-POST list response can never race in
      // front of the server-minted record and wipe it.
      .then(() => this.refreshAfter(['parties']))
      .catch((err) => console.error('[CloudStore] addParty cloud error:', err));
    return newParty;
  }

  public addPartiesBulk(partiesData: Array<Omit<Party, 'id' | 'currentBalance' | 'createdAt' | 'updatedAt'>>): Party[] {
    const created: Party[] = partiesData.map((p, idx) => ({
      ...p,
      id: `pty-${Date.now()}-${idx}-${Math.random().toString(36).substr(2, 4)}`,
      currentBalance: p.openingBalance ? (p.openingBalanceType === 'to_receive' ? p.openingBalance : -p.openingBalance) : 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }));
    this.parties = [...created, ...this.parties];
    this.notify();
    Promise.all(
      partiesData.map((p, idx) =>
        // Capture each server-minted party and swap the optimistic record by
        // index (created[idx] corresponds to partiesData[idx]).
        api
          .createParty(p)
          .then((res) => {
            const srv = res?.data;
            if (srv?.id) {
              this.parties = this.parties.map((q) =>
                q.id === created[idx]?.id ? { ...srv } : q
              );
              this.notify();
            }
          })
          .catch((err) => console.error('[CloudStore] addPartiesBulk cloud error:', err))
      )
      // ONE authoritative refresh after every row is registered — never before,
      // or a pre-POST list response would wipe the adopted rows.
    ).then(() => this.refreshAfter(['parties']));
    return created;
  }

  public updateParty(id: string, updates: Partial<Party>): Party | null {
    let updated: Party | null = null;
    this.parties = this.parties.map((p) => {
      if (p.id === id) {
        updated = { ...p, ...updates, updatedAt: new Date().toISOString() };
        return updated;
      }
      return p;
    });
    if (updated) {
      this.notify();
      api.updateParty(id, updates).then(() => this.refreshAfter(['parties'], false)).catch((err) => console.error('[CloudStore] updateParty cloud error:', err));
    }
    return updated;
  }

  public deleteParty(id: string): boolean {
    const exists = this.parties.some((p) => p.id === id);
    if (exists) {
      this.parties = this.parties.filter((p) => p.id !== id);
      this.transactions = this.transactions.filter((t) => t.partyId !== id);
      this.notify();
      // The server also removes the party's vouchers (server-side sweep that
      // touches account balances) — refresh transactions + accounts too.
      api.deleteParty(id).then(() => this.refreshAfter(['parties', 'transactions', 'accounts'])).catch((err) => console.error('[CloudStore] deleteParty cloud error:', err));
      return true;
    }
    return false;
  }

  // Transactions
  public addTransaction(txData: Omit<Transaction, 'id' | 'createdAt'>): Transaction {
    const newTx: Transaction = {
      ...txData,
      id: `txn-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      createdAt: new Date().toISOString(),
    };
    this.transactions.unshift(newTx);
    // Adjust party balance in memory
    const party = this.parties.find((p) => p.id === txData.partyId);
    if (party) {
      let delta = 0;
      if (txData.type === 'sale_invoice') delta = txData.amount;
      else if (txData.type === 'purchase_bill') delta = -txData.amount;
      else if (txData.type === 'payment_in') delta = -txData.amount;
      else if (txData.type === 'payment_out') delta = txData.amount;
      party.currentBalance = (party.currentBalance || 0) + delta;
    }
    this.notify();
    api.createTransaction(txData).then(() => this.refreshAfter(['parties', 'transactions', 'accounts'])).catch((err) => console.error('[CloudStore] addTransaction cloud error:', err));
    return newTx;
  }

  // Settings
  public updateSettings(newSettings: Partial<CompanySettings>): CompanySettings {
    this.settings = { ...this.settings, ...newSettings };
    this.notify();
    api.updateSettings(newSettings).then(() => this.refreshAfter(['settings'], false)).catch((err) => console.error('[CloudStore] updateSettings cloud error:', err));
    return this.settings;
  }

  // Items & Products

  /**
   * Strip anything that cannot survive JSON.stringify — DOM nodes (React
   * fibers make them circular), functions, Dates → ISO — from a mutation
   * payload BEFORE it reaches the API. A circular-JSON throw inside the
   * fetch would leave the optimistic row unsynced and only surface as an
   * opaque alert; with this, the payload is always serializable and any
   * dropped keys are logged for diagnosis.
   */
  private sanitizeForApi<T>(payload: T, label: string): T {
    const nodeProto: any = typeof Node !== 'undefined' ? Node : undefined;
    const dropped: string[] = [];
    const seen = new WeakSet<object>();
    const walk = (v: any, path: string): any => {
      const t = typeof v;
      if (v === null) return null;
      if (t === 'string' || t === 'number' || t === 'boolean') return v;
      if (t === 'undefined' || t === 'function' || t === 'bigint' || t === 'symbol') return undefined;
      if (nodeProto && v instanceof nodeProto) { dropped.push(path); return undefined; }
      if (v instanceof Date) return v.toISOString();
      if (Array.isArray(v)) {
        return v.map((x, i) => walk(x, `${path}[${i}]`)).filter((x) => x !== undefined);
      }
      if (t === 'object') {
        if (seen.has(v)) { dropped.push(`${path} (cycle)`); return undefined; }
        seen.add(v);
        const out: any = {};
        for (const k of Object.keys(v)) {
          const nv = walk(v[k], `${path}.${k}`);
          if (nv !== undefined) out[k] = nv;
        }
        return out;
      }
      return undefined;
    };
    const clean = walk(payload, label);
    if (dropped.length > 0) {
      console.warn(`[CloudStore] ${label}: dropped non-serializable keys from the API payload:`, dropped);
    }
    return clean;
  }

  public addItem(itemData: Partial<Item>): Item {
    // documentIds ride the create payload (staged documents — the server links
    // them once the authoritative item id is minted) but are NEVER stored on
    // the optimistic local item row.
    const { documentIds, ...storedItemData } = itemData as typeof itemData & { documentIds?: string[] };
    const newItem: Item = {
      id: `itm-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      name: storedItemData.name || '',
      code: storedItemData.code || '',
      type: storedItemData.type || 'product',
      categoryId: storedItemData.categoryId || '',
      categoryName: storedItemData.categoryName || '',
      unit: storedItemData.unit || 'MT',
      hsnSacCode: storedItemData.hsnSacCode || '',
      taxRateGst: storedItemData.taxRateGst ?? 18,
      salePrice: storedItemData.salePrice || 0,
      purchasePrice: storedItemData.purchasePrice || 0,
      isActive: storedItemData.isActive ?? true,
      currentStock: storedItemData.currentStock || 0,
      minStockLevel: storedItemData.minStockLevel || 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...storedItemData,
    } as Item;
    this.items.unshift(newItem);
    this.notify();
    // Adopt the SERVER-minted item (authoritative id) — an immediate edit
    // without a refresh must never target the optimistic placeholder id.
    api
      .createItem(this.sanitizeForApi(itemData, 'addItem'))
      .then((res) => {
        const created = res?.data;
        if (created?.id) {
          this.items = this.items.map((it) => (it.id === newItem.id ? { ...created } : it));
          this.notify();
        }
      })
      // AFTER adoption (same no-race rule as addParty)
      .then(() => this.refreshAfter(['items']))
      .catch((err) => {
        // The create never landed: drop the optimistic placeholder instead of
        // leaving a PHANTOM row whose client id no server row will ever know.
        console.error('[CloudStore] addItem cloud error:', err);
        this.items = this.items.filter((it) => it.id !== newItem.id);
        this.notify();
        this.loadCollections(['items']);
        setTimeout(() => alert(`Failed to save the item: ${err?.message || 'server error'}`), 0);
      });
    return newItem;
  }

  public updateItem(id: string, updates: Partial<Item>): Item | null {
    let updated: Item | null = null;
    this.items = this.items.map((it) => {
      if (it.id === id) {
        updated = { ...it, ...updates, updatedAt: new Date().toISOString() };
        return updated;
      }
      return it;
    });
    if (updated) {
      this.notify();
      // Item hydrations (categoryName, stock valuation) resolve via JOINs —
      // refresh the collection after the edit so display fields follow.
      api.updateItem(id, this.sanitizeForApi(updates, 'updateItem')).then(() => this.refreshAfter(['items'], false)).catch((err) => console.error('[CloudStore] updateItem cloud error:', err));
    }
    return updated;
  }

  // PURCHASE ON SALE (2026-12-18): the item-profile toggle + its vendor config
  // write AWAIT the server so the form surfaces the validation refusals
  // (products only; the vendor + price config is complete before it enables)
  // — fire-and-forget updateItem would swallow them into the console.
  // The PUT response is the STORED row WITHOUT its read-time view fields (the
  // FIFO movements ledger + stock valuation hydrate at read time, and
  // serverDb.updateItem never persists them on the row) — swapping the item
  // with it blanked the profile's Movements ledger until the next manual
  // sync. Overlay the saved config fields ON the live hydrated row instead,
  // then re-read the item collection exactly like every other edit.
  public async saveItemPurchaseOnSale(id: string, updates: Partial<Item>): Promise<Item> {
    const res = await api.updateItem(id, this.sanitizeForApi(updates, 'updateItem'));
    const saved = res?.data;
    if (!saved?.id) throw new Error('The purchase-on-sale setting could not be saved.');
    this.items = this.items.map((it) => {
      if (it.id !== id) return it;
      return {
        ...saved,
        // Hydrated/derived view fields the stored row never carries — keep the
        // live row's ledger + location buckets + valuation until the re-read
        // below lands with the authoritative hydrated snapshot.
        movements: it.movements,
        locations: it.locations,
        stockLocation: it.stockLocation,
        stockLocations: it.stockLocations,
        stockValue: it.stockValue,
        valuationRate: it.valuationRate,
        lastStockUpdate: it.lastStockUpdate,
        unit: it.unit ?? saved.unit,
      };
    });
    this.notify();
    // Authoritative re-read: the GET response hydrates movements + valuation.
    this.refreshAfter(['items'], false);
    return saved;
  }

  public deleteItem(id: string): boolean {
    const exists = this.items.some((i) => i.id === id);
    if (exists) {
      this.items = this.items.filter((i) => i.id !== id);
      this.notify();
      api.deleteItem(id).then(() => this.refreshAfter(['items'])).catch((err) => console.error('[CloudStore] deleteItem cloud error:', err));
      return true;
    }
    return false;
  }

  // Categories
  public addCategory(cat: Partial<ItemCategory>): ItemCategory {
    const newCat: ItemCategory = {
      id: `cat-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      name: cat.name || '',
      description: cat.description || '',
      type: cat.type || 'product',
      color: cat.color || 'blue',
      createdAt: new Date().toISOString(),
      ...cat,
    };
    this.categories.push(newCat);
    this.notify();
    // Adopt the SERVER-minted category (authoritative id) — items immediately
    // referencing this category must never keep the optimistic placeholder id.
    // The server creator honors a supplied id (createCategory's contract), so
    // the optimistic id rides the payload — client & server agree instantly.
    api
      .createCategory(newCat)
      .then((res) => {
        const created = res?.data;
        if (created?.id) {
          this.categories = this.categories.map((c) => (c.id === newCat.id ? { ...created } : c));
          this.notify();
        }
      })
      .catch((err) => console.error('[CloudStore] addCategory cloud error:', err));
    return newCat;
  }

  public updateCategory(id: string, updates: Partial<ItemCategory>): ItemCategory | null {
    let updated: ItemCategory | null = null;
    this.categories = this.categories.map((c) => {
      if (c.id === id) {
        updated = { ...c, ...updates };
        return updated;
      }
      return c;
    });
    if (updated) {
      this.notify();
      api.updateCategory(id, updates).then(() => this.refreshAfter(['categories', 'items'], false)).catch((err) => console.error('[CloudStore] updateCategory cloud error:', err));
    }
    return updated;
  }

  public deleteCategory(id: string): boolean {
    const exists = this.categories.some((c) => c.id === id);
    if (exists) {
      this.categories = this.categories.filter((c) => c.id !== id);
      this.notify();
      api.deleteCategory(id).then(() => this.refreshAfter(['categories', 'items'], false)).catch((err) => console.error('[CloudStore] deleteCategory cloud error:', err));
      return true;
    }
    return false;
  }

  // Units
  public addUnit(unit: Partial<ItemUnit>): ItemUnit {
    const newUnit: ItemUnit = {
      id: `u-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      code: unit.code || '',
      name: unit.name || '',
      allowDecimal: unit.allowDecimal ?? true,
      isStandard: unit.isStandard ?? false,
      ...unit,
    };
    this.units.push(newUnit);
    this.notify();
    // Adopt the SERVER-minted unit (authoritative id) — swap out the placeholder.
    // The server creator honors a supplied id, so it rides the payload.
    api
      .createUnit(newUnit)
      .then((res) => {
        const created = res?.data;
        if (created?.id) {
          this.units = this.units.map((u) => (u.id === newUnit.id ? { ...created } : u));
          this.notify();
        }
      })
      .catch((err) => console.error('[CloudStore] addUnit cloud error:', err));
    return newUnit;
  }

  public updateUnit(id: string, updates: Partial<ItemUnit>): ItemUnit | null {
    let updated: ItemUnit | null = null;
    this.units = this.units.map((u) => {
      if (u.id === id) {
        updated = { ...u, ...updates };
        return updated;
      }
      return u;
    });
    if (updated) {
      this.notify();
      api.updateUnit(id, updates).then(() => this.refreshAfter(['units', 'items'], false)).catch((err) => console.error('[CloudStore] updateUnit cloud error:', err));
    }
    return updated;
  }

  public deleteUnit(id: string): boolean {
    const exists = this.units.some((u) => u.id === id);
    if (exists) {
      this.units = this.units.filter((u) => u.id !== id);
      this.notify();
      api.deleteUnit(id).then(() => this.refreshAfter(['units', 'items'], false)).catch((err) => console.error('[CloudStore] deleteUnit cloud error:', err));
      return true;
    }
    return false;
  }

  // Locations
  public addLocation(loc: Partial<ItemLocation>): ItemLocation {
    const newLoc: ItemLocation = {
      id: `loc-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      name: loc.name || '',
      code: loc.code,
      type: loc.type || 'warehouse',
      capacity: loc.capacity,
      description: loc.description,
      isStandard: loc.isStandard ?? false,
      createdAt: new Date().toISOString(),
      ...loc,
    };
    this.locations.push(newLoc);
    this.notify();
    // Adopt the SERVER-minted location (authoritative id) — item location
    // rows referencing it must never keep the optimistic placeholder id.
    // The server creator honors a supplied id, so it rides the payload.
    api
      .createLocation(newLoc)
      .then((res) => {
        const created = res?.data;
        if (created?.id) {
          this.locations = this.locations.map((l) => (l.id === newLoc.id ? { ...created } : l));
          this.notify();
        }
      })
      .catch((err) => console.error('[CloudStore] addLocation cloud error:', err));
    return newLoc;
  }

  public updateLocation(id: string, updates: Partial<ItemLocation>): ItemLocation | null {
    let updated: ItemLocation | null = null;
    this.locations = this.locations.map((l) => {
      if (l.id === id) {
        updated = { ...l, ...updates };
        return updated;
      }
      return l;
    });
    if (updated) {
      this.notify();
      api.updateLocation(id, updates).then(() => this.refreshAfter(['locations', 'items'], false)).catch((err) => console.error('[CloudStore] updateLocation cloud error:', err));
    }
    return updated;
  }

  public deleteLocation(id: string): boolean {
    const exists = this.locations.some((l) => l.id === id);
    if (exists) {
      this.locations = this.locations.filter((l) => l.id !== id);
      this.notify();
      api.deleteLocation(id).then(() => this.refreshAfter(['locations', 'items'], false)).catch((err) => console.error('[CloudStore] deleteLocation cloud error:', err));
      return true;
    }
    return false;
  }

  // Issues (2026-12-16) — AWAIT the server (its stock checks must reach the
  // modal as errors), then refresh the register + items (stock moved).
  public async createIssues(rows: Array<{ itemId: string; locationId: string; subLocationId: string; quantity: number; date: string; notes?: string }>): Promise<ItemIssue[]> {
    const res = await api.createIssues(rows);
    const created = res?.data || [];
    this.issues = [...created, ...this.issues];
    this.notify();
    this.loadCollections(['issues', 'items']);
    return created;
  }

  public async updateIssue(id: string, updates: { subLocationId?: string; date?: string; notes?: string }): Promise<ItemIssue> {
    const res = await api.updateIssue(id, updates);
    const saved = res?.data;
    if (!saved?.id) throw new Error('Issue could not be saved.');
    this.issues = this.issues.map((i) => (i.id === id ? { ...i, ...saved } : i));
    this.notify();
    this.loadCollections(['issues', 'items']);
    return saved;
  }

  /** Bring issued stock back into the issue's location (partial allowed). */
  public async returnIssue(id: string, data: { quantity: number; date: string; notes?: string }): Promise<ItemIssue> {
    const res = await api.returnIssue(id, data);
    const saved = res?.data;
    if (!saved?.id) throw new Error('Return could not be saved.');
    this.issues = this.issues.map((i) => (i.id === id ? { ...i, ...saved } : i));
    this.notify();
    this.loadCollections(['issues', 'items']);
    return saved;
  }

  /** MARK CONSUMED (2026-12-17): issued stock that was USED UP — deducted
   *  from the outstanding balance forever, never returned. Books-only (no
   *  stock change), so only the issues register refreshes. */
  public async consumeIssue(id: string, data: { quantity: number; date: string; notes?: string }): Promise<ItemIssue> {
    const res = await api.consumeIssue(id, data);
    const saved = res?.data;
    if (!saved?.id) throw new Error('Consumption could not be saved.');
    this.issues = this.issues.map((i) => (i.id === id ? { ...i, ...saved } : i));
    this.notify();
    this.loadCollections(['issues']);
    return saved;
  }

  /** SCRAP (2026-12-17): move issued stock to the virtual scrap location —
   *  books-only; the issue's outstanding drops and the scrap register grows. */
  public async scrapIssue(id: string, data: { quantity: number; date: string; notes?: string }): Promise<ItemIssue> {
    const res = await api.scrapIssue(id, data);
    const saved = res?.data;
    if (!saved?.id) throw new Error('Scrap could not be recorded.');
    this.issues = this.issues.map((i) => (i.id === id ? { ...i, ...saved } : i));
    this.notify();
    this.loadCollections(['issues', 'scraps']);
    return saved;
  }

  /** MARK AS SOLD (2026-12-17): sell off a scrap entry's remaining qty
   *  (partial allowed) — the entry's remaining scrap zeroes accordingly. */
  public async sellScrap(id: string, data: { quantity: number; date: string; notes?: string }): Promise<ItemScrapEntry> {
    const res = await api.markScrapSold(id, data);
    const saved = res?.data;
    if (!saved?.id) throw new Error('The sale of the scrap could not be recorded.');
    this.scraps = this.scraps.map((s) => (s.id === id ? { ...s, ...saved } : s));
    this.notify();
    this.loadCollections(['scraps']);
    return saved;
  }

  // Sub-locations (2026-12-16) — add/edit only. Unlike most writes these
  // AWAIT the server: its validation (duplicate name/code under the parent)
  // must reach the form as an error instead of leaving a phantom row.
  public async addSubLocation(sub: { locationId: string; name: string; code?: string }): Promise<ItemSubLocation> {
    const res = await api.createSubLocation(sub);
    const created = res?.data;
    if (!created?.id) throw new Error('Sub-location could not be saved.');
    this.subLocations = [...this.subLocations, created];
    this.notify();
    return created;
  }

  public async updateSubLocation(id: string, updates: { name?: string; code?: string }): Promise<ItemSubLocation> {
    const res = await api.updateSubLocation(id, updates);
    const saved = res?.data;
    if (!saved?.id) throw new Error('Sub-location could not be saved.');
    this.subLocations = this.subLocations.map((s) => (s.id === id ? saved : s));
    this.notify();
    return saved;
  }

  // Stock Adjustments
  public addStockAdjustment(adj: Partial<ItemStockAdjustment>): ItemStockAdjustment {
    return this.createStockAdjustment(adj);
  }

  public createStockAdjustment(adj: Partial<ItemStockAdjustment>): ItemStockAdjustment {
    const newAdj: ItemStockAdjustment = {
      id: `stk-adj-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      // No client-side voucher number: the server generates the authoritative
      // collision-free STK-ADJ-26/NNN numbering and the post-create sync adopts it.
      adjustmentNumber: adj.adjustmentNumber || '',
      itemId: adj.itemId || '',
      itemName: adj.itemName || '',
      itemCode: adj.itemCode || '',
      unit: adj.unit || 'MT',
      date: adj.date || new Date().toISOString().split('T')[0],
      type: adj.type || 'increase',
      quantity: adj.quantity || 0,
      rate: adj.rate || 0,
      totalValue: (adj.quantity || 0) * (adj.rate || 0),
      previousStock: adj.previousStock || 0,
      newStock: adj.newStock || 0,
      reason: adj.reason || '',
      createdAt: new Date().toISOString(),
      ...adj,
    };
    if (!newAdj.adjustmentNumber) delete (newAdj as any).adjustmentNumber;
    this.stockAdjustments.unshift(newAdj);
    // Update item stock level in memory (a TRANSFER moves stock BETWEEN the
    // item's own locations — the total never changes)
    const itm = this.items.find((i) => i.id === adj.itemId);
    if (itm && adj.type !== 'transfer') {
      if (adj.type === 'increase') itm.currentStock += adj.quantity || 0;
      else itm.currentStock -= adj.quantity || 0;
    }
    this.notify();
    api.createStockAdjustment(adj).then(() => this.refreshAfter(['items', 'stockAdjustments'])).catch((err) => console.error('[CloudStore] createStockAdjustment cloud error:', err));
    return newAdj;
  }

  public deleteStockAdjustment(id: string): boolean {
    const exists = this.stockAdjustments.some((a) => a.id === id);
    if (exists) {
      this.stockAdjustments = this.stockAdjustments.filter((a) => a.id !== id);
      this.notify();
      // Notify the server so it reverts the stock and deletes the voucher row.
      // Only re-sync after the server confirms, otherwise the deleted voucher resurrects.
      api.deleteStockAdjustment(id)
        .then(() => this.refreshAfter(['items', 'stockAdjustments']))
        .catch((err) => {
          console.error('[CloudStore] deleteStockAdjustment cloud error:', err);
          // Server delete failed - re-fetch to restore the authoritative state
          this.refreshAfter(['items', 'stockAdjustments']);
        });
      return true;
    }
    return false;
  }

  // Accounts
  public addAccount(data: Partial<CashBankAccount>): CashBankAccount {
    const newAcc: CashBankAccount = {
      id: `acc-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      name: data.name || (data as any).accountName || 'Cash Account',
      type: data.type || (data as any).accountType || 'cash',
      openingBalance: data.openingBalance || 0,
      currentBalance: data.currentBalance ?? (data.openingBalance || 0),
      asOfDate: data.asOfDate || new Date().toISOString().split('T')[0],
      isActive: data.isActive ?? true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...data,
    };
    this.accounts.unshift(newAcc);
    this.notify();
    // Adopt the SERVER-minted account (authoritative id) — vouchers/payments
    // posted against it must never carry the optimistic placeholder id.
    api
      .createAccount(data)
      .then((res) => {
        const created = res?.data;
        if (created?.id) {
          this.accounts = this.accounts.map((a) => (a.id === newAcc.id ? { ...created } : a));
          this.notify();
        }
      })
      .then(() => this.refreshAfter(['accounts']))
      .catch((err) => console.error('[CloudStore] addAccount cloud error:', err));
    return newAcc;
  }

  public updateAccount(id: string, updates: Partial<CashBankAccount>): CashBankAccount | null {
    let updated: CashBankAccount | null = null;
    this.accounts = this.accounts.map((a) => {
      if (a.id === id) {
        updated = { ...a, ...updates, updatedAt: new Date().toISOString() };
        return updated;
      }
      return a;
    });
    if (updated) {
      this.notify();
      api.updateAccount(id, updates).then(() => this.refreshAfter(['accounts'])).catch((err) => console.error('[CloudStore] updateAccount cloud error:', err));
    }
    return updated;
  }

  public deleteAccount(id: string): boolean {
    const exists = this.accounts.some((a) => a.id === id);
    if (exists) {
      this.accounts = this.accounts.filter((a) => a.id !== id);
      this.notify();
      api.deleteAccount(id).then(() => this.refreshAfter(['accounts'], true)).catch((err) => console.error('[CloudStore] deleteAccount cloud error:', err));
      return true;
    }
    return false;
  }

  // Transfers & Adjustments
  public addTransfer(data: Partial<InternalTransfer>): InternalTransfer {
    const newTrf: InternalTransfer = {
      id: `trf-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      transferNumber: data.transferNumber || `TRF-${Date.now().toString().substr(-6)}`,
      date: data.date || new Date().toISOString().split('T')[0],
      // Account FKs only; the optimistic record hydrates display names from the
      // local account mirror until the server resync replaces it with the
      // JOIN-resolved row (Golden Rule, documentation §2).
      fromAccountId: data.fromAccountId || '',
      toAccountId: data.toAccountId || '',
      transferType: data.transferType || 'bank_to_bank',
      amount: data.amount || 0,
      createdAt: new Date().toISOString(),
      ...data,
    };
    newTrf.fromAccountName =
      this.accounts.find((a) => a.id === newTrf.fromAccountId)?.name || newTrf.fromAccountName || undefined;
    newTrf.toAccountName =
      this.accounts.find((a) => a.id === newTrf.toAccountId)?.name || newTrf.toAccountName || undefined;
    this.transfers.unshift(newTrf);
    this.notify();
    api.createTransfer(data).then(() => this.refreshAfter(['accounts', 'transfers', 'transactions'])).catch((err) => console.error('[CloudStore] addTransfer cloud error:', err));
    return newTrf;
  }

  public deleteTransfer(id: string): boolean {
    const exists = this.transfers.some((t) => t.id === id);
    if (exists) {
      this.transfers = this.transfers.filter((t) => t.id !== id);
      this.notify();
      api.deleteTransfer(id).then(() => this.refreshAfter(['accounts', 'transfers', 'transactions'])).catch((err) => console.error('[CloudStore] deleteTransfer cloud error:', err));
      return true;
    }
    return false;
  }

  public addAdjustment(data: Partial<AccountAdjustment>): AccountAdjustment {
    const newAdj: AccountAdjustment = {
      id: `adj-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      adjustmentNumber: data.adjustmentNumber || `ADJ-${Date.now().toString().substr(-6)}`,
      // Account FK only; the optimistic record hydrates the display name/type
      // from the local account mirror until the server resync replaces it with
      // the JOIN-resolved row (Golden Rule, documentation §2).
      accountId: data.accountId || '',
      date: data.date || new Date().toISOString().split('T')[0],
      type: data.type || 'increase',
      amount: data.amount || 0,
      previousBalance: data.previousBalance || 0,
      newBalance: data.newBalance || 0,
      reason: data.reason || '',
      createdAt: new Date().toISOString(),
      ...data,
    };
    const adjAcc = this.accounts.find((a) => a.id === newAdj.accountId);
    newAdj.accountName = adjAcc?.name || newAdj.accountName || undefined;
    newAdj.accountType = adjAcc?.type || newAdj.accountType || undefined;
    this.adjustments.unshift(newAdj);
    this.notify();
    api.createAdjustment(data).then(() => this.refreshAfter(['accounts', 'adjustments', 'transactions'], false)).catch((err) => console.error('[CloudStore] addAdjustment cloud error:', err));
    return newAdj;
  }

  public deleteAdjustment(id: string): boolean {
    const exists = this.adjustments.some((a) => a.id === id);
    if (exists) {
      this.adjustments = this.adjustments.filter((a) => a.id !== id);
      this.notify();
      api.deleteAdjustment(id).then(() => this.refreshAfter(['accounts', 'adjustments', 'transactions'], false)).catch((err) => console.error('[CloudStore] deleteAdjustment cloud error:', err));
      return true;
    }
    return false;
  }

  // Sales & Purchases — relational order model.
  // Mutations post to the REST API and swap in the SERVER-minted record
  // (authoritative id, stage history, computed status + inventory flag),
  // then re-sync so ledger-driven stock levels land everywhere.

  // Sales
  public addSale(payload: any): Sale {
    const now = new Date().toISOString();
    const stage = payload.stage || undefined;
    const optimistic: Sale = {
      id: payload.id || `sale-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      saleNumber: payload.saleNumber || stage?.stageNumber || `SALE-${Date.now().toString().substr(-6)}`,
      partyId: payload.partyId || '',
      // SALE TO A LOCATION (internal transfer): the optimistic row carries the
      // transfer FK so the badge shows instantly; the server response replaces
      // the row with the authoritative state (internal party + GRN id) anyway
      soldToLocationId: payload.soldToLocationId || undefined,
      // CREATE CANCELLED RST (2026-12-17): the optimistic row is born cancelled
      // (a plain registration) — the server response re-affirms it
      isCancelledRst: Boolean((payload as any).isCancelledRst) || undefined,
      date: payload.date || now.split('T')[0],
      status: (payload as any).isCancelledRst ? 'cancelled' : 'pending',
      notes: payload.notes,
      vehicleId: payload.vehicleId,
      siteAddress: payload.siteAddress,
      distanceKm: payload.distanceKm,
      vehicleNo: payload.vehicleNo,
      driverName: payload.driverName,
      transportCharges: Number(payload.transportCharges) || 0,
      freightRatePerTonne: (payload as any).freightRatePerTonne,
      freightGstRate: (payload as any).freightGstRate,
      inventoryApplied: Boolean(stage?.updateInventory),
      cashApplied: Boolean(stage?.updateCash),
      settlementType: stage?.settlementType && stage.settlementType !== 'none' ? stage.settlementType : undefined,
      settlementAccountId: stage?.settlementAccountId,
      paymentMode: stage?.paymentMode,
      settledAmount: stage?.updateCash && stage.settlementType !== 'credit' ? payload.totalAmount ?? payload.grandTotal : undefined,
      settledDate: stage?.updateCash && stage.settlementType !== 'credit' ? (stage.date || payload.date) : undefined,
      items: payload.items || [],
      stages: stage
        ? [{
            id: `sos-${Date.now()}`,
            saleId: payload.id || '',
            stageType: stage.stageType || 'sales_order',
            stageNumber: stage.stageNumber || payload.saleNumber || '',
            date: stage.date || payload.date || now.split('T')[0],
            subtotal: payload.subtotal ?? 0,
            taxAmount: payload.taxAmount ?? 0,
            totalAmount: payload.totalAmount ?? payload.grandTotal ?? 0,
            notes: stage.notes,
            createdAt: now,
          }]
        : [],
      createdAt: now,
      updatedAt: now,
    };
    this.sales.unshift(optimistic);
    this.notify();
    // Capture the SERVER-minted sale (authoritative id + stage rows + flags)
    api
      .createSale(payload)
      .then(async (res) => {
        const created = res?.data;
        if (created?.id) {
          this.sales = this.sales.map((s) => (s.id === optimistic.id ? { ...created } : s));
          this.notify();
        }
        // SALE TO A LOCATION: the server auto-mints the destination's GRN
        // purchase — its collection joins the touch set only for transfers
        await this.loadCollections(
          payload.soldToLocationId
            ? ([...SALE_TOUCH, 'purchases'] as CollectionName[])
            : SALE_TOUCH
        );
        this.refreshCounts();
      })
      .catch((err) => console.error('[CloudStore] addSale cloud error:', err));
    return optimistic;
  }

  public updateSale(id: string, updates: any): Sale | null {
    let updated: Sale | null = null;
    this.sales = this.sales.map((s) => {
      if (s.id === id) {
        // One-shot inventory switch on the edit form: reflect the application
        // immediately (server response + resync confirm it).
        const invApplied = Boolean(updates.updateInventory) || s.inventoryApplied;
        updated = { ...s, ...updates, inventoryApplied: invApplied, updatedAt: new Date().toISOString() };
        return updated;
      }
      return s;
    });
    if (updated) {
      this.notify();
      api
        .updateSale(id, updates)
        .then(() => this.refreshAfter(SALE_TOUCH))
        .catch((err) => console.error('[CloudStore] updateSale cloud error:', err));
    }
    return updated;
  }

  public addSaleStage(id: string, stageInput: any): Sale | null {
    const existing = this.sales.find((s) => s.id === id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const optimisticStage = {
      id: `sos-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      saleId: id,
      stageType: stageInput.stageType,
      stageNumber: stageInput.stageNumber || existing.saleNumber,
      date: stageInput.date || now.split('T')[0],
      subtotal: stageInput.subtotal ?? 0,
      taxAmount: stageInput.taxAmount ?? 0,
      totalAmount: stageInput.totalAmount ?? stageInput.grandTotal ?? 0,
      notes: stageInput.notes,
      createdAt: now,
    };
    this.sales = this.sales.map((s) =>
      s.id === id
        ? {
            ...s,
            stages: [...s.stages, optimisticStage],
            inventoryApplied: s.inventoryApplied || Boolean(stageInput.updateInventory),
            cashApplied: s.cashApplied || Boolean(stageInput.updateCash),
            settlementType: s.settlementType ?? (stageInput.settlementType && stageInput.settlementType !== 'none' ? stageInput.settlementType : undefined),
            updatedAt: now,
          }
        : s
    );
    this.notify();
    api
      .addSaleStage(id, stageInput)
      .then(() => this.refreshAfter(SALE_TOUCH))
      .catch((err) => console.error('[CloudStore] addSaleStage cloud error:', err));
    return this.sales.find((s) => s.id === id) || null;
  }

  public deleteSale(id: string): boolean {
    const exists = this.sales.some((s) => s.id === id);
    if (exists) {
      this.sales = this.sales.filter((s) => s.id !== id);
      this.notify();
      api
        .deleteSale(id)
        .then(() => this.refreshAfter(SALE_TOUCH))
        .catch((err) => {
          console.error('[CloudStore] deleteSale cloud error:', err);
          this.refreshAfter(SALE_TOUCH);
        });
      return true;
    }
    return false;
  }

  // Consolidated sales invoices (one invoice = N sales orders)
  public addSaleInvoice(payload: any): SaleInvoice {
    const now = new Date().toISOString();
    const invoiceId = `vinv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const optimistic: SaleInvoice = {
      id: invoiceId,
      invoiceNumber: payload.invoiceNumber || '—',
      partyId: payload.partyId || '',
      date: payload.date || now.split('T')[0],
      notes: payload.notes,
      subtotal: Number(payload.subtotal) || 0,
      taxAmount: Number(payload.taxAmount) || 0,
      totalAmount: Number(payload.totalAmount ?? payload.grandTotal) || 0,
      transportCharges: payload.transportCharges ?? undefined,
      // Document-only invoice (2026-10-28 client rule): members booked credit
      // at creation — the invoice posts nothing of its own, so no settled
      // figures are carried optimistically.
      cashApplied: true,
      settlementType: 'credit',
      // Member links + flattened lines ride for the instant detail view —
      // the server-minted invoice replaces this row on confirmation.
      orders: (payload.saleIds || []).map((sid: string, i: number) => ({
        id: `sio-opt-${invoiceId}-${i}`,
        salesInvoiceId: invoiceId,
        saleId: sid,
        saleTotalAmount: 0,
        createdAt: now,
      })),
      items: payload.items || [],
      createdAt: now,
      updatedAt: now,
    };
    this.saleInvoices.unshift(optimistic);
    // Members are now locked server-side (is_invoiced) — flip optimistically.
    this.sales = this.sales.map((s) =>
      (payload.saleIds || []).includes(s.id) ? { ...s, isInvoiced: true, status: 'completed' as const } : s
    );
    this.notify();
    api
      .createSaleInvoice(payload)
      .then(async (res) => {
        const created = res?.data;
        if (created?.id) {
          this.saleInvoices = this.saleInvoices.map((i) => (i.id === optimistic.id ? { ...created } : i));
          this.notify();
        }
        await this.refreshAfter(SALE_INVOICE_TOUCH);
      })
      .catch((err) => {
        console.error('[CloudStore] addSaleInvoice cloud error:', err);
        // Roll the failed draft back — an optimistic row must not linger
        this.saleInvoices = this.saleInvoices.filter((i) => i.id !== optimistic.id);
        this.notify();
        this.refreshAfter(SALE_INVOICE_TOUCH);
      });
    return optimistic;
  }

  public deleteSaleInvoice(id: string): boolean {
    const exists = this.saleInvoices.some((i) => i.id === id);
    if (!exists) return false;
    // Optimistic: drop the invoice; released members arrive via refreshAfter
    // (the server clears is_invoiced and its vouchers when deleting).
    this.saleInvoices = this.saleInvoices.filter((i) => i.id !== id);
    this.notify();
    api
      .deleteSaleInvoice(id)
      .then(() => this.refreshAfter(SALE_INVOICE_TOUCH))
      .catch((err) => {
        console.error('[CloudStore] deleteSaleInvoice cloud error:', err);
        this.refreshAfter(SALE_INVOICE_TOUCH);
      });
    return true;
  }

  // Purchases
  public addPurchase(payload: any): Purchase {
    const now = new Date().toISOString();
    const stage = payload.stage || undefined;
    const optimistic: Purchase = {
      id: payload.id || `purc-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      purchaseNumber: payload.purchaseNumber || stage?.stageNumber || `PURC-${Date.now().toString().substr(-6)}`,
      partyId: payload.partyId || undefined,
      date: payload.date || now.split('T')[0],
      status: 'pending',
      notes: payload.notes,
      inventoryApplied: Boolean(stage?.updateInventory),
      cashApplied: Boolean(stage?.updateCash),
      settlementType: stage?.settlementType && stage.settlementType !== 'none' ? stage.settlementType : undefined,
      settlementAccountId: stage?.settlementAccountId,
      paymentMode: stage?.paymentMode,
      settledAmount: stage?.updateCash && stage.settlementType !== 'credit' ? payload.totalAmount ?? payload.grandTotal : undefined,
      settledDate: stage?.updateCash && stage.settlementType !== 'credit' ? (stage.date || payload.date) : undefined,
      items: payload.items || [],
      stages: stage
        ? [{
            id: `pos-${Date.now()}`,
            purchaseId: payload.id || '',
            stageType: stage.stageType || 'purchase_order',
            stageNumber: stage.stageNumber || payload.purchaseNumber || '',
            date: stage.date || payload.date || now.split('T')[0],
            subtotal: payload.subtotal ?? 0,
            taxAmount: payload.taxAmount ?? 0,
            totalAmount: payload.totalAmount ?? payload.grandTotal ?? 0,
            rfqDetails: stage.rfqDetails,
            poDetails: stage.poDetails,
            receiptDetails: stage.receiptDetails,
            notes: stage.notes,
            createdAt: now,
          }]
        : [],
      createdAt: now,
      updatedAt: now,
    };
    this.purchases.unshift(optimistic);
    this.notify();
    api
      .createPurchase(payload)
      .then(async (res) => {
        const created = res?.data;
        if (created?.id) {
          this.purchases = this.purchases.map((p) => (p.id === optimistic.id ? { ...created } : p));
          this.notify();
        }
        await this.loadCollections(PURCHASE_TOUCH);
        this.refreshCounts();
      })
      .catch((err) => console.error('[CloudStore] addPurchase cloud error:', err));
    return optimistic;
  }

  public updatePurchase(id: string, updates: any): Purchase | null {
    let updated: Purchase | null = null;
    this.purchases = this.purchases.map((p) => {
      if (p.id === id) {
        const invApplied = Boolean(updates.updateInventory) || p.inventoryApplied;
        updated = { ...p, ...updates, inventoryApplied: invApplied, updatedAt: new Date().toISOString() };
        return updated;
      }
      return p;
    });
    if (updated) {
      this.notify();
      api
        .updatePurchase(id, updates)
        .then(() => this.refreshAfter(PURCHASE_TOUCH))
        .catch((err) => console.error('[CloudStore] updatePurchase cloud error:', err));
    }
    return updated;
  }

  public addPurchaseStage(id: string, stageInput: any): Purchase | null {
    const existing = this.purchases.find((p) => p.id === id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.purchases = this.purchases.map((p) =>
      p.id === id
        ? {
            ...p,
            stages: [
              ...p.stages.filter((s) => s.stageType !== stageInput.stageType),
              {
                id: `pos-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                purchaseId: id,
                stageType: stageInput.stageType,
                stageNumber: stageInput.stageNumber || p.purchaseNumber,
                date: stageInput.date || now.split('T')[0],
                subtotal: stageInput.subtotal ?? 0,
                taxAmount: stageInput.taxAmount ?? 0,
                totalAmount: stageInput.totalAmount ?? stageInput.grandTotal ?? 0,
                rfqDetails: stageInput.rfqDetails,
                poDetails: stageInput.poDetails,
                receiptDetails: stageInput.receiptDetails,
                notes: stageInput.notes,
                createdAt: now,
              },
            ],
            inventoryApplied: p.inventoryApplied || Boolean(stageInput.updateInventory),
            cashApplied: p.cashApplied || Boolean(stageInput.updateCash),
            settlementType: p.settlementType ?? (stageInput.settlementType && stageInput.settlementType !== 'none' ? stageInput.settlementType : undefined),
            items: stageInput.items ? stageInput.items : p.items,
            updatedAt: now,
          }
        : p
    );
    this.notify();
    api
      .addPurchaseStage(id, stageInput)
      .then(() => this.refreshAfter(PURCHASE_TOUCH))
      .catch((err) => console.error('[CloudStore] addPurchaseStage cloud error:', err));
    return this.purchases.find((p) => p.id === id) || null;
  }

  public deletePurchase(id: string): boolean {
    const exists = this.purchases.some((p) => p.id === id);
    if (exists) {
      this.purchases = this.purchases.filter((p) => p.id !== id);
      this.notify();
      api
        .deletePurchase(id)
        .then(() => this.refreshAfter(PURCHASE_TOUCH))
        .catch((err) => {
          console.error('[CloudStore] deletePurchase cloud error:', err);
          this.refreshAfter(PURCHASE_TOUCH);
        });
      return true;
    }
    return false;
  }

  // Production
  // Batch Mixes (recipes) — production feature, 2026-11-12
  /**
   * STALE-ID RECONCILIATION — resolves item references against a FRESH items
   * master (id → code → name) and returns the remapped payload when anything
   * changed. Cures client placeholders left behind by a save that never
   * landed (server restarts, sync gaps).
   */
  private async remapItemIdsAgainstMaster<T extends { outputItemId?: string; itemId?: string; ingredients?: Array<{ itemId?: string }> }>(
    payload: T
  ): Promise<T | null> {
    const res = await api.getItems();
    const fresh: Item[] = res?.data || [];
    const freshById = new Map(fresh.map((i) => [i.id, i]));
    const resolve = (id?: string): string | undefined => {
      if (!id) return undefined;
      if (freshById.has(id)) return id; // already authoritative
      const local = this.items.find((i) => i.id === id);
      const byCode = local ? fresh.find((f) => (f.code || '').trim().toLowerCase() === (local.code || '').trim().toLowerCase()) : undefined;
      if (byCode) return byCode.id;
      const byName = local ? fresh.find((f) => (f.name || '').trim().toLowerCase() === (local.name || '').trim().toLowerCase()) : undefined;
      return byName?.id;
    };
    let changed = false;
    const next: T = { ...payload };
    if (payload.outputItemId) {
      const mapped = resolve(payload.outputItemId);
      if (mapped && mapped !== payload.outputItemId) {
        next.outputItemId = mapped;
        changed = true;
      }
    }
    if (Array.isArray(next.ingredients)) {
      next.ingredients = next.ingredients.map((ing) => {
        const mapped = resolve(ing.itemId);
        if (mapped && mapped !== ing.itemId) {
          changed = true;
          return { ...ing, itemId: mapped };
        }
        return ing;
      });
    } else if (payload.itemId) {
      const mapped = resolve(payload.itemId);
      if (mapped && mapped !== payload.itemId) {
        next.itemId = mapped;
        changed = true;
      }
    }
    return changed ? next : null;
  }

  public addBatchMix(mixData: Partial<BatchMix>): BatchMix {
    const newMix: BatchMix = {
      id: `bmix-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      mixNumber: mixData.mixNumber || '',
      name: mixData.name || '',
      outputItemId: mixData.outputItemId || '',
      // Recipe-level basis is LEGACY (per-row sizing) — new mixes never set it;
      // each ingredient row carries its own basis.
      referenceOutputQty: mixData.referenceOutputQty,
      ingredients: mixData.ingredients || [],
      notes: mixData.notes,
      isActive: mixData.isActive !== false,
      createdAt: new Date().toISOString(),
      ...mixData,
    };
    this.batchMixes.unshift(newMix);
    this.notify();
    // Adopt the SERVER-minted mix (authoritative id + mix number + ingredient
    // row ids — ingredient rows are fully replaced server-side).
    api
      .createBatchMix(mixData)
      .then((res) => {
        const created = res?.data;
        if (created?.id) {
          this.batchMixes = this.batchMixes.map((m) => (m.id === newMix.id ? { ...created } : m));
          this.notify();
          this.refreshAfter(['batchMixes']);
        }
      })
      .catch(async (err) => {
        const msg = String(err?.message || err || '');
        if (/not in the items master/i.test(msg)) {
          try {
            const remapped = await this.remapItemIdsAgainstMaster(mixData);
            if (remapped) {
              const retry = await api.createBatchMix(remapped as Partial<BatchMix>);
              const created = retry?.data;
              if (created?.id) {
                this.batchMixes = this.batchMixes.map((m) => (m.id === newMix.id ? { ...created } : m));
                this.notify();
                this.refreshAfter(['batchMixes']);
                return;
              }
            }
          } catch (retryErr: any) {
            err = retryErr || err;
          }
        }
        console.error('[CloudStore] addBatchMix cloud error:', err);
        setTimeout(() => alert(`Failed to save the mix: ${err?.message || 'server error'}`), 0);
      });
    return newMix;
  }

  public updateBatchMix(id: string, updates: Partial<BatchMix>): BatchMix | undefined {
    if (!this.batchMixes.some((m) => m.id === id)) return undefined;
    this.batchMixes = this.batchMixes.map((m) => (m.id === id ? { ...m, ...updates } : m));
    this.notify();
    api
      .updateBatchMix(id, updates)
      .then((res) => {
        const updated = res?.data;
        if (updated?.id) {
          this.batchMixes = this.batchMixes.map((m) => (m.id === id ? { ...updated } : m));
          this.notify();
          this.refreshAfter(['batchMixes']);
        }
      })
      .catch(async (err) => {
        const msg = String(err?.message || err || '');
        if (/not in the items master/i.test(msg)) {
          try {
            const remapped = await this.remapItemIdsAgainstMaster(updates);
            if (remapped) {
              const retry = await api.updateBatchMix(id, remapped as Partial<BatchMix>);
              const updated = retry?.data;
              if (updated?.id) {
                this.batchMixes = this.batchMixes.map((m) => (m.id === id ? { ...updated } : m));
                this.notify();
                this.refreshAfter(['batchMixes']);
                return;
              }
            }
          } catch (retryErr: any) {
            err = retryErr || err;
          }
        }
        console.error('[CloudStore] updateBatchMix cloud error:', err);
        setTimeout(() => alert(`Failed to save the mix: ${err?.message || 'server error'}`), 0);
      });
    return this.batchMixes.find((m) => m.id === id);
  }

  public deleteBatchMix(id: string): boolean {
    if (!this.batchMixes.some((m) => m.id === id)) return false;
    this.batchMixes = this.batchMixes.filter((m) => m.id !== id);
    this.notify();
    api.deleteBatchMix(id).then(() => this.refreshAfter(['batchMixes'])).catch((err) => console.error('[CloudStore] deleteBatchMix cloud error:', err));
    return true;
  }

  // ========================================================================
  // TRACKABLE INVENTORY (2026-11-13) — the unit register of asset-type items.
  // Optimistic writes + server adoption, mirroring the batch-mix pattern;
  // event log rows are fetched on demand (they ride no cached collection).
  // ========================================================================
  public getInventoryUnits(itemId?: string): InventoryUnit[] {
    return itemId ? this.inventoryUnits.filter((u) => u.itemId === itemId) : [...this.inventoryUnits];
  }

  public getInventoryUnitById(id: string): InventoryUnit | undefined {
    return this.inventoryUnits.find((u) => u.id === id);
  }

  /** Lifecycle log — fetched on demand, not cached state. */
  public async fetchUnitEvents(unitId?: string): Promise<InventoryUnitEvent[]> {
    const res = await api.getInventoryUnitEvents(unitId);
    return res?.data || [];
  }

  private adoptUnit(serverUnit: InventoryUnit) {
    this.inventoryUnits = this.inventoryUnits.map((u) => (u.id === serverUnit.id ? { ...serverUnit } : u));
    this.notify();
    // The server's MUTATE response is a raw row (createdById only) — actor
    // names, supplierName and vehicle/location copies are read-timehydration
    // served only by the GET. Refetch the register so the resolved row
    // replaces it in run time — no manual resync needed.
    this.loadCollections(['inventoryUnits']);
  }

  public addInventoryUnit(unitData: Partial<InventoryUnit> & { itemId: string; serialNumber: string }): InventoryUnit {
    const now = new Date().toISOString();
    const newUnit: InventoryUnit = {
      id: `iu-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      itemId: unitData.itemId,
      serialNumber: unitData.serialNumber,
      status: 'in_stock',
      createdAt: now,
      ...unitData,
    };
    this.inventoryUnits = [newUnit, ...this.inventoryUnits];
    this.notify();
    api
      .createInventoryUnit(unitData)
      .then((res) => {
        if (res?.data?.id) {
          this.inventoryUnits = this.inventoryUnits.map((u) => (u.id === newUnit.id ? { ...res.data } : u));
          this.notify();
          // Adopted row lacks the read-time hydrated names (created/updated
          // by, supplier) — refetch so they reflect immediately.
          this.loadCollections(['inventoryUnits']);
        }
      })
      .catch(async (err) => {
        const msg = String(err?.message || err || '');
        // "Item no longer exists" ⇒ the client's itemId is a STALE placeholder
        // (the create's server id never reached this row). Reconcile against a
        // FRESH items master by the local row's code/name and RETRY once.
        if (/no longer exists in the items master/i.test(msg)) {
          try {
            const localItem = this.items.find((i) => i.id === unitData.itemId);
            const freshRes = await api.getItems();
            const fresh: Item[] = freshRes?.data || [];
            const mine =
              fresh.find((i) => i.id === unitData.itemId) ||
              fresh.find(
                (i) => localItem && ((i.code || '').trim().toLowerCase() === (localItem.code || '').trim().toLowerCase())
                  || (localItem.name && (i.name || '').trim().toLowerCase() === localItem.name.trim().toLowerCase())
              );
            if (mine && mine.id && mine.id !== unitData.itemId) {
              const retryPayload = { ...unitData, itemId: mine.id };
              const retry = await api.createInventoryUnit(retryPayload as any);
              this.inventoryUnits = this.inventoryUnits.map((u) => (u.id === newUnit.id ? { ...(retry?.data || { ...newUnit }) } : u));
              this.notify();
              this.loadCollections(['inventoryUnits']);
              return;
            }
          } catch {
            // fall through to the rollback path
          }
        }
        // The server refused the registration (serial clash / not an asset
        // item) — roll the optimistic row back and resync.
        this.inventoryUnits = this.inventoryUnits.filter((u) => u.id !== newUnit.id);
        this.notify();
        this.loadCollections(['inventoryUnits', 'items']);
        console.error('[CloudStore] addInventoryUnit cloud error:', err);
        // Surface the server's reason to the caller's UI.
        setTimeout(() => alert(`Failed to register the unit: ${err?.message || 'server error'}`), 0);
      });
    return newUnit;
  }

  public addInventoryUnitsBulk(entries: Array<Partial<InventoryUnit> & { itemId: string; serialNumber: string }>): InventoryUnit[] {
    const now = new Date().toISOString();
    const placeholders = entries.map((e) => ({
      id: `iu-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
      itemId: e.itemId,
      serialNumber: e.serialNumber,
      status: 'in_stock' as const,
      createdAt: now,
      ...e,
    }));
    this.inventoryUnits = [...placeholders, ...this.inventoryUnits];
    this.notify();
    api
      .createInventoryUnitsBulk(entries)
      .then(async (res) => {
        if (res?.data) {
          const bySerial = new Map(res.data.map((u) => [u.serialNumber, u]));
          this.inventoryUnits = this.inventoryUnits.map((u) => {
            const mine = placeholders.find((p) => p.id === u.id);
            const server = mine ? bySerial.get(mine.serialNumber) : undefined;
            return server ? { ...server } : u;
          });
          this.notify();
          // Adopted rows lack the read-time hydrated names — refetch so they
          // reflect immediately (no manual resync).
          this.loadCollections(['inventoryUnits']);
        }
      })
      .catch(async (err) => {
        const msg = String(err?.message || err || '');
        if (/no longer exists in the items master/i.test(msg)) {
          try {
            const freshRes = await api.getItems();
            const fresh: Item[] = freshRes?.data || [];
            const remapped = entries.map((e) => {
              const localItem = this.items.find((i) => i.id === e.itemId);
              const mine =
                fresh.find((i) => i.id === e.itemId) ||
                fresh.find(
                  (i) => localItem && (i.code || '').trim().toLowerCase() === (localItem.code || '').trim().toLowerCase()
                    || (localItem?.name && (i.name || '').trim().toLowerCase() === localItem.name.trim().toLowerCase())
                );
              return mine && mine.id && mine.id !== e.itemId ? { ...e, itemId: mine.id } : e;
            });
            const needsRemap = remapped.some((e, idx) => e.itemId !== entries[idx].itemId);
            if (needsRemap) {
              const retry = await api.createInventoryUnitsBulk(remapped as any);
              if (retry?.data) {
                const bySerial = new Map(retry.data.map((u) => [u.serialNumber, u]));
                this.inventoryUnits = this.inventoryUnits.map((u) => {
                  const mine = placeholders.find((p) => p.id === u.id);
                  const server = mine ? bySerial.get(mine.serialNumber) : undefined;
                  return server ? { ...server } : u;
                });
                this.notify();
                this.loadCollections(['inventoryUnits']);
                return;
              }
            }
          } catch {
            // fall through to the rollback path
          }
        }
        this.inventoryUnits = this.inventoryUnits.filter((u) => !placeholders.some((p) => p.id === u.id));
        this.notify();
        this.loadCollections(['inventoryUnits', 'items']);
        console.error('[CloudStore] addInventoryUnitsBulk cloud error:', err);
        setTimeout(() => alert(`Failed to register units: ${err?.message || 'server error'}`), 0);
      });
    return placeholders;
  }

  public updateInventoryUnit(id: string, updates: Partial<InventoryUnit>): InventoryUnit | undefined {
    if (!this.inventoryUnits.some((u) => u.id === id)) return undefined;
    this.inventoryUnits = this.inventoryUnits.map((u) => (u.id === id ? { ...u, ...updates } : u));
    this.notify();
    api
      .updateInventoryUnit(id, updates)
      .then((res) => {
        if (res?.data?.id) this.adoptUnit(res.data);
        else this.loadCollections(['inventoryUnits']);
      })
      .catch((err) => {
        this.loadCollections(['inventoryUnits']);
        console.error('[CloudStore] updateInventoryUnit cloud error:', err);
        setTimeout(() => alert(`Failed to update the unit: ${err?.message || 'server error'}`), 0);
      });
    return this.inventoryUnits.find((u) => u.id === id);
  }

  /** One runner for every lifecycle move: optimistic status + server adopt. */
  private moveUnitLifecycle(
    id: string,
    endpoint: 'deploy' | 'return' | 'maintain' | 'restore' | 'scrap' | 'unscrap',
    payload: Record<string, unknown>,
    optimistic: Partial<InventoryUnit>
  ): InventoryUnit | undefined {
    if (!this.inventoryUnits.some((u) => u.id === id)) return undefined;
    this.inventoryUnits = this.inventoryUnits.map((u) => (u.id === id ? { ...u, ...optimistic } : u));
    this.notify();
    const call =
      endpoint === 'deploy' ? api.deployInventoryUnit(id, payload as any)
      : endpoint === 'return' ? api.returnInventoryUnit(id, payload as any)
      : endpoint === 'maintain' ? api.maintainInventoryUnit(id, payload as any)
      : endpoint === 'restore' ? api.restoreInventoryUnit(id, payload as any)
      : endpoint === 'unscrap' ? api.unscrapInventoryUnit(id, payload as any)
      : api.scrapInventoryUnit(id, payload as any);
    call
      .then((res) => {
        if (res?.data?.id) this.adoptUnit(res.data);
        else this.loadCollections(['inventoryUnits']);
      })
      .catch((err) => {
        this.loadCollections(['inventoryUnits']);
        console.error(`[CloudStore] ${endpoint}InventoryUnit cloud error:`, err);
        setTimeout(() => alert(`Failed to update the unit: ${err?.message || 'server error'}`), 0);
      });
    return this.inventoryUnits.find((u) => u.id === id);
  }

  public deployInventoryUnit(id: string, payload: { vehicleId: string; position?: string; odometer?: number; notes?: string }) {
    return this.moveUnitLifecycle(id, 'deploy', payload as Record<string, unknown>, {
      status: 'deployed',
      vehicleId: payload.vehicleId,
      position: payload.position,
      fitOdometer: payload.odometer,
    });
  }

  public returnInventoryUnit(id: string, payload: { locationId?: string; condition?: string; odometer?: number; notes?: string } = {}) {
    return this.moveUnitLifecycle(id, 'return', payload as Record<string, unknown>, {
      status: 'in_stock',
      vehicleId: undefined,
      position: undefined,
      ...(payload.locationId ? { locationId: payload.locationId } : {}),
    });
  }

  public maintainInventoryUnit(id: string, payload: { notes?: string } = {}) {
    return this.moveUnitLifecycle(id, 'maintain', payload as Record<string, unknown>, { status: 'maintenance' });
  }

  public restoreInventoryUnit(id: string, payload: { locationId?: string; condition?: string; notes?: string } = {}) {
    return this.moveUnitLifecycle(id, 'restore', payload as Record<string, unknown>, {
      status: 'in_stock',
      ...(payload.locationId ? { locationId: payload.locationId } : {}),
    });
  }

  public scrapInventoryUnit(id: string, payload: { notes?: string } = {}) {
    return this.moveUnitLifecycle(id, 'scrap', payload as Record<string, unknown>, { status: 'scrapped', vehicleId: undefined, position: undefined });
  }

  public unscrapInventoryUnit(id: string, payload: { notes?: string } = {}) {
    return this.moveUnitLifecycle(id, 'unscrap', payload as Record<string, unknown>, { status: 'in_stock', vehicleId: undefined, position: undefined, saleId: undefined });
  }

  public deleteInventoryUnit(id: string): boolean {
    if (!this.inventoryUnits.some((u) => u.id === id)) return false;
    this.inventoryUnits = this.inventoryUnits.filter((u) => u.id !== id);
    this.notify();
    api.deleteInventoryUnit(id).then(() => this.loadCollections(['inventoryUnits', 'items'])).catch((err) => {
      console.error('[CloudStore] deleteInventoryUnit cloud error:', err);
      this.loadCollections(['inventoryUnits']);
      setTimeout(() => alert(`Failed to remove the unit: ${err?.message || 'server error'}`), 0);
    });
    return true;
  }

  // Production Batches — RECIPE-DRIVEN (2026-11-12): a run is posted from a
  // batch mix + produced quantity. The server resolves the consumed
  // quantities (locked to the recipe's math) and posts the FIFO ledger
  // movements; the client never invents ingredient lines.
  public addProductionBatch(batchData: Partial<ProductionBatchRun> & { batchMixId?: string }): ProductionBatchRun {
    const newBatch: ProductionBatchRun = {
      id: `pbr-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      batchNumber: batchData.batchNumber || '',
      date: batchData.date || new Date().toISOString().split('T')[0],
      plantUnit: batchData.plantUnit || '',
      targetItemId: batchData.targetItemId || '',
      targetItemName: batchData.targetItemName || '',
      targetQuantity: batchData.targetQuantity || 0,
      unit: batchData.unit || '',
      mixTemperatureCelsius: batchData.mixTemperatureCelsius,
      supervisorName: batchData.supervisorName || '',
      rawMaterialsConsumed: batchData.rawMaterialsConsumed || [],
      batchMixId: batchData.batchMixId,
      createdAt: new Date().toISOString(),
      ...batchData,
    };
    this.productionBatches.unshift(newBatch);
    this.notify();
    // Adopt the SERVER-minted batch (authoritative id + BTN number + resolved
    // consumed lines). The create also MOVES INVENTORY (FIFO consumption +
    // output lot) — resync so item stocks adopt the ledger everywhere.
    api
      .createBatch(batchData)
      .then(async (res) => {
        const created = res?.data;
        if (created?.id) {
          this.productionBatches = this.productionBatches.map((b) => (b.id === newBatch.id ? { ...created } : b));
          this.notify();
        }
        await this.loadCollections(['productionBatches', 'items']);
      })
      .catch((err) => {
        // The server refused the run (recipe rules / consumption failure) —
        // roll the optimistic placeholder back instead of leaving a phantom
        // run on screen.
        this.productionBatches = this.productionBatches.filter((b) => b.id !== newBatch.id);
        this.notify();
        this.loadCollections(['productionBatches', 'items']);
        console.error('[CloudStore] addProductionBatch cloud error:', err);
        alert(`Failed to record the run: ${err?.message || 'server error'}`);
      });
    return newBatch;
  }

  public deleteProductionBatch(id: string): boolean {
    const exists = this.productionBatches.some((b) => b.id === id);
    if (exists) {
      this.productionBatches = this.productionBatches.filter((b) => b.id !== id);
      this.notify();
      api.deleteBatch(id).then(() => this.refreshAfter(['productionBatches', 'items'])).catch((err) => console.error('[CloudStore] deleteProductionBatch cloud error:', err));
      return true;
    }
    return false;
  }

  // Logistics: Vehicles, Drivers, Trip Slips (+ Tyre serials via inventoryUnits)
  public addVehicle(v: Partial<Vehicle>): Vehicle {
    // documentIds ride the create payload (staged documents — the server links
    // them once the authoritative vehicle id is minted) but are NEVER stored
    // on the optimistic local vehicle row.
    const { documentIds, ...storedVehData } = v as typeof v & { documentIds?: string[] };
    const newVeh: Vehicle = {
      id: `veh-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      vehicleNo: storedVehData.vehicleNo || (storedVehData as any).plateNumber || '',
      type: storedVehData.type || 'tipper',
      capacityTonnes: storedVehData.capacityTonnes || (storedVehData as any).capacityTons || 25,
      ownership: storedVehData.ownership || 'owned',
      status: storedVehData.status || 'available',
      createdAt: new Date().toISOString(),
      ...storedVehData,
    };
    this.vehicles.unshift(newVeh);
    this.notify();
    // Adopt the SERVER-minted vehicle (authoritative id) — trip slips and
    // tyre mounts referencing it must never keep the placeholder id.
    api
      .createVehicle(v)
      .then((res) => {
        const created = res?.data;
        if (created?.id) {
          this.vehicles = this.vehicles.map((veh) => (veh.id === newVeh.id ? { ...created } : veh));
          this.notify();
        }
      })
      .then(() => this.refreshAfter(['vehicles']))
      .catch((err) => console.error('[CloudStore] addVehicle cloud error:', err));
    return newVeh;
  }

  public updateVehicle(id: string, updates: Partial<Vehicle>): Vehicle | null {
    let updated: Vehicle | null = null;
    this.vehicles = this.vehicles.map((v) => {
      if (v.id === id) {
        updated = { ...v, ...updates };
        return updated;
      }
      return v;
    });
    if (updated) {
      this.notify();
      api.updateVehicle(id, updates).then(() => this.refreshAfter(['vehicles'])).catch((err) => console.error('[CloudStore] updateVehicle cloud error:', err));
    }
    return updated;
  }

  public deleteVehicle(id: string): boolean {
    const exists = this.vehicles.some((v) => v.id === id);
    if (exists) {
      this.vehicles = this.vehicles.filter((v) => v.id !== id);
      this.notify();
      api.deleteVehicle(id).then(() => this.refreshAfter(['vehicles'])).catch((err) => console.error('[CloudStore] deleteVehicle cloud error:', err));
      return true;
    }
    return false;
  }

  public addDriver(d: Partial<Driver>): Driver {
    const newDriver: Driver = {
      id: `dr-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      name: d.name || '',
      licenseNo: d.licenseNo || (d as any).licenseNumber || '',
      phone: d.phone || '',
      status: d.status || 'available',
      createdAt: new Date().toISOString(),
      ...d,
    };
    this.drivers.unshift(newDriver);
    this.notify();
    // Adopt the SERVER-minted driver (authoritative id) — trip slips referencing
    // the driver must never keep the optimistic placeholder id.
    api
      .createDriver(d)
      .then((res) => {
        const created = res?.data;
        if (created?.id) {
          this.drivers = this.drivers.map((dr) => (dr.id === newDriver.id ? { ...created } : dr));
          this.notify();
        }
      })
      .then(() => this.refreshAfter(['drivers']))
      .catch((err) => console.error('[CloudStore] addDriver cloud error:', err));
    return newDriver;
  }

  public updateDriver(id: string, updates: Partial<Driver>): Driver | null {
    let updated: Driver | null = null;
    this.drivers = this.drivers.map((d) => {
      if (d.id === id) {
        updated = { ...d, ...updates };
        return updated;
      }
      return d;
    });
    if (updated) {
      this.notify();
      api.updateDriver(id, updates).then(() => this.refreshAfter(['drivers'])).catch((err) => console.error('[CloudStore] updateDriver cloud error:', err));
    }
    return updated;
  }

  public deleteDriver(id: string): boolean {
    const exists = this.drivers.some((d) => d.id === id);
    if (exists) {
      this.drivers = this.drivers.filter((d) => d.id !== id);
      this.notify();
      api.deleteDriver(id).then(() => this.refreshAfter(['drivers'])).catch((err) => console.error('[CloudStore] deleteDriver cloud error:', err));
      return true;
    }
    return false;
  }

  public addTripSlip(s: Partial<TripSlip>): TripSlip {
    const newSlip: TripSlip = {
      id: `ts-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      slipNumber: s.slipNumber || `TS-${Date.now().toString().substr(-6)}`,
      date: s.date || new Date().toISOString().split('T')[0],
      time: s.time || new Date().toLocaleTimeString(),
      vehicleId: s.vehicleId || '',
      vehicleNo: s.vehicleNo || (s as any).vehiclePlate || '',
      driverId: s.driverId || '',
      driverName: s.driverName || '',
      tripType: s.tripType || 'outward',
      materialName: s.materialName || (s as any).materialType || '',
      netWeightTonnes: s.netWeightTonnes || 0,
      destination: s.destination || '',
      status: s.status || 'transit',
      fuelIssuedLiters: s.fuelIssuedLiters || 0,
      cashAdvanceRupees: s.cashAdvanceRupees || 0,
      createdAt: new Date().toISOString(),
      ...s,
    };
    this.tripSlips.unshift(newSlip);
    this.notify();
    // Adopt the SERVER-minted slip (authoritative id) — follow-up edits and
    // vehicle/driver status syncs must never target the placeholder id. The
    // create also flips vehicle/driver status server-side — resync so the
    // fleet lists adopt it.
    api
      .createTripSlip(s)
      .then(async (res) => {
        const created = res?.data;
        if (created?.id) {
          this.tripSlips = this.tripSlips.map((ts) => (ts.id === newSlip.id ? { ...created } : ts));
          this.notify();
        }
        await this.loadCollections(['tripSlips']);
      })
      .catch((err) => console.error('[CloudStore] addTripSlip cloud error:', err));
    return newSlip;
  }

  public updateTripSlip(id: string, updates: Partial<TripSlip>): TripSlip | null {
    let updated: TripSlip | null = null;
    this.tripSlips = this.tripSlips.map((s) => {
      if (s.id === id) {
        updated = { ...s, ...updates };
        return updated;
      }
      return s;
    });
    if (updated) {
      this.notify();
      api.updateTripSlip(id, updates).then(() => this.refreshAfter(['tripSlips'])).catch((err) => console.error('[CloudStore] updateTripSlip cloud error:', err));
    }
    return updated;
  }

  public deleteTripSlip(id: string): boolean {
    const exists = this.tripSlips.some((s) => s.id === id);
    if (exists) {
      this.tripSlips = this.tripSlips.filter((s) => s.id !== id);
      this.notify();
      api.deleteTripSlip(id).then(() => this.refreshAfter(['tripSlips'])).catch((err) => console.error('[CloudStore] deleteTripSlip cloud error:', err));
      return true;
    }
    return false;
  }

  // TYRE STANDALONE STORE RETIRED (2026-11-17) — tyre serials live in
  // inventory_units via addInventoryUnit/deploy/return; the legacy Tyre table
  // methods (addTyre/updateTyre/deleteTyre) are removed.

  // Vehicle EMI ledger — auto cron rows appear via refresh; 'manual' rows are
  // recorded (and ANY row edited/removed) by the operator from the EMI tab.
  // Every mutation also refreshes 'accounts' + 'vehicleEmiEntries' so the
  // account balances (server rebalances on the entry itself) and the ledger
  // adopt the server state.
  public addVehicleEmiEntry(entry: Partial<VehicleEmiEntry>): VehicleEmiEntry {
    const newEntry: VehicleEmiEntry = {
      id: `vem-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      vehicleId: entry.vehicleId || '',
      accountId: entry.accountId || '',
      date: entry.date || new Date().toISOString().split('T')[0],
      amount: Number(entry.amount) || 0,
      source: entry.source || 'manual',
      notes: entry.notes || undefined,
      createdAt: new Date().toISOString(),
      ...entry,
    } as VehicleEmiEntry;
    const stored = { ...newEntry } as any;
    delete stored.vehicleNo;
    delete stored.accountName;
    this.vehicleEmiEntries.unshift(newEntry);
    this.notify();
    api
      .createVehicleEmiEntry(stored)
      .then(async (res) => {
        if (res?.data?.id) {
          this.vehicleEmiEntries = this.vehicleEmiEntries.map((e) => (e.id === newEntry.id ? res.data : e));
          this.notify();
        }
        await this.refreshAfter(['vehicleEmiEntries', 'accounts']);
      })
      .catch((err) => console.error('[CloudStore] addVehicleEmiEntry cloud error:', err));
    return newEntry;
  }

  public updateVehicleEmiEntry(id: string, updates: Partial<VehicleEmiEntry>): VehicleEmiEntry | null {
    let updated: VehicleEmiEntry | null = null;
    this.vehicleEmiEntries = this.vehicleEmiEntries.map((e) => {
      if (e.id === id) {
        updated = { ...e, ...updates };
        return updated;
      }
      return e;
    });
    if (updated) {
      this.notify();
      api
        .updateVehicleEmiEntry(id, updates)
        .then(async () => {
          await this.refreshAfter(['vehicleEmiEntries', 'accounts']);
        })
        .catch((err) => console.error('[CloudStore] updateVehicleEmiEntry cloud error:', err));
    }
    return updated;
  }

  public deleteVehicleEmiEntry(id: string): boolean {
    const exists = this.vehicleEmiEntries.some((e) => e.id === id);
    if (exists) {
      this.vehicleEmiEntries = this.vehicleEmiEntries.filter((e) => e.id !== id);
      this.notify();
      api
        .deleteVehicleEmiEntry(id)
        .then(async () => {
          await this.refreshAfter(['vehicleEmiEntries', 'accounts']);
        })
        .catch((err) => console.error('[CloudStore] deleteVehicleEmiEntry cloud error:', err));
      return true;
    }
    return false;
  }

  public getVehicleExpenses(vehicleId?: string): VehicleExpenseEntry[] {
    const list = (this.vehicleExpenses || [])
      .filter((e) => (vehicleId ? e.vehicleId === vehicleId : true))
      .map((e) => ({
        ...e,
        vehicleNo: this.vehicles.find((v) => v.id === e.vehicleId)?.vehicleNo || e.vehicleNo,
        accountName: this.accounts.find((a) => a.id === e.accountId)?.name || e.accountName,
      }))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.createdAt).localeCompare(String(a.createdAt)));
    return list;
  }

  public addVehicleExpenseEntry(entry: Partial<VehicleExpenseEntry>): VehicleExpenseEntry {
    const newEntry: VehicleExpenseEntry = {
      id: `vxe-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      entryType: (entry.entryType as any) || 'expense',
      vehicleId: entry.vehicleId || '',
      accountId: entry.accountId || '',
      date: entry.date || new Date().toISOString().split('T')[0],
      amount: Number(entry.amount) || 0,
      notes: entry.notes || undefined,
      createdAt: new Date().toISOString(),
      ...entry,
    } as VehicleExpenseEntry;
    const stored = { ...newEntry } as any;
    // documentIds ride the create payload (staged uploads link on the server
    // via extractDocumentIds → linkExpenseDocuments) — never hydrated fields
    delete stored.vehicleNo;
    delete stored.accountName;
    this.vehicleExpenses.unshift(newEntry);
    this.notify();
    api
      .createVehicleExpenseEntry(stored)
      .then(async (res) => {
        if (res?.data?.id) {
          this.vehicleExpenses = this.vehicleExpenses.map((e) => (e.id === newEntry.id ? res.data : e));
          this.notify();
        }
        await this.refreshAfter(['vehicleExpenses', 'accounts']);
      })
      .catch((err) => console.error('[CloudStore] addVehicleExpenseEntry cloud error:', err));
    return newEntry;
  }

  public updateVehicleExpenseEntry(id: string, updates: Partial<VehicleExpenseEntry>): VehicleExpenseEntry | null {
    let updated: VehicleExpenseEntry | null = null;
    this.vehicleExpenses = this.vehicleExpenses.map((e) => {
      if (e.id === id) {
        updated = { ...e, ...updates };
        return updated;
      }
      return e;
    });
    if (updated) {
      this.notify();
      api
        .updateVehicleExpenseEntry(id, updates)
        .then(async () => {
          await this.refreshAfter(['vehicleExpenses', 'accounts']);
        })
        .catch((err) => console.error('[CloudStore] updateVehicleExpenseEntry cloud error:', err));
    }
    return updated;
  }

  public deleteVehicleExpenseEntry(id: string): boolean {
    const exists = this.vehicleExpenses.some((e) => e.id === id);
    if (exists) {
      this.vehicleExpenses = this.vehicleExpenses.filter((e) => e.id !== id);
      this.notify();
      api
        .deleteVehicleExpenseEntry(id)
        .then(async () => {
          await this.refreshAfter(['vehicleExpenses', 'accounts']);
        })
        .catch((err) => console.error('[CloudStore] deleteVehicleExpenseEntry cloud error:', err));
      return true;
    }
    return false;
  }

  /**
   * Upcoming/overdue vehicle EMI deductions for the header bell + dashboard
   * widget. Alert rule (client directive): raise the alert TWO DAYS before
   * the EMI date — `daysUntil` 0 (today), 1 or 2 — and also flag overdue
   * deductions whose due date has passed with no ledger entry posted yet
   * (tenure not exhausted, loan not closed).
   */
  public getVehicleEmiAlerts(): Array<{
    vehicleId: string;
    vehicleNo: string;
    accountId: string;
    accountName: string;
    amount: number;
    dueDate: string;
    /** negative = overdue by |daysUntil| days */
    daysUntil: number;
    /** RED alert: the linked account's balance is lower than the EMI amount */
    shortOfFunds: boolean;
    accountBalance: number;
  }> {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const todayMs = Date.parse(`${today}T00:00:00Z`);
    const alerts: Array<{
      vehicleId: string;
      vehicleNo: string;
      accountId: string;
      accountName: string;
      amount: number;
      dueDate: string;
      daysUntil: number;
      shortOfFunds: boolean;
      accountBalance: number;
    }> = [];

    for (const v of this.vehicles) {
      const emi = (v as any).emiDetails;
      if (!emi || !emi.hasEmi || !emi.emiAccountId || !(Number(emi.monthlyEmiAmount) > 0) || emi.status === 'closed') continue;
      const dueDay = Math.min(31, Math.max(1, Number(emi.emiDueDay) || 10));
      const account = this.accounts.find((a) => a.id === emi.emiAccountId);
      // Scan this month and next 2: the first due date on/after today that
      // either has no posted entry for that month yet (upcoming/overdue) or
      // that the entry stream hasn't reached — plus any overdue month this
      // window whose deduction never landed.
      const candidates: string[] = [];
      const now = new Date(`${today}T00:00:00Z`);
      for (let addM = 0; addM <= 2; addM++) {
        const m0 = now.getUTCMonth() + addM;
        const y = now.getUTCFullYear() + Math.floor(m0 / 12);
        const m = m0 % 12;
        const lastDay = new Date(y, m + 1, 0).getDate();
        const day = Math.min(dueDay, lastDay);
        candidates.push(`${y}-${String(m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
      }
      const entriesForVehicle = this.vehicleEmiEntries.filter((e) => e.vehicleId === v.id);
      const postedMonths = new Set(entriesForVehicle.map((e) => String(e.date).slice(0, 7)));

      for (const dueDate of candidates) {
        const dueMs = Date.parse(`${dueDate}T00:00:00Z`);
        const daysUntil = Math.round((dueMs - todayMs) / 86_400_000);
        const monthKey = dueDate.slice(0, 7);
        if (postedMonths.has(monthKey)) continue;
        // Only surface within/around the alert window or overdue months
        if (daysUntil > 2) continue;
        if (daysUntil < 0 && !account) continue;
        const accountBalance = Number(account?.currentBalance) || 0;
        alerts.push({
          vehicleId: v.id,
          vehicleNo: v.vehicleNo,
          accountId: emi.emiAccountId,
          accountName: account?.name || 'Linked account',
          amount: Number(emi.monthlyEmiAmount) || 0,
          dueDate,
          daysUntil,
          shortOfFunds: accountBalance < (Number(emi.monthlyEmiAmount) || 0),
          accountBalance,
        });
      }
    }
    return alerts.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  }

  // Employees & HR
  public addEmployee(emp: Partial<Employee>): Employee {
    const newEmp: Employee = {
      id: `emp-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      name: emp.name || '',
      role: emp.role || 'driver',
      phone: emp.phone || '',
      salaryBase: emp.salaryBase || (emp as any).salary || 0,
      salaryType: emp.salaryType || 'monthly',
      status: emp.status || 'active',
      joiningDate: emp.joiningDate || new Date().toISOString().split('T')[0],
      createdAt: new Date().toISOString(),
      ...emp,
    };
    // documentIds (staged Aadhaar/PAN uploads) ride the CREATE payload so the
    // server links them once the authoritative id is minted — they must never
    // persist on the client row itself (same contract as createParty).
    delete (newEmp as any).documentIds;
    this.employees.unshift(newEmp);
    this.notify();
    // Adopt the SERVER-minted employee (authoritative id) — attendance,
    // leave and payroll records must never target the placeholder id.
    api
      .createEmployee(emp)
      .then((res) => {
        const created = res?.data;
        if (created?.id) {
          this.employees = this.employees.map((e) => (e.id === newEmp.id ? { ...created } : e));
          this.notify();
        }
      })
      .then(() => this.refreshAfter(['employees']))
      .catch((err) => console.error('[CloudStore] addEmployee cloud error:', err));
    return newEmp;
  }

  public updateEmployee(id: string, updates: Partial<Employee>): Employee | null {
    // Edit-mode uploads link immediately via the documents endpoint, so
    // documentIds should never ride an update payload.
    delete (updates as any).documentIds;
    let updated: Employee | null = null;
    this.employees = this.employees.map((e) => {
      if (e.id === id) {
        updated = { ...e, ...updates };
        return updated;
      }
      return e;
    });
    if (updated) {
      this.notify();
      api.updateEmployee(id, updates).then(() => this.refreshAfter(['employees'])).catch((err) => console.error('[CloudStore] updateEmployee cloud error:', err));
    }
    return updated;
  }

  public deleteEmployee(id: string): boolean {
    const exists = this.employees.some((e) => e.id === id);
    if (exists) {
      this.employees = this.employees.filter((e) => e.id !== id);
      this.notify();
      api.deleteEmployee(id).then(() => this.refreshAfter(['employees'], true)).catch((err) => console.error('[CloudStore] deleteEmployee cloud error:', err));
      return true;
    }
    return false;
  }

  /**
   * Driver → vehicle assignment from the employee's profile. Optimistically
   * mirrors the server's rule in the vehicle cache (claim the chosen vehicle
   * on the picked shift — day sets currentDriverId, night sets nightDriverId
   * (2026-12-17, two drivers per vehicle; a night claim never evicts the day
   * driver and NO other holding is touched — one driver may hold day on one
   * vehicle, night on another, and both shifts on the same/different
   * vehicles) / release the freed one — the FK lives on the vehicle row),
   * then the server call re-fetches the authoritative vehicle set.
   */
  public assignEmployeeVehicle(
    empId: string,
    opts: { vehicleId?: string; releaseVehicleId?: string; shift?: 'day' | 'night' }
  ): void {
    const shift = opts.shift === 'night' ? 'night' : 'day';
    const slotOf = (v: Vehicle) => (shift === 'day' ? v.currentDriverId : v.nightDriverId);
    const setSlot = (v: Vehicle, empIdOrUndefined: string | undefined) =>
      (shift === 'day'
        ? { ...v, currentDriverId: empIdOrUndefined }
        : { ...v, nightDriverId: empIdOrUndefined });
    // The slot a vehicle holds the driver on (release matches whichever slot)
    const holdSlotOf = (v: Vehicle) =>
      v.currentDriverId === empId ? 'day' : v.nightDriverId === empId ? 'night' : undefined;
    let next = this.vehicles.map((v) => {
      if (opts.vehicleId && v.id === opts.vehicleId && slotOf(v) !== empId) {
        return setSlot(v, empId);
      }
      // Release: free that vehicle's slot the driver holds
      if (!opts.vehicleId && opts.releaseVehicleId && v.id === opts.releaseVehicleId &&
          holdSlotOf(v) !== undefined) {
        return holdSlotOf(v) === 'night' ? { ...v, nightDriverId: undefined } : { ...v, currentDriverId: undefined };
      }
      return v;
    });
    this.vehicles = next;
    this.notify();
    api
      .assignEmployeeVehicle(empId, opts)
      .then(() => this.refreshAfter(['vehicles']))
      .catch((err) => console.error('[CloudStore] assignEmployeeVehicle cloud error:', err));
  }

  public async bulkAddAttendance(records: any[]): Promise<void> {
    // SHIFT-KEYED (2026-12-02): day and night are SEPARATE records for the
    // same date — the merge/adopt key MUST include the shift or the night
    // save overwrites the day record in this cache (the grid would show the
    // night status standing alone / the day record vanishing).
    const shiftOf = (r: any) => (r?.shift === 'night' ? 'night' : 'day');
    const recs: EmployeeAttendance[] = records.map((r, idx) => ({
      id: r.id || `att-${Date.now()}-${idx}`,
      employeeId: r.employeeId || '',
      employeeName: r.employeeName || '',
      date: r.date || new Date().toISOString().split('T')[0],
      status: r.status || 'present',
      ...r,
    }));
    recs.forEach((rec) => {
      const existingIdx = this.attendance.findIndex(
        (a) =>
          a.employeeId === rec.employeeId &&
          a.date === rec.date &&
          (a.shift || 'day') === shiftOf(rec)
      );
      if (existingIdx >= 0) {
        this.attendance[existingIdx] = { ...this.attendance[existingIdx], ...rec };
      } else {
        this.attendance.push(rec);
      }
    });
    this.notify();
    // One post per record; the merged local rows are what the open sheet
    // renders — the sheet re-fetches its own date only AFTER these settle
    // (no whole-table reload: reads are date-scoped).
    const results = await Promise.allSettled(
      recs.map((rec) => api.recordAttendance(rec))
    );
    // Adopt the SERVER's rows (authoritative id/content) wherever a post
    // succeeded — surface any FAILED post loudly (a failing save must never
    // disappear into the sheet's next fetch)
    const failedMessages: string[] = [];
    results.forEach((r, i) => {
      const rec = recs[i];
      if (r.status === 'rejected') {
        const msg = (r as PromiseRejectedResult).reason?.message || String(r.reason);
        console.error('[CloudStore] recordAttendance FAILED:', rec?.employeeName, rec?.date, msg);
        failedMessages.push(`${rec?.employeeName || 'unknown'} (${rec?.date}): ${msg}`);
      }
      const created = r.status === 'fulfilled' ? r.value?.data : undefined;
      if (created?.id && created.employeeId && created.date) {
        const idx = this.attendance.findIndex(
          (a) =>
            a.employeeId === created.employeeId &&
            a.date === created.date &&
            (a.shift || 'day') === shiftOf(created)
        );
        if (idx >= 0) {
          this.attendance[idx] = created;
        }
      }
    });
    if (recs.length > 0) {
      this.notify();
    }
    // A FAILED post must be loud (2026-12-02): the in-memory row merged, a
    // wage accrual may even exist, but the DB row is missing — the grid
    // (a DB read) shows nothing and the split-brain confuses the operator.
    if (failedMessages.length > 0) {
      alert(
        `Attendance save FAILED for ${failedMessages.length} record(s) — they are NOT saved.\n\n` +
        failedMessages.slice(0, 5).join('\n')
      );
    }
  }

  public updateAttendance(id: string, updates: Partial<EmployeeAttendance>): void {
    this.attendance = this.attendance.map((a) => (a.id === id ? { ...a, ...updates } : a));
    this.notify();
  }

  public recordPunch(...args: any[]): void {
    const employeeId = args[0];
    const punch = typeof args[1] === 'object' ? args[1] : { type: args[1], time: args[2] || new Date().toLocaleTimeString() };
    const today = new Date().toISOString().split('T')[0];
    const existing = this.attendance.find((a) => a.employeeId === employeeId && a.date === today);
    if (existing) {
      existing.punchLogs = [...(existing.punchLogs || []), punch];
      this.notify();
    }
  }

  public addLeave(leave: Partial<EmployeeLeave>): EmployeeLeave {
    const newLeave: EmployeeLeave = {
      id: `lv-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      employeeId: leave.employeeId || '',
      employeeName: leave.employeeName || '',
      leaveType: leave.leaveType || 'casual',
      startDate: leave.startDate || '',
      endDate: leave.endDate || '',
      totalDays: leave.totalDays || 1,
      reason: leave.reason || '',
      status: leave.status || 'pending',
      createdAt: new Date().toISOString(),
      ...leave,
    };
    this.leaves.unshift(newLeave);
    this.notify();
    // Adopt the SERVER-minted leave (authoritative id) — approval edits made
    // before any refresh must never target the optimistic placeholder id.
    api
      .applyLeave(leave)
      .then((res) => {
        const created = res?.data;
        if (created?.id) {
          this.leaves = this.leaves.map((l) => (l.id === newLeave.id ? { ...created } : l));
          this.notify();
        }
      })
      .catch((err) => console.error('[CloudStore] addLeave cloud error:', err));
    return newLeave;
  }

  public updateLeave(id: string, updates: Partial<EmployeeLeave>): EmployeeLeave | null {
    let updated: EmployeeLeave | null = null;
    this.leaves = this.leaves.map((l) => {
      if (l.id === id) {
        updated = { ...l, ...updates };
        return updated;
      }
      return l;
    });
    if (updated) {
      this.notify();
    }
    return updated;
  }

  public deleteLeave(id: string): boolean {
    const exists = this.leaves.some((l) => l.id === id);
    if (exists) {
      this.leaves = this.leaves.filter((l) => l.id !== id);
      this.notify();
      return true;
    }
    return false;
  }

  public addEmployeePayment(pay: Partial<EmployeePayment>): EmployeePayment {
    const newPay = this.hydrateEmployeePaymentNames({
      id: `pay-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      employeeId: pay.employeeId || '',
      date: pay.date || new Date().toISOString().split('T')[0],
      type: pay.type || 'salary',
      amount: pay.amount || 0,
      paymentMode: pay.paymentMode || 'cash',
      createdAt: new Date().toISOString(),
      ...pay,
    } as EmployeePayment);
    this.employeePayments.unshift(newPay);
    this.notify();
    // Adopt the SERVER-minted payment (authoritative id) — voucher detail
    // edits must never target the optimistic placeholder id.
    api
      .addEmployeePayment(pay)
      .then((res) => {
        const created = res?.data;
        if (created?.id) {
          this.employeePayments = this.employeePayments.map((p) => (p.id === newPay.id ? { ...created } : p));
          this.notify();
        }
      })
      .then(() => this.refreshAfter(['employeePayments', 'accounts']))
      .catch((err) => console.error('[CloudStore] addEmployeePayment cloud error:', err));
    return newPay;
  }

  /** Deletes a payroll payment; the server reverses it out of the account ledger. */
  public deleteEmployeePayment(id: string): boolean {
    const exists = this.employeePayments.some((p) => p.id === id);
    if (exists) {
      this.employeePayments = this.employeePayments.filter((p) => p.id !== id);
      this.notify();
      api.deleteEmployeePayment(id).then(() => this.refreshAfter(['employeePayments', 'accounts'])).catch((err) => console.error('[CloudStore] deleteEmployeePayment cloud error:', err));
      return true;
    }
    return false;
  }

  /** Resolves the display names for a payroll row from the client-side masters */
  private hydrateEmployeePaymentNames(pay: EmployeePayment): EmployeePayment {
    return {
      ...pay,
      employeeName: this.employees.find((e) => e.id === pay.employeeId)?.name || pay.employeeName,
      accountName: pay.accountId ? this.accounts.find((a) => a.id === pay.accountId)?.name : undefined,
    };
  }

  /**
   * Edits a recorded payroll payment (amount/date/type/mode/account/refs).
   * employeeName/accountName are display-only (JOIN/read-time hydrated) and
   * never ride the PUT; both ledgers reconcile server-side when the account
   * or amount moves.
   */
  public updateEmployeePayment(id: string, updates: Partial<EmployeePayment>): EmployeePayment | null {
    delete (updates as any).employeeName;
    delete (updates as any).accountName;
    let updated: EmployeePayment | null = null;
    this.employeePayments = this.employeePayments.map((p) => {
      if (p.id === id) {
        updated = this.hydrateEmployeePaymentNames({ ...p, ...updates });
        return updated;
      }
      return p;
    });
    if (updated) {
      this.notify();
      api.updateEmployeePayment(id, updates).then(() => this.refreshAfter(['employeePayments', 'accounts'])).catch((err) => console.error('[CloudStore] updateEmployeePayment cloud error:', err));
    }
    return updated;
  }

  // --- EMPLOYEE LEDGER (virtual accounts) ---

  /** Resolves display names on an optimistic ledger row from the client masters */
  private hydrateEmployeeLedgerNames(t: EmployeeLedgerTransaction): EmployeeLedgerTransaction {
    return {
      ...t,
      employeeName: this.employees.find((e) => e.id === t.employeeId)?.name || t.employeeName,
      accountName: t.accountId ? this.accounts.find((a) => a.id === t.accountId)?.name : undefined,
    };
  }

  public addEmployeeLedgerTransaction(txn: Partial<EmployeeLedgerTransaction>): EmployeeLedgerTransaction {
    const newTxn = this.hydrateEmployeeLedgerNames({
      id: `elt-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      employeeId: txn.employeeId || '',
      date: txn.date || new Date().toISOString().split('T')[0],
      type: txn.type as EmployeeLedgerTransaction['type'],
      amount: Number(txn.amount) || 0,
      reason: txn.reason || '',
      createdAt: new Date().toISOString(),
      source: 'manual',
      ...txn,
    } as EmployeeLedgerTransaction);
    this.employeeLedgerTransactions.unshift(newTxn);
    this.notify();
    // Adopt the SERVER-minted row (authoritative id) and refresh the accounts:
    // a bank-linked row moves real money on the Cash/Bank side.
    api
      .addEmployeeLedgerTransaction(txn)
      .then((res) => {
        const created = res?.data;
        if (created?.id) {
          this.employeeLedgerTransactions = this.employeeLedgerTransactions.map((t) =>
            t.id === newTxn.id ? { ...created } : t
          );
          this.notify();
        }
      })
      .then(() => this.refreshAfter(['employeeLedgerTransactions', 'accounts']))
      .catch((err) => console.error('[CloudStore] addEmployeeLedgerTransaction cloud error:', err));
    return newTxn;
  }

  /** Locked auto rows (wage accruals) are rejected with a thrown error server-side. */
  public updateEmployeeLedgerTransaction(id: string, updates: Partial<EmployeeLedgerTransaction>): EmployeeLedgerTransaction | null {
    let updated: EmployeeLedgerTransaction | null = null;
    this.employeeLedgerTransactions = this.employeeLedgerTransactions.map((t) => {
      if (t.id === id) {
        if (t.source === 'accrual_engine') return t;
        updated = this.hydrateEmployeeLedgerNames({ ...t, ...updates, id: t.id, createdAt: t.createdAt });
        return updated;
      }
      return t;
    });
    if (updated) {
      this.notify();
      api.updateEmployeeLedgerTransaction(id, updates).then(() => this.refreshAfter(['employeeLedgerTransactions', 'accounts'])).catch((err) => console.error('[CloudStore] updateEmployeeLedgerTransaction cloud error:', err));
    }
    return updated;
  }

  public deleteEmployeeLedgerTransaction(id: string): boolean {
    const row = this.employeeLedgerTransactions.find((t) => t.id === id);
    if (!row || row.source === 'accrual_engine') return false;
    this.employeeLedgerTransactions = this.employeeLedgerTransactions.filter((t) => t.id !== id);
    this.notify();
    api.deleteEmployeeLedgerTransaction(id).then(() => this.refreshAfter(['employeeLedgerTransactions', 'accounts'])).catch((err) => console.error('[CloudStore] deleteEmployeeLedgerTransaction cloud error:', err));
    return true;
  }

  // Evidence Files & Folders
  public addFolder(folderData: Partial<EvidenceFolder>): EvidenceFolder {
    const newFolder: EvidenceFolder = {
      id: `fld-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      name: folderData.name || 'New Folder',
      entityType: folderData.entityType || 'general',
      parentId: folderData.parentId ?? null,
      isSystemGenerated: folderData.isSystemGenerated ?? false,
      color: folderData.color || '#0284c7',
      description: folderData.description || '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...folderData,
    };
    this.evidenceFolders.unshift(newFolder);
    this.notify();
    return newFolder;
  }

  public updateFolder(id: string, updates: Partial<EvidenceFolder>): EvidenceFolder | null {
    let updated: EvidenceFolder | null = null;
    this.evidenceFolders = this.evidenceFolders.map((f) => {
      if (f.id === id) {
        updated = { ...f, ...updates, updatedAt: new Date().toISOString() };
        return updated;
      }
      return f;
    });
    if (updated) {
      this.notify();
    }
    return updated;
  }

  public deleteFolder(id: string): boolean {
    const exists = this.evidenceFolders.some((f) => f.id === id);
    if (exists) {
      this.evidenceFolders = this.evidenceFolders.filter((f) => f.id !== id);
      this.evidenceFiles = this.evidenceFiles.filter((f) => f.folderId !== id);
      this.notify();
      return true;
    }
    return false;
  }

  public addFile(fileData: Partial<EvidenceFile>): EvidenceFile {
    const newFile: EvidenceFile = {
      id: `ef-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      folderId: fileData.folderId || 'fld-gen-1',
      name: fileData.name || 'Untitled File',
      size: fileData.size || 0,
      type: fileData.type || 'application/octet-stream',
      entityType: fileData.entityType || 'general',
      createdAt: new Date().toISOString(),
      ...fileData,
    };
    this.evidenceFiles.unshift(newFile);
    this.notify();
    return newFile;
  }

  public deleteFile(id: string): boolean {
    const exists = this.evidenceFiles.some((f) => f.id === id);
    if (exists) {
      this.evidenceFiles = this.evidenceFiles.filter((f) => f.id !== id);
      this.notify();
      return true;
    }
    return false;
  }

  // Backup & Restore
  public getFullSnapshot(): any {
    return {
      version: '1.0.0',
      lastUpdated: new Date().toISOString(),
      settings: this.settings,
      parties: this.parties,
      transactions: this.transactions,
      items: this.items,
      categories: this.categories,
      units: this.units,
      locations: this.locations,
      productionBatches: this.productionBatches,
      batchMixes: this.batchMixes,
      orders: this.orders,
      sales: this.sales,
      purchases: this.purchases,
      vehicles: this.vehicles,
      drivers: this.drivers,
      tripSlips: this.tripSlips,
      employees: this.employees,
      attendance: this.attendance,
      leaves: this.leaves,
      employeePayments: this.employeePayments,
      employeeLedgerTransactions: this.employeeLedgerTransactions,
      accounts: this.accounts,
      transfers: this.transfers,
      adjustments: this.adjustments,
      stockAdjustments: this.stockAdjustments,
      evidenceFolders: this.evidenceFolders,
      evidenceFiles: this.evidenceFiles,
    };
  }

  public exportBackup(): string {
    return JSON.stringify(this.getFullSnapshot(), null, 2);
  }

  public importBackup(content: string): { success: boolean; message: string } {
    try {
      const parsed = JSON.parse(content);
      api.restoreBackup(parsed).then(() => this.syncWithServer(true)).catch((err) => console.error('[CloudStore] restoreBackup cloud error:', err));
      return { success: true, message: 'Cloud database snapshot uploaded and queued for hydration.' };
    } catch (e: any) {
      return { success: false, message: e.message || 'Failed to parse JSON backup.' };
    }
  }

  public async purgeDemoData(): Promise<{ success: boolean; message: string }> {
    const res = await api.purgeDemoData();
    await this.syncWithServer(true);
    return res;
  }
}

export const cloudStore = new CloudStore();
export { cloudStore as localDb };
