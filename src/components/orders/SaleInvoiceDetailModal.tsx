import React, { Fragment, useEffect, useMemo, useState } from 'react';
import { X, Receipt, Printer, Check } from 'lucide-react';
import { Sale, SaleInvoice, CompanySettings, Party } from '../../types';
import { formatDate } from '../../utils/formatters';

interface SaleInvoiceDetailModalProps {
  isOpen: boolean;
  onClose: () => void;
  invoice: SaleInvoice | null;
  settings: CompanySettings;
  /** Member sales orders — source of each order's freight GST slab. Omitting
   *  it keeps the transport base row but hides the GST-on-transport row. */
  sales?: Sale[];
  /** Party master — resolves the BILL TO block (address / GSTIN / email) */
  parties?: Party[];
  /** REVIEW LAYER (2026-12-02, user rule): a DRAFT invoice assembled by the
   *  Create-Invoice flow BEFORE any booking. Renders identically (Invoice +
   *  Detailed Summary tabs), but the header reads "…Preview", the app-side
   *  settlement strip is hidden (no vouchers exist yet), and the footer
   *  offers Back to Selection / Create Invoice instead of Close. */
  review?: boolean;
  reviewBusy?: boolean;
  onReviewCreate?: () => void;
  onReviewBack?: () => void;
}

/**
 * CONSOLIDATED SALES INVOICE story modal — rebuilt 2026-12-01 into the SAME
 * print-style document shape as the party Statement of Account
 * (PrintStatementModal): application holder header, BILL TO party block
 * (name / address / GSTIN / email), then the GST invoice table, totals and
 * the authorized signatory — with a Print / Save-as-PDF chrome button.
 *
 * RULES (user directive):
 *  - NO RST (sales-order) numbers anywhere on the invoice document — the
 *    member-order strip is removed entirely (not even a count).
 *  - Item lines CONSOLIDATE: same item + same rate + same GST slab merge
 *    into one line (qty / amount summed), regardless of stock location; a
 *    rate or GST mismatch splits them into separate lines.
 *  - TRANSPORTATION IS AN ITEM ROW (2026-12-02): member sales' fleet cost
 *    prints as "Transportation Charges" lines (Qty = "W MT × D KM" formula
 *    per member, joined with " + " when consolidated; Rate = ₹/MT/KM; HSN/SAC
 *    9965; rows merge on same rate + freight GST). Its base folds into the
 *    Subtotal and its freight GST into the GST totals row — no separate
 *    totals lines.
 *  - HSN CODE COLUMN + LINE GST COLUMNS (2026-12-02): every line carries the
 *    item's HSN/SAC (hydrated live from the items master; SAC 9965 for
 *    transportation) and its own money trio — Amount (taxable), GST Amount,
 *    "Amount with GST" as the closing column. There is NO Subtotal or GST
 *    totals row: the totals block prints the GRAND TOTAL only.
 *  - Stock locations are never printed on the invoice.
 *  - The app-side settlement record rides BELOW the printable area
 *    (journal / receipt voucher numbers), hidden on print.
 *  - TWO TABS (2026-12-02): 'invoice' = this statutory document; 'summary' =
 *    the DETAILED SUMMARY — one row per (RST × material line) with date / RST
 *    no. / vehicle / party / site / tonnage / rate / GST trio, a per-RST
 *    totals row and a grand total. Both share the document header and
 *    signatory blocks; the Print button prints whichever tab is open (only
 *    the active tab is mounted).
 */

/** Shared printable document header — company holder + BILL TO party +
 *  invoice meta. Rendered by BOTH tabs (invoice / detailed summary); the
 *  right-hand meta block varies per tab: the statutory invoice tab shows the
 *  INVOICE DETAILS, the summary tab swaps them for the PARTY's CURRENT
 *  OUTSTANDING ledger balance (2026-12-02). */
