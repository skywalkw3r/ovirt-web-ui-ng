import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createVm,
  getVm,
  getVmAllContentDevices,
  getVmTpmEnabled,
  listVmAffinityGroups,
  listVms,
  vmPagedSearch,
} from './vms'
import { clearSessionToken, setSessionToken } from '../session'
import { isFollowDenied, resetFollowDenials } from '../followDegrade'

// Transport-level fetch stub (mirrors mockFetch in affinity.test.ts) but
// sequenced: each entry answers the next fetch, so a test can script the
// follow→bare degrade and the poll tick that follows it. Assert the URLs the
// resource emits — the point of these tests is the sticky-degrade wiring.
function mockFetchSequence(responses: Array<{ status: number; payload?: unknown }>) {
  const fn = vi.fn()
  for (const { status, payload } of responses) {
    fn.mockResolvedValueOnce({
      ok: status >= 200 && status < 300,
      status,
      json: () =>
        payload === undefined ? Promise.reject(new Error('no body')) : Promise.resolve(payload),
    })
  }
  vi.stubGlobal('fetch', fn)
  return fn
}

const urlsOf = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.map((c) => c[0] as string)

beforeEach(() => {
  setSessionToken('tok-123')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  clearSessionToken()
  vi.unstubAllGlobals()
  resetFollowDenials()
  vi.restoreAllMocks()
})

