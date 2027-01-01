// Monthly printable report (spec §21): itemized purchases with their receipts, amounts owed each way, settlement,
// missing or unprocessed receipts, friend receivables, income and savings, and Levi's spending by category.
// Data comes from database functions and tables; buildReport() only arranges it, and renderPdf() draws it.
import { ApiError, loadPayments, rpc, type Balances, type Refs, type SettlementPayment, type SettlementSummary } from './api'
import { formatCents } from './money'
import { monthEnd, monthLabel, reports, type BudgetStatus, type CategoryRow, type FriendBalance, type MonthRow } from './reports'
import { supabase } from './supabase'

type Line = { line_no: number; amount_cents: number; bearer: string; category_id: number; friend_id: number | null; fund_id: number | null; description: string | null }
export type ReportTxn = { id: string; txn_date: string; merchant: string; total_cents: number; approval: string; payer: string; payment_method_id: number; allocation_lines: Line[] }
export type ReportInbox = { id: string; state: string; merchant: string | null; created_at: string; transaction_id: string | null; posted_total_cents: number | null }
export type ReportFile = { receipt_id: string; page_no: number; storage_path: string; mime: string }
export type ReportIncome = { income_date: string; source: string; pay_period: string | null; description: string | null; gross_cents: number; family_deduction_cents: number; net_received_cents: number }
export type ReportMove = { date: string; what: string; name: string; kind: string; amount_cents: number }

export type ReportInput = {
  month: string; generated: string; refs: Refs; totals: MonthRow; categories: CategoryRow[]; budget: BudgetStatus | null
  txns: ReportTxn[]; inbox: ReportInbox[]; files: ReportFile[]; income: ReportIncome[]; moves: ReportMove[]
  paybacks: { paid_on: string; amount_cents: number; reason: string }[]
  friends: FriendBalance[]; balances: Balances; settlements: { s: SettlementSummary; payments: SettlementPayment[] }[]
}

const BEARER: Record<string, string> = { levi: 'Levi', parents: 'Parents', friend_treated: 'Levi (treated a friend)', friend_repay: 'Friend owes Levi' }
const APPROVAL: Record<string, string> = { not_required: '', pending: 'Waiting', approved: 'Approved', rejected: 'Rejected' }
const DIR: Record<string, string> = { levi_owes_parents: 'Levi owes parents', parents_owe_levi: 'Parents owe Levi', even: 'Even' }
const DONE = ['completed', 'dismissed', 'void']

export async function loadReportInput(month: string, refs: Refs): Promise<ReportInput> {
  const end = monthEnd(month)
  const q = async <T,>(p: PromiseLike<{ data: unknown; error: { message: string } | null }>) => {
    const r = await p; if (r.error) throw new ApiError(r.error.message); return r.data as T
  }
  const [totals, categories, budget, txns, inbox, income, sm, fm, friends, balances, periods, paybacks] = await Promise.all([
    reports.months(month, month).then((r) => r[0]), reports.categories(month, month), reports.budget(month),
    q<ReportTxn[]>(supabase.from('transactions').select('id,txn_date,merchant,total_cents,approval,payer,payment_method_id,allocation_lines(line_no,amount_cents,bearer,category_id,friend_id,fund_id,description)')
      .eq('status', 'active').gte('txn_date', month).lte('txn_date', end).order('txn_date').order('created_at')),
    q<ReportInbox[]>(supabase.from('receipt_inbox').select('id,state,merchant,created_at,transaction_id,posted_total_cents').limit(1000)),
    q<ReportIncome[]>(supabase.from('income').select('income_date,source,pay_period,description,gross_cents,family_deduction_cents,net_received_cents')
      .eq('status', 'active').gte('income_date', month).lte('income_date', end).order('income_date')),
    q<{ move_date: string; kind: string; amount_cents: number; savings_pots: { name: string; kind: string } }[]>(supabase.from('savings_movements')
      .select('move_date,kind,amount_cents,savings_pots(name,kind)').eq('status', 'active').gte('move_date', month).lte('move_date', end)),
    q<{ move_date: string; kind: string; amount_cents: number; funds: { name: string } }[]>(supabase.from('fund_movements')
      .select('move_date,kind,amount_cents,funds(name)').eq('status', 'active').gte('move_date', month).lte('move_date', end)),
    reports.friends(), rpc.balances(),
    q<{ id: number }[]>(supabase.from('settlement_periods').select('id').neq('status', 'cancelled').gte('cutoff_date', month).lte('cutoff_date', end).order('id')),
    q<ReportInput['paybacks']>(supabase.from('family_entries').select('paid_on,amount_cents,reason').eq('kind', 'payback').eq('status', 'active')
      .gte('paid_on', month).lte('paid_on', end).order('paid_on').order('created_at')),
  ])
  const txnIds = new Set(txns.map((t) => t.id))
  const linked = inbox.filter((r) => r.transaction_id && txnIds.has(r.transaction_id))
  const files = linked.length ? await q<ReportFile[]>(supabase.from('receipt_files').select('receipt_id,page_no,storage_path,mime')
    .in('receipt_id', linked.map((r) => r.id)).order('page_no')) : []
  const settlements = await Promise.all(periods.map(async (p) => ({ s: (await rpc.settlementSummary(p.id))!, payments: await loadPayments(p.id) })))
  const moves: ReportMove[] = [
    ...sm.map((m) => ({ date: m.move_date, what: m.savings_pots.kind === 'investment' ? 'Investment' : 'Savings', name: m.savings_pots.name, kind: m.kind, amount_cents: m.amount_cents })),
    ...fm.map((m) => ({ date: m.move_date, what: 'Fund', name: m.funds.name, kind: m.kind, amount_cents: m.amount_cents })),
  ].sort((a, b) => a.date.localeCompare(b.date))
  return { month, generated: new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }), refs, totals, categories, budget,
           txns, inbox, files, income, moves, paybacks, friends, balances, settlements: settlements.filter((x) => x.s) }
}

