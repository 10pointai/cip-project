import React, { useState, useEffect, useMemo } from 'react';
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Users,
  Loader2,
  CheckCircle2,
  Search,
  Sun,
  Moon,
  X,
} from 'lucide-react';
import { Employee, EmployeeAttendance } from '../../types';
import { api } from '../../services/api';

interface AttendanceInOutViewProps {
  employees: Employee[];
  /** Resolves once the sheet's posts are confirmed by the server */
  onSaveDailyAttendance: (records: Omit<EmployeeAttendance, 'id'>[]) => void | Promise<void>;
  /** Opening an employee from the grid goes to his PROFILE (2026-12-02,
   *  user rule — was the monthly timesheet modal) */
  onOpenEmployeeProfile?: (employeeId: string) => void;
}

type AttendanceShift = 'day' | 'night';

/**
 * ATTENDANCE — REWAMPED (2026-12-02):
 *
 *  LANDING = MONTH GRID (Jibble-style): employees × every day of the month,
 *  TWO rows per employee (Day · Night), each cell colored by that day's
 *  saved status. The month grid is horizontally scrollable with the
 *  employee column pinned; a Total column counts present days. Marking
 *  attendance is NOT the landing screen anymore.
 *
 *  "TAKE ATTENDANCE" opens a dialog (date + Day/Night shift choice) and
 *  only then the daily marking sheet — status dropdown + remarks per
 *  employee, saved for THAT date in THAT shift. In/Out times are RETIRED
 *  from the flow (user directive): new records carry status + notes only.
 *
 *  Records are keyed per (employee, date, SHIFT) — day and night saves
 *  never overwrite each other; wages accrue per calendar day. Clicking an
 *  employee's name opens his employee PROFILE.
 */

const STATUS_OPTIONS: Array<{ value: EmployeeAttendance['status']; label: string }> = [
  { value: 'present', label: 'Present' },
  { value: 'late', label: 'Late' },
  { value: 'early_exit', label: 'Early Exit' },
  { value: 'half_day', label: 'Half Day' },
  { value: 'holiday', label: 'Holiday' },
  { value: 'absent', label: 'Absent' },
];

/** Grid cell letter + tone per status (mirrors the daily dropdown colors). */
const STATUS_CELL: Record<EmployeeAttendance['status'], { letter: string; cls: string }> = {
  present: { letter: 'P', cls: 'bg-[var(--color-success-container)] text-[var(--color-on-success-container)] border-[var(--color-success)]/30' },
  late: { letter: 'L', cls: 'bg-[var(--color-warning-container)] text-[var(--color-on-warning-container)] border-[var(--color-warning)]/30' },
  early_exit: { letter: 'E', cls: 'bg-[var(--color-secondary-container)] text-[var(--color-on-secondary-container)] border-[var(--color-secondary)]/30' },
  half_day: { letter: 'HD', cls: 'bg-[var(--color-tertiary-container)] text-[var(--color-on-tertiary-container)] border-[var(--color-tertiary)]/30' },
  holiday: { letter: 'HO', cls: 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)] border-[var(--color-primary)]/30' },
  absent: { letter: 'A', cls: 'bg-[var(--color-error-container)] text-[var(--color-on-error-container)] border-[var(--color-error)]/30' },
  leave: { letter: 'LV', cls: 'bg-[var(--color-surface-container-highest)] text-[var(--color-on-surface-variant)] border-[var(--color-outline-variant)]' },
};

const SHIFT_LABEL: Record<AttendanceShift, string> = { day: 'Day Shift', night: 'Night Shift' };

// ---------------------------------------------------------------------------
// Editable marking-sheet row state (status + remarks only — times are retired)
// ---------------------------------------------------------------------------
interface DailyRowState {
  status: EmployeeAttendance['status'];
  notes: string;
  /** set from first edit until the save lands — protects the row from re-syncs */
  dirty: boolean;
  // DONE-BY AUDIT (2026-11-21): who MARKED the day (from the saved record)
  markedByName?: string;
}

function daysInMonth(monthKey: string): number {
  const [y, m] = monthKey.split('-').map(Number);
  return new Date(y, m, 0).getDate();
}
function monthDates(monthKey: string): string[] {
  return Array.from({ length: daysInMonth(monthKey) }, (_, i) => `${monthKey}-${String(i + 1).padStart(2, '0')}`);
}
const dowLetter = (ds: string): string => 'SMTWTFS'[new Date(ds).getDay()];
const isSunday = (ds: string): boolean => new Date(ds).getDay() === 0;

