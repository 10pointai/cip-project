import React, { useState } from 'react';
import { X, Warehouse, MapPin, Plus, Edit2, Check, AlertCircle, Lock, ChevronDown, ChevronRight, CornerDownRight } from 'lucide-react';
import { ItemLocation, ItemSubLocation, Item } from '../../types';
import { cloudStore as localDb } from '../../services/cloudStore';

interface LocationManagerModalProps {
  locations: ItemLocation[];
  /** Sub-locations (2026-12-16) — one level under each location; managed
   *  here only (add/edit, no delete). Nothing else in the app reads them. */
  subLocations?: ItemSubLocation[];
  items: Item[];
  onClose: () => void;
  onSelectLocation?: (locationName: string) => void;
}

const subInputCls =
  'w-full px-3 py-1.5 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-full text-xs font-medium text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]';

/**
 * SUB-LOCATIONS PANEL (2026-12-16): the expandable section under one location
 * row — lists its sub-locations and adds/edits them inline (Name + Code).
 * Saves await the server so its duplicate checks surface here as errors.
 */
const SubLocationsPanel: React.FC<{ location: ItemLocation; subLocations: ItemSubLocation[] }> = ({
  location,
  subLocations,
}) => {
  // 'new' = the add form is open; an id = that row is being edited inline
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const open = (target: 'new' | ItemSubLocation) => {
    setEditing(target === 'new' ? 'new' : target.id);
    setName(target === 'new' ? '' : target.name);
    setCode(target === 'new' ? '' : target.code || '');
    setError('');
  };
  const close = () => {
    setEditing(null);
    setError('');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    const cleanCode = code.trim().toUpperCase();
    if (!cleanName) {
      setError('Sub-location name is required.');
      return;
    }
    // Client-side mirror of the server rule: unique name/code WITHIN the parent
    const siblings = subLocations.filter((s) => s.id !== editing);
    if (siblings.some((s) => s.name.trim().toLowerCase() === cleanName.toLowerCase())) {
      setError(`A sub-location named "${cleanName}" already exists under ${location.name}.`);
      return;
    }
    if (cleanCode && siblings.some((s) => (s.code || '').toUpperCase() === cleanCode)) {
      setError(`Sub-location code "${cleanCode}" is already used under ${location.name}.`);
      return;
    }
    setBusy(true);
    try {
      if (editing === 'new') {
        await localDb.addSubLocation({ locationId: location.id, name: cleanName, code: cleanCode || undefined });
      } else if (editing) {
        // '' clears the code server-side
        await localDb.updateSubLocation(editing, { name: cleanName, code: cleanCode });
      }
      close();
    } catch (err: any) {
      setError(err?.message || 'Failed to save sub-location.');
    } finally {
      setBusy(false);
    }
  };

  const form = (
    <form onSubmit={handleSave} className="p-3 bg-[var(--color-surface-container)] rounded-xl border border-[var(--color-primary)]/40 space-y-2">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div>
          <label className="block text-[11px] font-semibold text-[var(--color-on-surface-variant)] mb-1">Sub-location Name *</label>
          <input
            type="text"
            autoFocus
            placeholder="e.g. Bay 1 or Compartment A"
            value={name}
            onChange={(e) => { setName(e.target.value); setError(''); }}
            className={subInputCls}
            required
          />
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-[var(--color-on-surface-variant)] mb-1">Code / Identifier</label>
          <input
            type="text"
            placeholder="e.g. BAY-1"
            value={code}
            onChange={(e) => { setCode(e.target.value); setError(''); }}
            className={subInputCls}
          />
        </div>
      </div>
      {error && (
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--color-error)]">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={close}
          disabled={busy}
          className="px-4 py-1.5 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container-high)] font-medium text-xs rounded-full transition-colors disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={busy}
          className="px-4 py-1.5 bg-[var(--color-primary)] text-[var(--color-on-primary)] rounded-full text-xs font-bold hover:opacity-95 transition-colors shadow-xs disabled:opacity-50"
        >
          {busy ? 'Saving…' : editing === 'new' ? 'Add Sub-location' : 'Save Changes'}
        </button>
      </div>
    </form>
  );

  return (
    <div className="mt-2 ml-6 pl-4 border-l-2 border-[var(--color-outline-variant)] space-y-2 animate-in fade-in duration-150">
      {subLocations.length === 0 && editing !== 'new' && (
        <p className="text-[11px] text-[var(--color-on-surface-variant)] italic">No sub-locations under {location.name} yet.</p>
      )}
      {subLocations.map((sub) =>
        editing === sub.id ? (
          <React.Fragment key={sub.id}>{form}</React.Fragment>
        ) : (
          <div
            key={sub.id}
            className="px-3 py-2 bg-[var(--color-surface-container-lowest)] hover:bg-[var(--color-surface-container)] rounded-xl border border-[var(--color-outline-variant)] flex items-center justify-between transition-all"
          >
            <div className="flex items-center gap-2 min-w-0">
              <CornerDownRight className="w-3.5 h-3.5 text-[var(--color-outline)] shrink-0" />
              <span className="text-xs font-semibold text-[var(--color-on-surface)] truncate">{sub.name}</span>
              {sub.code && (
                <span className="px-2 py-0.5 bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)] text-[10px] font-extrabold rounded-md uppercase shrink-0">
                  {sub.code}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => open(sub)}
              disabled={editing !== null}
              className="p-1.5 text-[var(--color-on-surface-variant)] hover:text-[var(--color-primary)] hover:bg-[var(--color-primary-container)] rounded-lg transition-colors disabled:opacity-40"
              title="Edit Sub-location"
            >
              <Edit2 className="w-3.5 h-3.5" />
            </button>
          </div>
        )
      )}
      {editing === 'new' ? (
        form
      ) : (
        <button
          type="button"
          onClick={() => open('new')}
          disabled={editing !== null}
          className="flex items-center gap-1.5 px-3 py-1 text-[var(--color-primary)] hover:bg-[var(--color-primary-container)] rounded-full text-[11px] font-bold transition-colors disabled:opacity-40"
        >
          <Plus className="w-3.5 h-3.5" />
          Add Sub-location
        </button>
      )}
    </div>
  );
};

export const LocationManagerModal: React.FC<LocationManagerModalProps> = ({
  locations,
  subLocations = [],
  items,
  onClose,
  onSelectLocation,
}) => {
  // Locations whose sub-locations panel is expanded
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const toggleExpanded = (id: string) =>
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [type, setType] = useState<'silo' | 'tank' | 'stockpile' | 'warehouse' | 'bin' | 'yard' | 'other'>('warehouse');
  const [capacity, setCapacity] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState('');
  const [isAddingNew, setIsAddingNew] = useState(false);

  const startEdit = (loc: ItemLocation) => {
    setEditingId(loc.id);
    setName(loc.name);
    setCode(loc.code || '');
    setType(loc.type || 'warehouse');
    setCapacity(loc.capacity || '');
    setDescription(loc.description || '');
    setIsAddingNew(false);
    setError('');
  };

  const startAdd = () => {
    setEditingId(null);
    setName('');
    setCode('');
    setType('warehouse');
    setCapacity('');
    setDescription('');
    setIsAddingNew(true);
    setError('');
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Location name is required.');
      return;
    }

    const cleanCode = code.trim().toUpperCase();

    // Check code duplication if code provided
    if (cleanCode) {
      const duplicate = locations.find(
        (l) => l.code && l.code.toUpperCase() === cleanCode && (isAddingNew || l.id !== editingId)
      );
      if (duplicate) {
        setError(`Location code "${cleanCode}" already exists.`);
        return;
      }
    }

    try {
      if (isAddingNew) {
        const newLoc = localDb.addLocation({
          name: name.trim(),
          code: cleanCode || undefined,
          type,
          capacity: capacity.trim() || undefined,
          description: description.trim() || undefined,
          isStandard: false,
        });
        if (onSelectLocation) {
          onSelectLocation(newLoc.name);
        }
        setIsAddingNew(false);
      } else if (editingId) {
        localDb.updateLocation(editingId, {
          name: name.trim(),
          code: cleanCode || undefined,
          type,
          capacity: capacity.trim() || undefined,
          description: description.trim() || undefined,
        });
        setEditingId(null);
      }
      setName('');
      setCode('');
      setCapacity('');
      setDescription('');
      setError('');
    } catch (err: any) {
      setError(err.message || 'Failed to save location.');
    }
  };

  // Shared field markup — the create form (top) and the INLINE edit row use
  // the same inputs, so an edit morphs the row in place (save/cancel restores
  // the normal container).
  const locationFields = (
    <>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mb-1">
            Location Name *
          </label>
          <input
            type="text"
            placeholder="e.g. Silo Tower C or Yard Bay 3"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setError('');
            }}
            className="w-full px-4 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-full text-xs font-medium text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
            required
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mb-1">
            Code / Identifier
          </label>
          <input
            type="text"
            placeholder="e.g. SILO-C"
            value={code}
            onChange={(e) => {
              setCode(e.target.value);
              setError('');
            }}
            className="w-full px-4 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-full text-xs font-medium text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mb-1">
            Storage Type
          </label>
          <select
            value={type}
            onChange={(e: any) => setType(e.target.value)}
            className="w-full px-4 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-full text-xs font-medium text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
          >
            <option value="silo">Silo (Hot Mix / Binder)</option>
            <option value="tank">Tank (Liquid Bitumen / Fuel)</option>
            <option value="stockpile">Stockpile (Aggregate / Sand)</option>
            <option value="warehouse">Warehouse (Spares / Additives)</option>
            <option value="bin">Feeder Bin</option>
            <option value="yard">Open Yard</option>
            <option value="other">Other Facility</option>
          </select>
        </div>

        <div>
          <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mb-1">
            Capacity Limit (e.g. 250 MT / 50 KL)
          </label>
          <input
            type="text"
            placeholder="e.g. 250 MT"
            value={capacity}
            onChange={(e) => setCapacity(e.target.value)}
            className="w-full px-4 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-full text-xs font-medium text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
          />
        </div>
      </div>

      <div>
        <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mb-1">
          Description & Specifications
        </label>
        <input
          type="text"
          placeholder="e.g. Insulated temperature-controlled hot mix discharge silo"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className="w-full px-4 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-full text-xs font-medium text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
        />
      </div>
    </>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[var(--color-scrim)]/60 backdrop-blur-xs animate-in fade-in duration-200"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="bg-[var(--color-surface-container-lowest)] w-full max-w-2xl rounded-[28px] shadow-2xl border border-[var(--color-outline-variant)] overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container)]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-[var(--color-primary-container)] text-[var(--color-primary)] flex items-center justify-center font-bold">
              <Warehouse className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-extrabold text-[var(--color-on-surface)]">Manage Stockyard & Plant Locations</h2>
              <p className="text-xs text-[var(--color-on-surface-variant)]">Configure silos, liquid bitumen tanks, aggregate stockpiles, and warehouse bays</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-[var(--color-outline)] hover:text-[var(--color-on-surface)] rounded-full hover:bg-[var(--color-surface-container-high)] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 overflow-y-auto space-y-6">
          {error && (
            <div className="flex items-center gap-2 p-3 bg-[var(--color-error-container)] border border-[var(--color-error)] text-[var(--color-on-error-container)] text-xs rounded-2xl font-medium">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* CREATE form (stays at the top) — only for creation. EDIT opens
              INLINE: the edited location's row morphs into the form in place. */}
          {isAddingNew && (
            <form onSubmit={handleSave} className="p-4 bg-[var(--color-surface-container)] rounded-2xl border border-[var(--color-outline-variant)] space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold text-[var(--color-on-surface)] uppercase tracking-wider flex items-center gap-2">
                  <MapPin className="w-4 h-4 text-[var(--color-primary)]" />
                  Add New Storage Location
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    setIsAddingNew(false);
                    setEditingId(null);
                    setError('');
                  }}
                  className="text-xs text-[var(--color-on-surface-variant)] hover:text-[var(--color-on-surface)] font-medium"
                >
                  Cancel
                </button>
              </div>

              {locationFields}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="submit"
                  className="px-5 py-2 bg-[var(--color-primary)] text-[var(--color-on-primary)] rounded-full text-xs font-bold hover:opacity-95 transition-colors shadow-sm"
                >
                  Save Location
                </button>
              </div>
            </form>
          )}

          {/* List Header & Add Button */}
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-[var(--color-on-surface-variant)] uppercase tracking-wider">
              Active Plant Locations ({locations.length})
            </h3>
            {!isAddingNew && (
              <button
                type="button"
                onClick={startAdd}
                className="flex items-center gap-1.5 px-3.5 py-1.5 bg-[var(--color-primary)] text-[var(--color-on-primary)] rounded-full text-xs font-bold hover:opacity-95 transition-colors shadow-xs"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Location
              </button>
            )}
          </div>

          {/* Locations Table/Cards */}
          <div className="space-y-2">
            {locations.map((loc) => {
              const linkedCount = items.filter(
                (i) => i.stockLocation && i.stockLocation.toLowerCase() === loc.name.toLowerCase()
              ).length;

              // INLINE EDIT — the edited location's container IS the form:
              // save/cancel re-renders the normal row container here.
              if (editingId === loc.id) {
                return (
                  <form
                    key={loc.id}
                    onSubmit={handleSave}
                    className="p-4 bg-[var(--color-surface-container)] rounded-2xl border border-[var(--color-primary)]/40 space-y-3 animate-in fade-in duration-150"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-xs font-bold text-[var(--color-on-surface)] uppercase tracking-wider flex items-center gap-2 min-w-0">
                        <MapPin className="w-3.5 h-3.5 text-[var(--color-primary)] shrink-0" />
                        <span className="truncate">Edit — {loc.name}</span>
                      </h3>
                    </div>
                    {locationFields}
                    <div className="flex justify-end gap-4 pt-2">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(null);
                          setError('');
                        }}
                        className="px-5 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container-high)] font-medium text-xs rounded-full transition-colors"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="px-5 py-2 bg-[var(--color-primary)] text-[var(--color-on-primary)] rounded-full text-xs font-bold hover:opacity-95 transition-colors shadow-xs"
                      >
                        Save Changes
                      </button>
                    </div>
                  </form>
                );
              }

              const locSubs = subLocations.filter((s) => s.locationId === loc.id);
              const isExpanded = expandedIds.has(loc.id);
              return (
                <div key={loc.id}>
                <div
                  className="p-4 bg-[var(--color-surface-container-lowest)] hover:bg-[var(--color-surface-container)] rounded-2xl border border-[var(--color-outline-variant)] flex items-center justify-between transition-all"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-xl bg-[var(--color-primary-container)] text-[var(--color-primary)] flex items-center justify-center font-bold shrink-0">
                      <Warehouse className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-[var(--color-on-surface)]">{loc.name}</span>
                        {loc.code && (
                          <span className="px-2 py-0.5 bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)] text-[10px] font-extrabold rounded-md uppercase">
                            {loc.code}
                          </span>
                        )}
                        {loc.isStandard && (
                          <span className="px-2 py-0.5 bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)] text-[10px] font-semibold rounded-md">
                            Default
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-3 mt-1 text-[11px] text-[var(--color-on-surface-variant)]">
                        {loc.type && <span className="capitalize font-medium">Type: {loc.type}</span>}
                        {loc.capacity && <span className="font-semibold text-[var(--color-primary)]">Capacity: {loc.capacity}</span>}
                        <span>{linkedCount} item(s) mapped</span>
                      </div>
                      {loc.description && <p className="text-[11px] text-[var(--color-outline)] mt-0.5">{loc.description}</p>}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => toggleExpanded(loc.id)}
                      className="flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold text-[var(--color-on-surface-variant)] hover:text-[var(--color-primary)] hover:bg-[var(--color-primary-container)] rounded-xl transition-colors"
                      title={isExpanded ? 'Hide sub-locations' : 'Show sub-locations'}
                      aria-expanded={isExpanded}
                    >
                      {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                      Sub-locations ({locSubs.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => startEdit(loc)}
                      className="p-2 text-[var(--color-on-surface-variant)] hover:text-[var(--color-primary)] hover:bg-[var(--color-primary-container)] rounded-xl transition-colors"
                      title="Edit Location"
                    >
                      <Edit2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                {isExpanded && <SubLocationsPanel location={loc} subLocations={locSubs} />}
                </div>
              );
            })}
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-3 border-t border-[var(--color-outline-variant)] bg-[var(--color-surface-container)] flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] text-[var(--color-on-surface)] rounded-full text-xs font-bold hover:bg-[var(--color-surface-container)] transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
