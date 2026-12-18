import React, { useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, ShoppingCart, X } from "lucide-react";
import { Item, Party } from "../../types";
import { SearchableSelect } from "../orders/SearchableSelect";

/** GST slabs (the same fixed slab set every other GST picker carries) */
const GST_SLABS = [0, 5, 12, 18, 28];

/**
 * PURCHASE ON SALE — CONFIGURE MODAL (2026-12-18).
 * The fixed vendor setup the item's every sale order auto-books a purchase
 * GRN against: the vendor party (FK), the fixed purchase rate and the GST
 * slab (§2 — the party is an FK id; its display resolves from the directory).
 * Saving applies the "Enable Purchase on Sale" toggle WITH the config in one
 * write (the server refuses to enable without it), awaited so validation
 * errors reach the form.
 */
export function PurchaseOnSaleConfigureModal({
  item,
  parties,
  onClose,
  onSave,
}: {
  item: Item;
  parties: Party[];
  onClose: () => void;
  /** Awaited save — throws the server's validation message on refusal. */
  onSave: (updates: Partial<Item>) => Promise<void>;
}) {
  const [partyId, setPartyId] = useState<string>(
    item.purchaseOnSalePartyId || parties[0]?.id || "",
  );
  const [rate, setRate] = useState<string>(
    item.purchaseOnSaleRate !== undefined && item.purchaseOnSaleRate !== null
      ? String(item.purchaseOnSaleRate)
      : "",
  );
  const [gstRate, setGstRate] = useState<number>(
    item.purchaseOnSaleGstRate ?? item.taxRateGst ?? 18,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The item's GRN vendor: any active directory party (the modal is reached
  // only from the item profile; internal location parties are already
  // filtered out of the parties stream at the app level).
  const vendorOptions = parties
    .filter((p) => p.isActive)
    .map((p) => ({
      value: p.id,
      label: p.name,
      sub: p.gstin || p.category || undefined,
    }));

  const handleSave = async () => {
    const cleanRate = Number(String(rate).trim());
    if (!partyId) {
      setError("Select the vendor this item purchases from.");
      return;
    }
    if (!String(rate).trim() || !Number.isFinite(cleanRate) || cleanRate < 0) {
      setError("Enter the fixed purchase rate (a number of 0 or more).");
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await onSave({
        purchaseOnSaleEnabled: true,
        purchaseOnSalePartyId: partyId,
        purchaseOnSaleRate: cleanRate,
        purchaseOnSaleGstRate: gstRate,
      });
      onClose();
    } catch (e: any) {
      setError(e?.message || "Could not save the configuration.");
    } finally {
      setSaving(false);
    }
  };

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[var(--color-scrim)]/60 backdrop-blur-xs animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div className="bg-[var(--color-surface-container-lowest)] w-full max-w-xl rounded-[28px] shadow-2xl border border-[var(--color-outline-variant)] overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container)]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl flex items-center justify-center font-bold bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)] shrink-0">
              <ShoppingCart className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-black text-[var(--color-on-surface)] leading-tight">
                Configure Purchase on Sale
              </h2>
              <p className="text-[10px] text-[var(--color-on-surface-variant)] font-medium truncate">
                {item.name} · {item.code}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="p-2 rounded-full hover:bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)] transition-colors"
            title="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body — the fixed GRN setup */}
        <div className="px-6 py-5 space-y-4 overflow-y-auto">
          <div>
            <label className="block text-[10px] font-black uppercase tracking-wider text-[var(--color-on-surface-variant)] mb-1.5">
              Purchase GRN Party (Vendor) *
            </label>
            <div className="w-full bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-xl px-3 py-1.5">
              <SearchableSelect
                value={partyId}
                onChange={(v) => setPartyId(v)}
                placeholder="Type to search vendors..."
                options={
                  vendorOptions.length > 0
                    ? vendorOptions
                    : [
                        {
                          value: "",
                          label: "No parties in the directory",
                          sub: "Add a vendor party in Parties first",
                        },
                      ]
                }
                inputClass="text-sm font-bold"
              />
            </div>
            <p className="text-[9px] text-[var(--color-on-surface-variant)] mt-1 font-medium">
              The party every auto-created GRN of this item books against —
              fixed per item.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[10px] font-black uppercase tracking-wider text-[var(--color-on-surface-variant)] mb-1.5">
                Price (per {item.unit}) *
              </label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[11px] font-black text-[var(--color-on-surface-variant)]">
                  ₹
                </span>
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={rate}
                  onChange={(e) => setRate(e.target.value)}
                  placeholder="0.00"
                  className="w-full pl-7 pr-3 py-2.5 text-sm font-bold bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-xl text-[var(--color-on-surface)] focus:outline-2 focus:outline-[var(--color-primary)] focus:border-transparent"
                />
              </div>
              <p className="text-[9px] text-[var(--color-on-surface-variant)] mt-1 font-medium">
                The fixed rate every GRN line books — not the sale rate.
              </p>
            </div>
            <div>
              <label className="block text-[10px] font-black uppercase tracking-wider text-[var(--color-on-surface-variant)] mb-1.5">
                GST Slab (%)
              </label>
              <div className="w-full bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-xl px-3 py-1.5">
                <SearchableSelect
                  value={String(gstRate)}
                  onChange={(v) => setGstRate(Number(v) || 0)}
                  placeholder="Type to search slabs..."
                  closedDisplay={`${gstRate}%`}
                  options={GST_SLABS.map((slab) => ({
                    value: String(slab),
                    label: `${slab}%`,
                    sub: slab === 0 ? "Exempt / zero-rated" : undefined,
                  }))}
                  inputClass="text-sm font-bold"
                />
              </div>
              <p className="text-[9px] text-[var(--color-on-surface-variant)] mt-1 font-medium">
                {item.taxRateGst ?? 18}% is this item's sale slab — pick the
                vendor's bill slab.
              </p>
            </div>
          </div>

          {error && (
            <div className="px-3.5 py-2.5 rounded-xl bg-[var(--color-error-container)] text-[var(--color-on-error-container)] text-[11px] font-bold">
              {error}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-6 py-4 border-t border-[var(--color-outline-variant)] bg-[var(--color-surface-container)]">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="px-4 py-2.5 rounded-full text-xs font-bold text-[var(--color-on-surface-variant)] hover:bg-[var(--color-surface-container-high)] transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="flex items-center gap-1.5 px-5 py-2.5 rounded-full text-xs font-bold bg-[var(--color-primary)] hover:opacity-90 text-[var(--color-on-primary)] shadow-xs transition-all hover:scale-[1.01] active:scale-[0.99] disabled:opacity-60"
          >
            {saving ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <ShoppingCart className="w-3.5 h-3.5" />
            )}
            {saving ? "Saving…" : "Enable & Save"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