export function AttendanceInOutView({
  employees,
  onSaveDailyAttendance,
  onOpenEmployeeProfile,
}: AttendanceInOutViewProps) {
  const today = React.useMemo(() => new Date().toISOString().split('T')[0], []);
  const [viewMode, setViewMode] = useState<'grid' | 'take'>('grid');
  const [searchQuery, setSearchQuery] = useState('');

  // ===== MONTH GRID (landing) ============================================
  const [monthKey, setMonthKey] = useState(today.substring(0, 7));
  const [monthRecords, setMonthRecords] = useState<EmployeeAttendance[]>([]);
  const [isLoadingMonth, setIsLoadingMonth] = useState(false);
  const monthFetchToken = React.useRef(0);

  const loadMonth = React.useCallback((mk: string) => {
    const token = ++monthFetchToken.current;
    setIsLoadingMonth(true);
    const last = String(daysInMonth(mk)).padStart(2, '0');
    api
      .getAttendance({ from: `${mk}-01`, to: `${mk}-${last}` })
      .then((res) => {
        if (token === monthFetchToken.current && res.success) setMonthRecords(res.data || []);
      })
      .catch(() => {
        if (token === monthFetchToken.current) setMonthRecords([]);
      })
      .finally(() => {
        if (token === monthFetchToken.current) setIsLoadingMonth(false);
      });
  }, []);

  useEffect(() => {
    loadMonth(monthKey);
  }, [monthKey, loadMonth]);

  const changeMonth = (delta: number) => {
    const [y, m] = monthKey.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    const next = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    setMonthKey(next);
  };

  const isCurrentMonth = monthKey === today.substring(0, 7);
  const monthLabel = (() => {
    const [y, m] = monthKey.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleString('en-IN', { month: 'long', year: 'numeric' });
  })();

  const filteredEmployees = useMemo(() => {
    if (!searchQuery.trim()) return employees;
    const q = searchQuery.toLowerCase();
    return employees.filter(
      (emp) =>
        emp.name.toLowerCase().includes(q) ||
        emp.phone.toLowerCase().includes(q) ||
        emp.role.toLowerCase().includes(q)
    );
  }, [employees, searchQuery]);

  const dates = useMemo(() => monthDates(monthKey), [monthKey]);

  const findRecord = (empId: string, ds: string, shift: AttendanceShift): EmployeeAttendance | undefined =>
    monthRecords.find((r) => r.employeeId === empId && r.date === ds && (r.shift || 'day') === shift);

  const countPresentDays = (empId: string, shift: AttendanceShift): number =>
    dates.filter((ds) => {
      const r = findRecord(empId, ds, shift);
      return r && ['present', 'late', 'early_exit', 'half_day', 'holiday'].includes(r.status);
    }).length;

  // Employee names open the PROFILE (2026-12-02) — no timesheet modal here.

  // ===== TAKE-ATTENDANCE dialog + marking sheet ==========================
  const [isTakeDialogOpen, setIsTakeDialogOpen] = useState(false);
  const [takeDate, setTakeDate] = useState(today);
  const [takeShift, setTakeShift] = useState<AttendanceShift>('day');

  const [dailySheetState, setDailySheetState] = useState<{ [empId: string]: DailyRowState }>({});
  const [isSheetDirty, setIsSheetDirty] = useState(false);
  const dirtyRowsRef = React.useRef<Set<string>>(new Set());
  const [isSavingSheet, setIsSavingSheet] = useState(false);

  // The TAKE DATE's saved records for the chosen shift (both shifts' rows
  // arrive; the sheet shows only its own shift's)
  const [dayRecords, setDayRecords] = useState<EmployeeAttendance[]>([]);
  const [isLoadingDay, setIsLoadingDay] = useState(false);
  const dayFetchToken = React.useRef(0);
  const loadDay = React.useCallback((date: string) => {
    const token = ++dayFetchToken.current;
    setIsLoadingDay(true);
    api
      .getAttendance({ date })
      .then((res) => {
        if (token === dayFetchToken.current && res.success) setDayRecords(res.data || []);
      })
      .catch(() => {
        if (token === dayFetchToken.current) setDayRecords([]);
      })
      .finally(() => {
        if (token === dayFetchToken.current) setIsLoadingDay(false);
      });
  }, []);

  // Rebuild the marking sheet when the take date / shift / fetched records /
  // roster change — EXCEPT rows with unsaved edits (the dirty protection
  // never wipes what the taker is changing mid-flow).
  useEffect(() => {
    if (viewMode !== 'take') return;
    setDailySheetState((prev) => {
      const newMap: { [empId: string]: DailyRowState } = {};
      employees.forEach((emp) => {
        if (dirtyRowsRef.current.has(emp.id) && prev[emp.id]) {
          newMap[emp.id] = prev[emp.id];
          return;
        }
        const match = dayRecords.find(
          (a) => a.employeeId === emp.id && a.date === takeDate && (a.shift || 'day') === takeShift
        );
        if (match) {
          newMap[emp.id] = {
            status: match.status,
            notes: match.notes || '',
            dirty: false,
            markedByName: (match as any).updatedByName || (match as any).createdByName,
          };
        } else {
          newMap[emp.id] = { status: 'present', notes: '', dirty: false };
        }
      });
      return newMap;
    });
    setIsSheetDirty(false);
  }, [viewMode, takeDate, takeShift, dayRecords, employees]);

  const markRowDirty = (empId: string) => {
    dirtyRowsRef.current.add(empId);
    setIsSheetDirty(true);
  };

  const handleRowStatusChange = (empId: string, status: EmployeeAttendance['status']) => {
    markRowDirty(empId);
    setDailySheetState((prev) => ({ ...prev, [empId]: { ...(prev[empId] || { notes: '', dirty: false }), status } }));
  };

  const handleRowNotesChange = (empId: string, notes: string) => {
    markRowDirty(empId);
    setDailySheetState((prev) => ({ ...prev, [empId]: { ...(prev[empId] || { status: 'present' as const, dirty: false }), notes } }));
  };

  const handleSaveSheet = async () => {
    if (isSavingSheet) return;
    setIsSavingSheet(true);
    try {
      const recordsToSave: Omit<EmployeeAttendance, 'id'>[] = [];
      employees.forEach((emp) => {
        const row = dailySheetState[emp.id];
        if (!row) return;
        recordsToSave.push({
          employeeId: emp.id,
          employeeName: emp.name,
          date: takeDate,
          status: row.status,
          // IN/OUT TIMES RETIRED (2026-12-02): status + remarks only
          shift: takeShift,
          shiftName: SHIFT_LABEL[takeShift],
          notes: row.notes || undefined,
        });
      });
      await onSaveDailyAttendance(recordsToSave);
      dirtyRowsRef.current = new Set();
      setIsSheetDirty(false);
      loadDay(takeDate);
      loadMonth(monthKey);
    } finally {
      setIsSavingSheet(false);
    }
  };

  const proceedToMarking = () => {
    const d = takeDate > today ? today : takeDate;
    setTakeDate(d);
    setIsTakeDialogOpen(false);
    setViewMode('take');
  };

  return (
    <div id="attendance-in-out-container" className="space-y-5">
      {viewMode === 'grid' ? (
        <>
          {/* ===== LANDING — month grid ================================= */}
          <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between p-3 bg-[var(--color-surface-container)] rounded-2xl border border-[var(--color-outline-variant)]">
            <div className="flex items-center gap-2 self-start sm:self-auto">
              <button
                type="button"
                onClick={() => changeMonth(-1)}
                className="p-2 rounded-xl hover:bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)] transition"
                title="Previous Month"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <div className="flex items-center gap-2 min-w-[150px]">
                <Calendar className="w-4 h-4 text-[var(--color-primary)]" />
                <span className="text-sm font-bold text-[var(--color-on-surface)]">{monthLabel}</span>
                {isCurrentMonth && (
                  <span className="px-2 py-0.5 text-[10px] font-black uppercase tracking-wider bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)] rounded-full">
                    This Month
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => changeMonth(1)}
                disabled={monthKey >= today.substring(0, 7)}
                className="p-2 rounded-xl hover:bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)] transition disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent"
                title="Next Month"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
              {isLoadingMonth && <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--color-primary)]" />}
            </div>

            <div className="flex flex-1 items-center gap-2 max-w-sm">
              <Search className="w-4 h-4 text-[var(--color-on-surface-variant)] shrink-0" />
              <input
                type="text"
                placeholder="Search employee by name..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full bg-transparent text-xs text-[var(--color-on-surface)] outline-hidden placeholder:text-[var(--color-on-surface-variant)]"
              />
            </div>

            {/* TAKE ATTENDANCE — the only entry into the marking sheet */}
            <button
              type="button"
              onClick={() => { setTakeDate(today); setTakeShift('day'); setIsTakeDialogOpen(true); }}
              className="flex items-center justify-center gap-1.5 px-4 py-2 bg-[var(--color-primary)] text-[var(--color-on-primary)] font-bold text-xs rounded-xl shadow-xs transition hover:opacity-90"
              title="Pick a date and shift, then mark each employee"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              Take Attendance
            </button>
          </div>

          {/* Legend + hint — ABOVE the grid (2026-12-02) */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-1 text-[10px] text-[var(--color-on-surface-variant)]">
            <span className="font-bold uppercase tracking-wider">Legend:</span>
            {(['present', 'late', 'early_exit', 'half_day', 'holiday', 'absent'] as const).map((s) => (
              <span key={s} className="inline-flex items-center gap-1">
                <span className={`w-4 h-4 rounded border flex items-center justify-center text-[8px] font-black ${STATUS_CELL[s].cls}`}>{STATUS_CELL[s].letter}</span>
                {STATUS_OPTIONS.find((o) => o.value === s)?.label}
              </span>
            ))}
            <span className="inline-flex items-center gap-1">
              <span className="w-4 h-4 rounded border border-dashed border-[var(--color-outline-variant)]/60 bg-[var(--color-surface-container)]/50" />
              Not marked yet
            </span>
            <span>Each employee carries a Day and a Night row — attendance is recorded per shift.</span>
          </div>

          {/* MONTH GRID — employees × days, Day & Night rows each */}
          <div className="bg-[var(--color-surface-container-lowest)] rounded-2xl border border-[var(--color-outline-variant)] overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="border-collapse text-xs">
                <thead>
                  <tr className="bg-[var(--color-surface-container)] text-[var(--color-on-surface-variant)] text-[11px] font-bold uppercase tracking-wider border-b border-[var(--color-outline-variant)]">
                    <th className="sticky left-0 z-20 py-3 px-4 bg-[var(--color-surface-container)] text-left w-[220px] min-w-[220px] max-w-[220px]">Employee</th>
                    {/* Day/Night marker column — pinned beside the employee */}
                    <th className="sticky left-[220px] z-20 py-3 px-1 bg-[var(--color-surface-container)] w-10 min-w-[40px]"></th>
                    {dates.map((ds) => (
                      <th
                        key={ds}
                        title={ds}
                        className={`py-1.5 px-1 text-center min-w-[34px] ${isSunday(ds) ? 'opacity-50' : ''} ${
                          ds === today ? 'bg-[var(--color-primary-container)]/50' : ''
                        }`}
                      >
                        <div className={`text-[9px] font-bold ${ds === today ? 'text-[var(--color-primary)]' : ''}`}>{dowLetter(ds)}</div>
                        <div className={`text-[11px] font-black ${ds === today ? 'text-[var(--color-primary)]' : ''}`}>{parseInt(ds.substring(8), 10)}</div>
                      </th>
                    ))}
                    <th className="py-3 px-3 text-center min-w-[70px]">Days Present</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--color-outline-variant)]/40 text-xs">
                  {filteredEmployees.length === 0 ? (
                    <tr>
                      <td colSpan={dates.length + 2} className="py-12 text-center text-[var(--color-on-surface-variant)]">
                        <Users className="w-8 h-8 mx-auto mb-2 opacity-40" />
                        <p className="font-bold">No employees matched your search</p>
                      </td>
                    </tr>
                  ) : (
                    filteredEmployees.map((emp) =>
                      (['day', 'night'] as const).map((shift) => {
                        const isDayRow = shift === 'day';
                        // EMPLOYEE separator: the night row closes each
                        // employee group — carry the stronger border.
                        // The day/night divider stays the light tbody rule.
                        return (
                          <tr key={`${emp.id}-${shift}`} className={!isDayRow ? 'border-b-2 border-[var(--color-outline-variant)]' : ''}>
                            {/* Employee — pinned; spans BOTH shift rows */}
                            {isDayRow && (
                              <td
                                rowSpan={2}
                                className="sticky left-0 z-10 py-2.5 px-4 bg-[var(--color-surface-container-lowest)] border-r border-[var(--color-outline-variant)] w-[220px] min-w-[220px] max-w-[220px] align-middle"
                              >
                                <div className="flex items-center gap-3">
                                  <div className="w-8 h-8 rounded-full bg-[var(--color-surface-container-high)] text-[var(--color-primary)] font-black flex items-center justify-center text-xs border border-[var(--color-outline-variant)] shrink-0">
                                    {emp.name.split(' ').map((n) => n[0]).join('').substring(0, 2).toUpperCase()}
                                  </div>
                                  <div className="min-w-0">
                                    <button
                                      type="button"
                                      onClick={() => onOpenEmployeeProfile?.(emp.id)}
                                      className="font-bold text-[var(--color-on-surface)] hover:text-[var(--color-primary)] hover:underline transition-colors text-left truncate block max-w-[150px]"
                                      title="Open employee profile"
                                    >
                                      {emp.name}
                                    </button>
                                    <p className="text-[10px] text-[var(--color-on-surface-variant)]">{emp.role}</p>
                                  </div>
                                </div>
                              </td>
                            )}
                            {/* Day/Night symbol — pinned on the row's left,
                                right beside the employee column */}
                            <td
                              className={`sticky left-[220px] z-10 py-1 px-0.5 text-center bg-[var(--color-surface-container-lowest)] ${
                                isDayRow ? 'border-r border-[var(--color-outline-variant)]/25' : ''
                              }`}
                            >
                              {isDayRow ? (
                                <Sun className="w-3.5 h-3.5 mx-auto text-[var(--color-warning)]" title="Day Shift" />
                              ) : (
                                <Moon className="w-3.5 h-3.5 mx-auto text-[var(--color-tertiary)]" title="Night Shift" />
                              )}
                            </td>
                            {/* The date cells */}
                            {dates.map((ds) => {
                              const rec = findRecord(emp.id, ds, shift);
                              const isFuture = ds > today;
                              const st = rec && STATUS_CELL[rec.status];
                              return (
                                <td key={ds} className="py-1 px-0.5 text-center align-middle">
                                  <div
                                    title={`${emp.name} · ${SHIFT_LABEL[shift]} · ${ds}${rec ? ` — ${rec.status.replace('_', ' ')}` : ''}${isFuture ? ' (future)' : ''}`}
                                    className={`mx-auto w-7 h-7 rounded-lg border flex items-center justify-center text-[9px] font-black ${
                                      isFuture
                                        ? 'bg-[var(--color-surface-container)]/40 border-dashed border-[var(--color-outline-variant)]/50 text-[var(--color-outline)]'
                                        : st
                                          ? `${st.cls} cursor-default`
                                          : 'bg-[var(--color-surface-container)]/50 border-dashed border-[var(--color-outline-variant)]/60 text-transparent'
                                    }`}
                                  >
                                    {isFuture ? '·' : st ? st.letter : ''}
                                  </div>
                                </td>
                              );
                            })}
                            {/* Days Present for this shift row */}
                            <td className="py-1.5 px-3 text-center">
                              <span className={`inline-flex px-2.5 py-1 rounded-full text-[11px] font-black ${
                                isDayRow
                                  ? 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)]'
                                  : 'bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)]'
                              }`}>
                                {countPresentDays(emp.id, shift)}
                              </span>
                            </td>
                          </tr>
                        );
                      })
                    )
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      ) : (
        <>
          {/* ===== TAKE MODE — the daily marking sheet =================== */}
          <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between p-3 bg-[var(--color-surface-container)] rounded-2xl border border-[var(--color-outline-variant)]">
            <div className="flex items-center gap-3 self-start sm:self-auto">
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                className="flex items-center gap-1 px-3 py-2 rounded-xl border border-[var(--color-outline-variant)] text-[var(--color-on-surface-variant)] font-bold text-xs hover:bg-[var(--color-surface-container-high)] transition"
                title="Back to the month grid"
              >
                <ChevronLeft className="w-3.5 h-3.5" /> Grid
              </button>
              <div className="flex items-center gap-2">
                <Calendar className="w-4 h-4 text-[var(--color-primary)]" />
                <span className="text-sm font-black text-[var(--color-on-surface)]">
                  {new Date(takeDate).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}
                </span>
                <span className={`px-2.5 py-0.5 text-[10px] font-black uppercase tracking-wider rounded-full inline-flex items-center gap-1 ${
                  takeShift === 'day'
                    ? 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)]'
                    : 'bg-[var(--color-tertiary-container)] text-[var(--color-on-tertiary-container)]'
                }`}>
                  {takeShift === 'day' ? <Sun className="w-3 h-3" /> : <Moon className="w-3 h-3" />}
                  {SHIFT_LABEL[takeShift]}
                </span>
              </div>
              {isLoadingDay && <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--color-primary)]" />}
            </div>

            <button
              type="button"
              onClick={handleSaveSheet}
              disabled={isSavingSheet}
              className={`flex items-center justify-center gap-1.5 px-4 py-2 font-bold text-xs rounded-xl shadow-xs transition ${
                isSheetDirty
                  ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)] animate-pulse'
                  : 'bg-[var(--color-primary)]/80 text-[var(--color-on-primary)] hover:opacity-90'
              } disabled:opacity-60 disabled:cursor-not-allowed`}
            >
              {isSavingSheet ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" /> Saving…
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {isSheetDirty ? 'Save Attendance *' : 'Save Attendance'}
                </>
              )}
            </button>
          </div>

          {/* Daily marking table — status + remarks ONLY (times retired) */}
          <div className="bg-[var(--color-surface-container-lowest)] rounded-2xl border border-[var(--color-outline-variant)] overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[var(--color-surface-container)] text-[var(--color-on-surface-variant)] text-[11px] font-bold uppercase tracking-wider border-b border-[var(--color-outline-variant)]">
                    <th className="py-3 px-4 min-w-[220px]">Employee</th>
                    <th className="py-3 px-4 min-w-[150px]">Status</th>
                    <th className="py-3 px-4 min-w-[240px]">Remarks</th>
                    {/* DONE-BY AUDIT (2026-11-21): acting user resolved from the users master */}
                    <th className="py-3 px-4">Marked By</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--color-outline-variant)]/40 text-xs">
                  {filteredEmployees.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-12 text-center text-[var(--color-on-surface-variant)]">
                        <Users className="w-8 h-8 mx-auto mb-2 opacity-40" />
                        <p className="font-bold">No employees matched your search</p>
                      </td>
                    </tr>
                  ) : (
                    filteredEmployees.map((emp) => {
                      const row = dailySheetState[emp.id] || { status: 'present' as const, notes: '', dirty: false };
                      return (
                        <tr key={emp.id} className="hover:bg-[var(--color-surface-container)]/60 transition">
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-3">
                              <div className="w-8 h-8 rounded-full bg-[var(--color-surface-container-high)] text-[var(--color-primary)] font-black flex items-center justify-center text-xs border border-[var(--color-outline-variant)]">
                                {emp.name.split(' ').map((n) => n[0]).join('').substring(0, 2).toUpperCase()}
                              </div>
                              <div>
                                <span className="font-bold text-[var(--color-on-surface)]">{emp.name}</span>
                                <p className="text-[10px] text-[var(--color-on-surface-variant)]">{emp.role}</p>
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <select
                              value={row.status}
                              onChange={(e) => handleRowStatusChange(emp.id, e.target.value as EmployeeAttendance['status'])}
                              className={`text-[11px] font-bold px-2 py-1 rounded-xl border outline-hidden capitalize ${
                                row.status === 'present'
                                  ? 'bg-[var(--color-success-container)] text-[var(--color-on-success-container)] border-[var(--color-success)]/30'
                                  : row.status === 'late'
                                  ? 'bg-[var(--color-warning-container)] text-[var(--color-on-warning-container)] border-[var(--color-warning)]/30'
                                  : row.status === 'early_exit'
                                  ? 'bg-[var(--color-secondary-container)] text-[var(--color-on-secondary-container)] border-[var(--color-secondary)]/30'
                                  : row.status === 'half_day'
                                  ? 'bg-[var(--color-tertiary-container)] text-[var(--color-on-tertiary-container)] border-[var(--color-tertiary)]/30'
                                  : row.status === 'holiday'
                                  ? 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)] border-[var(--color-primary)]/30'
                                  : 'bg-[var(--color-error-container)] text-[var(--color-on-error-container)] border-[var(--color-error)]/30'
                              }`}
                            >
                              {STATUS_OPTIONS.map((o) => (
                                <option key={o.value} value={o.value}>{o.label}</option>
                              ))}
                            </select>
                          </td>
                          <td className="py-3 px-4">
                            <input
                              type="text"
                              value={row.notes}
                              onChange={(e) => handleRowNotesChange(emp.id, e.target.value)}
                              placeholder="Notes..."
                              className="w-full bg-[var(--color-surface-container)] text-[11px] text-[var(--color-on-surface)] px-2 py-1 rounded-lg border border-[var(--color-outline-variant)] outline-hidden placeholder:text-[var(--color-on-surface-variant)]"
                            />
                          </td>
                          {/* DONE-BY AUDIT (2026-11-21): who marked the day on the saved record */}
                          <td className="py-3 px-4 text-[11px] font-medium text-[var(--color-on-surface)]">
                            {row.markedByName || <span className="text-[var(--color-outline)]">Not marked yet</span>}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <p className="text-[10px] text-[var(--color-on-surface-variant)] px-1">
            Status is the attendance entry — every employee defaults to Present; unmarked employees save as Present too. In/Out times are retired: records carry status and remarks only.
          </p>
        </>
      )}

      {/* ===== TAKE ATTENDANCE dialog — date + shift choice ================ */}
      {isTakeDialogOpen && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-[var(--color-scrim)]/40 backdrop-blur-xs animate-in fade-in duration-200"
          onClick={(e) => { if (e.target === e.currentTarget) setIsTakeDialogOpen(false); }}
        >
          <div className="w-full max-w-sm bg-[var(--color-surface-container-lowest)] rounded-[28px] border border-[var(--color-outline-variant)] shadow-2xl p-6">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-[var(--color-on-surface)]">Take Attendance</h3>
                <p className="text-[11px] text-[var(--color-on-surface-variant)] mt-0.5">Pick the date and the shift you are marking.</p>
              </div>
              <button type="button" onClick={() => setIsTakeDialogOpen(false)} className="p-2 rounded-full hover:bg-[var(--color-surface-container)] transition-colors" aria-label="Close">
                <X className="w-4 h-4 text-[var(--color-on-surface-variant)]" />
              </button>
            </div>

            <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mt-4 mb-1">Date</label>
            <input
              type="date"
              value={takeDate}
              max={today}
              onChange={(e) => { if (e.target.value) setTakeDate(e.target.value); }}
              className="w-full px-4 py-2 bg-[var(--color-surface-container-lowest)] border border-[var(--color-outline-variant)] rounded-2xl text-xs font-medium text-[var(--color-on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
            />

            <label className="block text-xs font-semibold text-[var(--color-on-surface-variant)] mt-4 mb-1">Shift</label>
            <div className="grid grid-cols-2 gap-3">
              {([
                { value: 'day' as const, label: 'Day Shift', hint: 'Marking the day shift', Icon: Sun, activeCls: 'border-[var(--color-primary)] bg-[var(--color-primary-container)]/40 text-[var(--color-on-surface)]' },
                { value: 'night' as const, label: 'Night Shift', hint: 'Marking the night shift', Icon: Moon, activeCls: 'border-[var(--color-tertiary)] bg-[var(--color-tertiary-container)]/40 text-[var(--color-on-surface)]' },
              ]).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setTakeShift(opt.value)}
                  className={`p-3 rounded-2xl border-2 flex flex-col items-center gap-1.5 transition-colors ${
                    takeShift === opt.value ? opt.activeCls : 'border-[var(--color-outline-variant)] text-[var(--color-on-surface-variant)] hover:bg-[var(--color-surface-container)]'
                  }`}
                >
                  <opt.Icon className="w-5 h-5" />
                  <span className="text-xs font-bold">{opt.label}</span>
                  <span className="text-[9px] text-[var(--color-on-surface-variant)]">{opt.hint}</span>
                </button>
              ))}
            </div>

            <div className="flex justify-end gap-2 mt-5">
              <button
                type="button"
                onClick={() => setIsTakeDialogOpen(false)}
                className="px-4 py-2 rounded-full text-xs font-semibold text-[var(--color-on-surface-variant)] hover:bg-[var(--color-surface-container-high)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={proceedToMarking}
                className="px-5 py-2 bg-[var(--color-primary)] text-[var(--color-on-primary)] text-xs font-bold rounded-full shadow-xs hover:opacity-90"
              >
                Proceed
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// SINGLE-EMPLOYEE MONTH GRID (2026-12-02): the employee PROFILE's attendance
// tab — the same visual language as the landing grid (Day & Night rows,
// status cells, Days Present totals, legend on top, month navigation), for
// THIS employee only. Read-only: marking happens from the attendance tab's
// Take Attendance flow.
// ---------------------------------------------------------------------------
export function EmployeeAttendanceMonthGrid({ employee }: { employee: Employee }) {
  const today = React.useMemo(() => new Date().toISOString().split('T')[0], []);
  const [monthKey, setMonthKey] = useState(today.substring(0, 7));
  const [monthRecords, setMonthRecords] = useState<EmployeeAttendance[]>([]);
  const [isLoadingMonth, setIsLoadingMonth] = useState(false);
  const fetchToken = React.useRef(0);

  const loadMonth = React.useCallback((mk: string, empId: string) => {
    if (!empId) return;
    const t = ++fetchToken.current;
    setIsLoadingMonth(true);
    const last = String(daysInMonth(mk)).padStart(2, '0');
    api
      .getAttendance({ employeeId: empId, from: `${mk}-01`, to: `${mk}-${last}` })
      .then((res) => {
        if (t === fetchToken.current && res.success) setMonthRecords(res.data || []);
      })
      .catch(() => { if (t === fetchToken.current) setMonthRecords([]); })
      .finally(() => { if (t === fetchToken.current) setIsLoadingMonth(false); });
  }, []);

  useEffect(() => {
    if (employee?.id) loadMonth(monthKey, employee.id);
  }, [monthKey, employee?.id, loadMonth]);

  const changeMonth = (delta: number) => {
    const [y, m] = monthKey.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    setMonthKey(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  };

  const dates = useMemo(() => monthDates(monthKey), [monthKey]);
  const isCurrentMonth = monthKey === today.substring(0, 7);
  const monthLabel = (() => {
    const [y, m] = monthKey.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleString('en-IN', { month: 'long', year: 'numeric' });
  })();
  const recFor = (ds: string, shift: AttendanceShift) =>
    monthRecords.find((r) => r.date === ds && (r.shift || 'day') === shift);
  const countPresent = (shift: AttendanceShift) =>
    dates.filter((ds) => {
      const r = recFor(ds, shift);
      return r && ['present', 'late', 'early_exit', 'half_day', 'holiday'].includes(r.status);
    }).length;

  return (
    <div className="space-y-3">
      {/* Month navigation + legend */}
      <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between p-3 bg-[var(--color-surface-container)] rounded-2xl border border-[var(--color-outline-variant)]">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => changeMonth(-1)}
            className="p-2 rounded-xl hover:bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)] transition"
            title="Previous Month"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <div className="flex items-center gap-2 min-w-[150px]">
            <Calendar className="w-4 h-4 text-[var(--color-primary)]" />
            <span className="text-sm font-bold text-[var(--color-on-surface)]">{monthLabel}</span>
            {isCurrentMonth && (
              <span className="px-2 py-0.5 text-[10px] font-black uppercase tracking-wider bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)] rounded-full">
                This Month
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => changeMonth(1)}
            disabled={monthKey >= today.substring(0, 7)}
            className="p-2 rounded-xl hover:bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)] transition disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent"
            title="Next Month"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
          {isLoadingMonth && <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--color-primary)]" />}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-[var(--color-on-surface-variant)]">
          {(['present', 'late', 'early_exit', 'half_day', 'holiday', 'absent'] as const).map((s) => (
            <span key={s} className="inline-flex items-center gap-1">
              <span className={`w-4 h-4 rounded border flex items-center justify-center text-[8px] font-black ${STATUS_CELL[s].cls}`}>{STATUS_CELL[s].letter}</span>
              {STATUS_OPTIONS.find((o) => o.value === s)?.label}
            </span>
          ))}
        </div>
      </div>

      {/* The employee's own grid — Day & Night rows, pinned name column */}
      <div className="bg-[var(--color-surface-container-lowest)] rounded-2xl border border-[var(--color-outline-variant)] overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="border-collapse text-xs w-full">
            <thead>
              <tr className="bg-[var(--color-surface-container)] text-[var(--color-on-surface-variant)] text-[11px] font-bold uppercase tracking-wider border-b border-[var(--color-outline-variant)]">
                <th className="sticky left-0 z-20 py-3 px-4 bg-[var(--color-surface-container)] text-left w-[220px] min-w-[220px] max-w-[220px]">Employee</th>
                <th className="sticky left-[220px] z-20 py-3 px-1 bg-[var(--color-surface-container)] w-10 min-w-[40px]"></th>
                {dates.map((ds) => (
                  <th
                    key={ds}
                    title={ds}
                    className={`py-1.5 px-1 text-center min-w-[34px] ${isSunday(ds) ? 'opacity-50' : ''} ${
                      ds === today ? 'bg-[var(--color-primary-container)]/50' : ''
                    }`}
                  >
                    <div className={`text-[9px] font-bold ${ds === today ? 'text-[var(--color-primary)]' : ''}`}>{dowLetter(ds)}</div>
                    <div className={`text-[11px] font-black ${ds === today ? 'text-[var(--color-primary)]' : ''}`}>{parseInt(ds.substring(8), 10)}</div>
                  </th>
                ))}
                <th className="py-3 px-3 text-center min-w-[70px]">Days Present</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-outline-variant)]/40 text-xs">
              {(['day', 'night'] as const).map((shift, si) => (
                <tr key={shift} className={si === 1 ? 'border-b-2 border-[var(--color-outline-variant)]' : ''}>
                  {si === 0 && (
                    <td
                      rowSpan={2}
                      className="sticky left-0 z-10 py-2.5 px-4 bg-[var(--color-surface-container-lowest)] border-r border-[var(--color-outline-variant)] w-[220px] min-w-[220px] max-w-[220px] align-middle"
                    >
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-full bg-[var(--color-surface-container-high)] text-[var(--color-primary)] font-black flex items-center justify-center text-xs border border-[var(--color-outline-variant)] shrink-0">
                          {employee.name.split(' ').map((n) => n[0]).join('').substring(0, 2).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <span className="font-bold text-[var(--color-on-surface)] truncate block max-w-[150px]">{employee.name}</span>
                          <p className="text-[10px] text-[var(--color-on-surface-variant)]">{employee.role}</p>
                        </div>
                      </div>
                    </td>
                  )}
                  <td className={`sticky left-[220px] z-10 py-1 px-0.5 text-center bg-[var(--color-surface-container-lowest)] ${si === 0 ? 'border-r border-[var(--color-outline-variant)]' : ''}`}>
                    {si === 0 ? (
                      <Sun className="w-3.5 h-3.5 mx-auto text-[var(--color-warning)]" title="Day Shift" />
                    ) : (
                      <Moon className="w-3.5 h-3.5 mx-auto text-[var(--color-tertiary)]" title="Night Shift" />
                    )}
                  </td>
                  {dates.map((ds) => {
                    const rec = recFor(ds, shift);
                    const isFuture = ds > today;
                    const st = rec && STATUS_CELL[rec.status];
                    return (
                      <td key={ds} className="py-1 px-0.5 text-center align-middle">
                        <div
                          title={`${SHIFT_LABEL[shift]} · ${ds}${rec ? ` — ${rec.status.replace('_', ' ')}` : ''}`}
                          className={`mx-auto w-7 h-7 rounded-lg border flex items-center justify-center text-[9px] font-black ${
                            isFuture
                              ? 'bg-[var(--color-surface-container)]/40 border-dashed border-[var(--color-outline-variant)]/50 text-[var(--color-outline)]'
                              : st
                                ? `${st.cls} cursor-default`
                                : 'bg-[var(--color-surface-container)]/50 border-dashed border-[var(--color-outline-variant)]/60 text-transparent'
                          }`}
                        >
                          {isFuture ? '·' : st ? st.letter : ''}
                        </div>
                      </td>
                    );
                  })}
                  <td className="py-1.5 px-3 text-center">
                    <span className={`inline-flex px-2.5 py-1 rounded-full text-[11px] font-black ${
                      si === 0
                        ? 'bg-[var(--color-primary-container)] text-[var(--color-on-primary-container)]'
                        : 'bg-[var(--color-surface-container-high)] text-[var(--color-on-surface-variant)]'
                    }`}>
                      {countPresent(shift)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
