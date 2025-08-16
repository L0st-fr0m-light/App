import React, { useEffect, useMemo, useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import './App.css';

/**
 * Strauss Preparatory School – Fees & Balances (Enhanced)
 * - Sibling discounts by highest annual fee per family (0%, 5%, 10%, 15%+)
 * - Term split 40/30/30 from the discounted annual
 * - Payments applied oldest-term-first
 * - Sorted by highest total due regardless of entry order
 * - CSV Export + CSV Import (Students & Payments)
 * - Optional Google Sheets sync via Apps Script Web App URL
 * - PWA: one-click install (inline manifest + simple service worker)
 */

const STORAGE_KEY = "strauss-fees-app";
const SETTINGS_KEY = "strauss-fees-settings"; // { backendUrl?: string }
const TERM_PERCENTS = [0.4, 0.3, 0.3];
const TERM_LABELS = ["Term 1 (40%)", "Term 2 (30%)", "Term 3 (30%)"];

function currency(n) {
  if (Number.isNaN(Number(n))) return "₦0";
  try {
    return new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", maximumFractionDigits: 0 }).format(Number(n));
  } catch {
    return `₦${Number(n).toFixed(0)}`;
  }
}

function saveLocal(data) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}
function loadLocal() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return { students: [], payments: [] };
  try { return JSON.parse(raw); } catch { return { students: [], payments: [] }; }
}
function saveSettings(s) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}
function loadSettings() {
  const raw = localStorage.getItem(SETTINGS_KEY);
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { return {}; }
}

function computeDiscounts(students) {
  const byFamily = students.reduce((acc, s) => {
    const key = s.family.trim().toLowerCase() || "(no family)";
    if (!acc[key]) acc[key] = [];
    acc[key].push(s);
    return acc;
  }, {});

  const result = {};
  for (const famKey of Object.keys(byFamily)) {
    const members = byFamily[famKey]
      .slice()
      .sort((a, b) => b.annualTuition - a.annualTuition || (a.createdAt || 0) - (b.createdAt || 0));
    members.forEach((s, idx) => {
      let disc = 0;
      if (idx === 0) disc = 0;        // highest fee: full
      else if (idx === 1) disc = 0.05; // first sibling
      else if (idx === 2) disc = 0.10; // second sibling
      else disc = 0.15;                // subsequent siblings
      result[s.id] = disc;
    });
  }
  return result;
}

function computeStudentBilling(student, discountRate) {
  const annualAfterDiscount = student.annualTuition * (1 - discountRate);
  const termAmounts = TERM_PERCENTS.map(p => Math.round(annualAfterDiscount * p));
  return { annualAfterDiscount, termAmounts };
}

function applyPaymentsToTerms(termAmounts, payments) {
  const paid = [0, 0, 0];
  const balances = termAmounts.slice();
  const ordered = payments.slice().sort((a, b) => new Date(a.date) - new Date(b.date));
  for (const p of ordered) {
    let remaining = Number(p.amount) || 0;
    for (let t = 0; t < 3 && remaining > 0; t++) {
      const due = balances[t];
      const alloc = Math.min(remaining, due);
      balances[t] -= alloc;
      paid[t] += alloc;
      remaining -= alloc;
    }
  }
  return { paidPerTerm: paid, balancePerTerm: balances };
}

async function fetchJSON(url, opts) {
  const res = await fetch(url, opts);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.json();
}

