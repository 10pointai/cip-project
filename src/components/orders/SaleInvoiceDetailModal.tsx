import React, { useMemo } from 'react';
import { X, Receipt, Printer } from 'lucide-react';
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
 */
export function SaleInvoiceDetailModal({ isOpen, onClose, invoice, settings, sales, parties }: SaleInvoiceDetailModalProps) {
  const detail = invoice;

  const formatCurrency = (amount: number) =>
    new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: settings.currency?.code || 'INR',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount || 0);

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
      const charges = Number(sale.transportCharges) || 0;
      if (charges <= 0) continue; // outsourced vehicle — no fleet cost invoiced
      total += charges;
      const distance = Number(sale.distanceKm) || 0;
      // Weight: sale-level value (hydrated for legacy rows); fall back to the
      // per-line load sums at read time.
      const weight =
        Number(sale.weightTonnes) ||
        (sale.items || []).reduce((sum, li) => sum + (Number(li.weightTonnes) || 0), 0);
      if (!(weight > 0) || !(distance > 0)) continue; // cannot price a row
      // Rate fallback: a legacy row that saved only the charge resolves it
      // back from weight × distance so the row still prices correctly.
      const rate =
        Number(sale.freightRatePerTonne) ||
        Math.round((charges / (weight * distance)) * 100) / 100;
      const gstRate = Number(sale.freightGstRate) || 0;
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

  // Qty formula printer — trims trailing zeros (25, 25.5, 25.45) and groups
  // the integer part Indian-style; the "MT" / "KM" units ride the formula.
  const fmtQtyNum = (v: number) =>
    (Math.round(v * 1000) / 1000).toLocaleString('en-IN', { maximumFractionDigits: 3 });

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

  if (!isOpen || !detail) return null;

  const handlePrint = () => window.print();

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-[var(--color-scrim)]/40 backdrop-blur-xs animate-in fade-in duration-200"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="w-full max-w-7xl max-h-[95vh] flex flex-col bg-[var(--color-surface-container-lowest)] rounded-[28px] border border-[var(--color-outline-variant)] shadow-2xl overflow-hidden">
        {/* Action header (hidden during print) */}
        <div className="print:hidden flex items-center justify-between px-6 py-4 border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container)]">
          <div className="flex items-center gap-2">
            <Receipt className="w-5 h-5 text-[var(--color-primary)]" />
            <h2 className="text-base font-bold text-[var(--color-on-surface)]">Tax Invoice {detail.invoiceNumber}</h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handlePrint}
              className="flex items-center gap-2 px-5 py-2 bg-[var(--color-primary)] hover:opacity-90 text-[var(--color-on-primary)] font-semibold text-xs rounded-full shadow-xs transition-colors"
            >
              <Printer className="w-4 h-4" />
              Print / Save as PDF
            </button>
            <button type="button" onClick={onClose} className="p-2 rounded-full hover:bg-[var(--color-surface-container-high)] transition-colors shrink-0" aria-label="Close">
              <X className="w-5 h-5 text-[var(--color-on-surface-variant)]" />
            </button>
          </div>
        </div>

        {/* Printable document — the Statement-of-Account document shape */}
        <div id="printable-statement" className="flex-1 overflow-y-auto p-8 bg-white text-slate-900 space-y-6">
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
              <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">INVOICE DETAILS:</p>
              <p><strong>Invoice No.:</strong> <span className="font-mono">{detail.invoiceNumber}</span></p>
              <p><strong>Invoice Date:</strong> {formatDate(detail.date, 'short')}</p>
            </div>
          </div>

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
                  <th className="py-2.5 px-2 text-right">GST %</th>
                  <th className="py-2.5 px-2 text-right">Amount ({settings.currency.symbol})</th>
                  <th className="py-2.5 px-2 text-right">GST Amount ({settings.currency.symbol})</th>
                  <th className="py-2.5 px-2 text-right">Amount with GST ({settings.currency.symbol})</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {consolidatedLines.length === 0 && transport.lines.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-4 text-center text-slate-400 italic">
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
                          <td className="py-2 px-2 text-right text-slate-700">{line.gstRate}%</td>
                          <td className="py-2 px-2 text-right font-mono text-slate-900">{formatCurrency(line.amount)}</td>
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
                          <td className="py-2 px-2 text-right text-slate-700">{g.gstRate}%</td>
                          <td className="py-2 px-2 text-right font-mono text-slate-900">{formatCurrency(g.amount)}</td>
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

          {/* Authorized signatory */}
          <div className="flex justify-end pt-4 border-t border-slate-200 text-xs">
            <div className="flex flex-col justify-end text-right">
              <p className="font-bold text-slate-900">For {settings.companyName}</p>
              <div className="h-12"></div>
              <p className="font-bold text-slate-800">{settings.authorizedSignatoryName}</p>
              <p className="text-[11px] text-slate-500">{settings.authorizedSignatoryDesignation}</p>
            </div>
          </div>
        </div>

        {/* Settlement record — app-side info only, never printed */}
        <div className="print:hidden px-5 py-3 border-t border-[var(--color-outline-variant)] bg-[var(--color-surface-container)]/60">
          <p className="text-[11px] text-[var(--color-on-surface-variant)]">
            Journal voucher: <strong className="text-[var(--color-on-surface)]">{detail.invoiceVoucherNumber || '—'}</strong>
            {detail.settlementVoucherNumber && (
              <>
                {' · '}Receipt: <strong className="text-[var(--color-on-surface)]">{detail.settlementVoucherNumber}</strong>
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

        {/* Footer — close only (invoices are created from the Create Invoice
            action; no cancel affordance here) */}
        <div className="print:hidden flex items-center justify-end gap-2 p-4 border-t border-[var(--color-outline-variant)] bg-[var(--color-surface-container)]/60">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 px-5 py-2 bg-[var(--color-primary)] hover:opacity-90 text-[var(--color-on-primary)] font-bold text-xs rounded-full transition-all shadow-xs active:scale-95"
          >
            <X className="w-3.5 h-3.5" />
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
