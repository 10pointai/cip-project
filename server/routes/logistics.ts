import { Router, Request, Response } from 'express';
import { serverDb } from '../db';
import { authenticateToken, requireEitherPermission, requirePermission, AuthenticatedRequest } from '../middleware/auth';
import {
  fetchVehiclesDirect,
  createVehicleDirect,
  fetchDriversDirect,
  createDriverDirect,
  fetchTripSlipsDirect,
  createTripSlipDirect,
  fetchVehicleExpensesDirect,
  createVehicleExpenseDirect,
} from '../mysql/operationsService';

export const logisticsRouter = Router();

logisticsRouter.use(authenticateToken);

// DONE-BY AUDIT (2026-11-21): the acting user comes from the verified
// session; the request body is never trusted for the actor stamp.
const actingUserId = (req: AuthenticatedRequest): string | undefined => req.user?.id;

// --- VEHICLES ---
logisticsRouter.get('/vehicles', async (req, res) => {
  try {
    const data = await fetchVehiclesDirect();
    res.json({ success: true, data });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
logisticsRouter.post('/vehicles', requirePermission('manage_fleet'), async (req: AuthenticatedRequest, res) => {
  try {
    const data = await createVehicleDirect(req.body, actingUserId(req));
    res.status(201).json({ success: true, data });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
logisticsRouter.put('/vehicles/:id', requirePermission('manage_fleet'), (req: AuthenticatedRequest, res) => res.json({ success: true, data: serverDb.updateVehicle(req.params.id, req.body, actingUserId(req)) }));
logisticsRouter.delete('/vehicles/:id', requirePermission('manage_fleet'), (req, res) => res.json({ success: serverDb.deleteVehicle(req.params.id) }));

// --- DRIVERS ---
logisticsRouter.get('/drivers', async (req, res) => {
  try {
    const data = await fetchDriversDirect();
    res.json({ success: true, data });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
logisticsRouter.post('/drivers', requirePermission('manage_fleet'), async (req, res) => {
  try {
    const data = await createDriverDirect(req.body);
    res.status(201).json({ success: true, data });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
logisticsRouter.put('/drivers/:id', requirePermission('manage_fleet'), (req, res) => res.json({ success: true, data: serverDb.updateDriver(req.params.id, req.body) }));
logisticsRouter.delete('/drivers/:id', requirePermission('manage_fleet'), (req, res) => res.json({ success: serverDb.deleteDriver(req.params.id) }));

// --- TRIP SLIPS ---
logisticsRouter.get('/trip-slips', async (req, res) => {
  try {
    const data = await fetchTripSlipsDirect();
    res.json({ success: true, data });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
logisticsRouter.post('/trip-slips', requireEitherPermission('dispatch_trips', 'manage_fleet'), async (req, res) => {
  try {
    const data = await createTripSlipDirect(req.body);
    res.status(201).json({ success: true, data });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
logisticsRouter.put('/trip-slips/:id', requireEitherPermission('dispatch_trips', 'manage_fleet'), (req, res) => res.json({ success: true, data: serverDb.updateTripSlip(req.params.id, req.body) }));
logisticsRouter.delete('/trip-slips/:id', requireEitherPermission('dispatch_trips', 'manage_fleet'), (req, res) => res.json({ success: serverDb.deleteTripSlip(req.params.id) }));

// --- TYRES — RETIRED (2026-11-17) — Tyre Management reads the serial
// register (GET /api/inventory-units) + the vehicle profile Tyre diagram;
// the standalone `/logistics/tyres` CRUD and its MySQL `tyres` table are
// no longer exposed (legacy rows stay in the DB, unwritten).

// --- VEHICLE EXPENSE LOG (generic expense + diesel entries) ---
// Balance stream: every create/edit/delete rebalances the linked cash/bank
// account (the entry list is the balance truth — same contract as
// vehicle_emi_entries). The READ is auth-only, like GET /logistics/vehicles.
logisticsRouter.get('/expenses', async (req, res) => {
  try {
    const data = await fetchVehicleExpensesDirect(req.query.vehicleId ? String(req.query.vehicleId) : undefined);
    res.json({ success: true, count: data.length, data });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
logisticsRouter.post('/expenses', requirePermission('manage_fleet'), async (req: AuthenticatedRequest, res) => {
  try {
    const data = await createVehicleExpenseDirect(req.body, actingUserId(req));
    res.status(201).json({ success: true, data });
  } catch (err: any) {
    // Business-rule errors (missing diesel item/location, insufficient diesel
    // stock, missing global diesel rate) are 400; everything else is a 500.
    res.status(/required|not found|cannot|no diesel item|first\./i.test(err?.message || '') ? 400 : 500)
      .json({ success: false, error: err.message });
  }
});
logisticsRouter.put('/expenses/:id', requirePermission('manage_fleet'), async (req: AuthenticatedRequest, res) => {
  try {
    const data = serverDb.updateVehicleExpenseEntry(req.params.id, req.body, actingUserId(req));
    res.json({ success: true, data });
  } catch (err: any) {
    res.status(/required|not found|cannot|no diesel item|first\./i.test(err?.message || '') ? 400 : 500)
      .json({ success: false, error: err.message });
  }
});
logisticsRouter.delete('/expenses/:id', requirePermission('manage_fleet'), async (req: AuthenticatedRequest, res) => {
  try {
    res.json({ success: serverDb.deleteVehicleExpenseEntry(req.params.id, req.user?.id) });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- VEHICLE EMI ENTRIES (auto cron rows + operator-recorded payments) ---
// Every create/edit/delete rebalances the linked cash/bank account (the
// entry list is the balance truth — see recalculateAccountBalance stream 6).
// The READ is auth-only (like GET /logistics/vehicles) — the header EMI bell
// and dashboard widget consume it for any signed-in operator.
logisticsRouter.get('/emi-entries', async (req, res) => {
  try {
    const data = serverDb.getVehicleEmiEntries(req.query.vehicleId ? String(req.query.vehicleId) : undefined);
    res.json({ success: true, count: data.length, data });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
logisticsRouter.post('/emi-entries', requirePermission('manage_fleet'), async (req: AuthenticatedRequest, res) => {
  try {
    const data = serverDb.addVehicleEmiEntry(req.body, actingUserId(req));
    res.status(201).json({ success: true, data });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
logisticsRouter.put('/emi-entries/:id', requirePermission('manage_fleet'), async (req: AuthenticatedRequest, res) => {
  try {
    const data = serverDb.updateVehicleEmiEntry(req.params.id, req.body, actingUserId(req));
    res.json({ success: true, data });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
logisticsRouter.delete('/emi-entries/:id', requirePermission('manage_fleet'), async (req, res) => {
  try {
    res.json({ success: serverDb.deleteVehicleEmiEntry(req.params.id) });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