// -------------------- Main App --------------------
export default function App() {
  const [students, setStudents] = useState([]);
  const [payments, setPayments] = useState([]);
  const [showAdd, setShowAdd] = useState(false);
  const [filterFamily, setFilterFamily] = useState("");
  const [settings, setSettings] = useState(() => loadSettings());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  // PWA init (manifest + very simple SW) once
  useEffect(() => { tryInitPWA(); }, []);

  // load from backend if configured, else local
  useEffect(() => {
    (async () => {
      setLoading(true); setError("");
      try {
        if (settings.backendUrl) {
          const base = settings.backendUrl.replace(/\/$/, "");
          const [s, p] = await Promise.all([
            fetchJSON(base + "/students"),
            fetchJSON(base + "/payments"),
          ]);
          setStudents(normalizeStudents(s));
          setPayments(normalizePayments(p));
          // also mirror to local for offline read
          saveLocal({ students: normalizeStudents(s), payments: normalizePayments(p) });
        } else {
          const local = loadLocal();
          setStudents(normalizeStudents(local.students));
          setPayments(normalizePayments(local.payments));
        }
      } catch (e) {
        setError("Could not load data. Falling back to local storage.");
        const local = loadLocal();
        setStudents(normalizeStudents(local.students));
        setPayments(normalizePayments(local.payments));
      } finally { setLoading(false); }
    })();
  }, [settings.backendUrl]);

  // persist to local on change (so offline still works)
  useEffect(() => { saveLocal({ students, payments }); }, [students, payments]);

  const discounts = useMemo(() => computeDiscounts(students), [students]);

  const families = useMemo(() => {
    const uniq = Array.from(new Set(students.map(s => s.family.trim()).filter(Boolean)));
    return uniq.sort((a, b) => a.localeCompare(b));
  }, [students]);

  const rows = useMemo(() => {
    return students
      .filter(s => !filterFamily || s.family.trim() === filterFamily)
      .map(s => {
        const dRate = discounts[s.id] || 0;
        const bill = computeStudentBilling(s, dRate);
        const myPayments = payments.filter(p => p.studentId === s.id);
        const { paidPerTerm, balancePerTerm } = applyPaymentsToTerms(bill.termAmounts, myPayments);
        const totalPaid = paidPerTerm.reduce((a, b) => a + b, 0);
        const totalDue = bill.termAmounts.reduce((a, b) => a + b, 0);
        const totalBalance = balancePerTerm.reduce((a, b) => a + b, 0);
        return { student: s, dRate, bill, paidPerTerm, balancePerTerm, totalPaid, totalDue, totalBalance };
      })
      .sort((a, b) => b.totalDue - a.totalDue);
  }, [students, payments, discounts, filterFamily]);

  const familySummary = useMemo(() => {
    const agg = {};
    for (const r of rows) {
      const key = r.student.family.trim() || "(No family)";
      if (!agg[key]) agg[key] = { family: key, due: 0, paid: 0, balance: 0 };
      agg[key].due += r.totalDue;
      agg[key].paid += r.totalPaid;
      agg[key].balance += r.totalBalance;
    }
    return Object.values(agg).sort((a, b) => b.due - a.due);
  }, [rows]);

  async function addStudent(s) {
    const payload = { ...s, id: uuidv4(), createdAt: Date.now(), annualTuition: Number(s.annualTuition) || 0 };
    if (settings.backendUrl) {
      try {
        const base = settings.backendUrl.replace(/\/$/, "");
        await fetchJSON(base + "/students", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: payload.name, family: payload.family, annualTuition: payload.annualTuition }) });
        // refresh from backend
        const s = await fetchJSON(base + "/students");
        setStudents(normalizeStudents(s));
      } catch (e) { console.error(e); setError("Could not add student to backend."); }
    } else {
      setStudents(prev => [...prev, payload]);
    }
    setShowAdd(false);
  }

  function deleteStudent(id) {
    setStudents(prev => prev.filter(s => s.id !== id));
    setPayments(prev => prev.filter(p => p.studentId !== id));
  }

  async function recordPayment(studentId, amount, date) {
    const amt = Number(amount);
    if (!amt || amt <= 0) return;
    if (settings.backendUrl) {
      try {
        const base = settings.backendUrl.replace(/\/$/, "");
        await fetchJSON(base + "/payments", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ studentId, amount: Math.round(amt), date: date || new Date().toISOString().slice(0, 10) }) });
        const p = await fetchJSON(base + "/payments");
        setPayments(normalizePayments(p));
      } catch (e) { console.error(e); setError("Could not record payment to backend."); }
    } else {
      setPayments(prev => [...prev, { id: uuidv4(), studentId, amount: Math.round(amt), date: date || new Date().toISOString().slice(0, 10) }]);
    }
  }

  function exportCSV() {
    const header = [
      "Family","Student","Annual (before disc)","Discount %","Annual (after disc)",
      ...TERM_LABELS.map(l => `${l} Due`),
      ...TERM_LABELS.map(l => `${l} Paid``),
      ...TERM_LABELS.map(l => ${l} Balance`),
      "Total Due","Total Paid","Total Balance","Student ID"
    ];

    const lines = [header.join(",")];
    for (const r of rows) {
      const line = [
        escapeCSV(r.student.family),
        escapeCSV(r.student.name),
        r.student.annualTuition,
        (r.dRate * 100).toFixed(0) + "%",
        Math.round(r.bill.annualAfterDiscount),
        ...r.bill.termAmounts,
        ...r.paidPerTerm,
        ...r.balancePerTerm,
        r.totalDue,
        r.totalPaid,
        r.totalBalance,
        r.student.id
      ].join(",");
      lines.push(line);
    }

    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    downloadBlob(blob, `strauss-fees-export-${new Date().toISOString().slice(0,10)}.csv`);
  }

  // CSV importers
  const studentsInputRef = useRef(null);
  const paymentsInputRef = useRef(null);

  function triggerStudentsImport() { studentsInputRef.current?.click(); }
  function triggerPaymentsImport() { paymentsInputRef.current?.click(); }

  function onStudentsCSV(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || "");
      const rows = parseCSV(text);
      // Expect headers: id,createdAt,name,family,annualTuition
      const mapped = rows.map(r => ({
        id: r.id || uuidv4(),
        createdAt: r.createdAt ? Number(r.createdAt) || Date.parse(r.createdAt) || Date.now() : Date.now(),
        name: r.name || r.Student || "",
        family: r.family || r.Family || "",
        annualTuition: Number(r.annualTuition || r["Annual (before disc)"] || 0)
      })).filter(x => x.name && x.family);
      setStudents(mapped);
      e.target.value = "";
    };
    reader.readAsText(file);
  }

  function onPaymentsCSV(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || "");
      const rows = parseCSV(text);
      // Expect headers: id,studentId,date,amount
      const mapped = rows.map(r => ({
        id: r.id || uuidv4(),
        studentId: r.studentId || r["Student ID"] || "",
        date: r.date || new Date().toISOString().slice(0, 10),
        amount: Number(r.amount || 0)
      })).filter(x => x.studentId && x.amount > 0);
      setPayments(mapped);
      e.target.value = "";
    };
    reader.readAsText(file);
  }

  function updateBackendUrl(url) {
    const clean = (url || "").trim();
    const next = { ...settings, backendUrl: clean || undefined };
    setSettings(next);
    saveSettings(next);
  }

  return (
    <div className="min-h-screen bg-gray-50 p-6">
      <div className="max-w-7xl mx-auto space-y-6">
        <header className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold">Strauss Fees & Balances</h1>
            <p className="text-sm text-gray-600">Sibling discounts + term billing (40/30/30) with per-student and family balances. Sorted by highest total due.</p>
            {settings.backendUrl ? (
              <p className="text-xs text-emerald-700">Connected to Google Sheets API: {settings.backendUrl}</p>
            ) : (
              <p className="text-xs text-gray-500">Using local storage. You can connect a Google Sheet below.</p>
            )}
            {error && <p className="text-xs text-red-600 mt-1">{error}</p>}
          </div>
          <div className="flex gap-2">
            <button className="px-3 py-2 rounded-xl bg-black text-white text-sm" onClick={() => setShowAdd(true)}>Add Student</button>
            <button className="px-3 py-2 rounded-xl bg-white border text-sm" onClick={exportCSV}>Export CSV</button>
            <button className="px-3 py-2 rounded-xl bg-white border text-sm" onClick={triggerStudentsImport}>Import Students CSV</button>
            <button className="px-3 py-2 rounded-xl bg-white border text-sm" onClick={triggerPaymentsImport}>Import Payments CSV</button>
          </div>
        </header>

        <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
          <div className="lg:col-span-3">
            <div className="bg-white rounded-2xl shadow p-4">
              <div className="flex flex-wrap gap-3 items-end mb-4">
                <div className="flex flex-col">
                  <label className="text-xs text-gray-500">Filter by family</label>
                  <select className="border rounded-xl px-2 py-1 text-sm" value={filterFamily} onChange={e => setFilterFamily(e.target.value)}>
                    <option value="">All families</option>
                    {families.map(f => (
                      <option key={f} value={f}>{f}</option>
                    ))}
                  </select>
                </div>
                <div className="text-xs text-gray-500">{loading ? "Loading…" : `${rows.length} students`}</div>
              </div>

              <div className="overflow-auto">
                <table className="min-w-full text-sm">
                  <thead>
                    <tr className="text-left text-gray-500">
                      <th className="p-2">Family / Student</th>
                      <th className="p-2">Annual<br/>Before</th>
                      <th className="p-2">Disc</th>
                      <th className="p-2">Annual<br/>After</th>
                      <th className="p-2">T1 Due</th>
                      <th className="p-2">T1 Paid</th>
                      <th className="p-2">T1 Bal</th>
                      <th className="p-2">T2 Due</th>
                      <th className="p-2">T2 Paid</th>
                      <th className="p-2">T2 Bal</th>
                      <th className="p-2">T3 Due</th>
                      <th className="p-2">T3 Paid</th>
                      <th className="p-2">T3 Bal</th>
                      <th className="p-2">Total Bal</th>
                      <th className="p-2">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.student.id} className="border-t">
                        <td className="p-2 align-top">
                          <div className="font-medium">{r.student.family}</div>
                          <div className="text-gray-600">{r.student.name}</div>
                        </td>
                        <td className="p-2">{currency(r.student.annualTuition)}</td>
                        <td className="p-2">{(r.dRate * 100).toFixed(0)}%</td>
                        <td className="p-2">{currency(Math.round(r.bill.annualAfterDiscount))}</td>

                        <td className="p-2">{currency(r.bill.termAmounts[0])}</td>
                        <td className="p-2">{currency(r.paidPerTerm[0])}</td>
                        <td className="p-2 font-semibold">{currency(r.balancePerTerm[0])}</td>

                        <td className="p-2">{currency(r.bill.termAmounts[1])}</td>
                        <td className="p-2">{currency(r.paidPerTerm[1])}</td>
                        <td className="p-2 font-semibold">{currency(r.balancePerTerm[1])}</td>

                        <td className="p-2">{currency(r.bill.termAmounts[2])}</td>
                        <td className="p-2">{currency(r.paidPerTerm[2])}</td>
                        <td className="p-2 font-semibold">{currency(r.balancePerTerm[2])}</td>

                        <td className={`p-2 font-bold ${r.totalBalance>0?"text-red-600":"text-emerald-600"}`}>{currency(r.totalBalance)}</td>
                        <td className="p-2">
                          <PaymentButton onPay={(amt, date) => recordPayment(r.student.id, amt, date)} />
                          <button className="ml-2 text-xs text-gray-500 hover:text-red-600" onClick={() => deleteStudent(r.student.id)}>Delete</button>
                        </td>
                      </tr>
                    ))}
                    {rows.length === 0 && (
                      <tr>
                        <td className="p-6 text-center text-gray-500" colSpan={15}>No students yet. Click “Add Student”.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <div className="lg:col-span-1 space-y-4">
            <div className="bg-white rounded-2xl shadow p-4 space-y-4">
              <h2 className="font-semibold">Family Summary</h2>
              <div className="space-y-2">
                {familySummary.map(f => (
                  <div key={f.family} className="border rounded-xl p-3">
                    <div className="font-medium">{f.family}</div>
                    <div className="text-xs text-gray-500">Due: {currency(f.due)} · Paid: {currency(f.paid)}</div>
                    <div className={`text-sm font-semibold ${f.balance>0?"text-red-600":"text-emerald-600"}`}>Balance: {currency(f.balance)}</div>
                  </div>
                ))}
                {familySummary.length===0 && (
                  <div className="text-sm text-gray-500">No families yet.</div>
                )}
              </div>
            </div>

            <div className="bg-white rounded-2xl shadow p-4">
              <h3 className="font-semibold mb-2">Google Sheets Link</h3>
              <p className="text-xs text-gray-600 mb-2">Paste your *Apps Script Web App URL* here to sync data with your fee sheet (read/write). Leave blank to use local storage.</p>
              <input className="w-full border rounded-xl px-3 py-2 text-sm" placeholder="https://script.google.com/macros/s/XXXX/exec" value={settings.backendUrl || ""} onChange={e => updateBackendUrl(e.target.value)} />
              <p className="text-[11px] text-gray-500 mt-2">Endpoints expected: GET /students, GET /payments, POST /students, POST /payments (see provided Apps Script in chat).</p>
            </div>

            <div className="bg-white rounded-2xl shadow p-4">
              <h3 className="font-semibold mb-2">Notes</h3>
              <ul className="list-disc pl-5 text-sm text-gray-600 space-y-1">
                <li>Discounts recalc automatically on every change.</li>
                <li>Discounts apply to annual tuition, then split 40/30/30 across terms.</li>
                <li>Payments auto-apply oldest-term-first.</li>
                <li>CSV Import expects headers as documented (hover buttons for tooltips).</li>
                <li>PWA enabled: add to home screen on Android for app-like use.</li>
              </ul>
            </div>
          </div>
        </div>

        {showAdd && (
          <Modal title="Add Student" onClose={() => setShowAdd(false)}>
            <AddStudentForm onSubmit={addStudent} />
          </Modal>
        )}
      </div>

      {/* hidden file inputs for CSV */}
      <input ref={studentsInputRef} type="file" accept=".csv,text/csv" className="hidden" onChange={onStudentsCSV} />
      <input ref={paymentsInputRef} type="file" accept=".csv,text/csv" className="hidden" onChange={onPaymentsCSV} />
    </div>
  );
}

