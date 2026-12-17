import { Router, Response } from 'express';
import { serverDb } from '../db';
import { authenticateToken, requirePermission, AuthenticatedRequest } from '../middleware/auth';
import { resolveInventoryScope } from '../services/locationScope';
import { fetchIssuesDirect } from '../mysql/operationsService';

// ============================================================================
// ISSUES (2026-12-16) — mounted at /api/issues
// Move product stock OUT of a location into one of its sub-locations (a real
// 'issue_out' ledger row — the location keeps only the remaining stock).
// Issued stock comes back via RETURNS (partial, logged, same location) or is
// MARK CONSUMED (2026-12-17: used up — never returns, books-only record).
// One entry per row; qty locked after issue; there is deliberately no DELETE
// route (user decision). Edit was removed from the UI (2026-12-17); the PUT
// route remains server-side only.
// Gate: manage_inventory (the Issue tab follows the Inventory permission).
// Restricted users only see / issue within their assigned locations.
// ============================================================================
export const issuesRouter = Router();
issuesRouter.use(authenticateToken);

const actingUserId = (req: AuthenticatedRequest): string | undefined => req.user?.id;
const bizStatus = (msg: string) =>
  /row \d+|select|required|must be|not found|not stocked|not a stocked|cannot|does not belong|only .* (in stock|still out)|at least one|more than zero|no longer exists/i.test(msg || '') ? 400 : 500;

issuesRouter.get('/', requirePermission('manage_inventory'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const scope = resolveInventoryScope(req.user);
    const all = await fetchIssuesDirect();
    const data = scope.restricted ? all.filter((i) => scope.allowed.has(i.locationId)) : all;
    res.json({ success: true, count: data.length, data });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/issues — { rows: [{ itemId, locationId, subLocationId, quantity, date, notes? }] }
issuesRouter.post('/', requirePermission('manage_inventory'), (req: AuthenticatedRequest, res: Response) => {
  try {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    const scope = resolveInventoryScope(req.user);
    if (scope.restricted && rows.some((r: any) => !scope.allowed.has(String(r?.locationId || '')))) {
      return res.status(403).json({ success: false, error: 'Cannot issue stock from a location outside your assigned inventory locations.' });
    }
    const created = serverDb.createIssues(rows, actingUserId(req));
    res.status(201).json({ success: true, data: created });
  } catch (err: any) {
    res.status(bizStatus(err.message)).json({ success: false, error: err.message });
  }
});

// PUT /api/issues/:id — sub-location (same location) / date / notes only
issuesRouter.put('/:id', requirePermission('manage_inventory'), (req: AuthenticatedRequest, res: Response) => {
  try {
    const existing = serverDb.getIssues().find((i) => i.id === req.params.id);
    if (!existing) return res.status(404).json({ success: false, error: 'Issue not found' });
    const scope = resolveInventoryScope(req.user);
    if (scope.restricted && !scope.allowed.has(existing.locationId)) {
      return res.status(403).json({ success: false, error: 'Cannot modify an issue outside your assigned inventory locations.' });
    }
    const updated = serverDb.updateIssue(req.params.id, req.body || {}, actingUserId(req));
    res.json({ success: true, data: updated });
  } catch (err: any) {
    res.status(bizStatus(err.message)).json({ success: false, error: err.message });
  }
});

// POST /api/issues/:id/returns — { quantity, date, notes? }: bring issued
// stock back into the issue's location (any qty up to the outstanding).
issuesRouter.post('/:id/returns', requirePermission('manage_inventory'), (req: AuthenticatedRequest, res: Response) => {
  try {
    const existing = serverDb.getIssues().find((i) => i.id === req.params.id);
    if (!existing) return res.status(404).json({ success: false, error: 'Issue not found' });
    const scope = resolveInventoryScope(req.user);
    if (scope.restricted && !scope.allowed.has(existing.locationId)) {
      return res.status(403).json({ success: false, error: 'Cannot return stock to a location outside your assigned inventory locations.' });
    }
    const updated = serverDb.returnIssue(req.params.id, req.body || {}, actingUserId(req));
    res.status(201).json({ success: true, data: updated });
  } catch (err: any) {
    res.status(bizStatus(err.message)).json({ success: false, error: err.message });
  }
});

// POST /api/issues/:id/consume — { quantity, date, notes? } (2026-12-17):
// MARK CONSUMED — issued stock that was USED UP (diesel burned in a generator,
// …). The consumed qty leaves the outstanding balance forever and can never
// be returned. Books-only record: the location kept its 'issue_out' at issue
// time, so no further ledger row posts and no stock changes.
issuesRouter.post('/:id/consume', requirePermission('manage_inventory'), (req: AuthenticatedRequest, res: Response) => {
  try {
    const existing = serverDb.getIssues().find((i) => i.id === req.params.id);
    if (!existing) return res.status(404).json({ success: false, error: 'Issue not found' });
    const scope = resolveInventoryScope(req.user);
    if (scope.restricted && !scope.allowed.has(existing.locationId)) {
      return res.status(403).json({ success: false, error: 'Cannot mark consumption on an issue outside your assigned inventory locations.' });
    }
    const updated = serverDb.consumeIssue(req.params.id, req.body || {}, actingUserId(req));
    res.status(201).json({ success: true, data: updated });
  } catch (err: any) {
    res.status(bizStatus(err.message)).json({ success: false, error: err.message });
  }
});
