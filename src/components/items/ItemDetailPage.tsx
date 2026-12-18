import React, { useState } from 'react';
import {
  ArrowLeft, Pencil, Package, Wrench, Warehouse, Layers, IndianRupee,
  Calendar, MapPin, Paperclip, LayoutDashboard, Scale, ShoppingCart, Loader2,
} from 'lucide-react';
import { Item, ItemCategory, Party, StockMovementLog } from '../../types';
import { EntityDocumentsSection } from '../common/EntityDocumentsSection';
import { NonPartyBadge } from '../common/NonPartyBadge';
import { formatDateTime } from '../../utils/formatters';
import { cloudStore as localDb } from '../../services/cloudStore';
import { PurchaseOnSaleConfigureModal } from './PurchaseOnSaleConfigureModal';

/** Stage chips for movement rows — LADDER TERMS (user rule): dispatches read
 *  "Sales Order", inwards read "Goods Receiving", production rows read their
 *  own terms, adjustments read "Stock Adjustment" (the row's direction shows
 *  in the signed In/Out column). Colours follow the sales table / party
 *  ledger families. */
const MOVEMENT_CHIPS: Record<string, { label: string; cls: string }> = {
  sale_dispatch: { label: 'Sales Order', cls: 'bg-[var(--color-warning-container)] text-[var(--color-on-warning-container)]' },
  purchase_inward: { label: 'Goods Receiving', cls: 'bg-[var(--color-success-container)] text-[var(--color-on-success-container)]' },
  production_output: { label: 'Production Output', cls: 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)]' },
  production_consumed: { label: 'Production Consumed', cls: 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)]' },
  opening: { label: 'Opening', cls: 'bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)]' },
  reconciliation_in: { label: 'Audit', cls: 'bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)]' },
  reconciliation_out: { label: 'Audit', cls: 'bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)]' },
  adjustment_increase: { label: 'Stock Adjustment', cls: 'bg-[var(--color-success-container)] text-[var(--color-on-success-container)]' },
  adjustment_decrease: { label: 'Stock Adjustment', cls: 'bg-[var(--color-error-container)] text-[var(--color-on-error-container)]' },
  dispatch_reversal: { label: 'Dispatch Reversal', cls: 'bg-[var(--color-error-container)] text-[var(--color-on-error-container)] opacity-55' },
  inward_reversal: { label: 'Inward Reversal', cls: 'bg-[var(--color-error-container)] text-[var(--color-on-error-container)] opacity-55' },
  diesel_issue: { label: 'Diesel Issue', cls: 'bg-[var(--color-info-container)] text-[var(--color-on-info-container)]' },
  diesel_issue_reversal: { label: 'Diesel Return', cls: 'bg-[var(--color-info-container)] text-[var(--color-on-info-container)] opacity-55' },
  transfer_out: { label: 'Transfer Out', cls: 'bg-[var(--color-tertiary-container)] text-[var(--color-on-tertiary-container)]' },
  transfer_in: { label: 'Transfer In', cls: 'bg-[var(--color-tertiary-container)] text-[var(--color-on-tertiary-container)]' },
  issue_out: { label: 'Issued', cls: 'bg-[var(--color-warning-container)] text-[var(--color-on-warning-container)]' },
  issue_return: { label: 'Issue Return', cls: 'bg-[var(--color-success-container)] text-[var(--color-on-success-container)]' },
};

interface ItemDetailPageProps {
  item: Item;
  category?: ItemCategory;
  /** The parties directory — the purchase-on-sale vendor picker reads it */
  parties?: Party[];
  currencySymbol: string;
  onBack: () => void;
  /** Open the item's add/edit form (ItemsView: handleEdit) */
  onEdit: (item: Item) => void;
}

const MOVEMENT_LABELS: Record<string, string> = {
  purchase_inward: 'Purchase Inward',
  production_output: 'Production Output',
  production_consumed: 'Production Consumed',
  sale_dispatch: 'Sale Dispatch',
  opening: 'Opening Stock',
  reconciliation_in: 'Audit Reconciliation',
  reconciliation_out: 'Audit Reconciliation',
  adjustment_increase: 'Stock Adjustment',
  adjustment_decrease: 'Stock Adjustment',
  dispatch_reversal: 'Dispatch Reversal',
  inward_reversal: 'Inward Reversal',
  diesel_issue: 'Diesel Issue (Fleet Fill)',
  diesel_issue_reversal: 'Diesel Issue Reversal',
  transfer_out: 'Stock Transfer Out',
  transfer_in: 'Stock Transfer In',
  issue_out: 'Issued to Sub-location',
  issue_return: 'Returned from Sub-location',
};

