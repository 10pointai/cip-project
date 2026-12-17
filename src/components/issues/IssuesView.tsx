import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Plus,
  Search,
  Calendar,
  Warehouse,
  CornerDownRight,
  MoreVertical,
  X,
  Trash2,
  AlertCircle,
  PackageCheck,
  Undo2,
  Fuel,
  Recycle,
  BadgeDollarSign,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { Item, ItemLocation, ItemSubLocation, ItemIssue, ItemIssueConsumption, ItemScrapEntry } from '../../types';
import { cloudStore as localDb } from '../../services/cloudStore';
import { SearchableSelect } from '../orders/SearchableSelect';
import { useToast } from '../common/Toast';

/**
 * ISSUE (2026-12-16, revised): move product stock OUT of a location into one
 * of its SUB-LOCATIONS. Each issue posts an 'issue_out' row in the item
 * ledger, so the location shows only the remaining stock. Issued stock comes
 * back through RETURNS (partial allowed, each logged, always into the same
 * location), is MARK CONSUMED (2026-12-17: used up, e.g. diesel burned in a
 * generator — books-only, never returns), or is SCRAPPED (2026-12-17: moved
 * to the VIRTUAL scrap location — books-only; the Scrap tab lists the entries
 * and each row's ⋮ menu MARKS AS SOLD to zero its remaining scrap). The row
 * actions are a ⋮ popover menu (Return to Inventory / Mark Consumed / Scrap
 * Item). One entry per row; qty, item, location and sub-location are fixed
 * once issued (no edit — use Return, Mark Consumed, Scrap Item or a new
 * issue); entries are never deleted.
 */

interface IssuesViewProps {
  issues: ItemIssue[];
  /** SCRAP (2026-12-17): the virtual scrap location's register (Scrap tab) */
  scraps: ItemScrapEntry[];
  items: Item[];
  locations: ItemLocation[];
  subLocations: ItemSubLocation[];
}

