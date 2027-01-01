// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const { retry, readReceipt, loadReceipt } = vi.hoisted(() => ({
  retry: vi.fn(async () => undefined), readReceipt: vi.fn(async () => 'extracted'), loadReceipt: vi.fn(),
}))
vi.mock('../lib/api', () => ({ rpc: { retry }, loadReceipt, fileUrl: async () => 'https://example.test/1.jpg' }))
vi.mock('../lib/ocr', () => ({ readReceipt }))
vi.mock('../lib/supabase', () => ({ supabase: {} }))
vi.mock('./ExpenseForm', () => ({ ExpenseForm: () => null }))
import { ReceiptReview } from './ReceiptReview'

const show = (status: string) => {
  loadReceipt.mockResolvedValue({ row: { id: 'r1', status, state: status, issues: [], fields: null },
    files: [{ id: 'f1', mime: 'image/jpeg', page_no: 1, storage_path: 'x' }], duplicates: [] })
  render(<ReceiptReview id="r1" refs={{ rules: [] } as never} isParent onDone={() => undefined} onChanged={() => undefined} />)
}
afterEach(() => { cleanup(); vi.clearAllMocks() })

it('a receipt that needs a check can be read again from its photo', async () => {
  show('needs_review')
  fireEvent.click(await screen.findByText('Read the photo again'))
  await waitFor(() => expect(loadReceipt).toHaveBeenCalledTimes(2))   // the fresh reading is loaded
  expect(retry).toHaveBeenCalledWith('r1')
  expect(readReceipt).toHaveBeenCalledOnce()
})

it('a posted receipt cannot be read again', async () => {
  show('posted')
  await screen.findByAltText('Receipt photo 1')
  expect(screen.queryByText('Read the photo again')).toBeNull()
})