// ---------------------------------------------------------------- report model (pure; tested in monthlyReport.test.ts)
export type Block =
  | { t: 'h1' | 'h2' | 'p' | 'note'; text: string }
  | { t: 'kv'; rows: [string, string][] }
  | { t: 'table'; cols: { h: string; w: number; right?: boolean }[]; rows: string[][]; total?: string[] }

export function buildReport(d: ReportInput): Block[] {
  const $ = formatCents
  const cat = (id: number) => d.refs.categories.find((c) => c.id === id)?.name ?? '?'
  const method = (id: number) => d.refs.methods.find((m) => m.id === id)?.nickname ?? ''
  const friend = (id: number | null) => d.refs.friends.find((f) => f.id === id)?.name
  const receiptFor = new Map(d.inbox.filter((r) => r.transaction_id).map((r) => [r.transaction_id!, r.id]))
  const T = d.totals
  const out: Block[] = [
    { t: 'h1', text: `Levi's Ledger: ${monthLabel(d.month)}` },
    { t: 'note', text: `Monthly report, made ${d.generated} (New York time). Amounts include items still waiting for a parent's approval; rejected and voided items are left out.` },
  ]
  if (d.budget?.is_partial) out.push({ t: 'note', text: 'This was a partial month: the budget started part-way through.' })

  out.push({ t: 'h2', text: 'Summary' }, { t: 'kv', rows: [
    ['Job pay (before family deduction)', $(T.employment_gross)], ['Family deduction from pay', $(T.family_deductions)],
    ['Gifts and other income', $(T.other_income)], ["Levi's own spending", $(T.personal_spent)], ['Spending covered by parents', $(T.parent_covered)],
    ['Paid for friends who owe Levi', $(T.fronted_for_friends)], ['Repaid by friends', $(T.friend_repaid)],
    ['Set aside in planned funds (net)', $(T.reserved_to_funds)], ['Savings target this month', $(T.savings_target)],
    ['Saved toward the target', $(T.savings_counted)], ['Investment contributions (net)', $(T.investment_net)],
    ...(T.pending_cents ? [['Still waiting for approval', $(T.pending_cents)] as [string, string]] : []),
  ] })
  if (d.budget?.budget_set) out.push({ t: 'kv', rows: [['Spendable budget', $(d.budget.spendable)], ['Used', $(d.budget.used)],
    [d.budget.deficit > 0 ? 'Over budget' : 'Left', $(d.budget.deficit > 0 ? d.budget.deficit : d.budget.available)]] })

  out.push({ t: 'h2', text: 'Amounts owed between Levi and parents' })
  if (d.settlements.length === 0) out.push({ t: 'p', text: 'No settlement had its cut-off in this month.' })
  for (const { s, payments } of d.settlements) {
    out.push({ t: 'p', text: `Settlement "${s.label}" (cut-off ${s.cutoff_date}): ${s.status === 'completed' ? 'completed' : 'still open'}.` },
      { t: 'kv', rows: [['Levi owes parents (gross)', $(s.levi_owes_cents)], ['Parents owe Levi (gross)', $(s.parents_owe_cents)],
        [`Net: ${DIR[s.net_direction]}`, $(s.net_cents)], ['Paid', $(s.paid_cents)],
        ...(s.carried_cents ? [['Carried to the next settlement', $(s.carried_cents)] as [string, string]] : []),
        ...(s.status !== 'completed' ? [['Left to settle', $(s.remaining_cents)] as [string, string]] : [])] })
    if (payments.length) out.push({ t: 'table', cols: [{ h: 'Paid on', w: 70 }, { h: 'How', w: 150 }, { h: 'Direction', w: 160 }, { h: 'Amount', w: 80, right: true }],
      rows: payments.map((p) => [p.paid_on, p.method === 'employment_deduction' ? 'Taken from pay' : p.method === 'cash' ? 'Cash' : 'Other', DIR[p.direction], $(p.amount_cents)]) })
  }
  if (d.paybacks.length) out.push({ t: 'p', text: 'Cash parents paid back to Levi this month, before a settlement (already taken off what parents owe):' },
    { t: 'table', cols: [{ h: 'Paid on', w: 70 }, { h: 'For', w: 310 }, { h: 'Amount', w: 80, right: true }],
      rows: d.paybacks.map((p) => [p.paid_on, p.reason.replace(/^Paid back in cash [^:]*: /, ''), $(-p.amount_cents)]),
      total: ['Total', '', $(-d.paybacks.reduce((a, p) => a + p.amount_cents, 0))] })
  out.push({ t: 'kv', rows: [['Balance now: Levi owes parents', $(d.balances.levi_owes_parents_approved)],
    ['Balance now: parents owe Levi', $(d.balances.parents_owe_levi_approved)],
    [`Balance now, net: ${DIR[d.balances.net_direction]}`, $(d.balances.net_cents)],
    ...(d.balances.levi_owes_parents_pending ? [['Not yet approved: Levi would owe parents', $(d.balances.levi_owes_parents_pending)] as [string, string]] : []),
    ...(d.balances.parents_owe_levi_pending ? [['Not yet approved: parents would owe Levi', $(d.balances.parents_owe_levi_pending)] as [string, string]] : [])] },
    { t: 'note', text: '"Balance now" is as of the moment this report was made, after all settlements so far, and includes earlier unpaid amounts.' })

  out.push({ t: 'h2', text: 'Purchases' })
  const rows: string[][] = []
  for (const t of d.txns) {
    const multi = t.allocation_lines.length > 1
    rows.push([t.txn_date.slice(5), t.merchant, multi ? `${t.allocation_lines.length} parts` : cat(t.allocation_lines[0]?.category_id),
      multi ? '' : BEARER[t.allocation_lines[0]?.bearer] ?? '', method(t.payment_method_id), APPROVAL[t.approval], receiptFor.has(t.id) ? 'Yes' : 'No', $(t.total_cents)])
    if (multi) for (const l of [...t.allocation_lines].sort((a, b) => a.line_no - b.line_no)) {
      rows.push(['', `  ${l.description ?? ''}`.trimEnd(), cat(l.category_id), `${BEARER[l.bearer] ?? l.bearer}${friend(l.friend_id) ? ` (${friend(l.friend_id)})` : ''}`, '', '', '', $(l.amount_cents)])
    }
  }
  if (rows.length === 0) out.push({ t: 'p', text: 'No purchases this month.' })
  else out.push({ t: 'table', cols: [{ h: 'Date', w: 36 }, { h: 'Store', w: 120 }, { h: 'Category', w: 100 }, { h: 'Who pays', w: 100 },
    { h: 'Paid with', w: 60 }, { h: 'Approval', w: 52 }, { h: 'Receipt', w: 40 }, { h: 'Amount', w: 58, right: true }],
    rows, total: ['', 'Total', '', '', '', '', '', $(d.txns.reduce((s, t) => s + t.total_cents, 0))] })

  out.push({ t: 'h2', text: 'Missing or unprocessed receipts' })
  const missing = d.txns.filter((t) => !receiptFor.has(t.id))
  const open = d.inbox.filter((r) => !DONE.includes(r.state) && r.state !== 'awaiting_approval' && !r.transaction_id)
  if (!missing.length && !open.length) out.push({ t: 'p', text: 'None.' })
  if (missing.length) out.push({ t: 'p', text: `Purchases with no receipt attached (${missing.length}): ${missing.map((t) => `${t.txn_date.slice(5)} ${t.merchant} ${$(t.total_cents)}`).join('; ')}.` })
  if (open.length) out.push({ t: 'p', text: `Receipts captured but not finished (${open.length}, any month): ${open.map((r) => `${r.merchant ?? 'unnamed'} (added ${r.created_at.slice(0, 10)})`).join('; ')}.` })

  out.push({ t: 'h2', text: 'Friends who owe Levi' })
  const owing = d.friends.filter((f) => f.outstanding !== 0)
  out.push(owing.length ? { t: 'table', cols: [{ h: 'Friend', w: 140 }, { h: 'Owed', w: 80, right: true }, { h: 'Repaid', w: 80, right: true }, { h: 'Forgiven', w: 80, right: true }, { h: 'Still owes', w: 80, right: true }],
    rows: owing.map((f) => [f.name, $(f.owed_approved + f.owed_pending), $(f.repaid), $(f.forgiven), $(f.outstanding)]) } : { t: 'p', text: 'No friend owes anything.' })

  out.push({ t: 'h2', text: 'Income' })
  out.push(d.income.length ? { t: 'table', cols: [{ h: 'Date', w: 70 }, { h: 'Source', w: 170 }, { h: 'Gross', w: 80, right: true }, { h: 'Deduction', w: 80, right: true }, { h: 'Received', w: 80, right: true }],
    rows: d.income.map((i) => [i.income_date, i.source === 'employment' ? `Job pay ${i.pay_period ?? ''}`.trim() : i.description || (i.source === 'gift' ? 'Gift' : 'Other'),
      $(i.gross_cents), $(i.family_deduction_cents), $(i.net_received_cents)]) } : { t: 'p', text: 'No income recorded this month.' })

  out.push({ t: 'h2', text: 'Savings, investments and funds' })
  const KIND: Record<string, string> = { opening: 'Starting balance', contribution: 'Added', withdrawal: 'Taken out', transfer: 'Moved', adjustment: 'Adjusted', release: 'Released to budget' }
  out.push(d.moves.length ? { t: 'table', cols: [{ h: 'Date', w: 70 }, { h: 'Type', w: 70 }, { h: 'Name', w: 150 }, { h: 'Movement', w: 110 }, { h: 'Amount', w: 80, right: true }],
    rows: d.moves.map((m) => [m.date, m.what, m.name, KIND[m.kind] ?? m.kind, $(m.amount_cents)]) } : { t: 'p', text: 'No movements this month.' })

  out.push({ t: 'h2', text: "Levi's own spending by category" })
  const byCat = d.categories.filter((c) => c.personal !== 0).sort((a, b) => b.personal - a.personal)
  out.push(byCat.length ? { t: 'table', cols: [{ h: 'Category', w: 220 }, { h: 'Amount', w: 90, right: true }],
    rows: byCat.map((c) => [c.category, $(c.personal)]), total: ['Total', $(byCat.reduce((s, c) => s + c.personal, 0))] } : { t: 'p', text: 'None this month.' })
  const parentCat = d.categories.filter((c) => c.parent_covered !== 0)
  if (parentCat.length) out.push({ t: 'h2', text: 'Parent-covered spending by category' }, { t: 'table', cols: [{ h: 'Category', w: 220 }, { h: 'Amount', w: 90, right: true }],
    rows: parentCat.map((c) => [c.category, $(c.parent_covered)]), total: ['Total', $(parentCat.reduce((s, c) => s + c.parent_covered, 0))] })
  return out
}