const todayStr = () => new Date().toISOString().split('T')[0];
const fmtQty = (n: number) => (Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const round3 = (n: number) => Math.round(n * 1000) / 1000;

const cellCls =
  'w-full px-3 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-xl focus-within:ring-2 focus-within:ring-[var(--color-primary)]';
const inputCls =
  'w-full px-3 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-xl text-xs font-medium text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]';

/** Where an item's stock sits: one entry per stocked location with its
 *  REMAINING stock (issued qty has already left the location). */
interface StockedLocation {
  locationId: string;
  name: string;
  stock: number;
}

function useStockedLocations(items: Item[], locations: ItemLocation[]) {
  return React.useCallback(
    (itemId: string): StockedLocation[] => {
      const item = items.find((i) => i.id === itemId);
      if (!item) return [];
      const out: StockedLocation[] = [];
      for (const b of item.locations || []) {
        // Buckets carry the FK; legacy buckets resolve by name
        const loc =
          (b.locationId && locations.find((l) => l.id === b.locationId)) ||
          locations.find((l) => (l.name || '').trim().toLowerCase() === (b.locationName || '').trim().toLowerCase());
        if (!loc || out.some((o) => o.locationId === loc.id)) continue;
        out.push({ locationId: loc.id, name: loc.name, stock: round3(Number(b.currentStock) || 0) });
      }
      return out;
    },
    [items, locations]
  );
}

// ---------------------------------------------------------------------------
// NEW ISSUE — bulk-style rows (one table entry per row)
// ---------------------------------------------------------------------------

interface IssueRow {
  id: string;
  itemId: string;
  locationId: string;
  subLocationId: string;
  quantity: string;
  notes: string;
}

const emptyRow = (): IssueRow => ({
  id: `issrow-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
  itemId: '',
  locationId: '',
  subLocationId: '',
  quantity: '',
  notes: '',
});

const NewIssueModal: React.FC<{
  items: Item[];
  locations: ItemLocation[];
  subLocations: ItemSubLocation[];
  onClose: () => void;
}> = ({ items, locations, subLocations, onClose }) => {
  const { showToast } = useToast();
  const [date, setDate] = useState(todayStr());
  const [rows, setRows] = useState<IssueRow[]>([emptyRow()]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const stockedLocations = useStockedLocations(items, locations);

  // Products only (assets / services carry no location stock), and only
  // those stocked at a location that has sub-locations to issue into.
  const locationsWithSubs = useMemo(() => new Set(subLocations.map((s) => s.locationId)), [subLocations]);
  const itemOptions = useMemo(
    () =>
      items
        .filter((i) => i.isActive !== false && i.type === 'product')
        .filter((i) => stockedLocations(i.id).some((l) => locationsWithSubs.has(l.locationId)))
        .map((i) => ({ value: i.id, label: i.name, sub: `${i.code} · Stock: ${fmtQty(i.currentStock)} ${i.unit}` })),
    [items, stockedLocations, locationsWithSubs]
  );

  /** Stock still available for row `idx` — earlier rows of this batch at the
   *  same (item, location) have already claimed part of it. */
  const openQtyFor = (idx: number): number | undefined => {
    const row = rows[idx];
    if (!row.itemId || !row.locationId) return undefined;
    const loc = stockedLocations(row.itemId).find((l) => l.locationId === row.locationId);
    if (!loc) return undefined;
    const claimed = rows
      .slice(0, idx)
      .filter((r) => r.itemId === row.itemId && r.locationId === row.locationId)
      .reduce((sum, r) => sum + (Number(r.quantity) || 0), 0);
    return round3(loc.stock - claimed);
  };

  const patchRow = (id: string, patch: Partial<IssueRow>) => {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
    setError('');
  };

  const handleSave = async () => {
    const filled = rows.filter((r) => r.itemId || r.locationId || r.subLocationId || r.quantity);
    if (filled.length === 0) {
      setError('Add at least one row to issue.');
      return;
    }
    if (!date) {
      setError('Pick the issue date.');
      return;
    }
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!filled.includes(r)) continue;
      const label = `Row ${i + 1}`;
      if (!r.itemId) return setError(`${label}: select an item.`);
      if (!r.locationId) return setError(`${label}: select the location.`);
      if (!r.subLocationId) return setError(`${label}: select a sub-location.`);
      const qty = Number(r.quantity);
      if (!(qty > 0)) return setError(`${label}: enter a quantity more than zero.`);
      const open = openQtyFor(i);
      if (open !== undefined && qty > open + 1e-9) {
        const item = items.find((it) => it.id === r.itemId);
        return setError(`${label}: only ${fmtQty(Math.max(0, open))} ${item?.unit || ''} is in stock at this location.`);
      }
    }
    setBusy(true);
    try {
      const created = await localDb.createIssues(
        filled.map((r) => ({
          itemId: r.itemId,
          locationId: r.locationId,
          subLocationId: r.subLocationId,
          quantity: Number(r.quantity),
          date,
          notes: r.notes.trim() || undefined,
        }))
      );
      showToast(`${created.length} issue entr${created.length === 1 ? 'y' : 'ies'} recorded.`);
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to record the issue.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[var(--color-scrim)]/60 backdrop-blur-xs animate-in fade-in duration-200"
      onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}
    >
      <div className="bg-[var(--color-surface-container-lowest)] w-full max-w-5xl rounded-[28px] shadow-2xl border border-[var(--color-outline-variant)] overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container)]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-[var(--color-primary-container)] text-[var(--color-primary)] flex items-center justify-center">
              <PackageCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-extrabold text-[var(--color-on-surface)]">New Issue</h2>
              <p className="text-xs text-[var(--color-on-surface-variant)]">Move stock from a location to its sub-locations — the location keeps only the remaining stock</p>
            </div>
          </div>
          <button
            onClick={onClose}
            disabled={busy}
            className="p-2 text-[var(--color-outline)] hover:text-[var(--color-on-surface)] rounded-full hover:bg-[var(--color-surface-container-high)] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-4">
          <div className="flex items-end gap-3">
            <div className="w-48">
              <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mb-1">Issue Date *</label>
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
            </div>
          </div>

          {itemOptions.length === 0 && (
            <div className="flex items-center gap-2 p-3 bg-[var(--color-warning-container)] text-[var(--color-on-warning-container)] text-xs rounded-2xl font-medium">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>No product is stocked at a location that has sub-locations. Create sub-locations under Inventory → Manage Locations first.</span>
            </div>
          )}

          <div className="rounded-2xl border border-[var(--color-outline-variant)] overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs min-w-[900px]">
              <thead>
                <tr className="border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container)] text-[var(--color-on-surface-variant)] font-bold uppercase tracking-wider text-[11px]">
                  <th className="py-3 px-3 w-8">#</th>
                  <th className="py-3 px-2 w-[26%]">Item</th>
                  <th className="py-3 px-2 w-[22%]">Location</th>
                  <th className="py-3 px-2 w-[20%]">Sub-location</th>
                  <th className="py-3 px-2 w-[12%]">Qty</th>
                  <th className="py-3 px-2">Notes</th>
                  <th className="py-3 px-2 w-10" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-outline-variant)]">
                {rows.map((row, idx) => {
                  const item = items.find((i) => i.id === row.itemId);
                  const locs = row.itemId
                    ? stockedLocations(row.itemId).filter((l) => locationsWithSubs.has(l.locationId))
                    : [];
                  const chosenLoc = locs.find((l) => l.locationId === row.locationId);
                  const subs = row.locationId ? subLocations.filter((s) => s.locationId === row.locationId) : [];
                  const open = openQtyFor(idx);
                  const over = open !== undefined && Number(row.quantity) > open + 1e-9;
                  return (
                    <tr key={row.id} className="align-top">
                      <td className="py-2.5 px-3 font-bold text-[var(--color-on-surface-variant)]">{idx + 1}</td>
                      <td className="py-2 px-2">
                        <div className={cellCls}>
                          <SearchableSelect
                            options={itemOptions}
                            value={row.itemId}
                            onChange={(v) => patchRow(row.id, { itemId: v, locationId: '', subLocationId: '' })}
                            placeholder="Search item..."
                          />
                        </div>
                      </td>
                      <td className="py-2 px-2">
                        <div className={cellCls}>
                          <SearchableSelect
                            options={locs.map((l) => ({
                              value: l.locationId,
                              label: l.name,
                              sub: `In stock ${fmtQty(l.stock)} ${item?.unit || ''}`,
                            }))}
                            value={row.locationId}
                            onChange={(v) => patchRow(row.id, { locationId: v, subLocationId: '' })}
                            placeholder="Select location..."
                            disabledText={row.itemId ? undefined : 'Pick an item first'}
                          />
                        </div>
                        {chosenLoc && open !== undefined && (
                          <p className="mt-1 text-[10px] text-[var(--color-on-surface-variant)]">
                            Available: <strong>{fmtQty(Math.max(0, open))} {item?.unit}</strong>
                          </p>
                        )}
                      </td>
                      <td className="py-2 px-2">
                        <div className={cellCls}>
                          <SearchableSelect
                            options={subs.map((s) => ({ value: s.id, label: s.name, sub: s.code }))}
                            value={row.subLocationId}
                            onChange={(v) => patchRow(row.id, { subLocationId: v })}
                            placeholder="Select sub-location..."
                            disabledText={row.locationId ? undefined : 'Pick a location first'}
                          />
                        </div>
                      </td>
                      <td className="py-2 px-2">
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={row.quantity}
                          onChange={(e) => patchRow(row.id, { quantity: e.target.value })}
                          placeholder={item ? item.unit : 'Qty'}
                          className={`${inputCls} ${over ? 'border-[var(--color-error)] ring-1 ring-[var(--color-error)]' : ''}`}
                        />
                        {over && (
                          <p className="mt-1 text-[10px] font-semibold text-[var(--color-error)]">Exceeds available stock</p>
                        )}
                      </td>
                      <td className="py-2 px-2">
                        <input
                          type="text"
                          value={row.notes}
                          onChange={(e) => patchRow(row.id, { notes: e.target.value })}
                          placeholder="Optional"
                          className={inputCls}
                        />
                      </td>
                      <td className="py-2 px-2">
                        <button
                          type="button"
                          onClick={() => setRows((prev) => (prev.length > 1 ? prev.filter((r) => r.id !== row.id) : [emptyRow()]))}
                          className="p-2 text-[var(--color-on-surface-variant)] hover:text-[var(--color-error)] hover:bg-[var(--color-error-container)] rounded-xl transition-colors"
                          title="Remove row"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <button
            type="button"
            onClick={() => setRows((prev) => [...prev, emptyRow()])}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[var(--color-primary)] hover:bg-[var(--color-primary-container)] rounded-full text-xs font-bold transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Row
          </button>

          {error && (
            <div className="flex items-center gap-2 p-3 bg-[var(--color-error-container)] border border-[var(--color-error)] text-[var(--color-on-error-container)] text-xs rounded-2xl font-medium">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="px-6 py-3 border-t border-[var(--color-outline-variant)] bg-[var(--color-surface-container)] flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="px-5 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] text-[var(--color-on-surface)] rounded-full text-xs font-bold hover:bg-[var(--color-surface-container)] transition-colors disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={busy}
            className="px-5 py-2 bg-[var(--color-primary)] text-[var(--color-on-primary)] rounded-full text-xs font-bold hover:opacity-95 transition-colors shadow-sm disabled:opacity-50"
          >
            {busy ? 'Saving…' : 'Record Issue'}
          </button>
        </div>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// ROW ACTIONS — one ⋮ button per row (no inline action buttons). Clicking it
// opens a popover menu (portal-rendered at a fixed position off the button's
// live rect, so the table's overflow-x-auto can never clip it):
//   • Return to Inventory — bring stock back into the issue's location
//     (partial allowed).
//   • Mark Consumed (2026-12-17) — issue stock that was USED UP (diesel in a
//     generator, …): deducted from the outstanding balance, never returns.
//   • Scrap Item (2026-12-17) — move stock to the VIRTUAL scrap location
//     (damaged / unusable): books-only, never returns; it waits in the Scrap
//     tab to be marked as sold.
// All three act on the SAME outstanding pool and disable once it is empty.
// ---------------------------------------------------------------------------

const IssueActionsMenu: React.FC<{ issue: ItemIssue; onReturn: () => void; onConsume: () => void; onScrap: () => void }> = ({ issue, onReturn, onConsume, onScrap }) => {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null);
  const btnRef = React.useRef<HTMLButtonElement | null>(null);
  const MENU_W = 200; // px — right-aligned to the ⋮
  const MENU_H = 140; // px — three menu rows + hint + margins

  const outstanding = round3(issue.outstandingQuantity ?? issue.quantity);
  const canAct = outstanding > 1e-9;

  const position = (el: HTMLButtonElement): { left: number; top: number } | null => {
    const r = el.getBoundingClientRect();
    if (r.bottom < 48 || r.top > window.innerHeight - 48) return null; // scrolled out of view
    const above = window.innerHeight - r.bottom < MENU_H && r.top > MENU_H + 8;
    return {
      left: Math.max(8, r.right - MENU_W),
      top: above ? r.top - MENU_H - 4 : r.bottom + 4,
    };
  };

  const openMenu = () => {
    const el = btnRef.current;
    if (el) setMenuPos(position(el));
    setOpen(true);
  };

  // While open: outside click / Escape close; scrolls REPOSITION the menu next
  // to its ⋮ (scroll chaining into the table never closes it); a resize closes.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Element;
      if (btnRef.current?.contains(t) || t.closest?.('[data-issue-menu]')) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    const reposition = () => {
      const el = btnRef.current;
      const next = el ? position(el) : null;
      if (!next) return setOpen(false); // the ⋮ scrolled out of view
      setMenuPos(next);
    };
    const onResize = () => setOpen(false);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  return (
    <div className="relative inline-block">
      <button
        ref={btnRef}
        type="button"
        onClick={() => (open ? setOpen(false) : openMenu())}
        className={`p-2 rounded-xl transition-colors ${
          open
            ? 'text-[var(--color-on-surface)] bg-[var(--color-surface-container-high)]'
            : 'text-[var(--color-on-surface-variant)] hover:bg-[var(--color-surface-container-high)]'
        }`}
        title="More actions"
      >
        <MoreVertical className="w-4 h-4" />
      </button>
      {open && menuPos && createPortal(
        <div
          data-issue-menu
          style={{ position: 'fixed', left: menuPos.left, top: menuPos.top, width: MENU_W }}
          className="z-[70] rounded-xl bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] shadow-lg py-1 animate-in fade-in zoom-in-95 duration-150"
        >
          <button
            type="button"
            disabled={!canAct}
            onClick={() => { setOpen(false); onReturn(); }}
            className={`w-full flex items-center gap-2.5 px-3 py-2 text-left text-[11px] font-bold transition-colors ${
              canAct
                ? 'text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container)]'
                : 'text-[var(--color-outline)] cursor-not-allowed'
            }`}
          >
            <Undo2 className="w-3.5 h-3.5 shrink-0" />
            <span>Return to Inventory</span>
          </button>
          <button
            type="button"
            disabled={!canAct}
            onClick={() => { setOpen(false); onConsume(); }}
            className={`w-full flex items-center gap-2.5 px-3 py-2 text-left text-[11px] font-bold transition-colors ${
              canAct
                ? 'text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container)]'
                : 'text-[var(--color-outline)] cursor-not-allowed'
            }`}
          >
            <Fuel className="w-3.5 h-3.5 shrink-0" />
            <span>Mark Consumed</span>
          </button>
          <button
            type="button"
            disabled={!canAct}
            onClick={() => { setOpen(false); onScrap(); }}
            className={`w-full flex items-center gap-2.5 px-3 py-2 text-left text-[11px] font-bold transition-colors ${
              canAct
                ? 'text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container)]'
                : 'text-[var(--color-outline)] cursor-not-allowed'
            }`}
          >
            <Recycle className="w-3.5 h-3.5 shrink-0" />
            <span>Scrap Item</span>
          </button>
          {!canAct && (
            <p className="px-3 pb-1.5 text-[9px] text-[var(--color-outline)]">
              Nothing outstanding — fully returned, consumed or scrapped
            </p>
          )}
        </div>,
        document.body
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// RETURN — bring issued stock back into the issue's location (partial allowed)
// ---------------------------------------------------------------------------

const ReturnIssueModal: React.FC<{ issue: ItemIssue; onClose: () => void }> = ({ issue, onClose }) => {
  const { showToast } = useToast();
  const outstanding = round3(issue.outstandingQuantity ?? issue.quantity);
  const [quantity, setQuantity] = useState(String(outstanding));
  const [date, setDate] = useState(todayStr());
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const qty = Number(quantity);
    if (!(qty > 0)) return setError('Return quantity must be more than zero.');
    if (qty > outstanding + 1e-9) return setError(`Only ${fmtQty(outstanding)} ${issue.unit || ''} is still out on this issue.`);
    if (!date) return setError('Return date is required.');
    setBusy(true);
    try {
      await localDb.returnIssue(issue.id, { quantity: qty, date, notes: notes.trim() || undefined });
      showToast(`${fmtQty(qty)} ${issue.unit || ''} returned to ${issue.locationName || 'the location'}.`);
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to record the return.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[var(--color-scrim)]/60 backdrop-blur-xs animate-in fade-in duration-200"
      onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}
    >
      <form
        onSubmit={handleSave}
        className="bg-[var(--color-surface-container-lowest)] w-full max-w-lg rounded-[28px] shadow-2xl border border-[var(--color-outline-variant)] overflow-hidden flex flex-col"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container)]">
          <div>
            <h2 className="text-base font-extrabold text-[var(--color-on-surface)]">Return Against {issue.issueNumber}</h2>
            <p className="text-xs text-[var(--color-on-surface-variant)]">
              {issue.itemName} · {issue.subLocationName} → back to {issue.locationName}
            </p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} className="p-2 text-[var(--color-outline)] hover:text-[var(--color-on-surface)] rounded-full hover:bg-[var(--color-surface-container-high)]">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-6 space-y-4">
          <div className="grid grid-cols-3 gap-2 text-center">
            {[
              ['Issued', issue.quantity],
              ['Returned', issue.returnedQuantity || 0],
              ['Outstanding', outstanding],
            ].map(([label, val]) => (
              <div key={label as string} className="rounded-2xl bg-[var(--color-surface-container)] py-2">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-on-surface-variant)]">{label}</div>
                <div className="text-sm font-black text-[var(--color-on-surface)]">{fmtQty(val as number)} <span className="text-[10px] font-semibold text-[var(--color-outline)]">{issue.unit}</span></div>
              </div>
            ))}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mb-1">Return Qty ({issue.unit}) *</label>
              <input type="number" min="0" step="any" value={quantity} onChange={(e) => { setQuantity(e.target.value); setError(''); }} className={inputCls} />
              <p className="mt-1 text-[10px] text-[var(--color-on-surface-variant)]">Max: {fmtQty(outstanding)} {issue.unit}</p>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mb-1">Return Date *</label>
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mb-1">Notes</label>
              <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)} className={inputCls} placeholder="Optional" />
            </div>
          </div>
          {error && (
            <div className="flex items-center gap-2 p-3 bg-[var(--color-error-container)] border border-[var(--color-error)] text-[var(--color-on-error-container)] text-xs rounded-2xl font-medium">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>
        <div className="px-6 py-3 border-t border-[var(--color-outline-variant)] bg-[var(--color-surface-container)] flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className="px-5 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] text-[var(--color-on-surface)] rounded-full text-xs font-bold disabled:opacity-50">
            Cancel
          </button>
          <button type="submit" disabled={busy} className="px-5 py-2 bg-[var(--color-primary)] text-[var(--color-on-primary)] rounded-full text-xs font-bold shadow-sm disabled:opacity-50">
            {busy ? 'Saving…' : 'Record Return'}
          </button>
        </div>
      </form>
    </div>
  );
};

// ---------------------------------------------------------------------------
// MARK CONSUMED (2026-12-17) — issued stock that was USED UP (diesel burned
// in a generator, …). Books-only: the location's stock already left at issue
// time, so nothing re-enters anything — the consumed qty is simply deducted
// from the outstanding balance forever and can never be returned.
// ---------------------------------------------------------------------------

const MarkConsumedModal: React.FC<{ issue: ItemIssue; onClose: () => void }> = ({ issue, onClose }) => {
  const { showToast } = useToast();
  const outstanding = round3(issue.outstandingQuantity ?? issue.quantity);
  const [quantity, setQuantity] = useState(String(outstanding));
  const [date, setDate] = useState(todayStr());
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const qty = Number(quantity);
    if (!(qty > 0)) return setError('Consumed quantity must be more than zero.');
    if (qty > outstanding + 1e-9) return setError(`Only ${fmtQty(outstanding)} ${issue.unit || ''} is still outstanding on this issue.`);
    if (!date) return setError('Consumption date is required.');
    setBusy(true);
    try {
      await localDb.consumeIssue(issue.id, { quantity: qty, date, notes: notes.trim() || undefined });
      showToast(`${fmtQty(qty)} ${issue.unit || ''} of ${issue.issueNumber} marked consumed.`);
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to record the consumption.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[var(--color-scrim)]/60 backdrop-blur-xs animate-in fade-in duration-200"
      onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}
    >
      <form
        onSubmit={handleSave}
        className="bg-[var(--color-surface-container-lowest)] w-full max-w-lg rounded-[28px] shadow-2xl border border-[var(--color-outline-variant)] overflow-hidden flex flex-col"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container)]">
          <div>
            <h2 className="text-base font-extrabold text-[var(--color-on-surface)]">Mark Consumed — {issue.issueNumber}</h2>
            <p className="text-xs text-[var(--color-on-surface-variant)]">
              {issue.itemName} · {issue.subLocationName} (issued from {issue.locationName})
            </p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} className="p-2 text-[var(--color-outline)] hover:text-[var(--color-on-surface)] rounded-full hover:bg-[var(--color-surface-container-high)]">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-6 space-y-4">
          <p className="text-[11px] text-[var(--color-on-surface-variant)]">
            Consumed quantity is <strong>used up</strong> (e.g. fuel burned in machinery) — it is deducted from the outstanding balance and can never be returned to the location.
          </p>
          <div className="grid grid-cols-4 gap-2 text-center">
            {[
              ['Issued', issue.quantity],
              ['Consumed', issue.consumedQuantity || 0],
              ['Returned', issue.returnedQuantity || 0],
              ['Outstanding', outstanding],
            ].map(([label, val]) => (
              <div key={label as string} className="rounded-2xl bg-[var(--color-surface-container)] py-2">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-on-surface-variant)]">{label}</div>
                <div className="text-sm font-black text-[var(--color-on-surface)]">{fmtQty(val as number)} <span className="text-[10px] font-semibold text-[var(--color-outline)]">{issue.unit}</span></div>
              </div>
            ))}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mb-1">Consumed Qty ({issue.unit}) *</label>
              <input type="number" min="0" step="any" value={quantity} onChange={(e) => { setQuantity(e.target.value); setError(''); }} className={inputCls} />
              <p className="mt-1 text-[10px] text-[var(--color-on-surface-variant)]">Max: {fmtQty(outstanding)} {issue.unit}</p>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mb-1">Consumption Date *</label>
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mb-1">Notes</label>
              <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)} className={inputCls} placeholder="Where / how it was consumed (optional)" />
            </div>
          </div>
          {error && (
            <div className="flex items-center gap-2 p-3 bg-[var(--color-error-container)] border border-[var(--color-error)] text-[var(--color-on-error-container)] text-xs rounded-2xl font-medium">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>
        <div className="px-6 py-3 border-t border-[var(--color-outline-variant)] bg-[var(--color-surface-container)] flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className="px-5 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] text-[var(--color-on-surface)] rounded-full text-xs font-bold disabled:opacity-50">
            Cancel
          </button>
          <button type="submit" disabled={busy} className="px-5 py-2 bg-[var(--color-primary)] text-[var(--color-on-primary)] rounded-full text-xs font-bold shadow-sm disabled:opacity-50">
            {busy ? 'Saving…' : 'Record Consumption'}
          </button>
        </div>
      </form>
    </div>
  );
};

// ---------------------------------------------------------------------------
// SCRAP (2026-12-17) — move issued stock into the VIRTUAL scrap location
// (damaged / unusable). Books-only: the location's stock already left at
// issue time, so nothing re-enters anything — the scrapped qty is deducted
// from the outstanding balance (never returned/consumed again) and appears in
// the Scrap tab, waiting to be marked as sold.
// ---------------------------------------------------------------------------

const ScrapIssueModal: React.FC<{ issue: ItemIssue; onClose: () => void }> = ({ issue, onClose }) => {
  const { showToast } = useToast();
  const outstanding = round3(issue.outstandingQuantity ?? issue.quantity);
  const [quantity, setQuantity] = useState(String(outstanding));
  const [date, setDate] = useState(todayStr());
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const qty = Number(quantity);
    if (!(qty > 0)) return setError('Scrap quantity must be more than zero.');
    if (qty > outstanding + 1e-9) return setError(`Only ${fmtQty(outstanding)} ${issue.unit || ''} is still outstanding on this issue.`);
    if (!date) return setError('Scrap date is required.');
    setBusy(true);
    try {
      await localDb.scrapIssue(issue.id, { quantity: qty, date, notes: notes.trim() || undefined });
      showToast(`${fmtQty(qty)} ${issue.unit || ''} moved to the scrap location (${issue.issueNumber}).`);
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to record the scrap.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[var(--color-scrim)]/60 backdrop-blur-xs animate-in fade-in duration-200"
      onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}
    >
      <form
        onSubmit={handleSave}
        className="bg-[var(--color-surface-container-lowest)] w-full max-w-lg rounded-[28px] shadow-2xl border border-[var(--color-outline-variant)] overflow-hidden flex flex-col"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container)]">
          <div>
            <h2 className="text-base font-extrabold text-[var(--color-on-surface)]">Scrap — {issue.issueNumber}</h2>
            <p className="text-xs text-[var(--color-on-surface-variant)]">
              {issue.itemName} · {issue.subLocationName} (issued from {issue.locationName})
            </p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} className="p-2 text-[var(--color-outline)] hover:text-[var(--color-on-surface)] rounded-full hover:bg-[var(--color-surface-container-high)]">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-6 space-y-4">
          <p className="text-[11px] text-[var(--color-on-surface-variant)]">
            Scrapped qty moves to the <strong>virtual scrap location</strong> — it is NOT added back to any stock. It leaves the outstanding balance (like consumed) and waits in the Scrap tab until it is <strong>marked as sold</strong>.
          </p>
          <div className="grid grid-cols-3 gap-2 text-center">
            {[
              ['Scrapped so far', issue.scrapQuantity || 0],
              ['Outstanding', outstanding],
            ].map(([label, val]) => (
              <div key={label as string} className="col-span-1 rounded-2xl bg-[var(--color-surface-container)] py-2">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-on-surface-variant)]">{label}</div>
                <div className="text-sm font-black text-[var(--color-on-surface)]">{fmtQty(val as number)} <span className="text-[10px] font-semibold text-[var(--color-outline)]">{issue.unit}</span></div>
              </div>
            )).concat(
              <div key="issued" className="rounded-2xl bg-[var(--color-surface-container)] py-2">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-on-surface-variant)]">Issued</div>
                <div className="text-sm font-black text-[var(--color-on-surface)]">{fmtQty(issue.quantity)} <span className="text-[10px] font-semibold text-[var(--color-outline)]">{issue.unit}</span></div>
              </div>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mb-1">Scrap Qty ({issue.unit}) *</label>
              <input type="number" min="0" step="any" value={quantity} onChange={(e) => { setQuantity(e.target.value); setError(''); }} className={inputCls} />
              <p className="mt-1 text-[10px] text-[var(--color-on-surface-variant)]">Max: {fmtQty(outstanding)} {issue.unit}</p>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mb-1">Scrap Date *</label>
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mb-1">Notes</label>
              <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)} className={inputCls} placeholder="Reason (damaged, expired, …) — optional" />
            </div>
          </div>
          {error && (
            <div className="flex items-center gap-2 p-3 bg-[var(--color-error-container)] border border-[var(--color-error)] text-[var(--color-on-error-container)] text-xs rounded-2xl font-medium">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>
        <div className="px-6 py-3 border-t border-[var(--color-outline-variant)] bg-[var(--color-surface-container)] flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className="px-5 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] text-[var(--color-on-surface)] rounded-full text-xs font-bold disabled:opacity-50">
            Cancel
          </button>
          <button type="submit" disabled={busy} className="px-5 py-2 bg-[var(--color-primary)] text-[var(--color-on-primary)] rounded-full text-xs font-bold shadow-sm disabled:opacity-50">
            {busy ? 'Saving…' : 'Move to Scrap'}
          </button>
        </div>
      </form>
    </div>
  );
};

// ---------------------------------------------------------------------------
// MARK AS SOLD (2026-12-17) — sell a scrap entry's remaining qty (partial
// allowed). Books-only: sold scrap never re-enters any stock; each sell
// zeroes the entry's remaining scrap qty accordingly.
// ---------------------------------------------------------------------------

const SellScrapModal: React.FC<{ scrap: ItemScrapEntry; onClose: () => void }> = ({ scrap, onClose }) => {
  const { showToast } = useToast();
  const remaining = round3(scrap.remainingQuantity ?? scrap.quantity);
  const [quantity, setQuantity] = useState(String(remaining));
  const [date, setDate] = useState(todayStr());
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const qty = Number(quantity);
    if (!(qty > 0)) return setError('Sold quantity must be more than zero.');
    if (qty > remaining + 1e-9) return setError(`Only ${fmtQty(remaining)} ${scrap.unit || ''} is still in scrap on this entry.`);
    if (!date) return setError('Sold date is required.');
    setBusy(true);
    try {
      await localDb.sellScrap(scrap.id, { quantity: qty, date, notes: notes.trim() || undefined });
      showToast(`${fmtQty(qty)} ${scrap.unit || ''} marked sold from scrap ${scrap.scrapNumber}.`);
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to record the sale.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[var(--color-scrim)]/60 backdrop-blur-xs animate-in fade-in duration-200"
      onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}
    >
      <form
        onSubmit={handleSave}
        className="bg-[var(--color-surface-container-lowest)] w-full max-w-lg rounded-[28px] shadow-2xl border border-[var(--color-outline-variant)] overflow-hidden flex flex-col"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container)]">
          <div>
            <h2 className="text-base font-extrabold text-[var(--color-on-surface)]">Mark as Sold — {scrap.scrapNumber}</h2>
            <p className="text-xs text-[var(--color-on-surface-variant)]">
              {scrap.itemName} · scrapped from {scrap.subLocationName} (issue {scrap.issueNumber})
            </p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} className="p-2 text-[var(--color-outline)] hover:text-[var(--color-on-surface)] rounded-full hover:bg-[var(--color-surface-container-high)]">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-6 space-y-4">
          <p className="text-[11px] text-[var(--color-on-surface-variant)]">
            The sold qty <strong>leaves the scrap location</strong> — the entry's remaining scrap zeroes accordingly. Sold scrap never re-enters any stock.
          </p>
          <div className="grid grid-cols-3 gap-2 text-center">
            {[
              ['In Scrap', scrap.quantity],
              ['Sold', scrap.soldQuantity || 0],
              ['Remaining', remaining],
            ].map(([label, val]) => (
              <div key={label as string} className="rounded-2xl bg-[var(--color-surface-container)] py-2">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-on-surface-variant)]">{label}</div>
                <div className="text-sm font-black text-[var(--color-on-surface)]">{fmtQty(val as number)} <span className="text-[10px] font-semibold text-[var(--color-outline)]">{scrap.unit}</span></div>
              </div>
            ))}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mb-1">Sold Qty ({scrap.unit}) *</label>
              <input type="number" min="0" step="any" value={quantity} onChange={(e) => { setQuantity(e.target.value); setError(''); }} className={inputCls} />
              <p className="mt-1 text-[10px] text-[var(--color-on-surface-variant)]">Max: {fmtQty(remaining)} {scrap.unit}</p>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mb-1">Sold Date *</label>
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mb-1">Notes</label>
              <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)} className={inputCls} placeholder="Sold to / proceeds reference (optional)" />
            </div>
          </div>
          {error && (
            <div className="flex items-center gap-2 p-3 bg-[var(--color-error-container)] border border-[var(--color-error)] text-[var(--color-on-error-container)] text-xs rounded-2xl font-medium">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>
        <div className="px-6 py-3 border-t border-[var(--color-outline-variant)] bg-[var(--color-surface-container)] flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className="px-5 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] text-[var(--color-on-surface)] rounded-full text-xs font-bold disabled:opacity-50">
            Cancel
          </button>
          <button type="submit" disabled={busy} className="px-5 py-2 bg-[var(--color-primary)] text-[var(--color-on-primary)] rounded-full text-xs font-bold shadow-sm disabled:opacity-50">
            {busy ? 'Saving…' : 'Mark as Sold'}
          </button>
        </div>
      </form>
    </div>
  );
};

// ---------------------------------------------------------------------------
// SCRAP REGISTER (2026-12-17) — the VIRTUAL scrap location. A tabular list of
// every entry: what was moved to scrap (via the issue rows' ⋮ Scrap Item),
// what has been sold off since (partial sells accumulate), and what is still
// in scrap. Each row carries its own ⋮ menu with the single MARK AS SOLD
// action (portal popover, same pattern as the issue rows).
// ---------------------------------------------------------------------------

const SCRAP_STATUS: Record<NonNullable<ItemScrapEntry['status']>, { label: string; cls: string }> = {
  in_scrap: { label: 'In Scrap', cls: 'bg-[var(--color-warning-container)] text-[var(--color-on-warning-container)]' },
  partly_sold: { label: 'Partly Sold', cls: 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)]' },
  sold: { label: 'Sold', cls: 'bg-[var(--color-success-container)] text-[var(--color-on-success-container)]' },
};

const ScrapActionsMenu: React.FC<{ scrap: ItemScrapEntry; onSold: () => void }> = ({ scrap, onSold }) => {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null);
  const btnRef = React.useRef<HTMLButtonElement | null>(null);
  const MENU_W = 200; // px — right-aligned to the ⋮
  const MENU_H = 52; // px — one menu row + hint + margins

  const remaining = round3(scrap.remainingQuantity ?? scrap.quantity);
  const canSell = remaining > 1e-9;

  const position = (el: HTMLButtonElement): { left: number; top: number } | null => {
    const r = el.getBoundingClientRect();
    if (r.bottom < 48 || r.top > window.innerHeight - 48) return null;
    const above = window.innerHeight - r.bottom < MENU_H && r.top > MENU_H + 8;
    return { left: Math.max(8, r.right - MENU_W), top: above ? r.top - MENU_H - 4 : r.bottom + 4 };
  };
  const openMenu = () => {
    const el = btnRef.current;
    if (el) setMenuPos(position(el));
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Element;
      if (btnRef.current?.contains(t) || t.closest?.('[data-scrap-menu]')) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    const reposition = () => {
      const el = btnRef.current;
      const next = el ? position(el) : null;
      if (!next) return setOpen(false);
      setMenuPos(next);
    };
    const onResize = () => setOpen(false);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  return (
    <div className="relative inline-block">
      <button
        ref={btnRef}
        type="button"
        onClick={() => (open ? setOpen(false) : openMenu())}
        className={`p-2 rounded-xl transition-colors ${
          open
            ? 'text-[var(--color-on-surface)] bg-[var(--color-surface-container-high)]'
            : 'text-[var(--color-on-surface-variant)] hover:bg-[var(--color-surface-container-high)]'
        }`}
        title="More actions"
      >
        <MoreVertical className="w-4 h-4" />
      </button>
      {open && menuPos && createPortal(
        <div
          data-scrap-menu
          style={{ position: 'fixed', left: menuPos.left, top: menuPos.top, width: MENU_W }}
          className="z-[70] rounded-xl bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] shadow-lg py-1 animate-in fade-in zoom-in-95 duration-150"
        >
          <button
            type="button"
            disabled={!canSell}
            onClick={() => { setOpen(false); onSold(); }}
            className={`w-full flex items-center gap-2.5 px-3 py-2 text-left text-[11px] font-bold transition-colors ${
              canSell
                ? 'text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container)]'
                : 'text-[var(--color-outline)] cursor-not-allowed'
            }`}
          >
            <BadgeDollarSign className="w-3.5 h-3.5 shrink-0" />
            <span>Mark as Sold</span>
          </button>
          {!canSell && (
            <p className="px-3 pb-1.5 text-[9px] text-[var(--color-outline)]">
              Nothing left in scrap — fully sold
            </p>
          )}
        </div>,
        document.body
      )}
    </div>
  );
};

const ScrapRegister: React.FC<{ scraps: ItemScrapEntry[]; onSold: (s: ItemScrapEntry) => void }> = ({ scraps, onSold }) => {
  const [search, setSearch] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = [...scraps].sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
    if (!q) return list;
    return list.filter((s) =>
      [s.scrapNumber, s.itemName, s.itemCode, s.locationName, s.subLocationName, s.issueNumber, s.notes, s.soldNotes, s.createdByName]
        .some((v) => (v || '').toLowerCase().includes(q))
    );
  }, [scraps, search]);

  return (
    <div className="space-y-4">
      <div className="relative w-full sm:max-w-sm">
        <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--color-outline)]" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search scrap no., item, issue no., notes..."
          className="w-full pl-10 pr-4 py-2.5 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-full text-xs font-medium text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
        />
      </div>

      {filtered.length === 0 ? (
        <div className="p-10 text-center bg-[var(--color-surface-container-lowest)] rounded-2xl border border-dashed border-[var(--color-outline-variant)]">
          <Recycle className="w-8 h-8 mx-auto text-[var(--color-outline)]" />
          <h3 className="mt-2 text-base font-extrabold text-[var(--color-on-surface)]">
            {scraps.length === 0 ? 'Nothing in Scrap' : 'No scrap entries match your search'}
          </h3>
          {scraps.length === 0 && (
            <p className="text-xs text-[var(--color-on-surface-variant)] max-w-md mx-auto mt-1">
              Move issued stock to the virtual scrap location from an issue row's ⋮ menu (Scrap Item). Scrapped qty waits here until it is marked as sold.
            </p>
          )}
        </div>
      ) : (
        <div className="bg-[var(--color-surface-container-lowest)] rounded-2xl border border-[var(--color-outline-variant)] shadow-xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs min-w-[1040px]">
              <thead>
                <tr className="border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container)] text-[var(--color-on-surface-variant)] font-bold uppercase tracking-wider text-[11px]">
                  <th className="py-3.5 px-4">Scrap No. & Date</th>
                  <th className="py-3.5 px-3">Item</th>
                  <th className="py-3.5 px-3">From Issue</th>
                  <th className="py-3.5 px-3 text-right">Scrapped</th>
                  <th className="py-3.5 px-3 text-right">Sold</th>
                  <th className="py-3.5 px-3 text-right">In Scrap</th>
                  <th className="py-3.5 px-3">Status</th>
                  <th className="py-3.5 px-3 text-center w-16">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-outline-variant)]">
                {filtered.map((scr) => {
                  const remaining = round3(scr.remainingQuantity ?? scr.quantity);
                  const chip = SCRAP_STATUS[scr.status || 'in_scrap'];
                  return (
                    <tr key={scr.id} className="hover:bg-[var(--color-surface-container)]/60 transition-colors">
                      <td className="py-3 px-4">
                        <span className="font-mono text-xs font-bold text-[var(--color-primary)] block">{scr.scrapNumber}</span>
                        <span className="text-[11px] text-[var(--color-on-surface-variant)] flex items-center gap-1 mt-0.5">
                          <Calendar className="w-3 h-3 text-[var(--color-outline)]" />
                          {scr.scrapDate ? new Date(scr.scrapDate).toLocaleDateString('en-IN') : '—'}
                        </span>
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-bold text-[var(--color-on-surface)]">{scr.itemName || <span className="italic text-[var(--color-outline)]">Deleted item</span>}</div>
                        {scr.itemCode && (
                          <span className="font-mono text-[10px] bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)] px-1.5 rounded-full font-bold">
                            {scr.itemCode}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-semibold text-[var(--color-on-surface)]">
                          <span className="font-mono text-[var(--color-primary)]">{scr.issueNumber || '—'}</span>
                        </div>
                        <div className="flex items-center gap-1 mt-0.5 text-[11px] text-[var(--color-on-surface-variant)]">
                          <CornerDownRight className="w-3 h-3 text-[var(--color-outline)]" />
                          {scr.subLocationName || '—'} ({scr.locationName || '—'})
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right">
                        <span className="text-sm font-black text-[var(--color-on-surface)]">{fmtQty(scr.quantity)}</span>
                        <span className="text-[10px] text-[var(--color-outline)] block">{scr.unit}</span>
                      </td>
                      <td className="py-3 px-3 text-right">
                        <span className={`text-sm font-bold ${((scr.soldQuantity || 0) > 0) ? 'text-[var(--color-success)]' : 'text-[var(--color-on-surface-variant)]'}`}>{fmtQty(scr.soldQuantity || 0)}</span>
                        <span className="text-[10px] text-[var(--color-outline)] block">{scr.unit}</span>
                        {scr.soldDate && (
                          <span className="text-[9px] text-[var(--color-outline)] block">sold {new Date(scr.soldDate).toLocaleDateString('en-IN')}</span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right">
                        <span className="text-sm font-black text-[var(--color-on-surface)]">{fmtQty(remaining)}</span>
                        <span className="text-[10px] text-[var(--color-outline)] block">{scr.unit}</span>
                      </td>
                      <td className="py-3 px-3">
                        <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold whitespace-nowrap ${chip.cls}`}>{chip.label}</span>
                      </td>
                      <td className="py-3 px-3 text-center whitespace-nowrap">
                        <ScrapActionsMenu scrap={scr} onSold={() => onSold(scr)} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// ISSUES REGISTER
// ---------------------------------------------------------------------------

export const IssuesView: React.FC<IssuesViewProps> = ({ issues, scraps, items, locations, subLocations }) => {
  // Two views of the Issue tab: the issues REGISTER and the SCRAP location
  // (2026-12-17 — the virtual scrap location's entries + mark-as-sold).
  const [tab, setTab] = useState<'issues' | 'scrap'>('issues');
  const [search, setSearch] = useState('');
  const [isNewOpen, setIsNewOpen] = useState(false);
  const [returning, setReturning] = useState<ItemIssue | null>(null);
  const [consuming, setConsuming] = useState<ItemIssue | null>(null);
  const [scrapping, setScrapping] = useState<ItemIssue | null>(null);
  const [selling, setSelling] = useState<ItemScrapEntry | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggleExpanded = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = [...issues].sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
    if (!q) return list;
    return list.filter((i) =>
      [i.issueNumber, i.itemName, i.itemCode, i.locationName, i.subLocationName, i.subLocationCode, i.notes, i.createdByName, ...(i.returns || []).map((r) => r.returnNumber)]
        .some((v) => (v || '').toLowerCase().includes(q))
    );
  }, [issues, search]);

  return (
    <div className="space-y-4">
      {/* Feature tabs: the issues REGISTER and the SCRAP location */}
      <div className="flex items-center gap-1 p-1 rounded-full bg-[var(--color-surface-container)] w-fit">
        {([
          ['issues', 'Issues Register', <PackageCheck key="r" className="w-3.5 h-3.5" />, issues.length],
          ['scrap', 'Scrap', <Recycle key="s" className="w-3.5 h-3.5" />, scraps.length],
        ] as Array<['issues' | 'scrap', string, React.ReactElement, number]>).map(([id, label, icon, count]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-bold transition-colors ${
              tab === id
                ? 'bg-[var(--color-surface-container-lowest)] text-[var(--color-on-surface)] shadow-xs'
                : 'text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)]'
            }`}
          >
            {icon}
            {label}
            <span className={`px-1.5 py-0.5 rounded-full text-[9px] font-black ${tab === id ? 'bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)]' : 'text-[var(--color-outline)]'}`}>
              {count}
            </span>
          </button>
        ))}
      </div>

      {tab === 'scrap' ? (
        <ScrapRegister scraps={scraps} onSold={(s) => setSelling(s)} />
      ) : (
        <>
      {/* Toolbar: search + New Issue (top right) */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative w-full sm:max-w-sm">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--color-outline)]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search issue no., item, location, sub-location..."
            className="w-full pl-10 pr-4 py-2.5 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-full text-xs font-medium text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
          />
        </div>
        <button
          type="button"
          onClick={() => setIsNewOpen(true)}
          className="inline-flex items-center justify-center gap-1.5 px-5 py-2.5 bg-[var(--color-primary)] hover:opacity-95 text-[var(--color-on-primary)] font-bold text-xs rounded-full shadow-xs transition-all"
        >
          <Plus className="w-4 h-4" />
          New Issue
        </button>
      </div>

      {filtered.length === 0 ? (
        <div className="p-10 text-center bg-[var(--color-surface-container-lowest)] rounded-2xl border border-dashed border-[var(--color-outline-variant)]">
          <PackageCheck className="w-8 h-8 mx-auto text-[var(--color-outline)]" />
          <h3 className="mt-2 text-base font-extrabold text-[var(--color-on-surface)]">
            {issues.length === 0 ? 'No Issues Recorded' : 'No issues match your search'}
          </h3>
          {issues.length === 0 && (
            <p className="text-xs text-[var(--color-on-surface-variant)] max-w-md mx-auto mt-1">
              Move stock from a location to its sub-locations. Issued quantity leaves the location's stock and can be returned later.
            </p>
          )}
        </div>
      ) : (
        <div className="bg-[var(--color-surface-container-lowest)] rounded-2xl border border-[var(--color-outline-variant)] shadow-xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs min-w-[1220px]">
              <thead>
                <tr className="border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container)] text-[var(--color-on-surface-variant)] font-bold uppercase tracking-wider text-[11px]">
                  <th className="py-3.5 px-4">Issue No. & Date</th>
                  <th className="py-3.5 px-3">Item</th>
                  <th className="py-3.5 px-3">Location → Sub-location</th>
                  <th className="py-3.5 px-3 text-right">Issued</th>
                  <th className="py-3.5 px-3 text-right">Consumed</th>
                  <th className="py-3.5 px-3 text-right">Scrapped</th>
                  <th className="py-3.5 px-3 text-right">Returned</th>
                  <th className="py-3.5 px-3 text-right">Outstanding</th>
                  <th className="py-3.5 px-3">Notes</th>
                  <th className="py-3.5 px-3">Recorded By</th>
                  <th className="py-3.5 px-3 text-center">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-outline-variant)]">
                {filtered.map((iss) => {
                  const returns = iss.returns || [];
                  const consumptions = iss.consumptions || [];
                  const scraps = iss.scraps || [];
                  const isOpen = expanded.has(iss.id);
                  const outstanding = iss.outstandingQuantity ?? iss.quantity;
                  return (
                  <React.Fragment key={iss.id}>
                  <tr className="hover:bg-[var(--color-surface-container)]/60 transition-colors">
                    <td className="py-3 px-4">
                      <div className="flex items-start gap-1.5">
                        {returns.length > 0 || consumptions.length > 0 || scraps.length > 0 ? (
                          <button
                            type="button"
                            onClick={() => toggleExpanded(iss.id)}
                            className="mt-0.5 p-0.5 rounded-md text-[var(--color-on-surface-variant)] hover:bg-[var(--color-surface-container-high)]"
                            title={isOpen ? 'Hide returns & consumption & scraps' : 'Show returns, consumption & scraps'}
                          >
                            {isOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                          </button>
                        ) : (
                          <span className="w-[18px]" />
                        )}
                        <div>
                          <span className="font-mono text-xs font-bold text-[var(--color-primary)] block">{iss.issueNumber}</span>
                          <span className="text-[11px] text-[var(--color-on-surface-variant)] flex items-center gap-1 mt-0.5">
                            <Calendar className="w-3 h-3 text-[var(--color-outline)]" />
                            {iss.date ? new Date(iss.date).toLocaleDateString('en-IN') : '—'}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-bold text-[var(--color-on-surface)]">{iss.itemName || <span className="italic text-[var(--color-outline)]">Deleted item</span>}</div>
                      {iss.itemCode && (
                        <span className="font-mono text-[10px] bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)] px-1.5 rounded-full font-bold">
                          {iss.itemCode}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-3">
                      <div className="flex items-center gap-1 font-semibold text-[var(--color-on-surface)]">
                        <Warehouse className="w-3.5 h-3.5 text-[var(--color-outline)]" />
                        {iss.locationName || '—'}
                      </div>
                      <div className="flex items-center gap-1 mt-0.5 text-[11px] text-[var(--color-on-surface-variant)]">
                        <CornerDownRight className="w-3 h-3 text-[var(--color-outline)]" />
                        {iss.subLocationName || '—'}
                        {iss.subLocationCode && (
                          <span className="ml-1 px-1.5 bg-[var(--color-surface-container-high)] text-[10px] font-extrabold rounded-md uppercase">{iss.subLocationCode}</span>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-right">
                      <span className="text-sm font-black text-[var(--color-on-surface)]">{fmtQty(iss.quantity)}</span>
                      <span className="text-[10px] text-[var(--color-outline)] block">{iss.unit}</span>
                    </td>
                    <td className="py-3 px-3 text-right">
                      <span className={`text-sm font-bold ${((iss.consumedQuantity || 0) > 0) ? 'text-[var(--color-on-surface)]' : 'text-[var(--color-on-surface-variant)]'}`}>{fmtQty(iss.consumedQuantity || 0)}</span>
                      <span className="text-[10px] text-[var(--color-outline)] block">{iss.unit}</span>
                    </td>
                    <td className="py-3 px-3 text-right">
                      <span className={`text-sm font-bold ${((iss.scrapQuantity || 0) > 0) ? 'text-[var(--color-on-surface)]' : 'text-[var(--color-on-surface-variant)]'}`}>{fmtQty(iss.scrapQuantity || 0)}</span>
                      <span className="text-[10px] text-[var(--color-outline)] block">{iss.unit}</span>
                    </td>
                    <td className="py-3 px-3 text-right">
                      <span className="text-sm font-bold text-[var(--color-on-surface-variant)]">{fmtQty(iss.returnedQuantity || 0)}</span>
                      <span className="text-[10px] text-[var(--color-outline)] block">{iss.unit}</span>
                    </td>
                    <td className="py-3 px-3 text-right">
                      <span className="text-sm font-black text-[var(--color-on-surface)]">{fmtQty(outstanding)}</span>
                      <span className="text-[10px] text-[var(--color-outline)] block">{iss.unit}</span>
                    </td>
                    <td className="py-3 px-3 text-[11px] text-[var(--color-on-surface-variant)] max-w-[200px] truncate">
                      {iss.notes || '—'}
                    </td>
                    <td className="py-3 px-3 text-[11px] font-medium text-[var(--color-on-surface)]">
                      {iss.createdByName || <span className="italic text-[var(--color-outline)]">Unknown</span>}
                    </td>
                    <td className="py-3 px-3 text-center whitespace-nowrap">
                      <IssueActionsMenu
                        issue={iss}
                        onReturn={() => setReturning(iss)}
                        onConsume={() => setConsuming(iss)}
                        onScrap={() => setScrapping(iss)}
                      />
                    </td>
                  </tr>
                  {isOpen && (returns.length > 0 || consumptions.length > 0 || scraps.length > 0) && (
                    <tr className="bg-[var(--color-surface-container)]/40">
                      <td colSpan={12} className="px-12 py-3">
                        {returns.length > 0 && (
                          <>
                            <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-on-surface-variant)] mb-1.5">
                              Returns to {iss.locationName}
                            </div>
                            <table className="w-full text-[11px]">
                              <thead>
                                <tr className="text-[var(--color-on-surface-variant)] text-left">
                                  <th className="py-1 pr-3 font-semibold">Return No.</th>
                                  <th className="py-1 pr-3 font-semibold">Date</th>
                                  <th className="py-1 pr-3 font-semibold text-right">Qty</th>
                                  <th className="py-1 pr-3 font-semibold">Notes</th>
                                  <th className="py-1 font-semibold">Recorded By</th>
                                </tr>
                              </thead>
                              <tbody>
                                {[...returns]
                                  .sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.createdAt || '').localeCompare(b.createdAt || ''))
                                  .map((r) => (
                                    <tr key={r.id} className="border-t border-[var(--color-outline-variant)]">
                                      <td className="py-1.5 pr-3 font-mono font-bold text-[var(--color-primary)]">{r.returnNumber}</td>
                                      <td className="py-1.5 pr-3">{r.date ? new Date(r.date).toLocaleDateString('en-IN') : '—'}</td>
                                      <td className="py-1.5 pr-3 text-right font-bold">{fmtQty(r.quantity)} {iss.unit}</td>
                                      <td className="py-1.5 pr-3 text-[var(--color-on-surface-variant)]">{r.notes || '—'}</td>
                                      <td className="py-1.5">{r.createdByName || <span className="italic text-[var(--color-outline)]">Unknown</span>}</td>
                                    </tr>
                                  ))}
                              </tbody>
                            </table>
                          </>
                        )}
                        {consumptions.length > 0 && (
                          <div className={returns.length > 0 ? 'mt-3' : ''}>
                            <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-on-surface-variant)] mb-1.5">
                              Consumed from {iss.subLocationName} — used up, never returned
                            </div>
                            <table className="w-full text-[11px]">
                              <thead>
                                <tr className="text-[var(--color-on-surface-variant)] text-left">
                                  <th className="py-1 pr-3 font-semibold">Consumption No.</th>
                                  <th className="py-1 pr-3 font-semibold">Date</th>
                                  <th className="py-1 pr-3 font-semibold text-right">Qty</th>
                                  <th className="py-1 pr-3 font-semibold">Notes</th>
                                  <th className="py-1 font-semibold">Recorded By</th>
                                </tr>
                              </thead>
                              <tbody>
                                {[...consumptions]
                                  .sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.createdAt || '').localeCompare(b.createdAt || ''))
                                  .map((c: ItemIssueConsumption) => (
                                    <tr key={c.id} className="border-t border-[var(--color-outline-variant)]">
                                      <td className="py-1.5 pr-3 font-mono font-bold text-[var(--color-primary)]">{c.consumptionNumber}</td>
                                      <td className="py-1.5 pr-3">{c.date ? new Date(c.date).toLocaleDateString('en-IN') : '—'}</td>
                                      <td className="py-1.5 pr-3 text-right font-bold">{fmtQty(c.quantity)} {iss.unit}</td>
                                      <td className="py-1.5 pr-3 text-[var(--color-on-surface-variant)]">{c.notes || '—'}</td>
                                      <td className="py-1.5">{c.createdByName || <span className="italic text-[var(--color-outline)]">Unknown</span>}</td>
                                    </tr>
                                  ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                        {scraps.length > 0 && (
                          <div className="mt-3">
                            <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-on-surface-variant)] mb-1.5">
                              Scrapped to the virtual scrap location — sold off or still sitting in scrap
                            </div>
                            <table className="w-full text-[11px]">
                              <thead>
                                <tr className="text-[var(--color-on-surface-variant)] text-left">
                                  <th className="py-1 pr-3 font-semibold">Scrap No.</th>
                                  <th className="py-1 pr-3 font-semibold">Date</th>
                                  <th className="py-1 pr-3 font-semibold text-right">Qty</th>
                                  <th className="py-1 pr-3 font-semibold">Sold</th>
                                  <th className="py-1 pr-3 font-semibold">Notes</th>
                                  <th className="py-1 font-semibold">Recorded By</th>
                                </tr>
                              </thead>
                              <tbody>
                                {[...scraps]
                                  .sort((a, b) => (a.scrapDate || '').localeCompare(b.scrapDate || '') || (a.createdAt || '').localeCompare(b.createdAt || ''))
                                  .map((s: ItemScrapEntry) => (
                                    <tr key={s.id} className="border-t border-[var(--color-outline-variant)]">
                                      <td className="py-1.5 pr-3 font-mono font-bold text-[var(--color-primary)]">{s.scrapNumber}</td>
                                      <td className="py-1.5 pr-3">{s.scrapDate ? new Date(s.scrapDate).toLocaleDateString('en-IN') : '—'}</td>
                                      <td className="py-1.5 pr-3 text-right font-bold">{fmtQty(s.quantity)} {iss.unit}</td>
                                      <td className="py-1.5 pr-3">
                                        {(s.soldQuantity || 0) > 0 ? (
                                          <span className="text-[var(--color-success)] font-bold">
                                            {fmtQty(s.soldQuantity)} {iss.unit}
                                            {(s.remainingQuantity ?? (s.quantity - (s.soldQuantity || 0))) <= 1e-9 ? ' · fully sold' : ` · ${fmtQty(s.remainingQuantity ?? 0)} left`}
                                            {s.soldDate ? ` on ${new Date(s.soldDate).toLocaleDateString('en-IN')}` : ''}
                                          </span>
                                        ) : (
                                          <span className="text-[var(--color-on-surface-variant)]">—</span>
                                        )}
                                      </td>
                                      <td className="py-1.5 pr-3 text-[var(--color-on-surface-variant)]">{s.notes || '—'}</td>
                                      <td className="py-1.5">{s.createdByName || <span className="italic text-[var(--color-outline)]">Unknown</span>}</td>
                                    </tr>
                                  ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </td>
                    </tr>
                  )}
                  </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {isNewOpen && (
        <NewIssueModal
          items={items}
          locations={locations}
          subLocations={subLocations}
          onClose={() => setIsNewOpen(false)}
        />
      )}
      {returning && <ReturnIssueModal issue={returning} onClose={() => setReturning(null)} />}
      {consuming && <MarkConsumedModal issue={consuming} onClose={() => setConsuming(null)} />}
      {scrapping && <ScrapIssueModal issue={scrapping} onClose={() => setScrapping(null)} />}
        </>
      )}

      {selling && <SellScrapModal scrap={selling} onClose={() => setSelling(null)} />}
    </div>
  );
};