// -------------------- Components --------------------
function AddStudentForm({ onSubmit }) {
  const [name, setName] = useState("");
  const [family, setFamily] = useState("");
  const [annualTuition, setAnnualTuition] = useState("");

  function handleSubmit(e) {
    e.preventDefault();
    if (!name.trim() || !family.trim() || !annualTuition) return;
    onSubmit({ name: name.trim(), family: family.trim(), annualTuition: Number(annualTuition) });
  }

  return (
    <form className="space-y-4" onSubmit={handleSubmit}>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <Field label="Student Name">
          <input className="w-full border rounded-xl px-3 py-2" value={name} onChange={e=>setName(e.target.value)} placeholder="e.g., Adaeze Obi" />
        </Field>
        <Field label="Family">
          <input className="w-full border rounded-xl px-3 py-2" value={family} onChange={e=>setFamily(e.target.value)} placeholder="e.g., Obi" />
        </Field>
        <Field label="Annual Tuition (₦)">
          <input type="number" min="0" className="w-full border rounded-xl px-3 py-2" value={annualTuition} onChange={e=>setAnnualTuition(e.target.value)} placeholder="e.g., 500000" />
        </Field>
      </div>
      <div className="flex justify-end gap-2">
        <button type="button" className="px-3 py-2 rounded-xl border" onClick={()=>{ setName(""); setFamily(""); setAnnualTuition(""); }}>Clear</button>
        <button type="submit" className="px-3 py-2 rounded-xl bg-black text-white">Add</button>
      </div>
    </form>
  );
}