function DocHeaderBlock({ settings, party, detail, variant = 'invoice' }: { settings: CompanySettings; party?: Party; detail: SaleInvoice; variant?: 'invoice' | 'summary' }) {
  return (
    <>
      {/* Company header — the application holder */}
      <div className="border-b-2 border-slate-800 pb-6">
        <div className="flex justify-between items-start">
          <div>
            <h1 className="text-xl font-black tracking-tight text-slate-900 uppercase">
              {settings.companyName}
            </h1>
            {/* Owner contact directly under the holder name (2026-12-01) */}
            <p className="text-xs text-slate-700 mt-1">
              <strong>Phone:</strong> {settings.phone || '—'}
              {settings.email && <span> | <strong>Email:</strong> {settings.email}</span>}
            </p>
            <p className="text-xs text-slate-600 mt-1">
              <strong>Regd. Office:</strong> {settings.registeredAddress.street}, {settings.registeredAddress.city}, {settings.registeredAddress.state} - {settings.registeredAddress.pincode}
            </p>
            {/* GSTIN below the registered office (2026-12-01) */}
            <p className="text-xs text-slate-700 mt-1">
              <strong>GSTIN:</strong> <span className="font-mono font-bold">{settings.gstin}</span>
            </p>
          </div>
        </div>
      </div>

      {/* Party details + invoice meta */}
      <div className="grid grid-cols-2 gap-6 bg-slate-50 p-4 rounded-xl border border-slate-200 text-xs">
        <div>
          <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">BILL TO:</p>
          {/* The party's REGISTERED name (never the trade name), 2026-12-01 */}
          <h2 className="text-sm font-bold text-slate-900">{party?.name || detail.partyName || '—'}</h2>
          {party && (
            <p className="text-slate-600 mt-1">
              {party.address.street ? `${party.address.street}, ` : ''}
              {party.address.city}, {party.address.state} {party.address.pincode ? `- ${party.address.pincode}` : ''}
            </p>
          )}
          {/* Contact person + phone (same line as the Statement of Account) */}
          {party && (party.contactPerson || party.phone) && (
            <p className="text-slate-700 mt-1">
              <strong>Contact:</strong> {party.contactPerson || '—'}{party.phone ? ` (${party.phone})` : ''}
            </p>
          )}
          {party?.gstin && (
            <p className="text-slate-700 mt-1">
              <strong>GSTIN:</strong> <span className="font-mono">{party.gstin}</span>
            </p>
          )}
          {party?.email && (
            <p className="text-slate-600 mt-0.5">
              <strong>Email:</strong> {party.email}
            </p>
          )}
        </div>

        <div className="text-right space-y-1">
          {variant === 'summary' ? (
            <>
              <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">Party Outstanding (Current):</p>
              <p className="text-sm">
                <span
                  className={`font-mono font-bold ${
                    (Number(party?.currentBalance) || 0) > 0
                      ? 'text-[var(--color-success)]'
                      : (Number(party?.currentBalance) || 0) < 0
                        ? 'text-[var(--color-error)]'
                        : 'text-slate-900'
                  }`}
                >
                  {settings.currency.symbol} {Math.abs(Number(party?.currentBalance) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
                {party && (
                  <span
                    className={`ml-1.5 text-[10px] font-semibold ${
                      party.currentBalance > 0
                        ? 'text-[var(--color-success)]'
                        : party.currentBalance < 0
                          ? 'text-[var(--color-error)]'
                          : 'text-slate-600'
                    }`}
                  >
                    {party.currentBalance > 0 ? '(To Receive)' : party.currentBalance < 0 ? '(To Pay)' : '(Settled)'}
                  </span>
                )}
              </p>
            </>
          ) : (
            <>
              <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">INVOICE DETAILS:</p>
              <p><strong>Invoice No.:</strong> <span className="font-mono">{detail.invoiceNumber}</span></p>
              <p><strong>Invoice Date:</strong> {formatDate(detail.date, 'short')}</p>
            </>
          )}
        </div>
      </div>
    </>
  );
}

/** Shared printable signatory block — rendered by BOTH tabs. */
function SignatoryBlock({ settings }: { settings: CompanySettings }) {
  return (
    <div className="flex justify-end pt-4 border-t border-slate-200 text-xs">
      <div className="flex flex-col justify-end text-right">
        <p className="font-bold text-slate-900">For {settings.companyName}</p>
        <div className="h-12"></div>
        <p className="font-bold text-slate-800">{settings.authorizedSignatoryName}</p>
        <p className="text-[11px] text-slate-500">{settings.authorizedSignatoryDesignation}</p>
      </div>
    </div>
  );
}

export function SaleInvoiceDetailModal({ isOpen, onClose, invoice, settings, sales, parties, review, reviewBusy, onReviewCreate, onReviewBack }: SaleInvoiceDetailModalProps) {
  const detail = invoice;

  // TABS (2026-12-02): 'invoice' = the statutory GST document, 'summary' =
  // the per-RST detailed dispatch summary. Only the ACTIVE tab is mounted, so
  // window.print() always captures exactly one printable document — the one
  // the operator is looking at.
  const [activeTab, setActiveTab] = useState<'invoice' | 'summary'>('invoice');
  // A DIFFERENT invoice opened ⇒ jump back to the statutory document.
  useEffect(() => { setActiveTab('invoice'); }, [detail?.id]);

  const formatCurrency = (amount: number) =>
    new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: settings.currency?.code || 'INR',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount || 0);

  // Qty formula printer — trims trailing zeros (25, 25.5, 25.45) and groups
  // the integer part Indian-style; the "MT" / "KM" units ride the formula.
  // NON-FINITE inputs (NaN/Infinity from junk data) print as "—" instead of
  // the literal "NaN" (2026-12-02: summary transport distance was reporting
  // NaN on live data).
  const fmtQtyNum = (v: number) => {
    if (!Number.isFinite(v)) return '—';
    return (Math.round(v * 1000) / 1000).toLocaleString('en-IN', { maximumFractionDigits: 3 });
  };
  // Numeric field normalizer — the ONLY safe way to read optional numeric
  // columns off hydrated rows: Number(x) collapses everything non-numeric
  // (undefined / "120 KM" / objects) to NaN BEFORE the || 0 guard can run,
  // and NaN poisons the arithmetic downstream. Finite or 0.
  // (Declared BEFORE the memos below: their callbacks run during render and
  //  would hit a "before initialization" TDZ ReferenceError otherwise.)
  const safeNum = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  // QTY cell printer — weight × distance when both exist (same formula as
  // the invoice's transport rows), degrading gracefully to whichever half is
  // known instead of a bare "—" (2026-12-02: an RST with distance but no
  // recorded weight was hiding the KM value).
  const qtyLabel = (w: number | null | undefined, d: number) =>
    w !== null && w > 0 && d > 0 ? `${fmtQtyNum(w)} MT × ${fmtQtyNum(d)} KM`
    : w !== null && w > 0 ? `${fmtQtyNum(w)} MT`
    : d > 0 ? `${fmtQtyNum(d)} KM`
    : '—';

  // TRANSPORTATION AS ITEM ROWS (2026-12-02, user directive): each member
  // sale's fleet cost renders as a "Transportation Charges" line in the item
  // table instead of a totals-block note. Per member sale:
  //   Qty cell  → the weight × distance FORMULA ("25 MT × 120 KM");
  //   Rate cell → the ₹/MT/KM freight rate; GST cell → the sale's freight slab.
  // Rows CONSOLIDATE on (rate, freight GST): same rate + same slab merge into
  // one line (qty formula members joined with " + "), a rate or GST mismatch
  // splits into separate rows. Amount = Σ member transportCharges (the
  // statutory snapshot; rate × Σ(w×d) can drift by paise from per-sale
  // rounding). Members whose sale row is missing or outsourced (no fleet
  // charge) contribute nothing.
  const transport = useMemo(() => {
    const groups = new Map<
      string,
      { rate: number; gstRate: number; members: { weight: number; distance: number }[]; qty: number; amount: number }
    >();
    let total = 0;
    for (const lk of detail?.orders || []) {
      const sale = sales?.find((s) => s.id === lk.saleId);
      if (!sale) continue;
      const charges = safeNum(sale.transportCharges);
      if (charges <= 0) continue; // outsourced vehicle — no fleet cost invoiced
      total += charges;
      const distance = safeNum(sale.distanceKm);
      // Weight: sale-level value (hydrated for legacy rows); fall back to the
      // per-line load sums at read time.
      const weight =
        safeNum(sale.weightTonnes) ||
        (sale.items || []).reduce((sum, li) => sum + safeNum(li.weightTonnes), 0);
      if (!(weight > 0) || !(distance > 0)) continue; // cannot price a row
      // Rate fallback: a legacy row that saved only the charge resolves it
      // back from weight × distance so the row still prices correctly.
      const savedRate = safeNum(sale.freightRatePerTonne);
      const rate = savedRate > 0
        ? savedRate
        : Math.round((charges / (weight * distance)) * 100) / 100;
      const gstRate = safeNum(sale.freightGstRate);
      const key = `${rate}\u0001${gstRate}`;
      const g = groups.get(key);
      if (g) {
        g.members.push({ weight, distance });
        g.qty += weight * distance;
        g.amount += charges;
      } else {
        groups.set(key, { rate, gstRate, members: [{ weight, distance }], qty: weight * distance, amount: charges });
      }
    }
    const lines = Array.from(groups.values()).map((g) => ({ ...g, amount: Math.round(g.amount * 100) / 100 }));
    return { lines, total: Math.round(total * 100) / 100 };
  }, [detail, sales]);

  // LINE CONSOLIDATION (2026-12-01): item + code + unit + rate + GST slab is
  // the merge key — qty and amount accumulate; location is never carried.
  const consolidatedLines = useMemo(() => {
    const groups = new Map<
      string,
      { name: string; code?: string; hsnCode?: string; unit: string; rate: number; gstRate: number; quantity: number; amount: number }
    >();
    for (const li of detail?.items || []) {
      const key = [
        String(li.itemName || ''),
        String(li.itemCode || ''),
        String(li.unit || ''),
        Number(li.rate) || 0,
        Number(li.gstRate ?? 0),
      ].join('\u0001');
      const amount = Number(li.amount) || (Number(li.quantity) || 0) * (Number(li.rate) || 0);
      const existing = groups.get(key);
      if (existing) {
        existing.quantity += Number(li.quantity) || 0;
        existing.amount += amount;
      } else {
        groups.set(key, {
          name: String(li.itemName || '—'),
          code: li.itemCode || undefined,
          hsnCode: li.hsnCode || undefined,
          unit: String(li.unit || ''),
          rate: Number(li.rate) || 0,
          gstRate: Number(li.gstRate ?? 0),
          quantity: Number(li.quantity) || 0,
          amount,
        });
      }
    }
    return Array.from(groups.values());
  }, [detail]);

  // BILL TO party — resolved from the parties master passed by the caller
  const party = (parties || []).find((p) => p.id === detail?.partyId);

  // DETAILED SUMMARY (2026-12-02): one row per (RST × material line), using
  // the invoice's statutory line snapshots grouped back by member sale. Each
  // group carries the trip's dispatch envelope (date, RST no., vehicle,
  // drop site + distance, trip tonnage), a per-RST TRANSPORT row and its own
  // totals. Grand totals roll the whole invoice.
  const summary = useMemo(() => {
    const groups = new Map<string, {
      saleId: string; date: string; rstNo: string; vehicle: string;
      site: string; distanceKm: number; weight: number | null;
      rows: { name: string; code?: string; qty: number; unit: string; rate: number; gstRate: number; amount: number; gstAmt: number; amountWithGst: number }[];
      transport?: { rate: number; gstRate: number; weight: number; distance: number; amount: number; gstAmt: number; amountWithGst: number };
    }>();
    let sumAmount = 0; let sumGst = 0; let sumWithGst = 0;
    for (const lk of detail?.orders || []) {
      const sale = sales?.find((s) => s.id === lk.saleId);
      if (!sale) continue;
      // Trip weight: sale-level (hydrated for legacy rows), else line sums —
      // every optional numeric column goes through safeNum (NaN-proof)
      let weight: number | null =
        safeNum(sale.weightTonnes) > 0 ? safeNum(sale.weightTonnes)
        : ((sale.items || []).reduce((t, li) => t + safeNum(li.weightTonnes), 0) || undefined) ?? null;
      // Per-RST transport row: same derivation rules as the invoice tab
      const charges = safeNum(sale.transportCharges);
      const distance = safeNum(sale.distanceKm);
      // Weight can be RECOVERED from the freight math when the row recorded
      // only the charge: weight = charges / (rate × distance) — the distance
      // then shows in the summary QTY column instead of a bare "—".
      if (weight === null && charges > 0 && distance > 0) {
        const recoveryRate = safeNum(sale.freightRatePerTonne);
        if (recoveryRate > 0) {
          weight = Math.round((charges / (recoveryRate * distance)) * 1000) / 1000;
        }
      }
      let transport: { rate: number; gstRate: number; weight: number; distance: number; amount: number; gstAmt: number; amountWithGst: number } | undefined = undefined;
      if (charges > 0) {
        const tWeight = safeNum(weight);
        const savedRate = safeNum(sale.freightRatePerTonne);
        const rate = savedRate > 0
          ? savedRate
          : (tWeight > 0 && distance > 0 ? Math.round((charges / (tWeight * distance)) * 100) / 100 : 0);
        const gstRate = safeNum(sale.freightGstRate);
        const gstAmt = Math.round(charges * gstRate / 100 * 100) / 100;
        transport = { rate, gstRate, weight: tWeight, distance, amount: charges, gstAmt, amountWithGst: Math.round((charges + gstAmt) * 100) / 100 };
      }
      const rows = (detail?.items || [])
        .filter((li) => li.saleId === lk.saleId)
        .map((li) => {
          const amount = Math.round((Number(li.amount) || (Number(li.quantity) || 0) * (Number(li.rate) || 0)) * 100) / 100;
          const gstRate = Number(li.gstRate ?? 0) || 0;
          const gstAmt = Math.round(amount * gstRate / 100 * 100) / 100;
          return {
            name: li.itemName || '—',
            code: li.itemCode || undefined,
            qty: Number(li.quantity) || 0,
            unit: li.unit || '',
            rate: Number(li.rate) || 0,
            gstRate,
            amount,
            gstAmt,
            amountWithGst: Math.round((amount + gstAmt) * 100) / 100,
          };
        });
      const groupAmount = rows.reduce((t, r) => t + r.amount, 0) + (transport?.amount || 0);
      const groupGst = rows.reduce((t, r) => t + r.gstAmt, 0) + (transport?.gstAmt || 0);
      const groupWithGst = rows.reduce((t, r) => t + r.amountWithGst, 0) + (transport?.amountWithGst || 0);
      sumAmount += groupAmount; sumGst += groupGst; sumWithGst += groupWithGst;
      groups.set(sale.id, {
        saleId: sale.id,
        date: sale.date || lk.saleDate || '',
        rstNo: sale.saleNumber || lk.saleNumber || '—',
        vehicle: sale.vehicleNo || '—',
        site: sale.siteAddress || '',
        distanceKm: safeNum(sale.distanceKm),
        weight,
        rows,
        transport,
      });
    }
    return {
      groups: Array.from(groups.values()),
      totals: { sumAmount, sumGst, sumWithGst },
    };
  }, [detail, sales]);

  const docHeader = <DocHeaderBlock settings={settings} party={party} detail={detail} />;
  // The SUMMARY tab's header swaps INVOICE DETAILS for the party's current
  // outstanding balance (variant prop).
  const summaryDocHeader = <DocHeaderBlock settings={settings} party={party} detail={detail} variant="summary" />;
  const signatory = <SignatoryBlock settings={settings} />;

  if (!isOpen || !detail) return null;

  const handlePrint = () => window.print();

  return (
    <div
      className="print-document-scrim fixed inset-0 z-[70] flex items-center justify-center p-4 bg-[var(--color-scrim)]/40 backdrop-blur-xs animate-in fade-in duration-200"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="print-document-panel w-full max-w-7xl max-h-[95vh] flex flex-col bg-[var(--color-surface-container-lowest)] rounded-[28px] border border-[var(--color-outline-variant)] shadow-2xl overflow-hidden">
        {/* Action header (hidden during print) */}
        <div className="print:hidden flex items-center justify-between px-6 py-4 border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container)]">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <Receipt className="w-5 h-5 text-[var(--color-primary)]" />
              <h2 className="text-base font-bold text-[var(--color-on-surface)]">
                {review
                  ? (activeTab === 'invoice' ? 'Invoice Preview — Review before creating' : 'Summary Preview — Review before creating')
                  : activeTab === 'invoice'
                    ? `Tax Invoice ${detail.invoiceNumber}`
                    : `Invoice Summary ${detail.invoiceNumber}`}
              </h2>
            </div>
            {/* Document tabs — Print / PDF captures whichever is open */}
            <div className="flex items-center gap-1 bg-[var(--color-surface-container-high)] rounded-full p-1">
              <button
                onClick={() => setActiveTab('invoice')}
                className={`px-4 py-1.5 text-xs font-semibold rounded-full transition-colors ${
                  activeTab === 'invoice'
                    ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)] shadow-xs'
                    : 'text-[var(--color-on-surface-variant)] hover:bg-[var(--color-surface-container-highest)]'
                }`}
              >
                Invoice
              </button>
              <button
                onClick={() => setActiveTab('summary')}
                className={`px-4 py-1.5 text-xs font-semibold rounded-full transition-colors ${
                  activeTab === 'summary'
                    ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)] shadow-xs'
                    : 'text-[var(--color-on-surface-variant)] hover:bg-[var(--color-surface-container-highest)]'
                }`}
              >
                Detailed Summary
              </button>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {/* Print / Save-as-PDF exists on the CREATED invoice's story modal
                only — a review DRAFT has nothing worth printing yet */}
            {!review && (
              <button
                onClick={handlePrint}
                className="flex items-center gap-2 px-5 py-2 bg-[var(--color-primary)] hover:opacity-90 text-[var(--color-on-primary)] font-semibold text-xs rounded-full shadow-xs transition-colors"
              >
                <Printer className="w-4 h-4" />
                Print / Save as PDF
              </button>
            )}
            <button type="button" onClick={onClose} className="p-2 rounded-full hover:bg-[var(--color-surface-container-high)] transition-colors shrink-0" aria-label="Close">
              <X className="w-5 h-5 text-[var(--color-on-surface-variant)]" />
            </button>
          </div>
        </div>

        {activeTab === 'invoice' ? (
          // Printable document — the Statement-of-Account document shape.
          // Only the ACTIVE tab stays mounted, so window.print() prints
          // exactly one document (whichever the operator is viewing).
          <div id="printable-statement" className="printable-document flex-1 overflow-y-auto p-8 bg-white text-slate-900 space-y-6">
          {docHeader}

          {/* Consolidated item lines — NO sales-order (RST) reference, NO
              stock-location column */}
          <div>
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-y-2 border-slate-800 bg-slate-100 text-slate-800 font-bold uppercase tracking-wider">
                  <th className="py-2.5 px-2 w-8 text-center">S.No</th>
                  <th className="py-2.5 px-2">Material</th>
                  <th className="py-2.5 px-2">HSN Code</th>
                  <th className="py-2.5 px-2 text-right">Qty</th>
                  <th className="py-2.5 px-2 text-right">Rate</th>
                  <th className="py-2.5 px-2 text-right">Amount ({settings.currency.symbol})</th>
                  <th className="py-2.5 px-2 text-right">GST %</th>
                  <th className="py-2.5 px-2 text-right">GST Amount ({settings.currency.symbol})</th>
                  <th className="py-2.5 px-2 text-right">Amount with GST ({settings.currency.symbol})</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {consolidatedLines.length === 0 && transport.lines.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-4 text-center text-slate-400 italic">
                      No line items on this invoice.
                    </td>
                  </tr>
                ) : (
                  <>
                    {consolidatedLines.map((line, idx) => {
                      const gstAmt = Math.round((line.amount * line.gstRate) / 100 * 100) / 100;
                      const amountWithGst = Math.round((line.amount + gstAmt) * 100) / 100;
                      return (
                        <tr key={`${line.name}-${line.rate}-${line.gstRate}-${idx}`} className="hover:bg-slate-50">
                          <td className="py-2 px-2 text-center text-slate-500">{idx + 1}</td>
                          <td className="py-2 px-2 text-slate-900 font-medium">
                            {line.name}
                            {line.code && <span className="text-[10px] text-slate-500 ml-1.5">{line.code}</span>}
                          </td>
                          <td className="py-2 px-2 text-slate-700 font-mono">{line.hsnCode || '—'}</td>
                          <td className="py-2 px-2 text-right text-slate-700 whitespace-nowrap">
                            {line.quantity.toLocaleString('en-IN')} {line.unit}
                          </td>
                          <td className="py-2 px-2 text-right text-slate-700 font-mono">{formatCurrency(line.rate)}</td>
                          <td className="py-2 px-2 text-right font-mono text-slate-900">{formatCurrency(line.amount)}</td>
                          <td className="py-2 px-2 text-right text-slate-700">{line.gstRate}%</td>
                          <td className="py-2 px-2 text-right font-mono text-slate-900">{formatCurrency(gstAmt)}</td>
                          <td className="py-2 px-2 text-right font-mono font-bold text-slate-900">{formatCurrency(amountWithGst)}</td>
                        </tr>
                      );
                    })}
                    {/* Transportation lines follow the material lines, S.No
                        continuous — billed exactly like an item row (SAC 9965,
                        the Goods Transport Agency service code). */}
                    {transport.lines.map((g, idx) => {
                      const gstAmt = Math.round((g.amount * g.gstRate) / 100 * 100) / 100;
                      const amountWithGst = Math.round((g.amount + gstAmt) * 100) / 100;
                      return (
                        <tr key={`transport-${idx}`} className="hover:bg-slate-50">
                          <td className="py-2 px-2 text-center text-slate-500">{consolidatedLines.length + idx + 1}</td>
                          <td className="py-2 px-2 text-slate-900 font-medium">Transportation Charges</td>
                          <td className="py-2 px-2 text-slate-700 font-mono">9965</td>
                          <td className="py-2 px-2 text-right text-slate-700">
                            {g.members.map((m) => `${fmtQtyNum(m.weight)} MT × ${fmtQtyNum(m.distance)} KM`).join(' + ')}
                          </td>
                          <td className="py-2 px-2 text-right text-slate-700 font-mono">{formatCurrency(g.rate)}</td>
                          <td className="py-2 px-2 text-right font-mono text-slate-900">{formatCurrency(g.amount)}</td>
                          <td className="py-2 px-2 text-right text-slate-700">{g.gstRate}%</td>
                          <td className="py-2 px-2 text-right font-mono text-slate-900">{formatCurrency(gstAmt)}</td>
                          <td className="py-2 px-2 text-right font-mono font-bold text-slate-900">{formatCurrency(amountWithGst)}</td>
                        </tr>
                      );
                    })}
                  </>
                )}
              </tbody>
            </table>
          </div>

          {/* Totals */}
          <div className="flex justify-end">
            <div className="w-full sm:w-80 space-y-1.5 text-xs">
              {/* Line rows carry Amount / GST Amount / Amount with GST and the
                  totals block prints ONLY the Grand Total (2026-12-02). */}
              <div className="flex justify-between text-sm border-t-2 border-slate-800 pt-2">
                <span className="font-black uppercase tracking-wider text-slate-600 text-[10px]">Grand Total</span>
                <span className="font-black text-slate-900 font-mono">{formatCurrency(detail.totalAmount)}</span>
              </div>
            </div>
          </div>

          {signatory}
          </div>
        ) : (
          /* DETAILED SUMMARY TAB — per-RST dispatch summary (2026-12-02):
             every member RST's material lines + its transport row, the
             trip envelope columns, a per-RST totals/balance row and the
             invoice grand totals. Same document header + signatory. */
          <div id="printable-summary" className="printable-document flex-1 overflow-y-auto p-8 bg-white text-slate-900 space-y-4">
            {summaryDocHeader}
            <div className="border-y-2 border-slate-800 py-1.5 text-center text-[11px] font-black uppercase tracking-widest text-slate-800">
              Detailed Invoice Summary
            </div>

            <table className="w-full text-left text-[11px] border-collapse">
              <thead>
                <tr className="border-b-2 border-slate-800 bg-slate-100 text-slate-800 font-bold uppercase tracking-wider">
                  <th className="py-2 px-1.5 text-center">S.No</th>
                  <th className="py-2 px-1.5">Date</th>
                  <th className="py-2 px-1.5">RST No.</th>
                  <th className="py-2 px-1.5">Vehicle No.</th>
                  <th className="py-2 px-1.5">Site (KM)</th>
                  <th className="py-2 px-1.5">Material / Grade</th>
                  <th className="py-2 px-1.5 text-right">QTY</th>
                  <th className="py-2 px-1.5 text-right">Rate</th>
                  <th className="py-2 px-1.5 text-right">Amount</th>
                  <th className="py-2 px-1.5 text-right">GST %</th>
                  <th className="py-2 px-1.5 text-right">GST Amt</th>
                  <th className="py-2 px-1.5 text-right">Amount with GST</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {summary.groups.length === 0 ? (
                  <tr>
                    <td colSpan={12} className="py-4 text-center text-slate-400 italic">
                      No member sales orders could be resolved for this invoice.
                    </td>
                  </tr>
                ) : (
                  <>
                    {/* S.No is PER RST (2026-12-02) — it rides the envelope
                        rowSpan: one number per dispatch group, not per item. */}
                    {summary.groups.map((g, gi) => {
                          const gAmt = g.rows.reduce((t, r) => t + r.amount, 0) + (g.transport?.amount || 0);
                          const gGst = g.rows.reduce((t, r) => t + r.gstAmt, 0) + (g.transport?.gstAmt || 0);
                          const gWithGst = g.rows.reduce((t, r) => t + r.amountWithGst, 0) + (g.transport?.amountWithGst || 0);
                          return (
                            <Fragment key={g.saleId}>
                              {g.rows.map((r, ri) => {
                                // RST envelope columns (S.No / Date / RST /
                                // Vehicle / Site) print ONCE per RST —
                                // rowSpanned from the first material row
                                // across the whole group (incl. its transport
                                // row); later rows omit the cells entirely.
                                const envelopeSpan = g.rows.length + (g.transport ? 1 : 0);
                                return (
                                  <tr key={`m-${g.saleId}-${ri}`} className="hover:bg-slate-50">
                                    {ri === 0 && (
                                      <>
                                        <td className="py-1.5 px-1.5 text-center text-slate-500" rowSpan={envelopeSpan}>{gi + 1}</td>
                                        <td className="py-1.5 px-1.5 text-slate-700 whitespace-nowrap" rowSpan={envelopeSpan}>{g.date ? formatDate(g.date, 'short') : '—'}</td>
                                        <td className="py-1.5 px-1.5 text-slate-900 font-mono" rowSpan={envelopeSpan}>{g.rstNo}</td>
                                        <td className="py-1.5 px-1.5 text-slate-700 font-mono" rowSpan={envelopeSpan}>{g.vehicle}</td>
                                        <td className="py-1.5 px-1.5 text-slate-700" rowSpan={envelopeSpan}>
                                          {g.site || '—'}
                                          {g.distanceKm > 0 && <span className="text-slate-400"> · {fmtQtyNum(g.distanceKm)} KM</span>}
                                        </td>
                                      </>
                                    )}
                                    <td className="py-1.5 px-1.5 text-slate-900 font-medium">
                                      {r.name}
                                      {r.code && <span className="text-[9px] text-slate-500 ml-1">{r.code}</span>}
                                    </td>
                                    <td className="py-1.5 px-1.5 text-right text-slate-700 whitespace-nowrap">
                                      {qtyLabel(g.weight, g.distanceKm)}
                                    </td>
                                    <td className="py-1.5 px-1.5 text-right text-slate-700 font-mono">{formatCurrency(r.rate)}</td>
                                    <td className="py-1.5 px-1.5 text-right font-mono text-slate-900">{formatCurrency(r.amount)}</td>
                                    <td className="py-1.5 px-1.5 text-right text-slate-700">{r.gstRate}%</td>
                                    <td className="py-1.5 px-1.5 text-right font-mono text-slate-700">{formatCurrency(r.gstAmt)}</td>
                                    <td className="py-1.5 px-1.5 text-right font-mono font-bold text-slate-900">{formatCurrency(r.amountWithGst)}</td>
                                  </tr>
                                );
                              })}
                              {g.transport && (
                                <tr key={`t-${g.saleId}`} className="hover:bg-slate-50">
                                  {/* Envelope columns are already covered by the
                                      first material row's rowSpan — unless the
                                      RST somehow has NO material lines. */}
                                  {g.rows.length === 0 && (
                                    <>
                                      <td className="py-1.5 px-1.5 text-center text-slate-500">{gi + 1}</td>
                                      <td className="py-1.5 px-1.5 text-slate-700 whitespace-nowrap">{g.date ? formatDate(g.date, 'short') : '—'}</td>
                                      <td className="py-1.5 px-1.5 text-slate-900 font-mono">{g.rstNo}</td>
                                      <td className="py-1.5 px-1.5 text-slate-700 font-mono">{g.vehicle}</td>
                                      <td className="py-1.5 px-1.5 text-slate-700">
                                        {g.site || '—'}
                                        {g.distanceKm > 0 && <span className="text-slate-400"> · {fmtQtyNum(g.distanceKm)} KM</span>}
                                      </td>
                                    </>
                                  )}
                                  <td className="py-1.5 px-1.5 text-slate-900 font-medium">Transportation Charges</td>
                                  <td className="py-1.5 px-1.5 text-right text-slate-700 whitespace-nowrap">
                                    {qtyLabel(g.weight, g.transport.distance)}
                                  </td>
                                  <td className="py-1.5 px-1.5 text-right text-slate-700 font-mono">{formatCurrency(g.transport.rate)}</td>
                                  <td className="py-1.5 px-1.5 text-right font-mono text-slate-900">{formatCurrency(g.transport.amount)}</td>
                                  <td className="py-1.5 px-1.5 text-right text-slate-700">{g.transport.gstRate}%</td>
                                  <td className="py-1.5 px-1.5 text-right font-mono text-slate-700">{formatCurrency(g.transport.gstAmt)}</td>
                                  <td className="py-1.5 px-1.5 text-right font-mono font-bold text-slate-900">{formatCurrency(g.transport.amountWithGst)}</td>
                                </tr>
                              )}
                              {/* Per-RST totals row */}
                              <tr className="bg-slate-50 border-t border-slate-300 text-slate-900">
                                <td colSpan={7} className="py-1.5 px-1.5 text-right italic font-semibold">RST {g.rstNo} — Totals</td>
                                <td className="py-1.5 px-1.5"></td>
                                <td className="py-1.5 px-1.5 text-right font-mono font-semibold">{formatCurrency(gAmt)}</td>
                                <td className="py-1.5 px-1.5"></td>
                                <td className="py-1.5 px-1.5 text-right font-mono font-semibold">{formatCurrency(gGst)}</td>
                                <td className="py-1.5 px-1.5 text-right font-mono font-bold">{formatCurrency(gWithGst)}</td>
                              </tr>
                            </Fragment>
                          );
                        })}
                        {/* Grand totals */}
                        <tr className="border-t-2 border-slate-800 font-black text-slate-900">
                          <td colSpan={8} className="py-2 px-1.5 text-right text-[10px] uppercase tracking-wider">Grand Total</td>
                          <td className="py-2 px-1.5 text-right font-mono">{formatCurrency(summary.totals.sumAmount)}</td>
                          <td className="py-2 px-1.5"></td>
                          <td className="py-2 px-1.5 text-right font-mono">{formatCurrency(summary.totals.sumGst)}</td>
                          <td className="py-2 px-1.5 text-right font-mono">{formatCurrency(summary.totals.sumWithGst)}</td>
                        </tr>
                      </>
                )}
              </tbody>
            </table>

            <div className="flex justify-end text-[11px] text-slate-500 pt-1">
              <p>
                Statutory consolidated invoice total (incl. GST):{' '}
                <span className="font-mono font-bold text-slate-900">{formatCurrency(detail.totalAmount)}</span>
              </p>
            </div>

            {signatory}
          </div>
        )}

        {/* Settlement record — app-side info only, never printed. Hidden in
            review mode: a DRAFT has no vouchers to show. */}
        {!review && (
        <div className="print:hidden px-5 py-3 border-t border-[var(--color-outline-variant)] bg-[var(--color-surface-container)]/60">
          <p className="text-[11px] text-[var(--color-on-surface-variant)]">
            {detail.settlementVoucherNumber && (
              <>
                {'Receipt: '}<strong className="text-[var(--color-on-surface)]">{detail.settlementVoucherNumber}</strong>
              </>
            )}
            {detail.settlementAccountName && (
              <>
                {' · '}Account: <strong className="text-[var(--color-on-surface)]">{detail.settlementAccountName}</strong>
                {detail.settledAmount !== undefined && <>{` · settled ${formatCurrency(detail.settledAmount)}`}</>}
                {detail.settledDate && <>{` on ${detail.settledDate}`}</>}
              </>
            )}
          </p>
          {detail.notes && (
            <p className="text-[11px] text-[var(--color-on-surface-variant)] whitespace-pre-wrap mt-1">{detail.notes}</p>
          )}
        </div>
        )}

        {/* Footer — REVIEW mode offers Back + Create; the story modal is
            close-only (invoices are created from the Create Invoice action) */}
        <div className="print:hidden flex items-center justify-end gap-2 p-4 border-t border-[var(--color-outline-variant)] bg-[var(--color-surface-container)]/60">
          {review ? (
            <>
              <button
                type="button"
                onClick={onReviewBack}
                disabled={reviewBusy}
                className="inline-flex items-center gap-1.5 px-5 py-2 border border-[var(--color-outline-variant)] text-[var(--color-on-surface-variant)] font-bold text-xs rounded-full transition-colors hover:bg-[var(--color-surface-container-high)] disabled:opacity-40"
              >
                Back to Selection
              </button>
              <button
                type="button"
                onClick={onReviewCreate}
                disabled={reviewBusy}
                className="inline-flex items-center gap-1.5 px-6 py-2 bg-[var(--color-primary)] hover:opacity-90 text-[var(--color-on-primary)] font-bold text-xs rounded-full transition-all shadow-xs active:scale-95 disabled:opacity-50"
              >
                <Check className="w-3.5 h-3.5" />
                {reviewBusy ? 'Creating…' : 'Create Invoice'}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 px-5 py-2 bg-[var(--color-primary)] hover:opacity-90 text-[var(--color-on-primary)] font-bold text-xs rounded-full transition-all shadow-xs active:scale-95"
            >
              <X className="w-3.5 h-3.5" />
              Close
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
