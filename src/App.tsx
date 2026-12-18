import React, { useState, useEffect, useMemo } from 'react';
import { useDatabase } from './hooks/useDatabase';
import { Sidebar, NavigationTab } from './components/layout/Sidebar';
import { Header } from './components/layout/Header';
import { DashboardView } from './components/dashboard/DashboardView';
import { PartiesView } from './components/parties/PartiesView';
import { SettingsView } from './components/settings/SettingsView';
import { ItemsView } from './components/items/ItemsView';
import { ProductionView } from './components/production/ProductionView';
import { OrdersView } from './components/orders/OrdersView';
import { LogisticsView } from './components/logistics/LogisticsView';
import { TyreManagementView } from './components/logistics/TyreManagementView';
import { EmployeesView } from './components/employees/EmployeesView';
import { CashBankView } from './components/accounts/CashBankView';
import { EvidenceManager } from './components/evidence/EvidenceManager';
import { DesignSystemView } from './components/design-system/DesignSystemView';
import { UserManagementView } from './components/users/UserManagementView';
import { AuthModal } from './components/auth/AuthModal';
import { AuthScreen } from './components/auth/AuthScreen';
import { SignOutConfirmModal } from './components/auth/SignOutConfirmModal';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ModulePlaceholderView } from './components/common/ModulePlaceholderView';
import { AccessDeniedView } from './components/common/AccessDeniedView';
import { PartyFormModal } from './components/parties/PartyFormModal';
import { RecordPaymentModal } from './components/parties/RecordPaymentModal';
import { CreateSaleInvoiceModal } from './components/orders/CreateSaleInvoiceModal';
import { IssuesView } from './components/issues/IssuesView';
import { TransactionFormModal } from './components/parties/TransactionFormModal';
import { PartyDetailModal } from './components/parties/PartyDetailModal';
import { BackendStatusModal } from './components/common/BackendStatusModal';
import { ToastProvider, useToast } from './components/common/Toast';
import { M3ThemeProvider, useM3Theme } from './design-system';
import { Party, PaymentMode, UserPermissions } from './types';
import { api } from './services/api';
import { formatCurrency } from './utils/formatters';