function PaymentButton({ onPay }) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));

  function submit() {
    if (!amount) return;
    onPay(Number(amount), date);
    setAmount("");
    setOpen(false);
  }

  return (
    <>
      <button className="text-xs px-2 py-1 rounded-lg bg-emerald-600 text-white" onClick={() => setOpen(true)} title="Record a payment applied to the oldest outstanding term first">Record payment</button>
      {open && (
        <Modal title="Record Payment" onClose={() => setOpen(false)}>
          <div className="space-y-3">
            <Field label="Amount (₦)"><input type="number" min="1" className="w-full border rounded-xl px-3 py-2" value={amount} onChange={e=>setAmount(e.target.value)} placeholder="e.g., 150000" /></Field>
            <Field label="Date"><input type="date" className="w-full border rounded-xl px-3 py-2" value={date} onChange={e=>setDate(e.target.value)} /></Field>
            <div className="flex justify-end gap-2">
              <button className="px-3 py-2 rounded-xl border" onClick={()=>setOpen(false)}>Cancel</button>
              <button className="px-3 py-2 rounded-xl bg-black text-white" onClick={submit}>Save</button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}

function Field({ label, children }) {
  return (
    <label className="text-sm block">
      <div className="text-xs text-gray-500 mb-1">{label}</div>
      {children}
    </label>
  );
}

function Modal({ title, onClose, children }) {
  return (
    <div className="fixed inset-0 bg-black/30 flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg p-4">
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-semibold">{title}</h3>
          <button onClick={onClose} className="text-gray-500 hover:text-black">✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

// -------------------- Helpers --------------------
function escapeCSV(val) {
  const s = String(val ?? "");
  if (s.includes(",") || s.includes("\"") || s.includes("\n")) {
    return '"' + s.replaceAll('"', '""') + '"';
  }
  return s;
}

function parseCSV(text) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n").filter(Boolean);
  if (lines.length === 0) return [];
  const headers = splitCSVLine(lines[0]);
  const out = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = splitCSVLine(lines[i]);
    const row = {};
    headers.forEach((h, idx) => { row[h.trim()] = (cells[idx] ?? "").trim(); });
    out.push(row);
  }
  return out;
}
function splitCSVLine(line) {
  const res = [];
  let cur = ""; let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"') {
        if (line[i+1] === '"') { cur += '"'; i++; }
        else { inQ = false; }
      } else cur += ch;
    } else {
      if (ch === ',') { res.push(cur); cur = ""; }
      else if (ch === '"') inQ = true;
      else cur += ch;
    }
  }
  res.push(cur);
  return res;
}

