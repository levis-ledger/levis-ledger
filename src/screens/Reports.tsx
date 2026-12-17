// Charts, the monthly PDF report and data export (spec §21). Information only: no advice, scores or tips.
import { useEffect, useMemo, useState } from 'react'
import { downloadFile, today, type Refs } from '../lib/api'
import { collectExport, incomeCsv, ledgerCsv, savingsCsv, settlementsCsv } from '../lib/export'
import { buildReport, loadReportInput, renderPdf } from '../lib/monthlyReport'
import { addMonths, categoryTotals, cumulative, download, monthLabel, reports, saveFile, thisMonth, type CategoryRow, type MonthRow } from '../lib/reports'
import { BarChart, CategoryBars, LineChart } from '../components/Charts'

const IOS = typeof navigator !== 'undefined' && /iPhone|iPad/.test(navigator.userAgent)

export function Reports({ refs }: { refs: Refs }) {
  const [span, setSpan] = useState(6)
  const [rows, setRows] = useState<MonthRow[] | null>(null)
  const [cats, setCats] = useState<CategoryRow[]>([])
  const [catMonth, setCatMonth] = useState(thisMonth())
  const [who, setWho] = useState<'personal' | 'parent_covered'>('personal')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const to = thisMonth(), from = addMonths(to, -(span - 1))
    Promise.all([reports.months(from, to), reports.categories(from, to)])
      .then(([m, c]) => { setRows(m); setCats(c); setError(null) }).catch((e) => setError((e as Error).message))
  }, [span])

  const labels = useMemo(() => (rows ?? []).map((r) => monthLabel(r.month, true)), [rows])
  const col = (k: keyof MonthRow) => (rows ?? []).map((r) => r[k] as number)
  const catRows = categoryTotals(cats.filter((c) => c.month === catMonth), who)

  return (
    <section className="reports">
      {error && <p role="alert" className="error">{error}</p>}
      <ReportAndExport refs={refs} />

      <h3>Charts</h3>
      <div className="seg" role="group" aria-label="How many months">
        {[3, 6, 12, 24].map((n) => <button key={n} aria-pressed={span === n} onClick={() => setSpan(n)}>{n} months</button>)}
      </div>
      <p className="hint">Includes items waiting for a parent's approval. Rejected and voided items are left out.</p>
      {!rows ? <p>Loading…</p> : (
        <div className="charts">
          <div>
            <div className="seg" role="group" aria-label="Category chart month">
              <label className="inline-label">Month
                <select value={catMonth} onChange={(e) => setCatMonth(e.target.value)}>
                  {[...(rows ?? [])].reverse().map((r) => <option key={r.month} value={r.month}>{monthLabel(r.month)}</option>)}
                </select>
              </label>
            </div>
            <div className="seg" role="group" aria-label="Whose spending">
              <button aria-pressed={who === 'personal'} onClick={() => setWho('personal')}>Levi's own</button>
              <button aria-pressed={who === 'parent_covered'} onClick={() => setWho('parent_covered')}>Covered by parents</button>
            </div>
            <CategoryBars title={`Spending by category, ${monthLabel(catMonth)}`} note={who === 'personal' ? "Levi's own costs." : 'Costs parents cover.'} rows={catRows} />
          </div>
          <BarChart title="Income versus expenses" labels={labels}
            note="Income is job pay before deductions plus gifts. Expenses are Levi's own costs; parent-covered spending, money lent to friends and fund set-asides are not included."
            series={[{ name: 'Income', values: (rows ?? []).map((r) => r.employment_gross + r.other_income) }, { name: "Levi's expenses", values: col('personal_spent') }]} />
          <LineChart title="Savings progress" labels={labels} note={`Running totals over the ${span} months shown.`}
            series={[{ name: 'Saved toward target', values: cumulative(col('savings_counted')) }, { name: 'Target', values: cumulative(col('savings_target')), color: 2, dashed: true }]} />
          <LineChart title="Spending over time" labels={labels}
            series={[{ name: "Levi's own", values: col('personal_spent') }, { name: 'Covered by parents', values: col('parent_covered'), color: 2 }]} />
          <BarChart title="Investment contributions" labels={labels} note="Contributions minus withdrawals each month. Starting balances are not contributions."
            series={[{ name: 'Investments', values: col('investment_net') }]} />
        </div>
      )}
    </section>
  )
}

function ReportAndExport({ refs }: { refs: Refs }) {
  const [month, setMonth] = useState(thisMonth())
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [ready, setReady] = useState<{ name: string; blob: Blob }[]>([])
  const months = Array.from({ length: 24 }, (_, i) => addMonths(thisMonth(), -i))
  const tag = month.slice(0, 7)

  // Files are prepared first, then saved by a tap: iPhone only opens its Save/Share sheet straight after a tap.
  async function go(what: string, fn: () => Promise<{ name: string; blob: Blob }[]>) {
    setError(null); setReady([]); setBusy(what)
    try {
      const files = await fn()
      setReady(files)
      if (!IOS) for (const f of files) download(f.name, f.blob)
    } catch (e) { setError((e as Error).message) } finally { setBusy(null) }
  }
  const pdf = () => go('Making the report…', async () => {
    const input = await loadReportInput(month, refs)
    const blob = await renderPdf(buildReport(input), input.files, input.txns, input.inbox, downloadFile, (m) => setBusy(m))
    return [{ name: `levis-ledger-${tag}.pdf`, blob }]
  })
  const exp = (kind: 'json' | 'all' | 'csv') => go('Gathering records…', async () => {
    const d = await collectExport(kind === 'all' ? null : month)
    if (kind === 'csv') {
      return ([['purchases', ledgerCsv(d)], ['income', incomeCsv(d)], ['savings-and-funds', savingsCsv(d)], ['settlements', settlementsCsv(d)]] as const)
        .map(([name, body]) => ({ name: `levis-ledger-${tag}-${name}.csv`, blob: new Blob([body], { type: 'text/csv' }) }))
    }
    return [{ name: kind === 'all' ? `levis-ledger-everything-${today()}.json` : `levis-ledger-${tag}.json`,
              blob: new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' }) }]
  })

  return (
    <div className="card">
      <h3>Monthly report and export</h3>
      <label>Month<select value={month} onChange={(e) => setMonth(e.target.value)}>
        {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}</select></label>
      <div className="actions">
        <button disabled={!!busy} onClick={() => void pdf()}>Monthly report (PDF)</button>
        <button className="secondary" disabled={!!busy} onClick={() => void exp('csv')}>Spreadsheets (CSV)</button>
        <button className="secondary" disabled={!!busy} onClick={() => void exp('json')}>Month data (JSON)</button>
      </div>
      <button className="link small" disabled={!!busy} onClick={() => void exp('all')}>Download everything ever recorded (JSON)</button>
      <p className="hint">The PDF includes every receipt for that month's purchases. CSV opens in Excel or Numbers. JSON is the complete record, for backup or moving to another app.</p>
      {busy && <p role="status">{busy}</p>}
      {ready.length > 0 && (
        <div className="ready">
          <p className="ok" role="status">{IOS ? 'Ready. Tap to save or share:' : 'Downloaded. To save again:'}</p>
          <div className="actions">{ready.map((f) => (
            <button key={f.name} className="secondary" onClick={() => void saveFile(f.name, f.blob)}>{f.name} ({Math.max(1, Math.round(f.blob.size / 1024))} KB)</button>
          ))}</div>
        </div>
      )}
      {error && <p role="alert" className="error">{error}</p>}
    </div>
  )
}
