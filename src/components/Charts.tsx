// Small, dependency-free SVG charts (spec §21). Each chart has a hover/tap readout and a "Show as table" view,
// so no number depends on color alone. Colors come from CSS variables (--series-1, --series-2) set per theme.
import { useId, useState } from 'react'
import { formatCents } from '../lib/money'

export type Series = { name: string; values: number[]; color?: 1 | 2; dashed?: boolean }

const W = 340, H = 200, PAD = { l: 52, r: 18, t: 10, b: 26 }

function niceMax(v: number): number {
  if (v <= 0) return 100
  const p = Math.pow(10, Math.floor(Math.log10(v)))
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p
  return 10 * p
}
const shortMoney = (c: number) => {
  const d = c / 100
  return Math.abs(d) >= 1000 ? `$${(d / 1000).toFixed(Math.abs(d) >= 10000 ? 0 : 1)}k` : `$${Math.round(d)}`
}

function Frame({ title, note, labels, series, children, legend = true }: {
  title: string; note?: string; labels: string[]; series: Series[]; children: React.ReactNode; legend?: boolean
}) {
  const [table, setTable] = useState(false)
  const id = useId()
  return (
    <figure className="chart" aria-labelledby={id}>
      <figcaption id={id}><strong>{title}</strong>{note && <span className="hint"> {note}</span>}</figcaption>
      {legend && series.length > 1 && (
        <ul className="legend">{series.map((s, i) => (
          <li key={s.name}><span className={`key k${s.color ?? i + 1}${s.dashed ? ' dashed' : ''}`} aria-hidden="true" />{s.name}</li>
        ))}</ul>
      )}
      {table ? (
        <table className="items">
          <thead><tr><th scope="col"></th>{series.map((s) => <th key={s.name} scope="col">{s.name}</th>)}</tr></thead>
          <tbody>{labels.map((l, i) => (
            <tr key={l}><th scope="row">{l}</th>{series.map((s) => <td key={s.name} className="num">{formatCents(s.values[i])}</td>)}</tr>
          ))}</tbody>
        </table>
      ) : children}
      <button type="button" className="link small" onClick={() => setTable(!table)}>{table ? 'Show as chart' : 'Show as table'}</button>
    </figure>
  )
}

function Axis({ max, min }: { max: number; min: number }) {
  const ticks = [min, min + (max - min) / 2, max].filter((v, i, a) => a.indexOf(v) === i)
  const y = (v: number) => PAD.t + (H - PAD.t - PAD.b) * (1 - (v - min) / (max - min))
  return (
    <g className="axis">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} className={t === 0 ? 'zero' : 'grid'} />
          <text x={PAD.l - 6} y={y(t) + 4} textAnchor="end">{shortMoney(t)}</text>
        </g>
      ))}
    </g>
  )
}

function Readout({ label, series, i }: { label: string; series: Series[]; i: number | null }) {
  if (i == null) return <p className="readout hint" aria-live="polite">Tap a month to see its numbers.</p>
  return (
    <p className="readout" aria-live="polite"><strong>{label}:</strong>{' '}
      {series.map((s) => `${s.name} ${formatCents(s.values[i])}`).join(' · ')}
    </p>
  )
}

