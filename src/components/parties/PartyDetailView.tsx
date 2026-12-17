import React, { useState, useMemo } from 'react';
import {
  ArrowLeft,
  Phone,
  MessageSquare,
  Mail,
  MapPin,
  Building2,
  CreditCard,
  Edit2,
  FileText,
  User,
  FolderOpen,
  FileCheck,
  Printer,
} from 'lucide-react';
import { Party, Transaction, CompanySettings, CashBankAccount, Sale, Purchase, SaleInvoice } from '../../types';
import { formatDate } from '../../utils/formatters';
import { PrintStatementModal } from '../common/PrintStatementModal';
import { EvidenceManager } from '../evidence/EvidenceManager';
import { useAuth } from '../../context/AuthContext';
import { cloudStore as localDb } from '../../services/cloudStore';
import { PartyLedgerEntry, buildPartyStatement, statementToVoucherTransactions, ledgerMoneySplit } from './partyStatement';
import { PartyStatementLedger } from './PartyStatementLedger';
import { PaymentVoucherDetailModal } from './PaymentVoucherDetailModal';
import { OrderDetailModal } from '../orders/OrderDetailModal';
import { SaleInvoiceDetailModal } from '../orders/SaleInvoiceDetailModal';
import { SaleInvoicesView } from '../orders/SaleInvoicesView';
import { saleToDisplay, purchaseToDisplay, OrderDisplay } from '../orders/orderDisplay';
import { EntityDocumentsSection } from '../common/EntityDocumentsSection';

interface PartyDetailViewProps {
  party: Party;
  transactions: Transaction[];
  /** Relational sale/purchase masters — the statement's document rows */
  sales?: Sale[];
  purchases?: Purchase[];
  /** Cash/Bank accounts for payment-voucher lookups */
  accounts?: CashBankAccount[];
  /** Consolidated sales invoices — their journal-voucher ledger rows open the
   *  full invoice story (SaleInvoiceDetailModal) instead of the generic one */
  saleInvoices?: SaleInvoice[];
  settings: CompanySettings;
  onBack: () => void;
  onEdit: (party: Party) => void;
  onRecordPayment: (partyId: string, type: 'payment_in' | 'payment_out') => void;
  /** Open the global Create-Invoice flow preset to this party (one
   *  consolidated GST invoice for several of its sales orders) */
  onCreateInvoice?: (partyId?: string) => void;
  /** Jump to the Sales/Purchases module with this order's edit/issue flow
   *  opened (deep link) — omit ⇒ issue/edit buttons are hidden */
  onOpenInOrders?: (orderId: string, orderType: 'sales' | 'purchase', action: string) => void;
}