function normalizeStudents(arr = []) { return arr.map(s => ({
  id: s.id || uuidv4(),
  createdAt: s.createdAt || Date.now(),
  name: s.name || s.Student || "",
  family: s.family || s.Family || "",
  annualTuition: Number(s.annualTuition ?? s["Annual (before disc)"] ?? 0)
})).filter(x => x.name && x.family); }

function normalizePayments(arr = []) { return arr.map(p => ({
  id: p.id || uuidv4(),
  studentId: p.studentId || p["Student ID"] || "",
  date: p.date || new Date().toISOString().slice(0,10),
  amount: Number(p.amount || 0)
})).filter(x => x.studentId && x.amount > 0); }

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

// Simple inline PWA support
function tryInitPWA() {
  try {
    // Inject a minimal manifest
    const manifest = {
      name: "Strauss Fees & Balances",
      short_name: "Strauss Fees",
      start_url: ".",
      display: "standalone",
      background_color: "#ffffff",
      theme_color: "#111111",
      icons: []
    };
    const blob = new Blob([JSON.stringify(manifest)], { type: "application/json" });
    const href = URL.createObjectURL(blob);
    const link = document.createElement("link");
    link.rel = "manifest"; link.href = href; document.head.appendChild(link);

    // Register an in-memory service worker for offline cache of this app shell
    const swCode = `
      const CACHE = 'strauss-fees-cache-v1';
      self.addEventListener('install', e => {
        e.waitUntil(caches.open(CACHE).then(c => c.addAll(['./'])));
        self.skipWaiting();
      });
      self.addEventListener('activate', e => { e.waitUntil(self.clients.claim()); });
      self.addEventListener('fetch', e => {
        const req = e.request;
        e.respondWith(
          caches.match(req).then(cached => cached || fetch(req).then(res => {
            const copy = res.clone();
            caches.open(CACHE).then(c => c.put(req, copy)).catch(()=>{});
            return res;
          }).catch(()=> cached))
        );
      });`;
    const swBlob = new Blob([swCode], { type: "text/javascript" });
    const swUrl = URL.createObjectURL(swBlob);
    if ('serviceWorker' in navigator) navigator.serviceWorker.register(swUrl);
  } catch {}
}