describe('listVms — sticky follow degrade', () => {
  it('degrades a 5xx followed list to the bare list and skips the follow on later ticks', async () => {
    const fetchMock = mockFetchSequence([
      { status: 500, payload: { fault: { reason: 'boom' } } },
      { status: 200, payload: { vm: [{ id: 'vm-01', name: 'one' }] } },
      { status: 200, payload: { vm: [{ id: 'vm-01', name: 'one' }] } },
    ])

    await expect(listVms({ follow: 'tags,statistics' })).resolves.toHaveLength(1)
    expect(isFollowDenied('vms.list:tags,statistics')).toBe(true)

    // a subsequent poll tick jumps straight to the bare read — no doomed follow
    await expect(listVms({ follow: 'tags,statistics' })).resolves.toHaveLength(1)

    const urls = urlsOf(fetchMock)
    expect(urls[0]).toContain('follow=')
    expect(urls[1]).not.toContain('follow=')
    expect(urls[2]).not.toContain('follow=')
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('propagates a 4xx on the followed list without denying', async () => {
    mockFetchSequence([{ status: 403, payload: { fault: { reason: 'forbidden' } } }])
    await expect(listVms({ follow: 'tags,statistics' })).rejects.toMatchObject({ status: 403 })
    expect(isFollowDenied('vms.list:tags,statistics')).toBe(false)
  })

  it('reads bare (no degrade wrapper) when no follow is requested', async () => {
    const fetchMock = mockFetchSequence([{ status: 200, payload: { vm: [] } }])
    await expect(listVms()).resolves.toEqual([])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(urlsOf(fetchMock)[0]).not.toContain('follow=')
  })
})

// Server-side paging (#79): one window per read, the engine's search doing
// the sort and the windowing. Without `paging` the URL must stay exactly the
// full-collection read small installs issue today.
describe('listVms — paged read', () => {
  const paging = { page: 3, max: 50, sortBy: { field: 'name', direction: 'asc' as const } }

  it('composes criteria, sortby and page in the order the grammar accepts', () => {
    expect(vmPagedSearch(undefined, paging)).toBe('sortby name asc page 3')
    expect(vmPagedSearch('  ', paging)).toBe('sortby name asc page 3')
    expect(
      vmPagedSearch('status=up', { ...paging, sortBy: { field: 'memory', direction: 'desc' } }),
    ).toBe('status=up sortby memory desc page 3')
  })

  it('sends the window as search tail plus max=', async () => {
    const fetchMock = mockFetchSequence([{ status: 200, payload: { vm: [] } }])
    await listVms({ search: 'status=up', follow: 'tags', paging })
    expect(urlsOf(fetchMock)[0]).toMatch(
      /\/vms\?search=status%3Dup%20sortby%20name%20asc%20page%203&follow=tags&max=50$/,
    )
  })

  it('keeps the window (search tail and max=) on the follow-degraded bare read', async () => {
    const fetchMock = mockFetchSequence([
      { status: 500, payload: { fault: { reason: 'boom' } } },
      { status: 200, payload: { vm: [] } },
    ])
    await listVms({ follow: 'tags,statistics', paging })
    expect(urlsOf(fetchMock)[1]).toMatch(/\/vms\?search=sortby%20name%20asc%20page%203&max=50$/)
  })

  it('leaves the unpaged URLs exactly as before', async () => {
    const fetchMock = mockFetchSequence([
      { status: 200, payload: { vm: [] } },
      { status: 200, payload: { vm: [] } },
      { status: 200, payload: { vm: [] } },
    ])
    await listVms()
    await listVms({ follow: 'tags' })
    await listVms({ search: 'name=web*', follow: 'tags,statistics' })
    const urls = urlsOf(fetchMock)
    expect(urls[0]).toMatch(/\/vms$/)
    expect(urls[1]).toMatch(/\/vms\?follow=tags$/)
    expect(urls[2]).toMatch(/\/vms\?search=name%3Dweb\*&follow=tags%2Cstatistics$/)
  })
})

describe('getVm — sticky progressive follow chain', () => {
  it('walks the chain on first discovery and skips the failed step on later ticks', async () => {
    const fetchMock = mockFetchSequence([
      { status: 500, payload: { fault: { reason: 'no host link' } } },
      { status: 200, payload: { id: 'vm-01', name: 'one' } },
      { status: 200, payload: { id: 'vm-01', name: 'one' } },
    ])

    await expect(getVm('vm-01')).resolves.toMatchObject({ id: 'vm-01' })
    expect(isFollowDenied('vms.get:vm-01:cluster,template,host,statistics')).toBe(true)

    await expect(getVm('vm-01')).resolves.toMatchObject({ id: 'vm-01' })

    const urls = urlsOf(fetchMock)
    expect(urls[0]).toContain('follow=cluster,template,host,statistics')
    expect(urls[1]).toContain('follow=cluster,template,statistics')
    // the second call jumps straight to the known-good step — host never re-probed
    expect(urls[2]).toContain('follow=cluster,template,statistics')
    expect(urls[2]).not.toContain('host')
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('keeps the denial per VM — a different VM still tries the richest follow', async () => {
    const fetchMock = mockFetchSequence([
      { status: 500, payload: { fault: { reason: 'no host' } } },
      { status: 200, payload: { id: 'vm-01', name: 'one' } },
      { status: 200, payload: { id: 'vm-02', name: 'two' } },
    ])

    await getVm('vm-01')
    await expect(getVm('vm-02')).resolves.toMatchObject({ id: 'vm-02' })

    const urls = urlsOf(fetchMock)
    expect(urls[2]).toContain('/vms/vm-02?follow=cluster,template,host,statistics')
    expect(isFollowDenied('vms.get:vm-02:cluster,template,host,statistics')).toBe(false)
  })

  it('propagates a 4xx immediately without walking the chain', async () => {
    const fetchMock = mockFetchSequence([{ status: 404, payload: { fault: { reason: 'gone' } } }])
    await expect(getVm('vm-404')).rejects.toMatchObject({ status: 404 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('listVmAffinityGroups — follow=vms degrade', () => {
  it('degrades a 5xx follow=vms to a bare read (empty membership) and denies', async () => {
    const fetchMock = mockFetchSequence([
      { status: 500, payload: { fault: { reason: 'cannot follow vms' } } },
      { status: 200, payload: { affinity_group: [{ id: 'ag-1', name: 'g1' }] } },
    ])

    await expect(listVmAffinityGroups('cluster-01', 'vm-01')).resolves.toEqual([])
    expect(isFollowDenied('affinitygroups:vms')).toBe(true)

    const urls = urlsOf(fetchMock)
    expect(urls[0]).toContain('affinitygroups?follow=vms')
    expect(urls[1]).toContain('affinitygroups')
    expect(urls[1]).not.toContain('follow=')
  })

  it('keeps 404 → [] outside the helper', async () => {
    mockFetchSequence([{ status: 404, payload: { fault: { reason: 'no cluster' } } }])
    await expect(listVmAffinityGroups('cluster-x', 'vm-01')).resolves.toEqual([])
  })

  it('filters the followed groups to the ones the VM belongs to', async () => {
    mockFetchSequence([
      {
        status: 200,
        payload: {
          affinity_group: [
            { id: 'ag-1', name: 'g1', vms: { vm: [{ id: 'vm-01' }] } },
            { id: 'ag-2', name: 'g2', vms: { vm: [{ id: 'vm-99' }] } },
          ],
        },
      },
    ])
    const groups = await listVmAffinityGroups('cluster-01', 'vm-01')
    expect(groups.map((g) => g.id)).toEqual(['ag-1'])
  })
})

describe('getVmAllContentDevices', () => {
  it('reads every all_content device flag, coercing the string forms', async () => {
    const fetchMock = mockFetchSequence([
      {
        status: 200,
        payload: {
          id: 'vm-01',
          name: 'one',
          console: { enabled: 'true' },
          virtio_scsi: { enabled: 'false' },
          soundcard_enabled: 'true',
          rng_device: { source: 'urandom', rate: { bytes: '64', period: '2000' } },
          tpm_enabled: 'false',
        },
      },
    ])
    await expect(getVmAllContentDevices('vm 01')).resolves.toEqual({
      serialConsoleEnabled: true,
      virtioScsiEnabled: false,
      soundcardEnabled: true,
      rngDevice: { source: 'urandom', rate: { bytes: 64, period: 2000 } },
      tpmEnabled: false,
    })
    expect(urlsOf(fetchMock)[0]).toMatch(/\/vms\/vm%2001\?all_content=true$/)
  })

  it('reads absent keys as no device', async () => {
    mockFetchSequence([{ status: 200, payload: { id: 'vm-01', name: 'one' } }])
    await expect(getVmAllContentDevices('vm-01')).resolves.toEqual({
      serialConsoleEnabled: false,
      virtioScsiEnabled: false,
      soundcardEnabled: false,
      rngDevice: undefined,
      tpmEnabled: false,
    })
  })
})

describe('getVmTpmEnabled', () => {
  it('reads the VM with all_content=true and coerces the string boolean', async () => {
    const fetchMock = mockFetchSequence([
      { status: 200, payload: { id: 'vm-01', name: 'one', tpm_enabled: 'true' } },
    ])
    await expect(getVmTpmEnabled('vm-01')).resolves.toBe(true)
    expect(urlsOf(fetchMock)[0]).toMatch(/\/vms\/vm-01\?all_content=true$/)
  })

  it('reads an engine without the key (older than 4.4.5) as no TPM', async () => {
    mockFetchSequence([{ status: 200, payload: { id: 'vm-01', name: 'one' } }])
    await expect(getVmTpmEnabled('vm-01')).resolves.toBe(false)
  })

  it('surfaces a fault instead of guessing', async () => {
    mockFetchSequence([{ status: 403, payload: { fault: { reason: 'Forbidden' } } }])
    await expect(getVmTpmEnabled('vm-01')).rejects.toMatchObject({ status: 403 })
  })
})

describe('createVm tpm_enabled', () => {
  const spec = { name: 'n', templateName: 'Blank', clusterName: 'Default', memoryBytes: 1024 }
  const bodyOf = (fn: ReturnType<typeof vi.fn>) =>
    JSON.parse((fn.mock.calls[0]![1] as { body: string }).body) as Record<string, unknown>

  it('omits tpm_enabled when unset so the engine copies the template device', async () => {
    const fetchMock = mockFetchSequence([{ status: 201, payload: { id: 'vm-9', name: 'n' } }])
    await createVm(spec)
    expect(bodyOf(fetchMock)).not.toHaveProperty('tpm_enabled')
  })

  it('sends an explicit value', async () => {
    const fetchMock = mockFetchSequence([{ status: 201, payload: { id: 'vm-9', name: 'n' } }])
    await createVm({ ...spec, tpmEnabled: false })
    expect(bodyOf(fetchMock)).toMatchObject({ tpm_enabled: false })
  })
})