export function PartyDetailView({
  party,
  transactions,
  sales,
  purchases,
  accounts,
  saleInvoices,
  settings,
  onBack,
  onEdit,
  onRecordPayment,
  onCreateInvoice,
  onOpenInOrders,
}: PartyDetailViewProps) {
  const { hasPermission } = useAuth();
  const canManageParties = hasPermission('manage_parties');
  const canRecordPayments = hasPermission('record_payments');

  const currencySymbol = settings.currency.symbol;
  // Party Ledger | Overview | Invoices | Documents (2026-12-01: Overview
  // joined right after the ledger; it hosts the contact + audit details that
  // used to ride the removed ribbon)
  const [activeMainTab, setActiveMainTab] = useState<'ledger' | 'overview' | 'invoices' | 'evidence'>('ledger');
  // Statement of Account printing (2026-12-01, restored): the print affordance
  // rides the Create Invoice action on the Ledger and Invoices tabs
  const [isPrintOpen, setIsPrintOpen] = useState(false);
  /** The ledger row currently opened for its detail story */
  const [detailEntry, setDetailEntry] = useState<PartyLedgerEntry | null>(null);

  // The document-centric statement: one row per sale, purchase and payment
  // (plus standalone vouchers); internal mirroring vouchers are folded into
  // their order row so the running balance ties to party.currentBalance.
  const statement = useMemo(
    () =>
      buildPartyStatement({
        party,
        sales: sales || localDb.getSales(),
        purchases: purchases || localDb.getPurchases(),
        transactions,
        saleInvoices,
      }),
    [party, sales, purchases, transactions, saleInvoices],
  );

  // The party's consolidated sales invoices — the Invoices tab's documents
  // (kept OUT of the ledger: the statement builder drops invoice-stamped
  // vouchers; the receivable rides on the member orders' journals).
  const partyInvoices = useMemo(
    () => (saleInvoices || []).filter((si) => si.partyId === party.id),
    [saleInvoices, party.id],
  );

  // Clean WhatsApp phone number
  const cleanPhone = party.phone ? party.phone.replace(/[^0-9]/g, '') : '';
  const whatsappUrl = `https://wa.me/${cleanPhone}?text=Hello%20${encodeURIComponent(
    party.contactPerson || party.name
  )},%20regarding%20our%20account%20statement%20with%20${encodeURIComponent(settings.companyName)}:`;

  return (
    <div className="space-y-6 animate-in fade-in duration-200">
      {/* ========================================================================= */}
      {/* 1. TOP NAVIGATION & BREADCRUMB HEADER                                    */}
      {/* ========================================================================= */}
      <div className="bg-[var(--color-surface-container-lowest)] rounded-[24px] border border-[var(--color-outline-variant)] p-5 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <button
            type="button"
            onClick={onBack}
            className="mt-0.5 p-2.5 rounded-full bg-[var(--color-surface-container)] hover:bg-[var(--color-surface-container-high)] text-[var(--color-on-surface)] transition-all flex items-center justify-center border border-[var(--color-outline-variant)] shadow-2xs hover:scale-105 active:scale-95 shrink-0"
            title="Back to Parties Directory"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <div>
            {/* Title & Tags — compact (2026-12-01): the outstanding balance,
                Record Payment and Edit Profile actions share ONE row beside it */}
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-lg sm:text-xl font-black text-[var(--color-on-surface)] tracking-tight max-w-[48vw] truncate" title={party.name}>
                {party.name}
              </h1>
              <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-[var(--color-surface-container)] text-[var(--color-on-surface-variant)] border border-[var(--color-outline-variant)]">
                {party.category}
              </span>
              {/* LOCATION PARTY badge (2026-12-16): the books-only identity of a
                  stockyard location — auto-managed, no manual actions */}
              {party.isInternal && (
                <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[var(--color-secondary-container)] text-[var(--color-on-secondary-container)] border border-[var(--color-secondary)]/30 flex items-center gap-1">
                  <MapPin className="w-3 h-3" />
                  Stock Location
                </span>
              )}
            </div>

            {party.tradeName && (
              <p className="text-xs text-[var(--color-on-surface-variant)] mt-1 font-medium flex items-center gap-1">
                <Building2 className="w-3.5 h-3.5 text-[var(--color-outline)]" />
                <span>Trade Site / Brand: <strong>{party.tradeName}</strong></span>
              </p>
            )}
          </div>
        </div>

        {/* Action Buttons — Record Payment + Outstanding balance (2026-12-01:
            the former Print Statement / Export CSV actions are gone). The
            actions sit on one line where the screen allows and WRAP as whole
            units (each shrink-0) when the width runs out. */}
        <div className="flex items-center gap-2.5 flex-wrap">
          {/* Outstanding balance — the statement's headline stat beside the
              payment action (sign: + receivable, − payable) */}
          <div className="px-3.5 py-1.5 rounded-2xl bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)] shrink-0">
            <p className="text-[9px] font-black text-[var(--color-on-surface-variant)] uppercase tracking-wider whitespace-nowrap">Outstanding Balance</p>
            <p className={`text-sm font-black whitespace-nowrap ${party.currentBalance > 0 ? 'text-[var(--color-success)]' : party.currentBalance < 0 ? 'text-[var(--color-error)]' : 'text-[var(--color-on-surface)]'}`}>
              {currencySymbol}
              {Math.abs(Number(party.currentBalance) || 0).toLocaleString('en-IN')}
              <span className="ml-1.5 text-[9px] font-bold text-[var(--color-on-surface-variant)]">
                {party.currentBalance > 0 ? 'To Receive' : party.currentBalance < 0 ? 'To Pay' : 'Settled'}
              </span>
            </p>
          </div>

          {/* A LOCATION party (2026-12-16) takes no manual payments — its
              ledger books only the automatic transfer vouchers (sale
              receivable + GRN payable) and stays net-zero by construction */}
          {canRecordPayments && !party.isInternal && (
            <button
              type="button"
              onClick={() => onRecordPayment(party.id, party.type === 'customer' ? 'payment_in' : 'payment_out')}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-[var(--color-primary)] hover:opacity-90 text-[var(--color-on-primary)] font-bold text-xs rounded-full shadow-xs transition-all hover:scale-[1.01] active:scale-[0.99] border border-[var(--color-primary)]/50 shrink-0"
              title="Record a payment for this party — switch between Received / Paid in the modal"
            >
              <CreditCard className="w-3.5 h-3.5" />
              <span>Record Payment</span>
            </button>
          )}

          {canManageParties && !party.isInternal && (
            <>
              <button
                type="button"
                onClick={() => onEdit(party)}
                className="flex items-center gap-1.5 px-3.5 py-2 bg-[var(--color-primary-container)] hover:opacity-90 text-[var(--color-on-primary-container)] border border-[var(--color-primary)]/20 rounded-full text-xs font-bold shadow-2xs transition-all shrink-0"
              >
                <Edit2 className="w-3.5 h-3.5" />
                <span>Edit Profile</span>
              </button>

            </>
          )}
        </div>
      </div>

      {/* ========================================================================= */}
      {/* 4. MAIN TAB SELECTOR (LEDGER vs EVIDENCE VAULT)                           */}
      {/* ========================================================================= */}
      <div className="flex items-center gap-2 border-[var(--color-outline-variant)] pb-0">
        <button
          type="button"
          onClick={() => setActiveMainTab('ledger')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-full text-xs font-bold transition-all ${
            activeMainTab === 'ledger'
              ? 'bg-[var(--color-primary)] text-white shadow-xs'
              : 'bg-[var(--color-surface-container-low)] text-[var(--color-on-surface-variant)] hover:bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)]'
          }`}
        >
          <FileText className="w-4 h-4" />
          <span>Party Ledger ({statement.rows.length})</span>
        </button>

        {/* OVERVIEW (2026-12-01) — third slot: the party's contact,
            registration and done-by audit details (the former ribbon) as a
            dedicated tab (position swapped with Invoices, 2026-12-01) */}
        <button
          type="button"
          onClick={() => setActiveMainTab('invoices')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-full text-xs font-bold transition-all ${
            activeMainTab === 'invoices'
              ? 'bg-[var(--color-primary)] text-white shadow-xs'
              : 'bg-[var(--color-surface-container-low)] text-[var(--color-on-surface-variant)] hover:bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)]'
          }`}
        >
          <FileCheck className="w-4 h-4" />
          <span>Invoices ({partyInvoices.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveMainTab('overview')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-full text-xs font-bold transition-all ${
            activeMainTab === 'overview'
              ? 'bg-[var(--color-primary)] text-white shadow-xs'
              : 'bg-[var(--color-surface-container-low)] text-[var(--color-on-surface-variant)] hover:bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)]'
          }`}
        >
          <User className="w-4 h-4" />
          <span>Overview</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveMainTab('evidence')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-full text-xs font-bold transition-all ${
            activeMainTab === 'evidence'
              ? 'bg-[var(--color-primary)] text-white shadow-xs'
              : 'bg-[var(--color-surface-container-low)] text-[var(--color-on-surface-variant)] hover:bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)]'
          }`}
        >
          <FolderOpen className="w-4 h-4" />
          <span>Documents (📁)</span>
        </button>
      </div>

      {activeMainTab === 'ledger' ? (
        /* STATEMENT OF ACCOUNT — doc-centric ledger with click-through detail */
        <PartyStatementLedger
          party={party}
          statement={statement}
          currencySymbol={currencySymbol}
          onOpenOrder={(entry) => setDetailEntry(entry)}
          onOpenVoucher={(entry) => setDetailEntry(entry)}
          /* Create Invoice rides the ledger's search row (2026-12-01) */
          actionSlot={
            onCreateInvoice && hasPermission('manage_sales') ? (
              <div className="flex items-center gap-2">
                {/* Print Statement (2026-12-01, restored) — beside Create Invoice */}
                <button
                  type="button"
                  onClick={() => setIsPrintOpen(true)}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 bg-[var(--color-surface-container)] hover:bg-[var(--color-surface-container-high)] text-[var(--color-on-surface)] border border-[var(--color-outline-variant)] rounded-full text-xs font-semibold shadow-2xs transition-colors shrink-0"
                  title="Print this party's Statement of Account"
                >
                  <Printer className="w-3.5 h-3.5 text-[var(--color-primary)]" />
                  <span>Print Statement</span>
                </button>
                <button
                  type="button"
                  onClick={() => onCreateInvoice(party.id)}
                  className="flex items-center gap-1.5 px-4 py-1.5 bg-[var(--color-primary-container)] hover:opacity-90 text-[var(--color-on-primary-container)] font-bold text-xs rounded-full shadow-xs transition-all shrink-0"
                  title="Create one consolidated GST invoice from several of this party's uninvoiced sales orders"
                >
                  <FileCheck className="w-3.5 h-3.5" />
                  <span>Create Invoice</span>
                </button>
              </div>
            ) : undefined
          }
        />
      ) : activeMainTab === 'overview' ? (
        /* OVERVIEW — the contact, registration and done-by audit details
           (2026-12-01: moved here from the removed top ribbon) */
        <div className="bg-[var(--color-surface-container-lowest)] rounded-[24px] border border-[var(--color-outline-variant)] p-6 shadow-xs space-y-6">


          {/* CONTACT */}
          <div>
            <p className="text-[10px] font-black text-[var(--color-on-surface-variant)] uppercase tracking-wider mb-3">Contact</p>
            <div className="flex flex-wrap items-center gap-3">
              {party.phone ? (
                <a
                  href={`tel:${party.phone}`}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[var(--color-surface-container)] hover:bg-[var(--color-surface-container-high)] text-[var(--color-on-surface)] border border-[var(--color-outline-variant)] rounded-full font-semibold text-xs transition-colors shadow-2xs"
                >
                  <Phone className="w-3.5 h-3.5 text-[var(--color-primary)]" />
                  <span>{party.phone}</span>
                </a>
              ) : (
                <span className="text-xs font-semibold text-[var(--color-on-surface-variant)]">No phone number</span>
              )}

              {cleanPhone && (
                <a
                  href={whatsappUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[var(--color-success-container)] text-[var(--color-on-success-container)] hover:opacity-90 border border-[var(--color-success)]/30 rounded-full font-bold text-xs transition-all shadow-2xs"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  <span>WhatsApp Statement</span>
                </a>
              )}
            </div>
          </div>

          {/* EMAIL & CONTACT PERSON */}
          <div>
            <p className="text-[10px] font-black text-[var(--color-on-surface-variant)] uppercase tracking-wider mb-3">Email & Contact Person</p>
            <div className="flex flex-wrap items-center gap-3 text-xs">
              {party.email ? (
                <a
                  href={`mailto:${party.email}`}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[var(--color-surface-container)] hover:bg-[var(--color-surface-container-high)] text-[var(--color-on-surface)] border border-[var(--color-outline-variant)] rounded-full font-medium transition-colors shadow-2xs"
                >
                  <Mail className="w-3.5 h-3.5 text-[var(--color-secondary)]" />
                  <span>{party.email}</span>
                </a>
              ) : (
                <span className="font-semibold text-[var(--color-on-surface-variant)]">No email</span>
              )}
              <div className="flex items-center gap-1 text-[var(--color-on-surface-variant)] px-2">
                <User className="w-3.5 h-3.5 text-[var(--color-outline)]" />
                <span>Contact person: <strong className="text-[var(--color-on-surface)]">{party.contactPerson || 'Direct'}</strong></span>
              </div>
            </div>
          </div>

          {/* ADDRESS */}
          <div>
            <p className="text-[10px] font-black text-[var(--color-on-surface-variant)] uppercase tracking-wider mb-3">Address</p>
            <div className="flex items-center gap-1.5 text-xs text-[var(--color-on-surface-variant)]">
              <MapPin className="w-3.5 h-3.5 text-[var(--color-outline)] shrink-0" />
              <span>
                {party.address.street ? `${party.address.street}, ` : ''}
                {party.address.city}, {party.address.state} {party.address.pincode ? `- ${party.address.pincode}` : ''}
              </span>
            </div>
          </div>

          {/* GST */}
          <div>
            <p className="text-[10px] font-black text-[var(--color-on-surface-variant)] uppercase tracking-wider mb-3">GST Registration</p>
            {party.gstin ? (
              <div className="inline-flex items-center gap-1 bg-[var(--color-surface-container)] px-2.5 py-1 rounded-full border border-[var(--color-outline-variant)]">
                <span className="text-[10px] text-[var(--color-outline)] font-bold uppercase">GST:</span>
                <span className="font-mono font-bold text-[var(--color-on-surface)] text-xs">{party.gstin}</span>
              </div>
            ) : (
              <span className="text-xs font-semibold text-[var(--color-on-surface-variant)]">No GST number</span>
            )}
          </div>

          {/* CREDIT TERMS & LIMIT (2026-12-01) — brought in from the removed
              KPI stats cards; the credit-used bar reads the same
              balance-vs-limit percentage the old card did */}
          <div>
            <p className="text-[10px] font-black text-[var(--color-on-surface-variant)] uppercase tracking-wider mb-3">Credit Terms &amp; Limit</p>
            <div className="flex items-baseline gap-2">
              <p className="text-lg font-black text-[var(--color-on-surface)]">{party.paymentTermsDays} Days</p>
              <span className="text-xs text-[var(--color-on-surface-variant)] font-medium">
                Limit: {currencySymbol}{Number(party.creditLimit).toLocaleString('en-IN')}
              </span>
            </div>
            {party.creditLimit > 0 ? (
              <div className="mt-3 max-w-xs">
                <div className="flex justify-between text-[10px] font-bold text-[var(--color-on-surface-variant)] mb-1">
                  <span>Credit Used</span>
                  <span>{Math.min(100, Math.round((Math.abs(party.currentBalance) / party.creditLimit) * 100))}%</span>
                </div>
                <div className="w-full h-2 bg-[var(--color-surface-container-highest)] rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      Math.min(100, Math.round((Math.abs(party.currentBalance) / party.creditLimit) * 100)) > 90
                        ? 'bg-[var(--color-error)]'
                        : Math.min(100, Math.round((Math.abs(party.currentBalance) / party.creditLimit) * 100)) > 70
                        ? 'bg-[var(--color-tertiary)]'
                        : 'bg-[var(--color-primary)]'
                    }`}
                    style={{ width: `${Math.min(100, Math.round((Math.abs(party.currentBalance) / party.creditLimit) * 100))}%` }}
                  />
                </div>
              </div>
            ) : (
              <p className="text-xs text-[var(--color-on-surface-variant)] mt-2">
                Standard net payment terms applied.
              </p>
            )}
          </div>

          {/* DONE-BY AUDIT (2026-11-21): acting-user read-time views of the users master */}
          <div>
            <p className="text-[10px] font-black text-[var(--color-on-surface-variant)] uppercase tracking-wider mb-3">Registration</p>
            <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--color-on-surface-variant)]">
              <div className="flex items-center gap-1.5 px-2">
                <User className="w-3.5 h-3.5 text-[var(--color-outline)] shrink-0" />
                <span>
                  Added by: <strong className="text-[var(--color-on-surface)]">{party.createdByName || 'Unknown'}</strong>
                  <span className="text-[10px]"> ({formatDate(party.createdAt)})</span>
                </span>
              </div>
              {party.updatedByName && (
                <div className="flex items-center gap-1.5 px-2">
                  <User className="w-3.5 h-3.5 text-[var(--color-outline)] shrink-0" />
                  <span>
                    Updated by: <strong className="text-[var(--color-on-surface)]">{party.updatedByName}</strong>
                    {party.updatedAt && <span className="text-[10px]"> ({formatDate(party.updatedAt)})</span>}
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : activeMainTab === 'invoices' ? (
        /* CONSOLIDATED SALES INVOICES — the party's CINV documents, in the
           same table (and with the same detail story) as the Sales feature's
           Invoices tab */
        <SaleInvoicesView
          invoices={partyInvoices}
          sales={sales || localDb.getSales()}
          parties={[party]}
          settings={settings}
          /* Create Invoice rides the invoice tab's search row (2026-12-01) */
          actionSlot={
            onCreateInvoice && hasPermission('manage_sales') ? (
              <div className="flex items-center gap-2">
                {/* Print Statement (2026-12-01, restored) — beside Create Invoice */}
                <button
                  type="button"
                  onClick={() => setIsPrintOpen(true)}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 bg-[var(--color-surface-container)] hover:bg-[var(--color-surface-container-high)] text-[var(--color-on-surface)] border border-[var(--color-outline-variant)] rounded-full text-xs font-semibold shadow-2xs transition-colors shrink-0"
                  title="Print this party's Statement of Account"
                >
                  <Printer className="w-3.5 h-3.5 text-[var(--color-primary)]" />
                  <span>Print Statement</span>
                </button>
                <button
                  type="button"
                  onClick={() => onCreateInvoice(party.id)}
                  className="flex items-center gap-1.5 px-4 py-1.5 bg-[var(--color-primary-container)] hover:opacity-90 text-[var(--color-on-primary-container)] font-bold text-xs rounded-full shadow-xs transition-all shrink-0"
                  title="Create one consolidated GST invoice from several of this party's uninvoiced sales orders"
                >
                  <FileCheck className="w-3.5 h-3.5" />
                  <span>Create Invoice</span>
                </button>
              </div>
            ) : undefined
          }
        />
      ) : (
        /* EVIDENCE & DOCUMENTS VAULT TAB — the party's S3 document uploads
            live here too; only visible while this tab is active */
        <>
          <EntityDocumentsSection feature="party" entityId={party.id} />
          <EvidenceManager
            initialEntityType="party"
            initialEntityId={party.id}
            initialEntityName={party.name}
            title={`Evidence & Files Vault: ${party.name}`}
            isEmbedded={true}
          />
        </>
      )}

      {/* Click-through: sale/purchase → THE orders module's details modal
          (same presentation + actions). Issue/edit actions deep-link into the
          Sales/Purchases module when the caller supplies the navigation. */}
      {(() => {
        if (!detailEntry) return null;
        if (detailEntry.kind === 'sale' && detailEntry.sale) {
          const order: OrderDisplay = saleToDisplay(detailEntry.sale);
          return (
            <OrderDetailModal
              isOpen
              onClose={() => setDetailEntry(null)}
              order={order}
              parties={[party]}
              items={localDb.getItems()}
              settings={settings}
              onIssueStage={onOpenInOrders
                ? (o, stageType) => {
                    setDetailEntry(null);
                    onOpenInOrders(o.id, o.type, String(stageType));
                  }
                : undefined}
              onEditOrder={onOpenInOrders
                ? (o) => {
                    setDetailEntry(null);
                    onOpenInOrders(o.id, o.type, 'edit');
                  }
                : undefined}
            />
          );
        }
        if (detailEntry.kind === 'purchase' && detailEntry.purchase) {
          const order: OrderDisplay = purchaseToDisplay(detailEntry.purchase);
          return (
            <OrderDetailModal
              isOpen
              onClose={() => setDetailEntry(null)}
              order={order}
              parties={[party]}
              items={localDb.getItems()}
              settings={settings}
              onIssueStage={onOpenInOrders
                ? (o, stageType) => {
                    setDetailEntry(null);
                    onOpenInOrders(o.id, o.type, String(stageType));
                  }
                : undefined}
              onEditOrder={onOpenInOrders
                ? (o) => {
                    setDetailEntry(null);
                    onOpenInOrders(o.id, o.type, 'edit');
                  }
                : undefined}
            />
          );
        }
        if (detailEntry.transaction) {
          // Consolidated invoice journal voucher (type sale_invoice, CINV-…
          // reference) → open the FULL invoice story, same as the Sales
          // feature's Invoices tab. Match by the stored voucher FK first,
          // then the invoice-number reference. Other vouchers (legacy per-sale
          // journals, receipts, manual entries) keep the payment-voucher modal.
          const txn = detailEntry.transaction;
          const invoice = (saleInvoices || []).find(
            (si) =>
              (si.invoiceVoucherId && si.invoiceVoucherId === txn.id) ||
              (si.invoiceNumber && si.invoiceNumber && txn.referenceNumber === si.invoiceNumber)
          );
          if (invoice) {
            return (
              <SaleInvoiceDetailModal
                isOpen
                onClose={() => setDetailEntry(null)}
                invoice={invoice}
                settings={settings}
                sales={sales || localDb.getSales()}
                parties={[party]}
              />
            );
          }
          const accountName = detailEntry.transaction.accountId
            ? (accounts || localDb.getAccounts()).find((a) => a.id === detailEntry.transaction!.accountId)?.name
            : undefined;
          return (
            <PaymentVoucherDetailModal
              isOpen
              onClose={() => setDetailEntry(null)}
              transaction={detailEntry.transaction}
              accountName={accountName}
              currencySymbol={currencySymbol}
            />
          );
        }
        return null;
      })()}

      {/* Printable Statement Modal (fed the underlying active vouchers so its
          voucher-based balance math stays identical to the server's) */}
      <PrintStatementModal
        isOpen={isPrintOpen}
        onClose={() => setIsPrintOpen(false)}
        party={party}
        transactions={statementToVoucherTransactions(statement)}
        settings={settings}
      />
    </div>
  );
}