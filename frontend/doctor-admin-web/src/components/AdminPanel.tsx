import { useEffect, useMemo, useRef, useState } from 'react';
import { useAdminData } from '../hooks/useAdminData';
import type { Appointment, Patient } from '../types';
import { formatDate } from '../utils/format';
import { normalizeAppointmentStatus } from '../utils/status';
import apiClient from '../utils/apiClient';
import { printInvoice } from '../utils/invoicePrint';
import AdminBookingModal from './AdminBookingModal';
import ClinicHoursSettings from './ClinicHoursSettings';
import EHRModal from './EHRModal';
import PatientManagement from './PatientManagement';
import { EmptyState, LoadingState } from './ListControls';

type View = 'queue' | 'accounts' | 'inventory' | 'billing' | 'settings';
type AcctTab = 'doctors' | 'admins' | 'patients';

export default function AdminPanel() {
  const {
    users, patients, appointments, inventory, invoices, doctorsCatalog,
    hasMore, loadingMore, loading, error, setError, load, loadMore,
    createInventoryItem, updateInventoryItem,
    toggleUserActive, createStaff, updateAppointment, createInvoice, updateInvoiceStatus,
    refreshAppointmentsQuiet,
  } = useAdminData();

  const [view, setView] = useState<View>('queue');
  const [queueFilter, setQueueFilter] = useState<'pending' | 'today' | 'all'>('pending');
  const [queueQuery, setQueueQuery] = useState('');
  const [acctTab, setAcctTab] = useState<AcctTab>('doctors');
  const [acctQuery, setAcctQuery] = useState('');
  const [lowOnly, setLowOnly] = useState(false);
  const [invQuery, setInvQuery] = useState('');
  const [busy, setBusy] = useState('');

  // per-appointment message draft (notes → visible to patient in mobile app)
  const [msgDrafts, setMsgDrafts] = useState<Record<number, string>>({});
  // staff form
  const [staff, setStaff] = useState({ name: '', email: '', password: '', role: 'doctor' as 'doctor' | 'admin' });
  // inventory add (reorder threshold is automatic — not asked)
  const [newItem, setNewItem] = useState({ name: '', stock: '', unit: 'strips', mrp: '', expiry: '', category: '' });
  // restock picker
  const [restockQuery, setRestockQuery] = useState('');
  const [restockId, setRestockId] = useState<number | null>(null);
  const [restockQty, setRestockQty] = useState('10');
  // billing picker
  const [billQuery, setBillQuery] = useState('');
  const [selectedBillPatient, setSelectedBillPatient] = useState<{
    patient_id: number;
    name: string;
    patient_code?: string | null;
    mobile?: string | null;
  } | null>(null);
  const [billResults, setBillResults] = useState<Patient[]>([]);
  const billSearchSeq = useRef(0);
  const [billApptId, setBillApptId] = useState('');
  const [billLines, setBillLines] = useState<Array<{ medicine_name: string; quantity: string; mrp: string; unit?: string }>>([
    { medicine_name: '', quantity: '1', mrp: '', unit: 'pcs' },
  ]);
  const [linePick, setLinePick] = useState<number | null>(null);
  const [docFee, setDocFee] = useState('');
  const errorRef = useRef<HTMLParagraphElement | null>(null);

  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [error]);

  useEffect(() => {
    const q = billQuery.trim();
    if (!q || selectedBillPatient) {
      return;
    }
    const seq = ++billSearchSeq.current;
    const timer = setTimeout(async () => {
      try {
        const res = await apiClient.get<Patient[]>('/patients', {
          params: { q, limit: 10, reveal: 'contact' },
        });
        if (seq === billSearchSeq.current) {
          setBillResults(Array.isArray(res.data) ? res.data : []);
        }
      } catch {
        if (seq === billSearchSeq.current) setBillResults([]);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [billQuery, selectedBillPatient]);
  // walk-in booking + EHR viewer + action feedback
  const [bookingPatient, setBookingPatient] = useState<Patient | null>(null);
  const [ehrPatient, setEhrPatient] = useState<Patient | null>(null);
  const [notice, setNotice] = useState('');

  const UNIT_OPTIONS = ['strips', 'tablets', 'bottles', 'pcs', 'tubes', 'vials'];

  useEffect(() => {
    load();
  }, [load]);

  // Live queue: silently check for new bookings every 10s while the queue
  // is open. No spinners, no reload flash — only actual changes surface,
  // announced by a "new requests" pill. Paused when the tab is hidden.
  const [lastSync, setLastSync] = useState<Date | null>(null);
  const [newIds, setNewIds] = useState<number[]>([]);
  const knownIds = useRef<Set<number>>(new Set());
  useEffect(() => {
    if (view !== 'queue') return;
    let stopped = false;
    const quietCheck = async () => {
      if (document.hidden || stopped) return;
      try {
        const hadBaseline = knownIds.current.size > 0;
        const fresh = await refreshAppointmentsQuiet();
        if (stopped) return;
        const unseen = fresh.filter((a) => !knownIds.current.has(a.id)).map((a) => a.id);
        for (const a of fresh) knownIds.current.add(a.id);
        if (hadBaseline && unseen.length > 0) {
          setNewIds((prev) => [...prev, ...unseen.filter((id) => !prev.includes(id))]);
        }
        setLastSync(new Date());
      } catch {
        // Silent: next tick retries.
      }
    };
    // Sync once on open, then poll. State writes happen after the await, so
    // they never cascade synchronously from the effect body.
    void quietCheck();
    const id = setInterval(quietCheck, 10000);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [view, refreshAppointmentsQuiet]);

  const ACCEPT_DEFAULT =
    'Your request is accepted. Please be at the clinic 10 minutes before your scheduled time.';
  const DECLINE_DEFAULT =
    'Your visit request could not be accommodated at this time. Please contact the clinic for another slot.';

  const messageFor = (appointment: Appointment) =>
    msgDrafts[appointment.id] ??
    (typeof appointment.notes === 'string' && appointment.notes ? appointment.notes : '');

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setBusy('');
    }
  };

  const todayStr = new Date().toDateString();
  const pendingCount = appointments.filter((a) => a.status === 'pending').length;
  const todayCount = appointments.filter((a) => {
    const s = String(a.scheduled_at_effective ?? a.scheduled_at ?? '');
    return s && new Date(s).toDateString() === todayStr;
  }).length;
  const lowStock = inventory.filter((i) => i.stock <= i.reorder_level);

  const queue = useMemo(() => {
    const q = queueQuery.trim().toLowerCase();
    return appointments
      .filter((a) => {
        if (queueFilter === 'pending' && a.status !== 'pending') return false;
        if (queueFilter === 'today') {
          const s = String(a.scheduled_at_effective ?? a.scheduled_at ?? '');
          if (!s || new Date(s).toDateString() !== todayStr) return false;
        }
        if (!q) return true;
        return [String(a.patient_name ?? ''), String(a.patient_code ?? ''), String(a.id), String(a.mobile ?? '')]
          .join(' ').toLowerCase().includes(q);
      })
      .sort((x, y) => {
        const px = x.status === 'pending' ? 0 : 1;
        const py = y.status === 'pending' ? 0 : 1;
        if (px !== py) return px - py;
        return +new Date(String(y.scheduled_at_effective ?? y.scheduled_at ?? 0)) - +new Date(String(x.scheduled_at_effective ?? x.scheduled_at ?? 0));
      });
  }, [appointments, queueFilter, queueQuery, todayStr]);

  const doctors = users.filter((u) => u.role === 'doctor');
  const admins = users.filter((u) => u.role === 'admin');
  const acctRows = useMemo(() => {
    const q = acctQuery.trim().toLowerCase();
    if (acctTab === 'patients') {
      return patients.filter((p) => !q || [p.name, p.email, p.patient_code, p.mobile].join(' ').toLowerCase().includes(q));
    }
    const list = acctTab === 'doctors' ? doctors : admins;
    return list.filter((u) => !q || [u.name, u.email].join(' ').toLowerCase().includes(q));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [acctTab, acctQuery, users, patients]);

  const invRows = useMemo(() => {
    const q = invQuery.trim().toLowerCase();
    return inventory.filter((i) => {
      if (lowOnly && i.stock > i.reorder_level) return false;
      return !q || `${i.name} ${i.unit}`.toLowerCase().includes(q);
    });
  }, [inventory, invQuery, lowOnly]);

  const billPatientId = selectedBillPatient?.patient_id ?? null;
  const billPatient = selectedBillPatient;
  const billMatches = useMemo(() => {
    const q = billQuery.trim();
    if (!q || selectedBillPatient) return [];
    if (billResults.length > 0) return billResults.slice(0, 8);
    const ql = q.toLowerCase();
    return patients
      .filter((p) => [p.name, p.patient_code, p.mobile, p.email].join(' ').toLowerCase().includes(ql))
      .slice(0, 6);
  }, [billQuery, billResults, patients, selectedBillPatient]);
  const patientAppts = useMemo(
    () => (billPatientId ? appointments.filter((a) => Number(a.patient_id) === billPatientId) : []),
    [appointments, billPatientId],
  );
  const billTotal = useMemo(() => {
    let cents = 0;
    for (const l of billLines) cents += Math.round((Number(l.mrp) || 0) * 100) * (Number(l.quantity) || 0);
    return (cents / 100).toFixed(2);
  }, [billLines]);

  const billGrand = useMemo(() => {
    const feeCents = Math.round((Number(docFee) || 0) * 100);
    const medCents = Math.round(Number(billTotal) * 100);
    return ((medCents + feeCents) / 100).toFixed(2);
  }, [billTotal, docFee]);

  return (
    <div className="adminShell">
      <aside className="adminSide" aria-label="Admin navigation">
        <div className="adminBrand">
          <strong>Hepziba Admin</strong>
          <span>Chest Clinic · Nagercoil</span>
        </div>
        <nav className="adminNav">
          <button className={`adminNavBtn ${view === 'queue' ? 'active' : ''}`} onClick={() => setView('queue')}>
            Queue {pendingCount > 0 && <span className="count">{pendingCount}</span>}
          </button>
          <button className={`adminNavBtn ${view === 'accounts' ? 'active' : ''}`} onClick={() => setView('accounts')}>Accounts</button>
          <button className={`adminNavBtn ${view === 'inventory' ? 'active' : ''}`} onClick={() => setView('inventory')}>
            Inventory {lowStock.length > 0 && <span className="count">{lowStock.length}</span>}
          </button>
          <button className={`adminNavBtn ${view === 'billing' ? 'active' : ''}`} onClick={() => setView('billing')}>Billing</button>
          <button className={`adminNavBtn ${view === 'settings' ? 'active' : ''}`} onClick={() => setView('settings')}>Hours</button>
        </nav>
        <button className="ghostBtn" style={{ marginTop: 12 }} onClick={load} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh data'}
        </button>
      </aside>

      <div className="adminMain">
        {error && <p ref={errorRef} className="errorText" role="alert">{error}</p>}
        {loading && <LoadingState message="Loading clinic data…" />}

        {!loading && view === 'queue' && (
          <>
            <div className="kpiRow">
              <div className="kpi warn"><span>Needs decision</span><strong>{pendingCount}</strong></div>
              <div className="kpi"><span>Today</span><strong>{todayCount}</strong></div>
              <div className="kpi"><span>Total appts</span><strong>{appointments.length}</strong></div>
              <div className="kpi"><span>Patients</span><strong>{patients.length}</strong></div>
            </div>

            <section className="card" aria-label="Appointment queue">
              <div className="sectionTop">
                <div>
                  <h2>Appointment queue {queueFilter === 'pending' && pendingCount > 0 && <span className="liveDot" title="Watching for new bookings">● Live</span>}</h2>
                  <p className="muted">
                    New mobile bookings appear here on their own.
                    {lastSync ? ` Last checked ${lastSync.toLocaleTimeString()}.` : ''}
                  </p>
                </div>
                {newIds.length > 0 && (
                  <button
                    className="newPill"
                    onClick={() => {
                      setNewIds([]);
                      setQueueFilter('pending');
                      setQueueQuery('');
                    }}
                    title="Show new requests"
                  >
                    {newIds.length} new request{newIds.length === 1 ? '' : 's'} ↓
                  </button>
                )}
              </div>
              <div className="listToolbar">
                <div className="segRow" role="tablist" aria-label="Queue filter">
                  {(['pending', 'today', 'all'] as const).map((f) => (
                    <button key={f} role="tab" aria-selected={queueFilter === f}
                      className={`segBtn ${queueFilter === f ? 'active' : ''}`} onClick={() => setQueueFilter(f)}>
                      {f[0].toUpperCase() + f.slice(1)}
                    </button>
                  ))}
                </div>
                <label className="searchField">
                  <input placeholder="Search name, code, mobile…" value={queueQuery} onChange={(e) => setQueueQuery(e.target.value)} aria-label="Search queue" />
                </label>
              </div>

              {queue.length === 0 ? (
                <EmptyState message={appointments.length === 0 ? 'No appointments yet — patient bookings from the mobile app will appear here.' : 'Queue is clear.'} />
              ) : (
                <>
                  {queue.map((a) => (
                    <article key={a.id} className={`queueCard ${a.status === 'pending' ? 'urgent' : ''} ${newIds.includes(a.id) ? 'fresh' : ''}`}>
                      <div className="queueTop">
                        <div>
                          <p className="queueName">
                            {String(a.patient_name ?? 'Patient')} <span className="muted">#{a.id}</span>{' '}
                            {newIds.includes(a.id) && <span className="freshTag">New</span>}
                          </p>
                          <p className="queueSub">
                            {a.patient_code ? `${String(a.patient_code)} · ` : ''}
                            {a.mobile ? `${String(a.mobile)} · ` : ''}
                            {formatDate(String(a.scheduled_at_effective ?? a.scheduled_at ?? ''))}
                            {a.token_number ? ` · Token ${String(a.token_number)}` : ''}
                            {a.doctor_name ? ` · Dr. ${String(a.doctor_name).replace(/^Dr\.?\s*/i, '')}` : ''}
                          </p>
                          {a.reason ? <p className="queueSub">Reason: {String(a.reason)}</p> : null}
                          {typeof a.notes === 'string' && a.notes ? (
                            <div className="queueNote" aria-label="Visit note">
                              <span className="queueNoteTag">Note</span>
                              <p>{a.notes}</p>
                            </div>
                          ) : null}
                        </div>
                        <span style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-end' }}>
                          <span className={`pill status ${normalizeAppointmentStatus(a.status)}`}>{normalizeAppointmentStatus(a.status)}</span>
                          {(() => {
                            const s = String(a.scheduled_at_effective ?? a.scheduled_at ?? '');
                            return s && new Date(s).toDateString() === todayStr ? (
                              <span className="pill status confirmed">Today</span>
                            ) : null;
                          })()}
                        </span>
                      </div>
                      <div className="queueActions">
                        {a.status === 'pending' && (
                          <>
                            <button className="acceptBtn" disabled={!!busy}
                              onClick={() => {
                                setNewIds((prev) => prev.filter((id) => id !== a.id));
                                const note = messageFor(a).trim() || ACCEPT_DEFAULT;
                                run(`accept-${a.id}`, () => updateAppointment(a.id, { status: 'confirmed', notes: note }));
                              }}>
                              Accept
                            </button>
                            <button className="declineBtn" disabled={!!busy}
                              onClick={() => {
                                setNewIds((prev) => prev.filter((id) => id !== a.id));
                                const note = messageFor(a).trim() || DECLINE_DEFAULT;
                                run(`decline-${a.id}`, () => updateAppointment(a.id, { status: 'cancelled', notes: note }));
                              }}>
                              Decline
                            </button>
                          </>
                        )}
                        {a.status === 'confirmed' && (
                          <button className="doneBtn" disabled={!!busy}
                            onClick={() => {
                              setNewIds((prev) => prev.filter((id) => id !== a.id));
                              run(`done-${a.id}`, () => updateAppointment(a.id, { status: 'done' }));
                            }}>
                            Mark done
                          </button>
                        )}
                        {(a.status === 'pending' || a.status === 'confirmed') && doctorsCatalog.length > 0 && (
                          <select
                            className="proSelect"
                            aria-label={`Assign doctor for appointment ${a.id}`}
                            disabled={!!busy}
                            value={a.doctor_id ? String(a.doctor_id) : ''}
                            onChange={(e) => {
                              const nextDocId = Number(e.target.value);
                              if (!nextDocId || nextDocId === Number(a.doctor_id)) return;
                              run(`doc-${a.id}`, () => updateAppointment(a.id, { doctor_id: nextDocId }));
                            }}
                          >
                            <option value="" disabled>Assign doctor…</option>
                            {doctorsCatalog.map((d) => (
                              <option key={d.doctor_id} value={d.doctor_id}>
                                {d.name}{d.specialty ? ` (${d.specialty})` : ''}
                              </option>
                            ))}
                          </select>
                        )}
                        {Number(a.patient_id) > 0 && (
                          <button className="ghostBtn" disabled={!!busy}
                            onClick={() => setEhrPatient({
                              id: Number(a.patient_id),
                              name: String(a.patient_name ?? 'Patient'),
                              patient_code: typeof a.patient_code === 'string' ? a.patient_code : undefined,
                              mobile: typeof a.mobile === 'string' ? a.mobile : undefined,
                            })}>
                            Record
                          </button>
                        )}
                      </div>
                      <textarea className="msgBox" rows={2} placeholder="Message to patient (saved as visit note, visible in their app)…"
                        value={messageFor(a)}
                        onChange={(e) => setMsgDrafts((p) => ({ ...p, [a.id]: e.target.value }))} aria-label={`Message for appointment ${a.id}`} />
                      <div className="queueActions">
                        <button className="ghostBtn" disabled={!!busy}
                          onClick={() => run(`msg-${a.id}`, () => updateAppointment(a.id, { notes: messageFor(a) }))}>
                          {busy === `msg-${a.id}` ? 'Sending…' : 'Send message'}
                        </button>
                      </div>
                    </article>
                  ))}
                  {hasMore.appointments && (
                    <div style={{ marginTop: 12, textAlign: 'center' }}>
                      <button
                        type="button"
                        className="ghostBtn"
                        onClick={() => void loadMore('appointments')}
                        disabled={loadingMore !== null}
                      >
                        {loadingMore === 'appointments' ? 'Loading more…' : 'Load more appointments'}
                      </button>
                    </div>
                  )}
                </>
              )}
            </section>
          </>
        )}

        {!loading && view === 'accounts' && (
          <section className="card" aria-label="Accounts">
            <h2>Accounts</h2>
            <p className="muted">Doctors and admins sign in here. Patients are read-only.</p>
            <div className="listToolbar">
              <div className="segRow" role="tablist" aria-label="Account type">
                {(['doctors', 'admins', 'patients'] as AcctTab[]).map((t) => (
                  <button key={t} role="tab" aria-selected={acctTab === t}
                    className={`segBtn ${acctTab === t ? 'active' : ''}`} onClick={() => setAcctTab(t)}>
                    {t[0].toUpperCase() + t.slice(1)} ({t === 'doctors' ? doctors.length : t === 'admins' ? admins.length : patients.length})
                  </button>
                ))}
              </div>
              <label className="searchField">
                <input placeholder={acctTab === 'patients' ? 'Search name, code, mobile…' : 'Search name, email…'}
                  value={acctQuery} onChange={(e) => setAcctQuery(e.target.value)} aria-label="Search accounts" />
              </label>
            </div>

            {acctTab !== 'patients' && (
              <div className="formRow" style={{ marginBottom: 14 }}>
                <input placeholder="Full name" aria-label="Staff name" value={staff.name} onChange={(e) => setStaff((p) => ({ ...p, name: e.target.value }))} />
                <input placeholder="Work email" type="email" aria-label="Staff email" value={staff.email} onChange={(e) => setStaff((p) => ({ ...p, email: e.target.value }))} />
                <input placeholder="Password (min 8)" type="password" aria-label="Staff password" value={staff.password} onChange={(e) => setStaff((p) => ({ ...p, password: e.target.value }))} />
                <label className="fieldLabel">Role
                  <select className="proSelect" aria-label="Staff role" value={staff.role} onChange={(e) => setStaff((p) => ({ ...p, role: e.target.value as 'doctor' | 'admin' }))}>
                    <option value="doctor">Doctor</option>
                    <option value="admin">Admin</option>
                  </select>
                </label>
                <button className="primaryBtn" disabled={busy === 'staff-create'}
                  onClick={() => run('staff-create', async () => {
                    if (!staff.name.trim() || !staff.email.trim() || staff.password.length < 8) throw new Error('Name, valid email and 8+ character password required.');
                    await createStaff({ name: staff.name.trim(), email: staff.email.trim().toLowerCase(), password: staff.password, role: staff.role });
                    setStaff({ name: '', email: '', password: '', role: 'doctor' });
                    setAcctTab(staff.role === 'admin' ? 'admins' : 'doctors');
                  })}>
                  {busy === 'staff-create' ? 'Creating…' : `Create ${staff.role}`}
                </button>
              </div>
            )}

            {acctTab === 'patients' ? (
              <PatientManagement
                onSelectPatientForBilling={(p) => {
                  const pid = p.patient_id ?? p.id;
                  setView('billing');
                  setSelectedBillPatient(pid ? { patient_id: pid, name: p.name, patient_code: p.patient_code, mobile: p.mobile } : null);
                  setBillQuery('');
                  setBillApptId('');
                  setNotice('');
                }}
                onSelectPatientForAppointment={(p) => setBookingPatient(p)}
                onViewEHR={(p) => setEhrPatient(p)}
              />
            ) : (
              <>
                {acctRows.length === 0 ? (
                  <EmptyState message="No accounts in this group in the loaded batch." />
                ) : (
                  (acctRows as Array<Record<string, unknown>>).map((r, idx) => {
                    const u = r as unknown as { id: number; name: string; email?: string; role: string; active?: boolean };
                    return (
                      <div key={u.id ?? idx} className="acctRow">
                        <div className="who">
                          <strong>{u.name}<span className={`roleTag ${u.role}`}>{u.role}</span></strong>
                          <span>{u.email}{u.active === false ? ' · deactivated' : ''}</span>
                        </div>
                        <button className="ghostBtn" disabled={!!busy}
                          onClick={() => run(`u-${u.id}`, () => toggleUserActive(u.id, !(u.active !== false)))}>
                          {u.active === false ? 'Reactivate' : 'Deactivate'}
                        </button>
                      </div>
                    );
                  })
                )}
                {hasMore.users && (
                  <div style={{ marginTop: 12, textAlign: 'center' }}>
                    <button
                      type="button"
                      className="ghostBtn"
                      onClick={() => void loadMore('users')}
                      disabled={loadingMore !== null}
                    >
                      {loadingMore === 'users' ? 'Loading more…' : 'Load more accounts'}
                    </button>
                  </div>
                )}
              </>
            )}
          </section>
        )}

        {!loading && view === 'inventory' && (
          <>
            <div className="kpiRow">
              <div className="kpi"><span>Items</span><strong>{inventory.length}</strong></div>
              <div className="kpi warn"><span>Low stock</span><strong>{lowStock.length}</strong></div>
            </div>
            <section className="card" aria-label="Restock">
              <h3>Restock</h3>
              <p className="muted">Pick an item, enter the received quantity — stock goes up immediately.</p>
              <div style={{ marginTop: 10 }}>
                {restockId ? (
                  <p>
                    <span className="chosenChip">
                      {inventory.find((i) => i.id === restockId)?.name ?? 'Item'}
                      <button onClick={() => { setRestockId(null); setRestockQuery(''); }}>change</button>
                    </span>
                  </p>
                ) : (
                  <label className="fieldLabel">Item
                    <input placeholder="Type medicine name…" value={restockQuery}
                      onChange={(e) => setRestockQuery(e.target.value)} aria-label="Find item to restock" />
                  </label>
                )}
                {!restockId && restockQuery.trim() && (
                  <div className="pickList" role="listbox" aria-label="Matching stock">
                    {inventory
                      .filter((i) => `${i.name}`.toLowerCase().includes(restockQuery.trim().toLowerCase()))
                      .slice(0, 6)
                      .map((i) => (
                        <button key={i.id} className="pickItem" role="option" aria-selected="false"
                          onClick={() => { setRestockId(i.id); setRestockQuery(''); }}>
                          <span className="pickCheck">✓</span>
                          <span><span className="pickMain">{i.name}</span><br /><span className="pickSub">have {i.stock} {i.unit}</span></span>
                        </button>
                      ))}
                  </div>
                )}
                <div className="formRow" style={{ marginTop: 10 }}>
                  <input placeholder="Qty received" aria-label="Restock quantity" inputMode="numeric"
                    value={restockQty} onChange={(e) => setRestockQty(e.target.value)} />
                  <button className="primaryBtn" disabled={busy === 'restock' || !restockId}
                    onClick={() => run('restock', async () => {
                      const q = Number(restockQty);
                      if (!restockId || !Number.isInteger(q) || q < 1) throw new Error('Pick an item and enter a quantity of 1 or more.');
                      await updateInventoryItem(restockId, { restock: q });
                      setRestockId(null); setRestockQuery(''); setRestockQty('10');
                    })}>
                    {busy === 'restock' ? 'Restocking…' : 'Restock'}
                  </button>
                </div>
              </div>
            </section>
            <section className="card" aria-label="Inventory">
              <div className="sectionTop">
                <div>
                  <h2>Stock on hand</h2>
                  <p className="muted">Tap − / + for quick counts. Selling on an invoice reduces stock automatically.</p>
                </div>
              </div>
              <div className="listToolbar">
                <label className="searchField">
                  <input placeholder="Search items…" value={invQuery} onChange={(e) => setInvQuery(e.target.value)} aria-label="Search inventory" />
                </label>
                <label className="checkRow"><input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} /> Low only</label>
              </div>
              {invRows.length === 0 ? (
                <EmptyState message={inventory.length === 0 ? 'No items yet — add the first one below.' : 'No items match.'} />
              ) : (
                <>
                  {invRows.map((i) => (
                    <div key={i.id} className="acctRow">
                      <div className="who">
                        <strong>{i.name} {i.stock <= i.reorder_level && <span className="pill status cancelled">Low</span>}</strong>
                        <span>
                          {i.unit}{i.mrp ? ` · ₹${String(i.mrp)}` : ''}{i.expiry_date ? ` · exp ${String(i.expiry_date).slice(0, 7)}` : ''}
                        </span>
                      </div>
                      <div className="stepper" aria-label={`${i.name} stock`}>
                        <button disabled={!!busy || i.stock <= 0} aria-label="Decrease stock"
                          onClick={() => run(`inv-${i.id}-dec`, () => updateInventoryItem(i.id, { stock: Math.max(0, i.stock - 1) }))}>−</button>
                        <strong>{i.stock}</strong>
                        <button disabled={!!busy} aria-label="Increase stock"
                          onClick={() => run(`inv-${i.id}-inc`, () => updateInventoryItem(i.id, { restock: 1 }))}>+</button>
                      </div>
                    </div>
                  ))}
                  {hasMore.inventory && (
                    <div style={{ marginTop: 12, textAlign: 'center' }}>
                      <button
                        type="button"
                        className="ghostBtn"
                        onClick={() => void loadMore('inventory')}
                        disabled={loadingMore !== null}
                      >
                        {loadingMore === 'inventory' ? 'Loading more…' : 'Load more inventory'}
                      </button>
                    </div>
                  )}
                </>
              )}
            </section>
            <section className="card" aria-label="Add item">
              <h3>Add item</h3>
              <div className="formRow">
                <input placeholder="Name (e.g. Dolo 650)" aria-label="Item name" value={newItem.name} onChange={(e) => setNewItem((p) => ({ ...p, name: e.target.value }))} />
                <input placeholder="Opening stock" aria-label="Opening stock" inputMode="numeric" value={newItem.stock} onChange={(e) => setNewItem((p) => ({ ...p, stock: e.target.value }))} />
                <label className="fieldLabel">Unit
                  <select className="proSelect" aria-label="Unit" value={newItem.unit} onChange={(e) => setNewItem((p) => ({ ...p, unit: e.target.value }))}>
                    {UNIT_OPTIONS.map((u) => (<option key={u} value={u}>{u}</option>))}
                  </select>
                </label>
                <input placeholder="MRP ₹" aria-label="MRP" inputMode="decimal" value={newItem.mrp} onChange={(e) => setNewItem((p) => ({ ...p, mrp: e.target.value }))} />
                <input type="date" aria-label="Expiry date" value={newItem.expiry} onChange={(e) => setNewItem((p) => ({ ...p, expiry: e.target.value }))} />
                <button className="primaryBtn" disabled={busy === 'inv-add'}
                  onClick={() => run('inv-add', async () => {
                    if (!newItem.name.trim()) throw new Error('Item needs a name.');
                    const rawStock = newItem.stock.trim();
                    const parsedStock = rawStock === '' ? 0 : Number(rawStock);
                    if (!Number.isInteger(parsedStock) || parsedStock < 0) {
                      throw new Error('Opening stock must be a whole number (0 or more).');
                    }
                    await createInventoryItem({
                      name: newItem.name.trim(),
                      stock: parsedStock,
                      unit: newItem.unit,
                      mrp: newItem.mrp.trim() || undefined,
                      expiry_date: newItem.expiry || undefined,
                    });
                    setNewItem({ name: '', stock: '', unit: 'strips', mrp: '', expiry: '', category: '' });
                  })}>
                  {busy === 'inv-add' ? 'Adding…' : 'Add'}
                </button>
              </div>
            </section>
          </>
        )}

        {!loading && view === 'billing' && (
          <section className="card" aria-label="Billing">
            <h2>Billing</h2>
            <p className="muted">Search and pick the patient — no manual ids. Invoices issued: {invoices.length}.</p>
            <div style={{ marginTop: 12 }}>
              <label>Patient
                <input placeholder="Type name, code (HEP-XXXXX) or mobile…" value={billPatient ? `${billPatient.name ?? ''} · ${billPatient.patient_code ?? ''}` : billQuery}
                  onChange={(e) => { setBillQuery(e.target.value); setSelectedBillPatient(null); }} aria-label="Find patient" />
              </label>
              {!billPatientId && billMatches.length > 0 && (
                <div className="pickList" role="listbox" aria-label="Matching patients">
                  {billMatches.map((p) => {
                    const pid = Number((p as Patient & { patient_id?: number; id?: number }).patient_id ?? (p as { id?: number }).id) || 0;
                    const pName = String(p.name ?? '');
                    const pCode = typeof p.patient_code === 'string' ? p.patient_code : null;
                    const pMobile = typeof p.mobile === 'string' ? p.mobile : null;
                    return (
                      <button key={pid || Number(p.user_id) || pName} className="pickItem" role="option" aria-selected="false"
                        onClick={() => {
                          if (!pid) return;
                          setSelectedBillPatient({ patient_id: pid, name: pName, patient_code: pCode, mobile: pMobile });
                          setBillQuery('');
                          setBillApptId('');
                        }}>
                        <span className="pickCheck">✓</span>
                        <span>
                          <span className="pickMain">{pName}</span><br />
                          <span className="pickSub">{pCode ?? 'no code'} · {pMobile ?? 'no mobile'} · chart #{pid || '—'}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
              {billPatient && (
                <p style={{ marginTop: 8 }}>
                  <span className="chosenChip">
                    {billPatient.name} · {billPatient.patient_code}
                    <button onClick={() => setSelectedBillPatient(null)}>change</button>
                  </span>
                </p>
              )}
              <label className="fieldLabel" style={{ marginTop: 8 }}>Visit (optional)
                <select className="proSelect" value={billApptId} onChange={(e) => setBillApptId(e.target.value)} aria-label="Appointment">
                  <option value="">Walk-in / no visit</option>
                  {patientAppts.map((a) => (
                    <option key={a.id} value={a.id}>#{a.id} · {formatDate(String(a.scheduled_at_effective ?? a.scheduled_at ?? ''))} · {normalizeAppointmentStatus(a.status)}</option>
                  ))}
                </select>
              </label>
            </div>
            <div style={{ marginTop: 12 }}>
              {billLines.map((l, idx) => {
                const stockOf = (name: string) => {
                  const m = inventory.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
                  return m ? m.stock : null;
                };
                const have = stockOf(l.medicine_name);
                const picking = linePick === idx;
                const lq = (l as { _q?: string })._q ?? l.medicine_name;
                const matches = picking && lq.trim()
                  ? inventory.filter((x) => x.name.toLowerCase().includes(lq.trim().toLowerCase())).slice(0, 6)
                  : [];
                return (
                  <div key={idx} style={{ marginBottom: 10 }}>
                    <div className="formRow">
                      <div style={{ flex: '2 1 200px' }}>
                        <input placeholder="Medicine — type to pick from stock" aria-label={`Line ${idx + 1} medicine`}
                          value={l.medicine_name}
                          onChange={(e) => {
                            const v = e.target.value;
                            setBillLines((p) => p.map((r, i) => (i === idx ? { ...r, medicine_name: v, _q: v } as typeof r & { _q?: string } : r)));
                            setLinePick(idx);
                          }}
                          onFocus={() => setLinePick(idx)} />
                        {have !== null && (
                          <span className={`stockTag ${have === 0 ? 'out' : have <= 5 ? '' : 'ok'}`} style={{ marginTop: 4, display: 'inline-block' }}>
                            {have === 0 ? 'out of stock' : `in stock: ${have}`}
                          </span>
                        )}
                      </div>
                      <input placeholder="Qty" aria-label={`Line ${idx + 1} qty`} inputMode="numeric" value={l.quantity} style={{ maxWidth: 80 }}
                        onChange={(e) => setBillLines((p) => p.map((r, i) => (i === idx ? { ...r, quantity: e.target.value } : r)))} />
                      <input placeholder="MRP ₹" aria-label={`Line ${idx + 1} mrp`} inputMode="decimal" value={l.mrp} style={{ maxWidth: 110 }}
                        onChange={(e) => setBillLines((p) => p.map((r, i) => (i === idx ? { ...r, mrp: e.target.value } : r)))} />
                      <button className="ghostBtn" disabled={billLines.length === 1}
                        onClick={() => { setBillLines((p) => p.filter((_, i) => i !== idx)); setLinePick(null); }}>Remove</button>
                    </div>
                    {picking && matches.length > 0 && (
                      <div className="pickList" role="listbox" aria-label="Matching stock">
                        {matches.map((m) => {
                          const isSel = m.name.toLowerCase() === l.medicine_name.trim().toLowerCase();
                          return (
                            <button key={m.id} className={`pickItem ${isSel ? 'selected' : ''}`} role="option" aria-selected={isSel}
                              onClick={() => {
                                setBillLines((p) => p.map((r, i) => (i === idx
                                  ? { ...r, medicine_name: m.name, mrp: m.mrp ? String(m.mrp) : r.mrp, unit: m.unit || 'pcs' }
                                  : r)));
                                setLinePick(null);
                              }}>
                              <span className="pickCheck">✓</span>
                              <span>
                                <span className="pickMain">{m.name}</span><br />
                                <span className="pickSub">
                                  {m.mrp ? `₹${String(m.mrp)} · ` : ''}{m.stock} {m.unit} in stock
                                  {Number(l.quantity) > m.stock ? ' — not enough!' : ''}
                                </span>
                              </span>
                              <span className={`stockTag ${m.stock === 0 ? 'out' : 'ok'}`} style={{ marginLeft: 'auto' }}>
                                {m.stock === 0 ? 'out' : `${m.stock} left`}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
              <div className="formRow">
                <button className="ghostBtn" onClick={() => setBillLines((p) => [...p, { medicine_name: '', quantity: '1', mrp: '', unit: 'pcs' }])}>+ Add line</button>
                <label className="fieldLabel">Doctor charge ₹
                  <input placeholder="e.g. 300" aria-label="Doctor charge" inputMode="decimal" value={docFee}
                    onChange={(e) => setDocFee(e.target.value)} style={{ maxWidth: 110 }} />
                </label>
                <span className="muted">Medicines ₹{billTotal} + Doctor ₹{(Number(docFee) || 0).toFixed(2)} = <strong>₹{billGrand}</strong></span>
                <button className="primaryBtn" disabled={busy === 'bill-create' || !billPatientId}
                  onClick={() => run('bill-create', async () => {
                    if (!billPatient) throw new Error('Pick a patient from the search list first.');
                    const items = billLines.map((l, idx) => {
                      const qty = Number(l.quantity);
                      if (!l.medicine_name.trim() || !l.mrp.trim()) {
                        throw new Error(`Line ${idx + 1} needs a medicine name and MRP.`);
                      }
                      if (!Number.isInteger(qty) || qty < 1) {
                        throw new Error(`Line ${idx + 1} quantity must be a whole number of 1 or more.`);
                      }
                      const mrpNum = Number(l.mrp);
                      if (!Number.isFinite(mrpNum) || mrpNum < 0) {
                        throw new Error(`Line ${idx + 1} MRP must be a non-negative amount.`);
                      }
                      return { medicine_name: l.medicine_name.trim(), quantity: qty, mrp: l.mrp.trim(), unit: l.unit || 'pcs' };
                    });
                    const selectedAppt = billApptId
                      ? patientAppts.find((a) => a.id === Number(billApptId))
                      : undefined;
                    await createInvoice({
                      patient_id: billPatient.patient_id,
                      patient_code: billPatient.patient_code ?? undefined,
                      appointment_id: billApptId ? Number(billApptId) : null,
                      doctor_name: typeof selectedAppt?.doctor_name === 'string' && selectedAppt.doctor_name ? selectedAppt.doctor_name : undefined,
                      doctor_fee: docFee.trim() || undefined,
                      items,
                    } as never);
                    setSelectedBillPatient(null); setBillQuery(''); setBillApptId(''); setDocFee('');
                    setBillLines([{ medicine_name: '', quantity: '1', mrp: '', unit: 'pcs' }]);
                  })}>
                  {busy === 'bill-create' ? 'Creating…' : 'Create invoice'}
                </button>
              </div>
              {!billPatientId && <p className="formHint">Select a patient above — typing the id by hand is no longer needed.</p>}
            </div>
            <div style={{ marginTop: 14 }}>
              <h3>Recent invoices</h3>
              {invoices.length === 0 ? (
                <EmptyState message="No invoices yet." />
              ) : (
                <>
                  {invoices.map((v) => (
                    <div key={v.id} className="acctRow">
                      <div className="who">
                        <strong>#{v.id} · ₹{String(v.total_amount)}</strong>
                        <span>{String(v.patient_name ?? '')} {v.patient_code ? `(${String(v.patient_code)})` : ''} · {v.invoice_date ? formatDate(String(v.invoice_date)) : ''}</span>
                      </div>
                      <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <span className={`pill status ${String(v.status || 'unpaid') === 'paid' ? 'confirmed' : 'pending'}`}>
                          {String(v.status || 'unpaid')}
                        </span>
                        <button className="ghostBtn" disabled={!!busy}
                          onClick={() => run(`pay-${v.id}`, () => updateInvoiceStatus(v.id, String(v.status) === 'paid' ? 'unpaid' : 'paid'))}>
                          {String(v.status) === 'paid' ? 'Mark unpaid' : 'Mark paid'}
                        </button>
                        <button className="ghostBtn" disabled={!!busy}
                          onClick={() => run(`print-${v.id}`, async () => {
                            const res = await apiClient.get(`/billing/invoices/${v.id}?reveal=contact`);
                            printInvoice(res.data);
                          })}>
                          {busy === `print-${v.id}` ? '…' : 'Print'}
                        </button>
                      </span>
                    </div>
                  ))}
                  {hasMore.invoices && (
                    <div style={{ marginTop: 12, textAlign: 'center' }}>
                      <button
                        type="button"
                        className="ghostBtn"
                        onClick={() => void loadMore('invoices')}
                        disabled={loadingMore !== null}
                      >
                        {loadingMore === 'invoices' ? 'Loading more…' : 'Load more invoices'}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </section>
        )}

        {!loading && view === 'settings' && <ClinicHoursSettings />}
        {notice && <p className="infoText" role="status">{notice}</p>}
      </div>
      {bookingPatient && (
        <AdminBookingModal
          patient={bookingPatient}
          onClose={() => setBookingPatient(null)}
          onSuccess={(token) => {
            setBookingPatient(null);
            setNotice(`Visit booked — token ${token}. It now shows in the queue.`);
            load();
          }}
        />
      )}
      {ehrPatient && <EHRModal patient={ehrPatient} onClose={() => setEhrPatient(null)} />}
    </div>
  );
}