// ---------------------------------------------------------------- PDF (pdf-lib, loaded only when a report is made)
/** Standard PDF fonts only cover basic Latin; swap anything else for a close plain character. */
export function pdfSafe(s: string): string {
  return s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/·/g, '-')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7E\n]/g, '?')
}

export async function renderPdf(blocks: Block[], files: ReportFile[], txns: ReportTxn[], inbox: ReportInbox[],
                                fetchFile: (path: string) => Promise<Blob>, onProgress?: (msg: string) => void): Promise<Blob> {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib')
  const doc = await PDFDocument.create()
  doc.setTitle(pdfSafe((blocks[0] as { text: string }).text)); doc.setProducer("Levi's Ledger"); doc.setCreator("Levi's Ledger")
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const PW = 612, PH = 792, M = 40, ink = rgb(0.07, 0.09, 0.15), muted = rgb(0.3, 0.33, 0.39)
  let page = doc.addPage([PW, PH]); let y = PH - M
  const need = (h: number) => { if (y - h < M) { page = doc.addPage([PW, PH]); y = PH - M } }
  const fit = (s: string, size: number, w: number, f = font) => {
    let t = pdfSafe(s)
    if (f.widthOfTextAtSize(t, size) <= w) return t
    while (t.length > 1 && f.widthOfTextAtSize(`${t}...`, size) > w) t = t.slice(0, -1)
    return `${t}...`
  }
  const wrap = (s: string, size: number, w: number, f = font) => {
    const lines: string[] = []; let cur = ''
    for (const word of pdfSafe(s).split(' ')) {
      const next = cur ? `${cur} ${word}` : word
      if (f.widthOfTextAtSize(next, size) > w && cur) { lines.push(cur); cur = word } else cur = next
    }
    if (cur) lines.push(cur)
    return lines
  }
  const text = (s: string, x: number, size: number, f = font, color = ink) => page.drawText(s, { x, y, size, font: f, color })

  for (const b of blocks) {
    if (b.t === 'h1') { need(30); y -= 20; text(pdfSafe(b.text), M, 18, bold); y -= 10 }
    else if (b.t === 'h2') { need(40); y -= 22; text(pdfSafe(b.text), M, 12.5, bold); y -= 6; page.drawLine({ start: { x: M, y }, end: { x: PW - M, y }, thickness: 0.5, color: muted }); y -= 4 }
    else if (b.t === 'p' || b.t === 'note') {
      const size = b.t === 'note' ? 8.5 : 9.5
      for (const l of wrap(b.text, size, PW - 2 * M)) { need(size + 4); y -= size + 3; text(l, M, size, font, b.t === 'note' ? muted : ink) }
      y -= 3
    } else if (b.t === 'kv') {
      for (const [k, v] of b.rows) { need(14); y -= 13; text(fit(k, 9.5, 300), M, 9.5); const vv = pdfSafe(v); page.drawText(vv, { x: M + 380 - font.widthOfTextAtSize(vv, 9.5), y, size: 9.5, font, color: ink }) }
      y -= 4
    } else if (b.t === 'table') {
      const scale = Math.min(1, (PW - 2 * M) / b.cols.reduce((s, c) => s + c.w, 0))
      const row = (cells: string[], f = font) => {
        need(13); y -= 12; let x = M
        cells.forEach((c, i) => {
          const w = b.cols[i].w * scale - 4, t = fit(c, 8.5, w, f)
          page.drawText(t, { x: b.cols[i].right ? x + w - f.widthOfTextAtSize(t, 8.5) : x, y, size: 8.5, font: f, color: ink })
          x += b.cols[i].w * scale
        })
      }
      row(b.cols.map((c) => c.h), bold)
      for (const r of b.rows) row(r)
      if (b.total) row(b.total, bold)
      y -= 4
    }
  }

  // Appendix: every receipt attached to a purchase in this report, in purchase order.
  const receiptFor = new Map(inbox.filter((r) => r.transaction_id).map((r) => [r.transaction_id!, r.id]))
  const ordered = txns.flatMap((t) => { const r = receiptFor.get(t.id); return r ? [{ t, files: files.filter((f) => f.receipt_id === r) }] : [] })
  let n = 0
  for (const { t, files: fs } of ordered) {
    for (const f of fs) {
      n++; onProgress?.(`Adding receipt ${n}…`)
      const caption = pdfSafe(`Receipt: ${t.txn_date} ${t.merchant} ${formatCents(t.total_cents)}${fs.length > 1 ? ` (page ${f.page_no})` : ''}`)
      try {
        const bytes = new Uint8Array(await (await fetchFile(f.storage_path)).arrayBuffer())
        if (f.mime === 'application/pdf') {
          const src = await PDFDocument.load(bytes, { ignoreEncryption: true })
          const pages = await doc.copyPages(src, src.getPageIndices())
          pages.forEach((p, i) => { doc.addPage(p); if (i === 0) p.drawText(caption, { x: 20, y: 12, size: 8, font, color: muted }) })
        } else {
          const img = f.mime === 'image/png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes)
          const p = doc.addPage([PW, PH])
          const s = Math.min((PW - 2 * M) / img.width, (PH - 2 * M - 20) / img.height, 1)
          p.drawText(caption, { x: M, y: PH - M, size: 10, font: bold, color: ink })
          p.drawImage(img, { x: M, y: PH - M - 12 - img.height * s, width: img.width * s, height: img.height * s })
        }
      } catch (e) {
        const p = doc.addPage([PW, PH])
        p.drawText(caption, { x: M, y: PH - M, size: 10, font: bold, color: ink })
        p.drawText(pdfSafe(`This receipt file could not be added (${(e as Error).message}). It is still stored in the app.`), { x: M, y: PH - M - 16, size: 9, font, color: muted })
      }
    }
  }
  const pages = doc.getPages()
  pages.forEach((p, i) => p.drawText(`Page ${i + 1} of ${pages.length}`, { x: p.getWidth() - M - 60, y: 18, size: 7.5, font, color: muted }))
  return new Blob([(await doc.save()) as Uint8Array<ArrayBuffer>], { type: 'application/pdf' })
}
