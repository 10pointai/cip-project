import { useState, useEffect, useCallback } from 'react';
import { cloudStore, SidebarCounts } from '../services/cloudStore';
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
  ProductionBatchRun,
  BatchMix,
  InventoryUnit,
  Order,
  Sale,
  Purchase,
  Employee,
  EmployeeAttendance,
  EmployeeLeave,
  EmployeePayment,
  EmployeeLedgerTransaction,
  Vehicle,
  Driver,
  TripSlip,
  VehicleEmiEntry,
  VehicleExpenseEntry,
  CashBankAccount,
  InternalTransfer,
  AccountAdjustment,
  StockAdjustmentType,
  ItemStockAdjustment,
  EvidenceFolder,
  EvidenceFile,
  SaleInvoice,
  AppDefault,
} from '../types';

export function useDatabase() {
  const [parties, setParties] = useState<Party[]>(() => cloudStore.getParties());
  const [transactions, setTransactions] = useState<Transaction[]>(() => cloudStore.getTransactions());
  const [settings, setSettings] = useState<CompanySettings>(() => cloudStore.getSettings());
  const [items, setItems] = useState<Item[]>(() => cloudStore.getItems());
  const [categories, setCategories] = useState<ItemCategory[]>(() => cloudStore.getCategories());
  const [units, setUnits] = useState<ItemUnit[]>(() => cloudStore.getUnits());
  const [locations, setLocations] = useState<ItemLocation[]>(() => cloudStore.getLocations());
  const [subLocations, setSubLocations] = useState<ItemSubLocation[]>(() => cloudStore.getSubLocations());
  const [issues, setIssues] = useState<ItemIssue[]>(() => cloudStore.getIssues());
  const [scraps, setScraps] = useState<ItemScrapEntry[]>(() => cloudStore.getScraps());
  const [productionBatches, setProductionBatches] = useState<ProductionBatchRun[]>(() => cloudStore.getProductionBatches());
  const [batchMixes, setBatchMixes] = useState<BatchMix[]>(() => cloudStore.getBatchMixes());
  const [inventoryUnits, setInventoryUnits] = useState<InventoryUnit[]>(() => cloudStore.getInventoryUnits());
  const [orders, setOrders] = useState<Order[]>(() => cloudStore.getOrders()); // legacy rows
  const [sales, setSales] = useState<Sale[]>(() => cloudStore.getSales());
  const [saleInvoices, setSaleInvoices] = useState<SaleInvoice[]>(() => cloudStore.getSaleInvoices());
  const [appDefaults, setAppDefaults] = useState<AppDefault[]>(() => cloudStore.getAppDefaults());
  const [purchases, setPurchases] = useState<Purchase[]>(() => cloudStore.getPurchases());
  const [vehicles, setVehicles] = useState<Vehicle[]>(() => cloudStore.getVehicles());
  const [drivers, setDrivers] = useState<Driver[]>(() => cloudStore.getDrivers());
  const [tripSlips, setTripSlips] = useState<TripSlip[]>(() => cloudStore.getTripSlips());
  const [vehicleEmiEntries, setVehicleEmiEntries] = useState<VehicleEmiEntry[]>(() => cloudStore.getVehicleEmiEntries());
  const [vehicleExpenses, setVehicleExpenses] = useState<VehicleExpenseEntry[]>(() => cloudStore.getVehicleExpenses());
  const [employees, setEmployees] = useState<Employee[]>(() => cloudStore.getEmployees());
  const [attendance, setAttendance] = useState<EmployeeAttendance[]>(() => cloudStore.getAttendance());
  const [leaves, setLeaves] = useState<EmployeeLeave[]>(() => cloudStore.getLeaves());
  const [employeePayments, setEmployeePayments] = useState<EmployeePayment[]>(() => cloudStore.getEmployeePayments());
  const [employeeLedgerTransactions, setEmployeeLedgerTransactions] = useState<EmployeeLedgerTransaction[]>(() => cloudStore.getEmployeeLedgerTransactions());
  const [accounts, setAccounts] = useState<CashBankAccount[]>(() => cloudStore.getAccounts());
  const [transfers, setTransfers] = useState<InternalTransfer[]>(() => cloudStore.getTransfers());
  const [adjustments, setAdjustments] = useState<AccountAdjustment[]>(() => cloudStore.getAdjustments());
  const [stockAdjustments, setStockAdjustments] = useState<ItemStockAdjustment[]>(() => cloudStore.getStockAdjustments());
  const [evidenceFolders, setEvidenceFolders] = useState<EvidenceFolder[]>(() => cloudStore.getEvidenceFolders());
  const [evidenceFiles, setEvidenceFiles] = useState<EvidenceFile[]>(() => cloudStore.getEvidenceFiles());
  const [isOnline, setIsOnline] = useState<boolean>(() => cloudStore.isBackendOnline());
  const [lastSync, setLastSync] = useState<string>(() => cloudStore.getLastSyncTime());
  const [isSyncing, setIsSyncing] = useState<boolean>(() => cloudStore.isSyncing());
  const [isFeatureLoading, setIsFeatureLoading] = useState<boolean>(() => cloudStore.isFeatureLoading());
  const [counts, setCounts] = useState<SidebarCounts | null>(() => cloudStore.getCounts());

  const refresh = useCallback(() => {
    setParties(cloudStore.getParties());
    setTransactions(cloudStore.getTransactions());
    setSettings(cloudStore.getSettings());
    setItems(cloudStore.getItems());
    setCategories(cloudStore.getCategories());
    setUnits(cloudStore.getUnits());
    setLocations(cloudStore.getLocations());
    setSubLocations(cloudStore.getSubLocations());
    setIssues(cloudStore.getIssues());
    setScraps(cloudStore.getScraps());
    setProductionBatches(cloudStore.getProductionBatches());
    setBatchMixes(cloudStore.getBatchMixes());
    setInventoryUnits(cloudStore.getInventoryUnits());
    setOrders(cloudStore.getOrders());
    setSales(cloudStore.getSales());
    setSaleInvoices(cloudStore.getSaleInvoices());
    setAppDefaults(cloudStore.getAppDefaults());
    setPurchases(cloudStore.getPurchases());
    setVehicles(cloudStore.getVehicles());
    setDrivers(cloudStore.getDrivers());
    setTripSlips(cloudStore.getTripSlips());
    setVehicleEmiEntries(cloudStore.getVehicleEmiEntries());
    setVehicleExpenses(cloudStore.getVehicleExpenses());
    setEmployees(cloudStore.getEmployees());
    setAttendance(cloudStore.getAttendance());
    setLeaves(cloudStore.getLeaves());
    setEmployeePayments(cloudStore.getEmployeePayments());
    setEmployeeLedgerTransactions(cloudStore.getEmployeeLedgerTransactions());
    setAccounts(cloudStore.getAccounts());
    setTransfers(cloudStore.getTransfers());
    setAdjustments(cloudStore.getAdjustments());
    setStockAdjustments(cloudStore.getStockAdjustments());
    setEvidenceFolders(cloudStore.getEvidenceFolders());
    setEvidenceFiles(cloudStore.getEvidenceFiles());
    setIsOnline(cloudStore.isBackendOnline());
    setLastSync(cloudStore.getLastSyncTime());
    setIsSyncing(cloudStore.isSyncing());
    setIsFeatureLoading(cloudStore.isFeatureLoading());
    setCounts(cloudStore.getCounts());
  }, []);

  useEffect(() => {
    const unsubscribe = cloudStore.subscribe(() => {
      refresh();
    });
    return () => {
      unsubscribe();
    };
  }, [refresh]);

  const syncNow = useCallback(async (fresh = true) => {
    const result = await cloudStore.syncWithServer(fresh);
    refresh();
    return result;
  }, [refresh]);

  // Per-feature loading passthroughs (see cloudStore PER-FEATURE LOADING).
  const loadFeature = useCallback((tab: string) => cloudStore.loadFeature(tab), []);
  const loadBootLookups = useCallback(() => cloudStore.loadBootLookups(), []);
  const refreshCounts = useCallback(() => cloudStore.refreshCounts(), []);

  return {
    parties,
    transactions,
    settings,
    items,
    categories,
    units,
    locations,
    subLocations,
    issues,
    scraps,
    productionBatches,
    batchMixes,
    inventoryUnits,
    orders,
    sales,
    saleInvoices,
    appDefaults,
    purchases,
    vehicles,
    drivers,
    tripSlips,
    vehicleEmiEntries,
    vehicleExpenses,
    employees,
    attendance,
    leaves,
    employeePayments,
    employeeLedgerTransactions,
    accounts,
    transfers,
    adjustments,
    stockAdjustments,
    evidenceFolders,
    evidenceFiles,
    isOnline,
    lastSync,
    isSyncing,
    isFeatureLoading,
    counts,
    syncNow,
    refresh,
    loadFeature,
    loadBootLookups,
    refreshCounts,
    db: cloudStore,
  };
}