/** Vertical bars by month; one series, or two side by side. */
export function BarChart({ title, note, labels, series }: { title: string; note?: string; labels: string[]; series: Series[] }) {
  const [hover, setHover] = useState<number | null>(null)
  const all = series.flatMap((s) => s.values)
  const lo = Math.min(0, ...all)
  const min = lo < 0 ? -niceMax(-lo) : 0
  const max = niceMax(Math.max(0, ...all))
  const plotW = W - PAD.l - PAD.r, plotH = H - PAD.t - PAD.b
  const slot = plotW / Math.max(1, labels.length)
  const bw = Math.max(3, Math.min(22, (slot - 6) / series.length - 2))
  const y = (v: number) => PAD.t + plotH * (1 - (v - min) / (max - min))
  const every = Math.ceil(labels.length / 6)
  return (
    <Frame title={title} note={note} labels={labels} series={series}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}. Use "Show as table" for the numbers.`} onMouseLeave={() => setHover(null)}>
        <Axis max={max} min={min} />
        {labels.map((l, i) => {
          const x0 = PAD.l + slot * i + (slot - (bw + 2) * series.length + 2) / 2
          return (
            <g key={l} className={hover === i ? 'on' : undefined}>
              {series.map((s, k) => {
                const v = s.values[i], top = y(Math.max(0, v)), h = Math.abs(y(v) - y(0))
                return <rect key={s.name} className={`bar s${s.color ?? k + 1}`} x={x0 + k * (bw + 2)} y={top} width={bw} height={Math.max(v === 0 ? 0 : 1, h)} rx={2} />
              })}
              {i % every === 0 && <text className="xl" x={PAD.l + slot * i + slot / 2} y={H - 8} textAnchor="middle">{l}</text>}
              <rect className="hit" x={PAD.l + slot * i} y={PAD.t} width={slot} height={plotH}
                    onMouseEnter={() => setHover(i)} onClick={() => setHover(i)} />
            </g>
          )
        })}
      </svg>
      <Readout label={hover != null ? labels[hover] : ''} series={series} i={hover} />
    </Frame>
  )
}

/** Lines over months; for running totals and trends. */
export function LineChart({ title, note, labels, series }: { title: string; note?: string; labels: string[]; series: Series[] }) {
  const [hover, setHover] = useState<number | null>(null)
  const all = series.flatMap((s) => s.values)
  const min = Math.min(0, ...all) < 0 ? -niceMax(-Math.min(...all)) : 0
  const max = niceMax(Math.max(0, ...all))
  const plotW = W - PAD.l - PAD.r, plotH = H - PAD.t - PAD.b
  const x = (i: number) => PAD.l + (labels.length <= 1 ? plotW / 2 : (plotW * i) / (labels.length - 1))
  const y = (v: number) => PAD.t + plotH * (1 - (v - min) / (max - min))
  const every = Math.ceil(labels.length / 6)
  const slot = plotW / Math.max(1, labels.length)
  return (
    <Frame title={title} note={note} labels={labels} series={series}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}. Use "Show as table" for the numbers.`} onMouseLeave={() => setHover(null)}>
        <Axis max={max} min={min} />
        {hover != null && <line className="cross" x1={x(hover)} x2={x(hover)} y1={PAD.t} y2={H - PAD.b} />}
        {series.map((s, k) => (
          <g key={s.name} className={`line s${s.color ?? k + 1}`}>
            <polyline fill="none" strokeDasharray={s.dashed ? '5 4' : undefined} points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')} />
            {s.values.map((v, i) => (labels.length <= 12 || i === hover) && <circle key={i} cx={x(i)} cy={y(v)} r={hover === i ? 5 : 3.5} />)}
          </g>
        ))}
        {labels.map((l, i) => (
          <g key={l}>
            {i % every === 0 && <text className="xl" x={x(i)} y={H - 8} textAnchor="middle">{l}</text>}
            <rect className="hit" x={x(i) - slot / 2} y={PAD.t} width={slot} height={plotH} onMouseEnter={() => setHover(i)} onClick={() => setHover(i)} />
          </g>
        ))}
      </svg>
      <Readout label={hover != null ? labels[hover] : ''} series={series} i={hover} />
    </Frame>
  )
}

/** Horizontal bars for one month's categories (one series: Levi's own costs, or parent-covered). */
export function CategoryBars({ title, note, rows }: { title: string; note?: string; rows: { category: string; cents: number }[] }) {
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.cents)))
  return (
    <Frame title={title} note={note} labels={rows.map((r) => r.category)} series={[{ name: 'Amount', values: rows.map((r) => r.cents) }]} legend={false}>
      {rows.length === 0 ? <p className="hint">Nothing in this month yet.</p> : (
        <ul className="hbars">
          {rows.map((r) => (
            <li key={r.category}>
              <span className="c">{r.category}</span>
              <span className="track"><span className="fill" style={{ width: `${Math.max(1, (Math.max(0, r.cents) / max) * 100)}%` }} /></span>
              <span className="v num">{formatCents(r.cents)}</span>
            </li>
          ))}
        </ul>
      )}
    </Frame>
  )
}
