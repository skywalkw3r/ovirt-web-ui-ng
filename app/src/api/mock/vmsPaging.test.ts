import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockRequest, resetMockVms } from './handlers'

// GET /vms honours the engine's paging shape (#79): `sortby <field> asc|desc`
// and `page N` ride inside search=, max= sets the window size. Without max=
// the read stays the unbounded full collection the small-install path uses.
describe('GET /vms paging (mock)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.stubEnv('VITE_MOCK_SCALE', '')
    resetMockVms()
    vi.useRealTimers()
  })

  async function names(path: string): Promise<string[]> {
    const settled = mockRequest(path, {})
    await vi.advanceTimersByTimeAsync(500)
    const body = (await settled) as { vm?: { name: string }[] }
    return (body.vm ?? []).map((vm) => vm.name)
  }

  const q = (search: string, max?: number) =>
    `/vms?search=${encodeURIComponent(search)}${max === undefined ? '' : `&max=${max}`}`

  it('serves the whole collection without max=, as before', async () => {
    vi.stubEnv('VITE_MOCK_SCALE', '600')
    resetMockVms()
    expect((await names('/vms')).length).toBeGreaterThan(600)
    expect((await names('/vms?follow=tags')).length).toBeGreaterThan(600)
  })

  it('serves consecutive, non-overlapping windows of max rows', async () => {
    vi.stubEnv('VITE_MOCK_SCALE', '600')
    resetMockVms()
    const all = await names(q('sortby name asc'))
    const first = await names(q('sortby name asc page 1', 50))
    const second = await names(q('sortby name asc page 2', 50))
    expect(first).toEqual(all.slice(0, 50))
    expect(second).toEqual(all.slice(50, 100))
    // past the end: an empty window, not an error
    expect(await names(q('sortby name asc page 999', 50))).toEqual([])
  })

  it('reads max= alone as the first window', async () => {
    expect(await names('/vms?max=3')).toHaveLength(3)
  })

  it('sorts by the sortby field in both directions', async () => {
    const asc = await names(q('sortby name asc'))
    const desc = await names(q('sortby name desc'))
    expect(desc).toEqual([...asc].reverse())
  })

  it('keeps the criteria in front of the tail clauses', async () => {
    const all = await names(q('status=up'))
    const paged = await names(q('status=up sortby name asc page 1', 100))
    expect(paged.length).toBe(all.length)
    expect([...paged].sort()).toEqual([...all].sort())
  })
})
