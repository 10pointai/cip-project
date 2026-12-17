import { Router, Request, Response } from 'express';
import { serverDb } from '../db';
import { authenticateToken, requirePermission, AuthenticatedRequest } from '../middleware/auth';
import {
  resolveInventoryScope,
  filterItemsForScope,
  filterLocationsForScope,
  filterStockAdjustmentsForScope,
  assertLocationsInScope,
  assertScopeCanAdjustAggregate,
  ScopeError,
} from '../services/locationScope';
import { writeItemStockAdjustmentACID } from '../mysql/azureTransactions';
import {
  fetchItemsDirect,
  fetchItemByIdDirect,
  createItemDirect,
  updateItemDirect,
  deleteItemDirect,
  fetchCategoriesDirect,
  fetchUnitsDirect,
  fetchLocationsDirect,
  fetchSubLocationsDirect,
  fetchStockAdjustmentsDirect,
} from '../mysql/operationsService';

export const itemsRouter = Router();

itemsRouter.use(authenticateToken);

// DONE-BY AUDIT (2026-11-21): the acting user comes from the verified
// session; the request body is never trusted for the actor stamp.
const actingUserId = (req: AuthenticatedRequest): string | undefined => req.user?.id;

// GET /api/items — items are scoped to the caller's assigned inventory
// locations (user rule 2026-10-30): items living only in unassigned
// locations are hidden, and item aggregates recompute from allowed rows so
// all client-side stats inherit the scope.
itemsRouter.get('/', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { categoryId, type, q } = req.query;
    const scope = resolveInventoryScope(req.user);
    const items = filterItemsForScope(
      await fetchItemsDirect({
        categoryId: typeof categoryId === 'string' ? categoryId : undefined,
        type: typeof type === 'string' ? type : undefined,
        query: typeof q === 'string' ? q : undefined,
      }),
      scope
    );
    res.json({ success: true, count: items.length, data: items });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// GET /api/items/:id
itemsRouter.get('/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const scope = resolveInventoryScope(req.user);
    const fetched = await fetchItemByIdDirect(req.params.id);
    const items = filterItemsForScope(fetched ? [fetched] : [], scope);
    if (!items[0]) {
      return res.status(404).json({ success: false, error: 'Item not found' });
    }
    res.json({ success: true, data: items[0] });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST /api/items
itemsRouter.post('/', requirePermission('manage_inventory'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const itemData = req.body;
    if (!itemData.name || !itemData.code || !itemData.unit) {
      return res.status(400).json({ success: false, error: 'Name, Code, and Unit are required' });
    }
    // SKU UNIQUENESS (user rule 2026-12-02): the code identifies the catalog
    // row — a case-insensitive duplicate against the items master refuses
    // the create (409) before anything writes.
    const skuDup = (await fetchItemsDirect({})).find(
      (i) => String(i.code || '').toUpperCase() === String(itemData.code).trim().toUpperCase()
    );
    if (skuDup) {
      return res.status(409).json({
        success: false,
        error: `Item code / SKU "${skuDup.code}" is already used by "${skuDup.name}". Pick a different code.`,
      });
    }
    // WRITE SCOPE (user rule 2026-10-30): a restricted user may attach their
    // item ONLY to assigned locations.
    const scope = resolveInventoryScope(req.user);
    try {
      assertLocationsInScope(
        scope,
        (itemData.locations || []).map((l: any) => l.locationId),
        'Cannot create item'
      );
    } catch (err: any) {
      if (err instanceof ScopeError) return res.status(403).json({ success: false, error: err.message });
      throw err;
    }
    const newItem = await createItemDirect(itemData, actingUserId(req));
    res.status(201).json({ success: true, message: 'Item created successfully', data: newItem });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// PUT /api/items/:id
itemsRouter.put('/:id', requirePermission('manage_inventory'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const scope = resolveInventoryScope(req.user);
    // Editing an item whose mapping holds unassigned locations would silently
    // DELETE those rows (updateItemDirect re-syncs the mapping wholesale) —
    // forbid the whole edit for restricted users instead of letting scope
    // outside their remit be mutated.
    if (scope.restricted) {
      const existing = await fetchItemByIdDirect(req.params.id);
      const existingLocIds = (existing?.locations || []).map((l: any) => l.locationId);
      const outOfScope = existingLocIds.filter((id: string) => !id || !scope.allowed.has(id));
      if (outOfScope.length > 0) {
        return res.status(403).json({
          success: false,
          error:
            'Cannot edit this item: it carries stock in locations outside your assigned inventory locations. Contact a Super Administrator.',
        });
      }
    }
    try {
      assertLocationsInScope(
        scope,
        ((req.body.locations || []) as any[]).map((l) => l.locationId),
        'Cannot update item'
      );
    } catch (err: any) {
      if (err instanceof ScopeError) return res.status(403).json({ success: false, error: err.message });
      throw err;
    }
    const updated = await updateItemDirect(req.params.id, req.body, actingUserId(req));
    if (!updated) {
      return res.status(404).json({ success: false, error: 'Item not found' });
    }
    res.json({ success: true, message: 'Item updated successfully', data: updated });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// DELETE /api/items/:id
itemsRouter.delete('/:id', requirePermission('manage_inventory'), async (req: Request, res: Response) => {
  try {
    const success = await deleteItemDirect(req.params.id);
    if (!success) {
      return res.status(404).json({ success: false, error: 'Item not found' });
    }
    res.json({ success: true, message: 'Item deleted successfully' });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST /api/items/:id/adjust-stock - ACID Stock Adjustment with Row Locking
itemsRouter.post('/:id/adjust-stock', requirePermission('manage_inventory'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    // The ACID endpoint mutates the AGGREGATE without touching a mapping row —
    // for a location-restricted user that aggregate is a mix of allowed and
    // unallowed stock, so the flow is forbidden to them (they use the
    // per-location /api/stock-adjustments entry, which validates locationId).
    try {
      assertScopeCanAdjustAggregate(resolveInventoryScope(req.user), 'Cannot adjust stock');
    } catch (err: any) {
      if (err instanceof ScopeError) return res.status(403).json({ success: false, error: err.message });
      throw err;
    }
    const { delta, logType, referenceNumber, notes } = req.body;
    if (delta === undefined || !logType) {
      return res.status(400).json({ success: false, error: 'delta and logType are required' });
    }
    const result = await writeItemStockAdjustmentACID(req.params.id, Number(delta), logType, referenceNumber, notes);
    res.json({
      success: true,
      message: result.message,
      executedOnAzure: result.executedOnAzure,
      data: result.data,
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// --- SUB-RESOURCES: CATEGORIES, UNITS, LOCATIONS ---
export const categoriesRouter = Router();
categoriesRouter.use(authenticateToken);
categoriesRouter.get('/', async (req, res) => {
  try {
    const data = await fetchCategoriesDirect();
    res.json({ success: true, data });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
categoriesRouter.post('/', requirePermission('manage_inventory'), (req: AuthenticatedRequest, res) => {
  try {
    res.status(201).json({ success: true, data: serverDb.createCategory(req.body, actingUserId(req)) });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
categoriesRouter.put('/:id', requirePermission('manage_inventory'), (req: AuthenticatedRequest, res) => {
  try {
    res.json({ success: true, data: serverDb.updateCategory(req.params.id, req.body, actingUserId(req)) });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
categoriesRouter.delete('/:id', requirePermission('manage_inventory'), (req, res) => {
  try {
    res.json({ success: serverDb.deleteCategory(req.params.id) });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export const unitsRouter = Router();
unitsRouter.use(authenticateToken);
unitsRouter.get('/', async (req, res) => {
  try {
    const data = await fetchUnitsDirect();
    res.json({ success: true, data });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
unitsRouter.post('/', requirePermission('manage_inventory'), (req: AuthenticatedRequest, res) => {
  try {
    res.status(201).json({ success: true, data: serverDb.createUnit(req.body, actingUserId(req)) });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
unitsRouter.put('/:id', requirePermission('manage_inventory'), (req: AuthenticatedRequest, res) => {
  try {
    res.json({ success: true, data: serverDb.updateUnit(req.params.id, req.body, actingUserId(req)) });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
unitsRouter.delete('/:id', requirePermission('manage_inventory'), (req, res) => {
  try {
    res.json({ success: serverDb.deleteUnit(req.params.id) });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export const locationsRouter = Router();
locationsRouter.use(authenticateToken);
locationsRouter.get('/', async (req: AuthenticatedRequest, res: Response) => {
  try {
    // READ SCOPE (user rule 2026-10-30): restricted users never see location
    // names outside their assignment (also keeps name leakage out of
    // dropdowns in item forms / adjustment flows).
    const scope = resolveInventoryScope(req.user);
    const data = filterLocationsForScope(await fetchLocationsDirect(), scope);
    res.json({ success: true, data });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
locationsRouter.post('/', requirePermission('manage_inventory'), (req: AuthenticatedRequest, res) => {
  try {
    res.status(201).json({ success: true, data: serverDb.createLocation(req.body, actingUserId(req)) });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
// Restricted users may not edit/delete location masters outside their scope —
// an edit of an unassigned location is as much a breach as reading its data.
locationsRouter.put('/:id', requirePermission('manage_inventory'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const scope = resolveInventoryScope(req.user);
    if (scope.restricted && !scope.allowed.has(req.params.id)) {
      return res.status(403).json({ success: false, error: 'Cannot modify a location outside your assigned inventory locations.' });
    }
    res.json({ success: true, data: serverDb.updateLocation(req.params.id, req.body, actingUserId(req)) });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
locationsRouter.delete('/:id', requirePermission('manage_inventory'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const scope = resolveInventoryScope(req.user);
    if (scope.restricted && !scope.allowed.has(req.params.id)) {
      return res.status(403).json({ success: false, error: 'Cannot delete a location outside your assigned inventory locations.' });
    }
    res.json({ success: serverDb.deleteLocation(req.params.id) });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// SUB-LOCATIONS (2026-12-16) — mounted at /api/sub-locations
// One-level subdivisions of a stock location. Master data only (no stock,
// sale or purchase reads them). Add/edit only — no DELETE route (user
// decision). Restricted users see/manage only the sub-locations of their
// assigned parent locations, mirroring the location master scope.
// ============================================================================
export const subLocationsRouter = Router();
subLocationsRouter.use(authenticateToken);

const subLocationBizStatus = (msg: string) =>
  /required|not found|already|cannot/i.test(msg || '') ? 400 : 500;

subLocationsRouter.get('/', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const scope = resolveInventoryScope(req.user);
    const all = await fetchSubLocationsDirect();
    const data = scope.restricted ? all.filter((s) => scope.allowed.has(s.locationId)) : all;
    res.json({ success: true, data });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
subLocationsRouter.post('/', requirePermission('manage_inventory'), (req: AuthenticatedRequest, res: Response) => {
  try {
    const scope = resolveInventoryScope(req.user);
    if (scope.restricted && !scope.allowed.has(String(req.body?.locationId || ''))) {
      return res.status(403).json({ success: false, error: 'Cannot add a sub-location to a location outside your assigned inventory locations.' });
    }
    const created = serverDb.createSubLocation(req.body || {}, actingUserId(req));
    res.status(201).json({ success: true, data: created });
  } catch (err: any) {
    res.status(subLocationBizStatus(err.message)).json({ success: false, error: err.message });
  }
});
subLocationsRouter.put('/:id', requirePermission('manage_inventory'), (req: AuthenticatedRequest, res: Response) => {
  try {
    const existing = serverDb.getSubLocations().find((s) => s.id === req.params.id);
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Sub-location not found' });
    }
    const scope = resolveInventoryScope(req.user);
    if (scope.restricted && !scope.allowed.has(existing.locationId)) {
      return res.status(403).json({ success: false, error: 'Cannot modify a sub-location outside your assigned inventory locations.' });
    }
    const updated = serverDb.updateSubLocation(req.params.id, req.body || {}, actingUserId(req));
    res.json({ success: true, data: updated });
  } catch (err: any) {
    res.status(subLocationBizStatus(err.message)).json({ success: false, error: err.message });
  }
});

export const stockAdjustmentsRouter = Router();
stockAdjustmentsRouter.use(authenticateToken);
stockAdjustmentsRouter.get('/', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const data = filterStockAdjustmentsForScope(await fetchStockAdjustmentsDirect(), resolveInventoryScope(req.user));
    res.json({ success: true, data });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
stockAdjustmentsRouter.post('/', requirePermission('manage_inventory'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    // WRITE SCOPE (user rule 2026-10-30): per-location adjustments may only
    // target assigned locations.
    try {
      // STOCK TRANSFER (2026-11-17): a transfer touches BOTH its locations —
      // scope must cover From and To.
      assertLocationsInScope(resolveInventoryScope(req.user), [req.body?.locationId, req.body?.toLocationId], 'Cannot record stock adjustment');
    } catch (err: any) {
      if (err instanceof ScopeError) return res.status(403).json({ success: false, error: err.message });
      throw err;
    }
    const adj = serverDb.createStockAdjustment(req.body, actingUserId(req));
    // Include the freshly-stocked item so the client gets an authoritative snapshot
    const item = serverDb.getItemById(adj.itemId) || null;
    res.status(201).json({ success: true, data: adj, item });
  } catch (err: any) {
    // Business-rule errors (transfer validation: missing/identical locations,
    // insufficient source stock) are 400; everything else is a 500.
    res.status(/required|not found|cannot|first\./i.test(err?.message || '') ? 400 : 500)
      .json({ success: false, error: err.message });
  }
});
stockAdjustmentsRouter.delete('/:id', requirePermission('manage_inventory'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const adj = serverDb.getStockAdjustments().find((a) => a.id === req.params.id);
    // WRITE SCOPE (user rule 2026-10-30): no deleting adjustments that revert
    // stock in an unassigned location.
    try {
      // A transfer revert touches both its From/To locations
      assertLocationsInScope(resolveInventoryScope(req.user), [adj?.locationId, adj?.toLocationId], 'Cannot delete stock adjustment');
    } catch (err: any) {
      if (err instanceof ScopeError) return res.status(403).json({ success: false, error: err.message });
      throw err;
    }
    const success = serverDb.deleteStockAdjustment(req.params.id, actingUserId(req));
    if (!success) {
      return res.status(404).json({ success: false, error: 'Stock adjustment not found' });
    }
    // Return the reverted item so the client updates stock immediately
    const item = adj ? serverDb.getItemById(adj.itemId) || null : null;
    res.json({ success: true, message: `Stock adjustment deleted and stock reverted`, item });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
