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
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { Item, ItemLocation, ItemSubLocation, ItemIssue, ItemIssueConsumption } from '../../types';
import { cloudStore as localDb } from '../../services/cloudStore';
import { SearchableSelect } from '../orders/SearchableSelect';
import { useToast } from '../common/Toast';

/**
 * ISSUE (2026-12-16, revised): move product stock OUT of a location into one
 * of its SUB-LOCATIONS. Each issue posts an 'issue_out' row in the item
 * ledger, so the location shows only the remaining stock. Issued stock comes
 * back through RETURNS (partial allowed, each logged, always into the same
 * location) or is MARK CONSUMED (2026-12-17: used up, e.g. diesel burned in
 * a generator — books-only, never returns). The row actions are a ⋮ popover
 * menu (Return to Inventory / Mark Consumed). One entry per row; qty, item,
 * location and sub-location are fixed once issued (no edit — use Return to
 * bring stock back, Mark Consumed to write it off, or a new issue to send
 * more); entries are never deleted.
 */

interface IssuesViewProps {
  issues: ItemIssue[];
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
// Both act on the SAME outstanding pool and disable once it is empty.
// ---------------------------------------------------------------------------

const IssueActionsMenu: React.FC<{ issue: ItemIssue; onReturn: () => void; onConsume: () => void }> = ({ issue, onReturn, onConsume }) => {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null);
  const btnRef = React.useRef<HTMLButtonElement | null>(null);
  const MENU_W = 200; // px — right-aligned to the ⋮
  const MENU_H = 96; // px — two menu rows + hint + margins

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
          {!canAct && (
            <p className="px-3 pb-1.5 text-[9px] text-[var(--color-outline)]">
              Nothing outstanding — fully returned or consumed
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
// ISSUES REGISTER
// ---------------------------------------------------------------------------

export const IssuesView: React.FC<IssuesViewProps> = ({ issues, items, locations, subLocations }) => {
  const [search, setSearch] = useState('');
  const [isNewOpen, setIsNewOpen] = useState(false);
  const [returning, setReturning] = useState<ItemIssue | null>(null);
  const [consuming, setConsuming] = useState<ItemIssue | null>(null);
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
            <table className="w-full text-left border-collapse text-xs min-w-[1120px]">
              <thead>
                <tr className="border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container)] text-[var(--color-on-surface-variant)] font-bold uppercase tracking-wider text-[11px]">
                  <th className="py-3.5 px-4">Issue No. & Date</th>
                  <th className="py-3.5 px-3">Item</th>
                  <th className="py-3.5 px-3">Location → Sub-location</th>
                  <th className="py-3.5 px-3 text-right">Issued</th>
                  <th className="py-3.5 px-3 text-right">Consumed</th>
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
                  const isOpen = expanded.has(iss.id);
                  const outstanding = iss.outstandingQuantity ?? iss.quantity;
                  return (
                  <React.Fragment key={iss.id}>
                  <tr className="hover:bg-[var(--color-surface-container)]/60 transition-colors">
                    <td className="py-3 px-4">
                      <div className="flex items-start gap-1.5">
                        {returns.length > 0 || consumptions.length > 0 ? (
                          <button
                            type="button"
                            onClick={() => toggleExpanded(iss.id)}
                            className="mt-0.5 p-0.5 rounded-md text-[var(--color-on-surface-variant)] hover:bg-[var(--color-surface-container-high)]"
                            title={isOpen ? 'Hide returns & consumption' : 'Show returns & consumption'}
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
                      />
                    </td>
                  </tr>
                  {isOpen && (returns.length > 0 || consumptions.length > 0) && (
                    <tr className="bg-[var(--color-surface-container)]/40">
                      <td colSpan={11} className="px-12 py-3">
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
    </div>
  );
};