function AppContent() {
  const {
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
    purchases,
    employees,
    employeePayments,
    employeeLedgerTransactions,
    accounts,
    transfers,
    adjustments,
    stockAdjustments,
    vehicles,
    vehicleEmiEntries,
    vehicleExpenses,
    isOnline,
    counts,
    loadFeature,
    loadBootLookups,
    syncNow,
    db,
  } = useDatabase();
  const { showToast } = useToast();
  const { currentUser, isAuthenticated, isLoading: isAuthLoading, logout, hasPermission } = useAuth();

  // INTERNAL LOCATION PARTIES (2026-12-15): the one auto-created party per
  // stock location (category 'Internal Location') exists to face the books in
  // sale-to-location transfers and their auto GRNs — hidden from the business
  // pickers (businessParties) and rendered in the Parties module's dedicated
  // LOCATIONS tab with their transfer ledgers.
  // NON-PARTY HOLDERS (2026-12-18) are hidden the same way — one per non-party
  // sale, they exist only so its name resolves; never listed or pickable.
  const businessParties = useMemo(() => parties.filter((p) => !p.isInternal && !p.isNonParty), [parties]);
  const locationParties = useMemo(() => parties.filter((p) => p.isInternal), [parties]);

  const [activeTab, setActiveTab] = useState<NavigationTab>('dashboard');
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isBackendStatusOpen, setIsBackendStatusOpen] = useState(false);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [isSignOutModalOpen, setIsSignOutModalOpen] = useState(false);
  const [isFeatureRefreshing, setIsFeatureRefreshing] = useState(false);
  // Cross-feature focus — a driver clicked in the Fleet Drivers tab lands on
  // his profile page in the Employees feature
  const [focusEmployeeId, setFocusEmployeeId] = useState<string | null>(null);
  // ORIGIN AWARENESS for that focus (2026-10-28): a profile opened from the
  // Fleet's Drivers tab returns to the DRIVERS tab on Back (nonce-bumped
  // signal makes LogisticsView jump there)
  const [driverProfileFromFleet, setDriverProfileFromFleet] = useState(false);
  const [fleetDriversSignal, setFleetDriversSignal] = useState(0);
  const returnToFleetDrivers = () => {
    setDriverProfileFromFleet(false);
    setFleetDriversSignal((n) => n + 1);
    setActiveTab('logistics');
  };

  // PER-FEATURE DATA LOADING
  // Boot tier — once per sign-in, the small lookup tables that global modals,
  // dropdowns and name-resolution rely on from any tab (see cloudStore
  // BOOT_LOOKUPS), plus live sidebar counts.
  const bootDoneRef = React.useRef(false);
  React.useEffect(() => {
    if (!isAuthenticated) {
      bootDoneRef.current = false;
      return;
    }
    if (bootDoneRef.current) return;
    bootDoneRef.current = true;
    loadBootLookups().catch((err) => {
      bootDoneRef.current = false;
      console.warn('[App] Boot-lookup hydration failed:', err);
    });
  }, [isAuthenticated, loadBootLookups]);

  // Feature tier — on every tab visit, fetch only the collections that tab
  // consumes (identical refetch-every-visit semantics as the old per-tab
  // full snapshot, minus the full snapshot). isAuthenticated is kept so the
  // first tab visit after sign-in refreshes, as before.
  React.useEffect(() => {
    if (!isAuthenticated) return;
    let isMounted = true;
    const loadTabData = async () => {
      setIsFeatureRefreshing(true);
      try {
        await loadFeature(activeTab);
      } catch (err) {
        console.warn('[App] Error loading feature data on tab visit:', err);
      } finally {
        if (isMounted) {
          setIsFeatureRefreshing(false);
        }
      }
    };

    loadTabData();

    return () => {
      isMounted = false;
    };
  }, [activeTab, isAuthenticated, loadFeature]);

  // An unconsumed driver focus must not fire on a LATER employees visit —
  // drop it whenever the user navigates away
  React.useEffect(() => {
    if (activeTab !== 'employees' && focusEmployeeId) setFocusEmployeeId(null);
  }, [activeTab, focusEmployeeId]);

  const checkTabPermission = (tab: NavigationTab): boolean => {
    if (!currentUser) return false;
    if (currentUser.role === 'super_admin') return true;
    switch (tab) {
      case 'dashboard': return hasPermission('view_dashboard');
      case 'parties': return hasPermission('manage_parties') || hasPermission('record_payments');
      case 'cash-bank': return hasPermission('manage_cash_bank');
      case 'items': return hasPermission('manage_inventory');
      case 'issue': return hasPermission('manage_inventory');
      case 'sales': return hasPermission('manage_sales');
      case 'purchases': return hasPermission('manage_purchases');
      case 'production': return hasPermission('manage_production');
      case 'logistics': return hasPermission('manage_fleet');
      case 'tyre-management': return hasPermission('manage_tyres');
      case 'employees': return hasPermission('manage_employees');
      case 'evidence': return hasPermission('manage_evidence');
      case 'users': return hasPermission('manage_users');
      case 'settings': return hasPermission('manage_settings');
      case 'design-system': return hasPermission('manage_settings');
      default: return true;
    }
  };

  React.useEffect(() => {
    if (!checkTabPermission(activeTab)) {
      const allowedTabs: NavigationTab[] = [
        'dashboard', 'parties', 'cash-bank', 'items', 'issue', 'sales', 'purchases',
        'production', 'logistics', 'tyre-management', 'employees', 'evidence', 'users', 'settings'
      ];
      const firstAllowed = allowedTabs.find(t => checkTabPermission(t));
      if (firstAllowed) {
        setActiveTab(firstAllowed);
      }
    }
  }, [activeTab, currentUser]);

  const handleConfirmSignOut = () => {
    logout();
    setIsSignOutModalOpen(false);
    showToast('You have been signed out successfully.', 'info');
  };

  // Global Modals
  const [isAddPartyModalOpen, setIsAddPartyModalOpen] = useState(false);
  const [editingParty, setEditingParty] = useState<Party | null>(null);
  const [selectedPartyForDetail, setSelectedPartyForDetail] = useState<Party | null>(null);
  const [paymentModalState, setPaymentModalState] = useState<{
    isOpen: boolean;
    partyId?: string;
    type: 'payment_in' | 'payment_out';
  }>({ isOpen: false, type: 'payment_in' });
  const [isVoucherModalOpen, setIsVoucherModalOpen] = useState(false);
  const [voucherModalPartyId, setVoucherModalPartyId] = useState<string | undefined>();

  // Deep link from the party statement: open an order's edit/issue flow in
  // the Sales or Purchases module (OrdersView consumes it on arrival).
  const [orderDeepLink, setOrderDeepLink] = useState<{
    orderId: string;
    orderType: 'sales' | 'purchase';
    action: string; // 'edit' | SalesStage | PurchaseStage
    nonce: number;
  } | null>(null);

  const handleOpenInOrders = (orderId: string, orderType: 'sales' | 'purchase', action: string) => {
    setOrderDeepLink({ orderId, orderType, action, nonce: Date.now() });
    setActiveTab(orderType === 'sales' ? 'sales' : 'purchases');
  };

  // Sidebar collapse (desktop): rail showing icons with hover-name tooltips.
  // Persisted per browser — it's a viewing convenience, not business data.
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('ops_sidebar_collapsed') === '1';
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('ops_sidebar_collapsed', sidebarCollapsed ? '1' : '0');
    } catch {
      // storage unavailable — collapse state just won't persist
    }
  }, [sidebarCollapsed]);

  // Handlers for Accounts & Transfers
  const handleAddAccount = (accData: any) => {
    db.addAccount(accData);
    showToast(`${accData.type === 'bank' ? 'Bank' : 'Cash'} Account "${accData.name}" created!`);
  };

  const handleUpdateAccount = (id: string, updates: any) => {
    db.updateAccount(id, updates);
    showToast('Account details updated!');
  };

  const handleDeleteAccount = (id: string) => {
    const success = db.deleteAccount(id);
    if (success) {
      showToast('Account removed.', 'info');
    }
  };

  const handleAddTransfer = (transferData: any) => {
    const trf = db.addTransfer(transferData);
    showToast(`Transfer of ${formatCurrency(transferData.amount, settings.currency.symbol)} executed!`);
    return trf;
  };

  const handleAddAdjustment = (adjData: any) => {
    const adj = db.addAdjustment(adjData);
    showToast(`Balance adjustment recorded!`);
    return adj;
  };

  // Sales & Purchase handlers (relational order model).
  // RST (2026-10-28): the sales-order number is referred to as RST everywhere;
  // quotations/invoices keep their own terms.
  const docTermFor = (stageType?: string) =>
    stageType === 'quotation' ? 'Quotation' : stageType === 'sales_invoice' ? 'Invoice' : 'RST';

  const handleAddSale = (payload: any) => {
    const sale = db.addSale(payload);
    showToast(`${docTermFor(payload.stage?.stageType)} ${sale.saleNumber} registered successfully!`);
    return sale;
  };

  const handleUpdateSale = (id: string, updates: any) => {
    const sale = db.updateSale(id, updates);
    if (sale) showToast(`${docTermFor((sale.stages || []).length > 0 ? (sale.stages || [])[(sale.stages || []).length - 1].stageType : 'sales_order')} ${sale.saleNumber} updated successfully!`);
    return sale;
  };

  const handleAddSaleStage = (id: string, stageInput: any) => {
    const sale = db.addSaleStage(id, stageInput);
    if (sale) showToast(`${docTermFor(stageInput.stageType)} ${stageInput.stageNumber || sale.saleNumber} saved!`);
    return sale;
  };

  // Consolidated invoice handler — creation only (cancellation stays a
  // server/cloudStore capability but has no UI affordance by design)
  const handleAddSaleInvoice = (payload: any) => {
    const invoice = db.addSaleInvoice(payload);
    showToast(`Invoice created for ${(payload.saleIds || []).length} sales order(s)!`);
    return invoice;
  };

  // Create-Invoice modal state (Sales page button + Party-detail button both
  // open it; partyId presets when entering from a party's detail)
  const [invoiceCreatorState, setInvoiceCreatorState] = useState<{ isOpen: boolean; partyId?: string }>({ isOpen: false });
  const handleOpenCreateInvoice = (partyId?: string) => setInvoiceCreatorState({ isOpen: true, partyId });

  const handleDeleteSale = (id: string) => {
    const success = db.deleteSale(id);
    if (success) {
      showToast('Sale deleted and ledger compensated.', 'info');
    }
    return success;
  };

  const handleAddPurchase = (payload: any) => {
    const purchase = db.addPurchase(payload);
    showToast(`Purchase ${purchase.purchaseNumber} registered successfully!`);
    return purchase;
  };

  const handleUpdatePurchase = (id: string, updates: any) => {
    const purchase = db.updatePurchase(id, updates);
    if (purchase) showToast(`Purchase ${purchase.purchaseNumber || ''} updated successfully!`);
    return purchase;
  };

  const handleAddPurchaseStage = (id: string, stageInput: any) => {
    const purchase = db.addPurchaseStage(id, stageInput);
    if (purchase) showToast(`Stage ${stageInput.stageType} saved on ${purchase.purchaseNumber}!`);
    return purchase;
  };

  const handleDeletePurchase = (id: string) => {
    const success = db.deletePurchase(id);
    if (success) {
      showToast('Purchase deleted and ledger compensated.', 'info');
    }
    return success;
  };

  const handleAddParty = (partyData: any) => {
    db.addParty(partyData);
    showToast('Party created successfully!');
  };

  // QUICK PARTY CREATE (2026-12-02): the SALES form's "Create New Party"
  // flow — a minimal legal-name-only party (type 'customer', category
  // 'Private Developer', zero balances/limits; everything else is filled in
  // from Party Directory later). Created straight against POST /api/parties
  // (manage_parties-gated), then the parties cache reloads so the
  // server-minted id is available for instant selection in the form.
  const handleQuickCreateParty = async (legalName: string): Promise<{ party?: Party; error?: string }> => {
    try {
      const res = await api.createParty({
        name: legalName.trim(),
        type: 'customer',
        category: 'Private Developer',
        contactPerson: '',
        phone: '',
        address: { street: '', city: '', state: '', stateCode: '', pincode: '' },
        paymentTermsDays: 0,
        creditLimit: 0,
        openingBalance: 0,
        openingBalanceType: 'to_pay',
        isActive: true,
      } as any);
      const created = res?.data;
      if (!created?.id) return { error: 'Party creation failed. Please try again.' };
      await db.loadCollections(['parties']);
      showToast('Party created successfully!');
      return { party: created };
    } catch (err: any) {
      return { error: err?.message || 'Failed to create the party.' };
    }
  };

  const handleAddPartiesBulk = (partiesData: any[]) => {
    const created = db.addPartiesBulk(partiesData);
    showToast(`Successfully added ${created.length} parties to directory!`);
    return created;
  };

  const handleUpdateParty = (id: string, updates: any) => {
    db.updateParty(id, updates);
    showToast('Party details updated!');
    if (selectedPartyForDetail && selectedPartyForDetail.id === id) {
      setSelectedPartyForDetail((prev) => (prev ? { ...prev, ...updates } : null));
    }
  };

  const handleAddTransaction = (txData: any) => {
    db.addTransaction(txData);
    showToast(`Voucher ${txData.voucherNumber || ''} saved and ledger updated!`);
  };

  const handleRecordPayment = (data: any) => {
    const voucherNumber = `${settings.prefixes.paymentReceipt}${Math.floor(1000 + Math.random() * 9000)}`;
    const party = parties.find((p) => p.id === data.partyId);    db.addTransaction({
      voucherNumber,
      partyId: data.partyId,
      partyName: party?.name || 'Party',
      partyType: party?.type || 'customer',
      type: data.type,
      amount: data.amount,
      date: data.date,
      accountId: data.accountId,
      accountName: data.accountName,
      paymentMode: data.paymentMode,
      referenceNumber: data.referenceNumber,
      description: data.description,
      status: 'paid',
    });

    showToast(`Payment of ${formatCurrency(data.amount, settings.currency.symbol)} recorded!`);
  };

  // AUTO PAYMENT-IN (2026-12-02): bulk sales creation picking a CASH/BANK
  // account keeps the plain credit sale flow untouched and additionally
  // posts ONE payment_in voucher per money-stage document into that
  // account, for the document's grand total — the sale books the
  // receivable on the party ledger, this voucher books the receipt against
  // it (the voucher carries the RST number as its reference).
  const handleAutoPaymentIn = (data: {
    partyId: string; amount: number; date: string; accountId: string;
    paymentMode?: PaymentMode; saleNumber?: string;
  }) => {
    const party = parties.find((p) => p.id === data.partyId);
    const account = accounts.find((a) => a.id === data.accountId);
    const voucherNumber = `${settings.prefixes.paymentReceipt}${Math.floor(1000 + Math.random() * 9000)}`;
    db.addTransaction({
      voucherNumber,
      partyId: data.partyId,
      partyName: party?.name || 'Party',
      partyType: party?.type || 'customer',
      type: 'payment_in',
      amount: data.amount,
      date: data.date,
      accountId: data.accountId,
      accountName: account?.name,
      paymentMode: data.paymentMode || 'bank_transfer',
      referenceNumber: data.saleNumber,
      description: data.saleNumber ? `Auto-received against RST ${data.saleNumber}` : 'Auto-received against sales order',
      status: 'paid',
    });
    showToast(`Payment-in of ${formatCurrency(data.amount, settings.currency.symbol)} booked into ${account?.name || 'account'}${data.saleNumber ? ` for RST ${data.saleNumber}` : ''}.`);
  };

  const handleUpdateSettings = (newSettings: any) => {
    db.updateSettings(newSettings);
  };

  // Header Titles
  const getHeaderInfo = () => {
    switch (activeTab) {
      case 'dashboard':
        return {
          title: 'Dashboard',
          subtitle: 'All operations at a glance.',
        };
      case 'parties':
        return {
          title: 'Parties',
          subtitle: 'All customers, buyers and suppliers',
        };
      case 'cash-bank':
        return {
          title: 'Cash & Bank Management',
          subtitle: 'Bank accounts and cash registers.',
        };
      case 'items':
        return {
          title: 'Inventory',
          subtitle: 'Products, raw materials, stock levels.',
        };
      case 'issue':
        return {
          title: 'Issue',
          subtitle: 'Move stock from a location to its sub-locations, and bring it back with returns.',
        };
      case 'settings':
        return {
          title: 'Company & Operations Settings',
          subtitle: '',
        };
      case 'logistics':
        return {
          title: 'Fleet Management',
          subtitle: '',
        };
      case 'tyre-management':
        return {
          title: 'Tyre Management',
          subtitle: '',
        };
      case 'sales':
        return {
          title: 'Sales',
          subtitle: '',
        };
      case 'purchases':
        return {
          title: 'Purchases',
          subtitle: '',
        };
      case 'production':
        return {
          title: 'Production & Batching Management',
          subtitle: '',
        };
      case 'employees':
        return {
          title: 'Employee & HR Management',
          subtitle: '',
        };
      case 'evidence':
        return {
          title: 'Document & Evidence Vault',
          subtitle: 'Cross-module repository for parties, fleet, HR, vouchers, invoices & operational files',
        };
      case 'users':
        return {
          title: 'User & Access Management',
          subtitle: '',
        };
      case 'design-system':
        return {
          title: 'Design System & Component Library',
          subtitle: 'Material Design 3 tokens, typography scale, shapes, elevation shadows, icons and components',
        };
      default:
        return { title: 'Operations Management', subtitle: '' };
    }
  };

  const headerInfo = getHeaderInfo();

  // If session is checking/loading, show sleek M3 splash indicator
  if (isAuthLoading) {
    return (
      <div className="min-h-screen bg-[var(--color-surface)] text-[var(--color-on-surface)] flex flex-col items-center justify-center p-4">
        <div className="w-12 h-12 rounded-2xl bg-[var(--color-primary-container)] text-[var(--color-primary)] flex items-center justify-center mb-4 animate-pulse">
          <div className="w-6 h-6 border-2 border-[var(--color-primary)] border-t-transparent rounded-full animate-spin" />
        </div>
        <p className="text-xs font-mono uppercase tracking-wider text-[var(--color-on-surface-variant)]">
          Validating Security Session...
        </p>
      </div>
    );
  }

  // SIGNED-OUT STATE: Only the beautiful AuthScreen is displayed
  if (!isAuthenticated || !currentUser) {
    return <AuthScreen />;
  }

  return (
    <div className="min-h-screen bg-[var(--color-surface)] text-[var(--color-on-surface)] flex selection:bg-[var(--color-primary)] selection:text-[var(--color-on-primary)] transition-colors duration-200">
      {/* Navigation Sidebar */}
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        collapsed={sidebarCollapsed}
        onToggleCollapsed={() => setSidebarCollapsed((v) => !v)}
        partiesCount={counts?.parties ?? businessParties.length}
        itemsCount={counts?.items ?? items.length}
        salesCount={(counts?.sales ?? sales.length) + (counts?.orders ?? orders.filter(o => o.type === 'sales').length)}
        purchasesCount={(counts?.purchases ?? purchases.length) + (counts?.orders ?? orders.filter(o => o.type === 'purchase').length)}
        accountsCount={counts?.accounts ?? accounts.length}
        employeesCount={counts?.employees ?? (employees?.length || 0)}
        settings={settings}
        isOpenMobile={isMobileMenuOpen}
        onCloseMobile={() => setIsMobileMenuOpen(false)}
        onOpenAuthModal={() => setIsAuthModalOpen(true)}
        onRequestSignOut={() => setIsSignOutModalOpen(true)}
      />

      {/* Main Content Area */}
      <div className={`flex-1 flex flex-col min-w-0 ${sidebarCollapsed ? 'lg:pl-[76px]' : 'lg:pl-72'}`}>
        {/* Top Header */}
        <Header
          title={headerInfo.title}
          subtitle={headerInfo.subtitle}
          activeTab={activeTab}
          onOpenMobileMenu={() => setIsMobileMenuOpen(true)}
          settings={settings}
          onOpenAddParty={() => {
            setEditingParty(null);
            setIsAddPartyModalOpen(true);
          }}
          onOpenRecordPayment={(type) => {
            setPaymentModalState({ isOpen: true, type });
          }}
          onOpenBackendStatus={() => setIsBackendStatusOpen(true)}
          isBackendOnline={isOnline}
          onOpenAuthModal={() => setIsAuthModalOpen(true)}
          onRequestSignOut={() => setIsSignOutModalOpen(true)}
          isFeatureRefreshing={isFeatureRefreshing}
          onRefreshFeature={() => loadFeature(activeTab)}
        />

        {/* Dynamic Page Views */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
          {activeTab === 'dashboard' && hasPermission('view_dashboard') && (
            <DashboardView
              parties={businessParties}
              transactions={transactions}
              settings={settings}
              onNavigateToParties={() => setActiveTab('parties')}
              onOpenAddParty={() => {
                setEditingParty(null);
                setIsAddPartyModalOpen(true);
              }}
              onOpenPaymentModal={(type) => {
                setPaymentModalState({ isOpen: true, type });
              }}
              onOpenVoucherModal={() => {
                setVoucherModalPartyId(undefined);
                setIsVoucherModalOpen(true);
              }}
              onSelectParty={(party) => setSelectedPartyForDetail(party)}
            />
          )}

          {activeTab === 'parties' && (hasPermission('manage_parties') || hasPermission('record_payments')) && (
            <PartiesView
              parties={businessParties}
              locationParties={locationParties}
              transactions={transactions}
              sales={sales}
              purchases={purchases}
              saleInvoices={saleInvoices}
              settings={settings}
              accounts={accounts}
              onAddParty={handleAddParty}
              onAddPartiesBulk={handleAddPartiesBulk}
              onUpdateParty={handleUpdateParty}
              onAddTransaction={handleAddTransaction}
              onRecordPayment={handleRecordPayment}
              onOpenCreateInvoice={handleOpenCreateInvoice}
              onOpenInOrders={handleOpenInOrders}
            />
          )}

          {activeTab === 'cash-bank' && hasPermission('manage_cash_bank') && (
            <CashBankView
              accounts={accounts}
              transfers={transfers}
              adjustments={adjustments}
              transactions={transactions}
              orders={orders}
              sales={sales}
              employeePayments={employeePayments}
              employeeLedgerTransactions={employeeLedgerTransactions}
              vehicleEmiEntries={vehicleEmiEntries}
              vehicleExpenses={vehicleExpenses}
              settings={settings}
              onAddAccount={handleAddAccount}
              onUpdateAccount={handleUpdateAccount}
              onDeleteAccount={handleDeleteAccount}
              onAddTransfer={handleAddTransfer}
              onAddAdjustment={handleAddAdjustment}
              onOpenRecordPayment={(type) => {
                setPaymentModalState({ isOpen: true, type });
              }}
            />
          )}

          {activeTab === 'items' && hasPermission('manage_inventory') && (
            <ItemsView
              items={items}
              categories={categories}
              units={units}
              locations={locations}
              subLocations={subLocations}
              settings={settings}
              stockAdjustments={stockAdjustments}
              inventoryUnits={inventoryUnits}
              parties={parties}
              vehicles={vehicles}
            />
          )}

          {activeTab === 'issue' && hasPermission('manage_inventory') && (
            <IssuesView
              issues={issues}
              scraps={scraps}
              items={items}
              locations={locations}
              subLocations={subLocations}
            />
          )}

          {activeTab === 'production' && hasPermission('manage_production') && (
            <ProductionView
              batches={productionBatches}
              batchMixes={batchMixes}
              items={items}
              settings={settings}
              parties={parties}
              sales={sales}
            />
          )}

          {activeTab === 'sales' && hasPermission('manage_sales') && (
            <OrdersView
              sales={sales}
              saleInvoices={saleInvoices}
              purchaseOrders={purchases}
              parties={businessParties}
              items={items}
              locations={locations}
              inventoryUnits={inventoryUnits}
              settings={settings}
              onAddSale={handleAddSale}
              onUpdateSale={handleUpdateSale}
              onAddSaleStage={handleAddSaleStage}
              onDeleteSale={handleDeleteSale}
              onOpenCreateInvoice={handleOpenCreateInvoice}
              onQuickCreateParty={hasPermission('manage_parties') ? handleQuickCreateParty : undefined}
              onAutoPaymentIn={handleAutoPaymentIn}
              onAddPurchase={handleAddPurchase}
              onUpdatePurchase={handleUpdatePurchase}
              onAddPurchaseStage={handleAddPurchaseStage}
              onDeletePurchase={handleDeletePurchase}
              fixedType="sales"
              deepLink={orderDeepLink && orderDeepLink.orderType === 'sales'
                ? { orderId: orderDeepLink.orderId, action: orderDeepLink.action, nonce: orderDeepLink.nonce }
                : null}
              onDeepLinkHandled={() => setOrderDeepLink(null)}
            />
          )}

          {activeTab === 'purchases' && hasPermission('manage_purchases') && (
            <OrdersView
              sales={sales}
              purchaseOrders={purchases}
              parties={businessParties}
              items={items}
              locations={locations}
              inventoryUnits={inventoryUnits}
              settings={settings}
              onAddSale={handleAddSale}
              onUpdateSale={handleUpdateSale}
              onAddSaleStage={handleAddSaleStage}
              onDeleteSale={handleDeleteSale}
              onAutoPaymentIn={handleAutoPaymentIn}
              onAddPurchase={handleAddPurchase}
              onUpdatePurchase={handleUpdatePurchase}
              onAddPurchaseStage={handleAddPurchaseStage}
              onDeletePurchase={handleDeletePurchase}
              fixedType="purchase"
              deepLink={orderDeepLink && orderDeepLink.orderType === 'purchase'
                ? { orderId: orderDeepLink.orderId, action: orderDeepLink.action, nonce: orderDeepLink.nonce }
                : null}
              onDeepLinkHandled={() => setOrderDeepLink(null)}
            />
          )}

          {activeTab === 'settings' && hasPermission('manage_settings') && (
            <SettingsView
              settings={settings}
              onUpdateSettings={handleUpdateSettings}
              onOpenBackendStatus={() => setIsBackendStatusOpen(true)}
            />
          )}

          {activeTab === 'logistics' && hasPermission('manage_fleet') && (
            <LogisticsView
              // Driver names open the full profile in Employees (only when the
              // viewer may reach that feature)
              onOpenDriverProfile={
                hasPermission('manage_employees')
                  ? (employeeId: string) => {
                      // Remember the ORIGIN: that profile's Back returns here
                      setDriverProfileFromFleet(true);
                      setFocusEmployeeId(employeeId);
                      setActiveTab('employees');
                    }
                  : undefined
              }
              openDriversSignal={fleetDriversSignal}
            />
          )}

          {activeTab === 'tyre-management' && hasPermission('manage_tyres') && (
            <TyreManagementView />
          )}

          {activeTab === 'employees' && hasPermission('manage_employees') && (
            <EmployeesView
              focusEmployeeId={focusEmployeeId}
              onFocusHandled={() => setFocusEmployeeId(null)}
              // Origin-aware Back: a driver profile opened from the FLEET's
              // Drivers tab returns there; roster profiles use the default
              onProfileBack={driverProfileFromFleet ? returnToFleetDrivers : undefined}
            />
          )}

          {activeTab === 'evidence' && hasPermission('manage_evidence') && (
            <EvidenceManager title="Document & Evidence Vault" />
          )}

          {activeTab === 'users' && hasPermission('manage_users') && (
            <UserManagementView />
          )}

          {activeTab === 'design-system' && (
            <DesignSystemView />
          )}

          {activeTab !== 'dashboard' &&
            activeTab !== 'parties' &&
            activeTab !== 'cash-bank' &&
            activeTab !== 'items' &&
            activeTab !== 'sales' &&
            activeTab !== 'purchases' &&
            activeTab !== 'production' &&
            activeTab !== 'settings' &&
            activeTab !== 'logistics' &&
            activeTab !== 'tyre-management' &&
            activeTab !== 'employees' &&
            activeTab !== 'evidence' &&
            activeTab !== 'users' &&
            activeTab !== 'design-system' && (
              <ModulePlaceholderView
                tab={activeTab}
                onNavigateToParties={() => setActiveTab('parties')}
                onNavigateToDashboard={() => setActiveTab('dashboard')}
              />
            )}
        </main>
      </div>

      {/* Global Modals */}
      <PartyFormModal
        isOpen={isAddPartyModalOpen}
        onClose={() => {
          setIsAddPartyModalOpen(false);
          setEditingParty(null);
        }}
        onSave={(data) => {
          if (editingParty) {
            handleUpdateParty(editingParty.id, data);
          } else {
            handleAddParty(data);
          }
        }}
        initialParty={editingParty}
        currencySymbol={settings.currency.symbol}
      />

      <PartyDetailModal
        isOpen={!!selectedPartyForDetail}
        onClose={() => setSelectedPartyForDetail(null)}
        party={selectedPartyForDetail}
        transactions={transactions}
        sales={sales}
        purchases={purchases}
        saleInvoices={saleInvoices}
        accounts={accounts}
        settings={settings}
        onEdit={(party) => {
          setEditingParty(party);
          setIsAddPartyModalOpen(true);
        }}
        onRecordPayment={(partyId, type) => {
          setPaymentModalState({ isOpen: true, partyId, type });
        }}
        onOpenInOrders={handleOpenInOrders}
      />

      <RecordPaymentModal
        isOpen={paymentModalState.isOpen}
        onClose={() => setPaymentModalState({ isOpen: false, type: 'payment_in' })}
        parties={businessParties}
        defaultPartyId={paymentModalState.partyId}
        defaultType={paymentModalState.type}
        accounts={accounts}
        onSave={handleRecordPayment}
        currencySymbol={settings.currency.symbol}
      />

      <TransactionFormModal
        isOpen={isVoucherModalOpen}
        onClose={() => setIsVoucherModalOpen(false)}
        parties={businessParties}
        defaultPartyId={voucherModalPartyId}
        onSave={handleAddTransaction}
        currencySymbol={settings.currency.symbol}
        prefixes={settings.prefixes}
      />

      {/* Consolidated invoice creator — one GST invoice for N sales orders
          (Create Invoice action on the Sales page + Party detail) */}
      <CreateSaleInvoiceModal
        open={invoiceCreatorState.isOpen}
        onClose={() => setInvoiceCreatorState({ isOpen: false })}
        parties={businessParties}
        sales={sales}
        accounts={accounts}
        settings={settings}
        presetPartyId={invoiceCreatorState.partyId}
        onSubmit={handleAddSaleInvoice}
      />

      <BackendStatusModal
        isOpen={isBackendStatusOpen}
        onClose={() => setIsBackendStatusOpen(false)}
        onSync={syncNow}
      />

      <AuthModal
        isOpen={isAuthModalOpen}
        onClose={() => setIsAuthModalOpen(false)}
      />

      <SignOutConfirmModal
        isOpen={isSignOutModalOpen}
        currentUser={currentUser}
        onConfirm={handleConfirmSignOut}
        onCancel={() => setIsSignOutModalOpen(false)}
      />
    </div>
  );
}

export default function App() {
  return (
    <M3ThemeProvider>
      <ToastProvider>
        <AuthProvider>
          <AppContent />
        </AuthProvider>
      </ToastProvider>
    </M3ThemeProvider>
  );
}