/** The movement's DOC AND REF primary text — "whatever ref number" the ledger
 *  carries, with the party-ledger's labelling rule on sale dispatches (bare
 *  serial → `RST 0001`). */
const docIdOfMovement = (mov: StockMovementLog): string => {
  const ref = (mov.referenceNumber || '').trim();
  if (!ref) return '—';
  return mov.type === 'sale_dispatch' && /^\d+$/.test(ref) ? `RST ${ref}` : ref;
};

/**
 * FULL ITEM PROFILE PAGE — the Inventory mirror of the party/employee/vehicle
 * profiles: clicking a catalog row replaces the tab content with this page
 * (Back returns to the list). Everything about the item in ordered sections:
 * the story numbers (stock / value / rates), every master field the edit form
 * carries, the per-location stock breakdown, the FULL FIFO movements ledger
 * and the item's documents. LIVE with syncs — the parent re-renders on every
 * cloudStore tick, so a saved movement shows up in place.
 */
export function ItemDetailPage({ item, category, parties = [], currencySymbol, onBack, onEdit }: ItemDetailPageProps) {
  // User rule: landing on the item profile opens the Movements tab first.
  const [activeTab, setActiveTab] = useState<'overview' | 'movements' | 'documents'>('movements');

  // ---------- PURCHASE ON SALE (2026-12-18) ----------
  // The tab strip's right end carries the toggle (OFF by default, per item) +
  // its Configure button. Enabling ALWAYS opens the config modal first — the
  // config (vendor + price + GST) is required before the switch can stay ON
  // (user decision); the save applies the toggle WITH the config in ONE
  // awaited write so the server's validation reaches the user. Disabling
  // writes straight through (the config rides on for a later re-enable).
  const [posModalOpen, setPosModalOpen] = useState(false);
  const [posDisabling, setPosDisabling] = useState(false);
  const posEnabled = Boolean((item as any).purchaseOnSaleEnabled);

  const handlePosToggle = async (next: boolean) => {
    if (next) {
      setPosModalOpen(true); // the modal's save configures + enables
      return;
    }
    setPosDisabling(true);
    try {
      await localDb.saveItemPurchaseOnSale(item.id, { purchaseOnSaleEnabled: false });
    } catch (e: any) {
      window.alert(`Could not disable purchase on sale: ${e?.message || 'server error'}`);
    } finally {
      setPosDisabling(false);
    }
  };

  const handlePosSave = async (updates: Partial<Item>) => {
    await localDb.saveItemPurchaseOnSale(item.id, updates);
  };

  const isProduct = item.type === 'product';
  const costPrice = item.openingStockPrice || item.purchasePrice || 0;

  const fmtVal = (v: number) =>
    `${currencySymbol} ${(Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  // --- The story numbers (FIFO valuation from the ledger — facts, not catalog) ---
  const stockValue = isProduct
    ? (item.stockValue !== undefined && item.stockValue !== null
        ? Number(item.stockValue)
        : (Number(item.currentStock) || 0) * (Number(item.valuationRate) || 0))
    : 0;
  const stockValue2 = Math.round(stockValue * 100) / 100;
  const valuationRate = Number(item.valuationRate) || 0;
  // The bifurcation card's rows: every location bucket currently carrying
  // stock (negatives allowed by the ledger; zero buckets are skipped).
  const stockBuckets = (item.locations || []).filter(
    (l) => l.locationName && Number(l.currentStock) !== 0,
  );

  const movements = item.movements || [];

  // Multi-location breakdown — the same derivation the catalog table uses
  const rawLocs = isProduct
    ? (item.locations && item.locations.length > 0
        ? item.locations
        : item.stockLocation
          ? item.stockLocation.split(',').map((s, idx) => ({
              locationName: s.trim(),
              currentStock: idx === 0 ? Number(item.currentStock) || 0 : 0,
              openingStock: idx === 0 ? Number(item.openingStock) || 0 : 0,
            }))
          : [])
    : [];
  const seenLocs = new Set<string>();
  const itemLocations = rawLocs.filter((l) => {
    const n = l.locationName?.trim();
    if (!n || seenLocs.has(n.toLowerCase())) return false;
    seenLocs.add(n.toLowerCase());
    return true;
  });

  // TAB ORDER (user rule): Movements is the working surface of the item
  // profile — it leads the strip and is the tab the page opens on.
  const TABS: Array<{ id: 'overview' | 'movements' | 'documents'; label: string; icon: any; count?: string }> = [
    { id: 'movements', label: 'Movements', icon: Warehouse, count: String(movements.length) },
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'documents', label: 'Documents', icon: Paperclip },
  ];

  const DetailCell = ({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) => (
    <div className={wide ? 'col-span-2 sm:col-span-3' : ''}>
      <p className="text-[9px] font-black uppercase tracking-wider text-[var(--color-on-surface-variant)]">{label}</p>
      <div className="text-xs font-bold text-[var(--color-on-surface)] mt-1">{children}</div>
    </div>
  );

  const KpiCard = ({ icon: Icon, label, value, sub, tone }: { icon: any; label: string; value: string; sub?: string; tone?: string }) => (
    <div className="rounded-2xl border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-lowest)] p-4 flex items-center gap-3">
      <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${tone || 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)]'}`}>
        <Icon className="w-4.5 h-4.5" />
      </div>
      <div className="min-w-0">
        <p className="text-[9px] font-black uppercase tracking-wider text-[var(--color-on-surface-variant)]">{label}</p>
        <p className="text-base font-black text-[var(--color-on-surface)] truncate">{value}</p>
        {sub && <p className="text-[9px] font-semibold text-[var(--color-on-surface-variant)] truncate">{sub}</p>}
      </div>
    </div>
  );

  return (
    <div className="space-y-6" id="item-profile-page">
      {/* 1. HERO — back to the catalog, name + code + chips, actions */}
      <div className="rounded-3xl border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-lowest)] p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-4 min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-[var(--color-surface-container)] hover:bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)] border border-[var(--color-outline-variant)] rounded-full font-medium transition-colors shrink-0"
              title="Back to the Master Catalog"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Inventory</span>
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <div
                  className="w-12 h-12 rounded-2xl flex items-center justify-center shrink-0"
                  style={{ backgroundColor: `${category?.color || '#005ac1'}15`, color: category?.color || '#005ac1' }}
                >
                  {isProduct ? <Package className="w-6 h-6" /> : <Wrench className="w-6 h-6" />}
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h1 className="text-xl font-black text-[var(--color-on-surface)] tracking-tight">{item.name}</h1>
                    <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded-full bg-[var(--color-surface-container-high)] text-[var(--color-on-surface)]">
                      {item.code}
                    </span>
                    {!item.isActive && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--color-error-container)] text-[var(--color-error)]">
                        Inactive
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-[var(--color-on-surface-variant)] mt-1">
                    Item profile · {item.categoryName || category?.name || 'General'} · <span className="capitalize">{item.type}</span>
                    {isProduct ? ` · tracked in ${item.unit}` : ' · service'}
                  </p>
                </div>
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onEdit(item)}
            className="flex items-center gap-1.5 px-4 py-2 bg-[var(--color-primary)] hover:opacity-90 text-[var(--color-on-primary)] font-bold text-xs rounded-full shadow-xs transition-all hover:scale-[1.01] active:scale-[0.99] shrink-0"
            title="Edit this item's details / rates / stock"
          >
            <Pencil className="w-3.5 h-3.5" />
            Edit Item
          </button>
        </div>
      </div>

      {/* 2. STORY NUMBERS */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard
          icon={Warehouse}
          label="Current Stock"
          value={isProduct ? `${(Number(item.currentStock) || 0).toLocaleString('en-IN')} ${item.unit}` : '—'}
          sub={isProduct && item.openingStock ? `opening ${(item.openingStock || 0).toLocaleString('en-IN')} ${item.unit}` : isProduct ? 'no opening stock' : 'not stock-tracked'}
          tone="bg-[var(--color-surface-container-high)] text-[var(--color-on-surface)]"
        />
        {/* LOCATION BIFURCATION — replaces the Stock Value card (user directive):
            how much of the item sits at each storage location right now */}
        <div className="rounded-2xl border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-lowest)] p-4 flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 bg-[var(--color-secondary-container)] text-[var(--color-on-secondary-container)]">
            <Warehouse className="w-4.5 h-4.5" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[9px] font-black uppercase tracking-wider text-[var(--color-on-surface-variant)]">
              Location Bifurcation
            </p>
            {isProduct && stockBuckets.length > 0 ? (
              <div className="mt-1 space-y-0.5">
                {stockBuckets.slice(0, 3).map((l, lIdx) => (
                  <div key={lIdx} className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-bold text-[var(--color-on-surface)] truncate" title={l.locationName}>
                      {l.locationName}
                    </span>
                    <span className="font-mono text-[10px] text-[var(--color-on-surface-variant)] whitespace-nowrap">
                      {(Number(l.currentStock) || 0).toLocaleString('en-IN')} {item.unit}
                    </span>
                  </div>
                ))}
                {stockBuckets.length > 3 && (
                  <p className="text-[9px] font-semibold text-[var(--color-on-surface-variant)]">
                    +{stockBuckets.length - 3} more location{stockBuckets.length - 3 === 1 ? '' : 's'}
                  </p>
                )}
              </div>
            ) : (
              <p className="text-[11px] text-[var(--color-on-surface-variant)] mt-1">
                {isProduct ? 'No stock at any location' : '—'}
              </p>
            )}
          </div>
        </div>
        <KpiCard
          icon={IndianRupee}
          label="Selling Rate"
          value={fmtVal(item.salePrice)}
          sub={`per ${item.unit} · GST ${item.taxRateGst}%`}
          tone="bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)]"
        />
        <KpiCard
          icon={Scale}
          label="Cost Rate"
          value={costPrice > 0 ? fmtVal(costPrice) : '—'}
          sub={costPrice > 0 ? `per ${item.unit} (opening/procurement)` : 'Cost not configured'}
          tone="bg-[var(--color-tertiary-container)] text-[var(--color-on-tertiary-container)]"
        />
      </div>

      {/* 3. SECTION TABS — the purchase-on-sale toggle sits at the strip's
          right end (products only; stock items are the ones that purchase) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 flex-wrap">
          {TABS.map((t) => {
            const TIcon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-[11px] font-bold transition-all border ${
                  active
                    ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)] border-[var(--color-primary)] shadow-xs'
                    : 'bg-[var(--color-surface-container-lowest)] text-[var(--color-on-surface-variant)] border-[var(--color-outline-variant)] hover:text-[var(--color-on-surface)]'
                }`}
              >
                <TIcon className="w-3.5 h-3.5" />
                {t.label}
                {t.count !== undefined && (
                  <span className={`text-[9px] px-1.5 py-0.5 rounded-full ${active ? 'bg-white/25' : 'bg-[var(--color-surface-container-high)]'}`}>{t.count}</span>
                )}
              </button>
            );
          })}
        </div>
        {isProduct && (
          <div className="flex items-center gap-2.5 rounded-full border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-lowest)] pl-3.5 pr-2 py-1.5">
            <label className="flex items-center gap-2 cursor-pointer select-none" title={
              posEnabled
                ? 'Purchase on sale is ON for this item — every sale order auto-creates its purchase GRN. Toggle off to stop.'
                : 'Toggle on and configure: every sale order of this item auto-creates a purchase GRN from its fixed vendor.'
            }>
              <span className={`text-[10px] font-black uppercase tracking-wider ${posEnabled ? 'text-[var(--color-primary)]' : 'text-[var(--color-on-surface-variant)]'}`}>
                Enable Purchase on Sale
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={posEnabled}
                disabled={posDisabling}
                onClick={() => handlePosToggle(!posEnabled)}
                className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                  posEnabled ? 'bg-[var(--color-primary)]' : 'bg-[var(--color-surface-container-highest)]'
                } ${posDisabling ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform duration-200 ease-in-out ${
                    posEnabled ? 'translate-x-4' : 'translate-x-0'
                  }`}
                />
              </button>
            </label>
            {posEnabled && (
              <>
                <button
                  type="button"
                  onClick={() => setPosModalOpen(true)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[10px] font-bold bg-[var(--color-secondary-container)] hover:opacity-90 text-[var(--color-on-secondary-container)] transition-all shrink-0"
                  title="Edit the fixed vendor / price / GST this item's auto GRNs book against"
                >
                  <ShoppingCart className="w-3 h-3" />
                  Configure
                </button>
                <span className="hidden lg:inline text-[9px] font-semibold text-[var(--color-on-surface-variant)] whitespace-nowrap">
                  {parties.find((p) => p.id === (item as any).purchaseOnSalePartyId)?.name || '—'} ·
                  {' '}₹{(Number((item as any).purchaseOnSaleRate) || 0).toLocaleString('en-IN')} ·
                  {' '}GST {(Number((item as any).purchaseOnSaleGstRate) || 0)}%
                </span>
              </>
            )}
          </div>
        )}
      </div>

      {posModalOpen && (
        <PurchaseOnSaleConfigureModal
          item={item}
          parties={parties}
          onClose={() => setPosModalOpen(false)}
          onSave={handlePosSave}
        />
      )}

      {/* 4a. OVERVIEW — every master field the edit form carries */}
      {activeTab === 'overview' && (
        <div className="space-y-4 rounded-2xl border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-lowest)] p-4 grid grid-cols-2 sm:grid-cols-3 gap-4">
          <DetailCell label="Type"><span className="capitalize">{item.type}</span></DetailCell>
          <DetailCell label="Category">{item.categoryName || category?.name || 'General'}</DetailCell>
          <DetailCell label="Unit">{item.unit}</DetailCell>
          <DetailCell label={item.type === 'product' ? 'HSN Code' : 'SAC Code'}>
            {item.hsnSacCode ? <span className="font-mono">{item.hsnSacCode}</span> : '—'}
          </DetailCell>
          <DetailCell label="GST Slab">{item.taxRateGst}%</DetailCell>
          <DetailCell label="Selling Rate">{fmtVal(item.salePrice)} <span className="text-[10px] font-semibold text-[var(--color-on-surface-variant)]">per {item.unit}</span></DetailCell>
          <DetailCell label="Opening / Cost Rate">
            {costPrice > 0 ? `${fmtVal(costPrice)} per ${item.unit}` : '—'}
          </DetailCell>
          {isProduct && (
            <>
              <DetailCell label="Current Stock">
                {(Number(item.currentStock) || 0).toLocaleString('en-IN')} {item.unit}
                {Number(item.currentStock) > 0 && Number(item.valuationRate) > 0 && (
                  <span className="text-[10px] font-semibold text-[var(--color-on-surface-variant)] ml-1.5">
                    ≈ {fmtVal(stockValue2)}
                  </span>
                )}
              </DetailCell>
              <DetailCell label="Min Alert Level">
                {(Number(item.minStockLevel) || 0).toLocaleString('en-IN')} {item.unit}
              </DetailCell>
              {item.maxCapacity ? (
                <DetailCell label="Max Capacity">{Number(item.maxCapacity).toLocaleString('en-IN')} {item.unit}</DetailCell>
              ) : null}
              {item.openingStock !== undefined && item.openingStock > 0 && (
                <DetailCell label="Opening Stock">
                  {Number(item.openingStock).toLocaleString('en-IN')} {item.unit}
                  {(Number(item.openingStockPrice) || 0) > 0 && (
                    <span className="text-[10px] font-semibold text-[var(--color-on-surface-variant)] ml-1.5">
                      @ {fmtVal(item.openingStockPrice || 0)}
                    </span>
                  )}
                </DetailCell>
              )}
              {item.openingStockDate && (
                <DetailCell label="Opening / Audit Date">
                  <span className="inline-flex items-center gap-1"><Calendar className="w-3 h-3 text-[var(--color-outline)]" />{new Date(item.openingStockDate).toLocaleDateString('en-IN')}</span>
                </DetailCell>
              )}
              {itemLocations.length > 0 && (
                <DetailCell label="Storage Locations" wide>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {itemLocations.map((loc, idx) => (
                      <span
                        key={idx}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)]"
                        title={`${loc.locationName}: ${(loc.currentStock || 0).toLocaleString('en-IN')} ${item.unit}`}
                      >
                        <MapPin className="w-2.5 h-2.5 text-[var(--color-primary)]" />
                        {loc.locationName}: <span className="font-bold text-[var(--color-primary)]">{(loc.currentStock || 0).toLocaleString('en-IN')} {item.unit}</span>
                      </span>
                    ))}
                  </div>
                </DetailCell>
              )}
            </>
          )}
          <DetailCell label="Created On" wide>
            {(item.createdAt || '').split('T')[0] || '—'}
          </DetailCell>
          {item.technicalSpecs && (
            <DetailCell label="Technical Specifications & Mix Compliance" wide>
              <span className="font-medium text-[var(--color-on-surface-variant)] whitespace-pre-wrap">{item.technicalSpecs}</span>
            </DetailCell>
          )}
          {item.remarks && (
            <DetailCell label="Remarks, Delivery & Operational Notes" wide>
              <span className="font-medium text-[var(--color-on-surface-variant)] whitespace-pre-wrap">{item.remarks}</span>
            </DetailCell>
          )}
        </div>
      )}

      {/* 4b. MOVEMENTS — the item's full FIFO stock-movements ledger */}
      {activeTab === 'movements' && (
        <div className="rounded-2xl border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-lowest)] overflow-clip">
          <div className="px-4 py-3 bg-[var(--color-surface-container)] border-b border-[var(--color-outline-variant)] flex items-center justify-between">
            <p className="text-[10px] font-black uppercase tracking-wider text-[var(--color-on-surface-variant)] flex items-center gap-1.5">
              <Warehouse className="w-3.5 h-3.5" /> Stock Movements — {movements.length} entr{movements.length === 1 ? 'y' : 'ies'}
            </p>
            <p className="text-[11px] font-bold text-[var(--color-on-surface-variant)]">
              {isProduct ? `${(Number(item.currentStock) || 0).toLocaleString('en-IN')} ${item.unit} on hand` : '—'}
            </p>
          </div>
          {movements.length === 0 ? (
            <p className="px-4 py-10 text-center text-[11px] text-[var(--color-on-surface-variant)]">
              No stock movements recorded for this item yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left min-w-[960px] border-collapse">
                <thead>
                  <tr className="text-[9px] uppercase tracking-wider text-[var(--color-on-surface-variant)] border-b border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container)]">
                    <th className="py-2 px-4">Doc &amp; Ref</th>
                    <th className="py-2 px-3">Stage</th>
                    <th className="py-2 px-3">Party / Source</th>
                    <th className="py-2 px-3">Created By</th>
                    <th className="py-2 px-3">Location</th>
                    <th className="py-2 px-3 text-right">In / Out</th>
                    <th className="py-2 px-4 text-right">Balance After</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--color-outline-variant)]/40">
                  {[...movements]
                    .sort((a, b) => `${b.date || ''}${b.id}`.localeCompare(`${a.date || ''}${a.id}`))
                    .map((mov) => {
                      const isAddition = mov.quantity > 0;
                      const chip = MOVEMENT_CHIPS[mov.type] || {
                        label: MOVEMENT_LABELS[mov.type] || mov.type.replace(/_/g, ' '),
                        cls: 'bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)]',
                      };
                      return (
                        <tr key={mov.id} className="text-[11px] hover:bg-[var(--color-surface-container)]/60">
                          {/* Doc & Ref — the ref number as the primary text
                              (RST 0001 / quotation no. / voucher no.), the
                              date+time as the secondary subtext */}
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            <div className="font-bold text-[var(--color-on-surface)] truncate max-w-[220px]">
                              {docIdOfMovement(mov)}
                            </div>
                            <p className="text-[10px] text-[var(--color-on-surface-variant)] mt-0.5">
                              {formatDateTime(mov.date, 'dash')}
                            </p>
                          </td>
                          {/* Stage — the ladder-term chip (sales table parity) */}
                          <td className="py-2.5 px-3 align-top w-[170px]">
                            <span
                              className={`inline-flex items-center px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider whitespace-nowrap ${chip.cls}`}
                            >
                              {chip.label}
                            </span>
                          </td>
                          {/* Party / Source — the party name; production
                              batches carry theirs here. Fleet diesel fills
                              source is the VEHICLE the fill was issued to,
                              sub-location issues carry the SUB-LOCATION the
                              stock moved to/from (all resolved by the server
                              on the ledger row). */}
                          <td className="py-2.5 px-3">
                            <span className="flex items-center gap-1.5 max-w-[220px]">
                              {/* NON-PARTY (2026-12-18): badge before a non-party sale's name */}
                              {mov.sourceIsNonParty && mov.sourcePartyOrBatch && <NonPartyBadge />}
                              <span className="font-semibold text-[var(--color-on-surface)] block truncate" title={mov.sourcePartyOrBatch}>
                                {mov.sourcePartyOrBatch || '—'}
                              </span>
                            </span>
                            {mov.type === 'diesel_issue' || mov.type === 'diesel_issue_reversal' ? (
                              // Diesel fills: the subtext is ONLY the label —
                              // the vehicle no. sits in Party / Source and the
                              // litres in In / Out, so notes never repeat them
                              // (covers legacy rows whose stored notes did).
                              <span className="text-[10px] text-[var(--color-on-surface-variant)] block">
                                {mov.type === 'diesel_issue' ? 'Diesel Issue' : 'Diesel Issue Reversal'}
                              </span>
                            ) : mov.type === 'issue_out' || mov.type === 'issue_return' ? (
                              // Sub-location issues: the subtext is ONLY the
                              // short label — the sub-location sits in Party /
                              // Source and the qty in In / Out (user rule
                              // 2026-12-17: never repeat the stored notes).
                              <span className="text-[10px] text-[var(--color-on-surface-variant)] block">
                                {mov.type === 'issue_out' ? 'Issued to sub-location' : 'Returned from sub-location'}
                              </span>
                            ) : mov.notes && (
                              <span className="text-[10px] text-[var(--color-on-surface-variant)] block max-w-[180px] truncate" title={mov.notes}>
                                {mov.notes}
                              </span>
                            )}
                          </td>
                          {/* Created By — the user responsible for the entry
                              (server-stamped FK; name resolved live). Engine/
                              backfill rows show '—' per the done-by rule. */}
                          <td className="py-2.5 px-3">
                            <span className="font-semibold text-[var(--color-on-surface)] block max-w-[130px] truncate" title={mov.createdByName}>
                              {mov.createdByName || '—'}
                            </span>
                          </td>
                          {/* Location — where the qty left/landed; the ledger
                              row resolves the name server-side by JOIN
                              (falls back to the item's breakdown by FK).
                              OPENING STOCK: the seeded entry spans the WHOLE
                              item, so this row shows every location bucket
                              with how much opening stock each one carried. */}
                          <td className="py-2.5 px-3">
                            {mov.type === 'opening' && (item.locations || []).some((l) => (Number(l.openingStock) || 0) > 0) ? (
                              <div className="space-y-1">
                                {(item.locations || [])
                                  .filter((l) => (Number(l.openingStock) || 0) > 0)
                                  .map((l, lIdx) => (
                                    <div key={lIdx} className="flex items-center justify-between gap-2 max-w-[180px]">
                                      <span className="font-semibold text-[var(--color-on-surface)] truncate" title={l.locationName}>
                                        {l.locationName}
                                      </span>
                                      <span className="font-mono text-[10px] text-[var(--color-on-surface-variant)] whitespace-nowrap">
                                        {(Number(l.openingStock) || 0).toLocaleString('en-IN')}
                                      </span>
                                    </div>
                                  ))}
                              </div>
                            ) : (
                              <span className="font-semibold text-[var(--color-on-surface)] block max-w-[160px] truncate" title={mov.locationName}>
                                {mov.locationName
                                  || (item.locations || []).find((l) => l.locationId && l.locationId === mov.locationId)?.locationName
                                  || '—'}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right font-bold">
                            <span className={isAddition ? 'text-[var(--color-success)]' : 'text-[var(--color-error)]'}>
                              {isAddition ? '+' : ''}{Number(mov.quantity).toLocaleString('en-IN')} {item.unit}
                            </span>
                          </td>
                          <td className="py-2.5 px-4 text-right font-bold text-[var(--color-on-surface)] whitespace-nowrap">
                            {Number(mov.balanceAfter).toLocaleString('en-IN')} {item.unit}
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* 4c. DOCUMENTS (S3 upload feature) — uploads link to the item immediately */}
      {activeTab === 'documents' && (
        <div className="rounded-2xl border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-lowest)] p-4">
          <EntityDocumentsSection feature="item" entityId={item.id} />
        </div>
      )}
    </div>
  );
}