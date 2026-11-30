// @vitest-environment jsdom
import '../test/env'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, FIND_TIMEOUT_MS, renderWithProviders } from '../test/render'
import { hosts as mockHosts, storageDomains as mockStorageDomains } from '../api/mock/handlers'
import { DashboardPage } from './DashboardPage'

// The transport is wrapped (not replaced): every request still lands in the
// mock engine, but one collection can be failed to prove the cards are
// isolated from each other — the fixtures have no failure knob of their own.
type Request = (path: string, opts?: unknown) => Promise<unknown>
const { requestSpy, passthrough } = vi.hoisted(() => ({
  requestSpy: vi.fn<(path: string, opts?: unknown) => Promise<unknown>>(),
  passthrough: { request: null as ((path: string, opts?: unknown) => Promise<unknown>) | null },
}))
vi.mock('../api/transport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/transport')>()
  passthrough.request = actual.request as Request
  requestSpy.mockImplementation(actual.request as Request)
  return { ...actual, request: requestSpy }
})

function failCollection(prefix: string, error: Error): void {
  requestSpy.mockImplementation((path, opts) =>
    path.startsWith(prefix) ? Promise.reject(error) : passthrough.request!(path, opts),
  )
}
const requested = () => requestSpy.mock.calls.map(([path]) => path)

// The three collections the API-root summary can stand in for.
const SUMMARY_LISTS = ['/vms', '/hosts', '/storagedomains']
const isSummaryList = (path: string) =>
  SUMMARY_LISTS.some(
    (prefix) => path.startsWith(prefix) && /^(\?|$)/.test(path.slice(prefix.length)),
  )

// Holds the VM, host and storage-domain lists pending until release() while
// every other request (the API root included) passes through; rewriteRoot
// lets a test replace the root payload the engine returns.
function holdSummaryLists(rewriteRoot?: (root: Record<string, unknown>) => unknown) {
  let open!: () => void
  const gate = new Promise<void>((resolve) => (open = resolve))
  requestSpy.mockImplementation(async (path, opts) => {
    if (isSummaryList(path)) await gate
    const response = await passthrough.request!(path, opts)
    return path === '' && rewriteRoot ? rewriteRoot(response as Record<string, unknown>) : response
  })
  return { release: () => open() }
}

const inventoryRow = async (name: string) =>
  (
    await within(
      await screen.findByRole('grid', { name: 'Resource inventory' }, { timeout: FIND_TIMEOUT_MS }),
    ).findByRole('link', { name }, { timeout: FIND_TIMEOUT_MS })
  ).closest('tr')!

afterEach(() => {
  requestSpy.mockReset()
  requestSpy.mockImplementation(passthrough.request!)
})

describe('DashboardPage', () => {
  it('renders every card from its skeleton into the fixture data', async () => {
    renderWithProviders(<DashboardPage />)

    await screen.findByRole('heading', { level: 1, name: 'Dashboard' })
    // loading: each card announces its own skeleton
    expect(screen.getByText('Loading engine information')).toBeDefined()
    expect(screen.getByText('Loading events')).toBeDefined()
    expect(screen.getByText('Loading Storage utilization')).toBeDefined()

    // populated — Details
    await screen.findByText('oVirt Engine (mock)', undefined, { timeout: FIND_TIMEOUT_MS })
    expect(screen.getByText('4.5.7-mock')).toBeDefined()
    expect(screen.getByText('admin@internal')).toBeDefined()
    await screen.findByText('Admin', undefined, { timeout: FIND_TIMEOUT_MS })

    // Storage capacity tile: the fullest domain is the busiest one
    const storage = await screen.findByRole(
      'region',
      { name: 'Storage' },
      { timeout: FIND_TIMEOUT_MS },
    )
    await within(storage).findByRole('link', { name: 'data' }, { timeout: FIND_TIMEOUT_MS })

    // Activity: the four newest audit lines, newest first (ev-15 in the fixture)
    const activity = await screen.findByRole(
      'region',
      { name: 'Latest events' },
      {
        timeout: FIND_TIMEOUT_MS,
      },
    )
    const lines = within(activity).getAllByRole('listitem')
    expect(lines).toHaveLength(4)
    expect(lines[0].textContent).toContain('User admin@internal logged out.')
    expect(screen.getByRole('link', { name: 'View all events' })).toBeDefined()

    // Inventory: one row per collection, totals in their own column (no
    // "1 Data centers" plural bug), non-zero statuses as labels. Status link
    // names allow an optional space: jsdom drops the one before the
    // screen-reader word that browsers keep.
    const inventory = screen.getByRole('grid', { name: 'Resource inventory' })
    const vmRow = (
      await within(inventory).findByRole('link', { name: 'Virtual machines' })
    ).closest('tr')!
    await within(vmRow).findByText('10', undefined, { timeout: FIND_TIMEOUT_MS })
    expect(within(vmRow).getByRole('link', { name: /^4 ?running$/ })).toBeDefined()
    expect(within(vmRow).getByRole('link', { name: /^1 ?not responding$/ })).toBeDefined()
    // the admin-only hosts row rides its own (slower-cadence) query
    await within(inventory).findByRole(
      'link',
      { name: /^1 ?in maintenance$/ },
      { timeout: FIND_TIMEOUT_MS },
    )
    // collections the engine reports no status for render an em dash
    const clusterRow = within(inventory).getByRole('link', { name: 'Clusters' }).closest('tr')!
    expect(within(clusterRow).getByText('no status reported')).toBeDefined()

    // the footer aggregates what needs attention once every row has answered
    const issues = await screen.findByRole(
      'list',
      { name: 'Inventory issues' },
      { timeout: FIND_TIMEOUT_MS },
    )
    expect(within(issues).getByText('2 need attention')).toBeDefined()
    expect(within(issues).getByRole('link', { name: '1 VM is not responding' })).toBeDefined()
    expect(within(issues).getByRole('link', { name: '1 host has updates available' })).toBeDefined()

    // every skeleton has been replaced
    await waitFor(() => expect(screen.queryByText(/^Loading /)).toBeNull(), {
      timeout: FIND_TIMEOUT_MS,
    })
    expect(screen.queryByText(/^Could not load/)).toBeNull()
  })

  it('confines a failing collection to its own card and recovers it on Retry', async () => {
    const user = userEvent.setup()
    failCollection('/events', new ApiError(503, 'Service Unavailable', 'Engine is restarting'))
    renderWithProviders(<DashboardPage />)

    await screen.findByText('Could not load events', undefined, { timeout: FIND_TIMEOUT_MS })
    expect(screen.getByText('Engine is restarting')).toBeDefined()
    // the neighbours are unaffected
    await screen.findByText('oVirt Engine (mock)', undefined, { timeout: FIND_TIMEOUT_MS })
    const storage = await screen.findByRole(
      'region',
      { name: 'Storage' },
      { timeout: FIND_TIMEOUT_MS },
    )
    await within(storage).findByText(/free$/, undefined, { timeout: FIND_TIMEOUT_MS })
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1)

    // engine back: Retry refetches only the failed feed
    requestSpy.mockImplementation(passthrough.request!)
    await user.click(screen.getByRole('button', { name: 'Retry' }))

    await screen.findByText('User admin@internal logged out.', undefined, {
      timeout: FIND_TIMEOUT_MS,
    })
    expect(screen.queryByText('Could not load events')).toBeNull()
  })

  it('shows a capacity tile per resource and the by-cluster table to an admin', async () => {
    renderWithProviders(<DashboardPage />)

    // each tile settles into free capacity, a status word and a used line
    for (const name of ['CPU', 'Memory', 'Storage']) {
      const tile = await screen.findByRole('region', { name }, { timeout: FIND_TIMEOUT_MS })
      await within(tile).findByText(/free$/, undefined, { timeout: FIND_TIMEOUT_MS })
      expect(within(tile).getByText(/^\d+% used$/)).toBeDefined()
      expect(within(tile).getByText(/^(Normal|Moderate|High|Critical)$/)).toBeDefined()
      expect(
        within(tile).getByRole('img', { name: new RegExp(`^${name}: \\d+% used$`) }),
      ).toBeDefined()
    }
    // the compute tiles carry the allocation estimate
    const cpu = screen.getByRole('region', { name: 'CPU' })
    await within(cpu).findByText('Allocated:', undefined, { timeout: FIND_TIMEOUT_MS })

    const byCluster = await screen.findByRole(
      'grid',
      { name: 'Utilization by cluster' },
      { timeout: FIND_TIMEOUT_MS },
    )
    // header row plus at least one cluster that has hosts
    expect(within(byCluster).getAllByRole('row').length).toBeGreaterThan(1)
  })

  it('shows the API-root summary totals while the lists load, then the list-derived view', async () => {
    const { release } = holdSummaryLists()
    renderWithProviders(<DashboardPage />)

    // the mock derives the summary from its fixtures; its storage-domain total
    // counts the image repository the list-derived total leaves out
    const vmRow = await inventoryRow('Virtual machines')
    await within(vmRow).findByText('10', undefined, { timeout: FIND_TIMEOUT_MS })
    const hostRow = await inventoryRow('Hosts')
    await within(hostRow).findByText(String(mockHosts.length), undefined, {
      timeout: FIND_TIMEOUT_MS,
    })
    const domainRow = await inventoryRow('Storage domains')
    await within(domainRow).findByText(String(mockStorageDomains.length), undefined, {
      timeout: FIND_TIMEOUT_MS,
    })
    // the breakdown is still loading: no status labels, and the status cell
    // carries the loading announcement the total cell gave up
    expect(within(vmRow).getByText('Loading Virtual machines status')).toBeDefined()
    expect(within(vmRow).queryByText('Loading Virtual machines')).toBeNull()
    expect(within(vmRow).queryByRole('link', { name: /running$/ })).toBeNull()
    expect(within(hostRow).getByText('Loading Hosts status')).toBeDefined()
    expect(within(domainRow).getByText('Loading Storage domains status')).toBeDefined()
    // nothing is claimed healthy while lists are pending
    expect(screen.queryByRole('list', { name: 'Inventory issues' })).toBeNull()
    expect(screen.getByText('Checking inventory health')).toBeDefined()

    release()

    // list-derived totals and the per-status breakdown, as before
    await within(vmRow).findByRole('link', { name: /^4 ?running$/ }, { timeout: FIND_TIMEOUT_MS })
    expect(within(vmRow).getByText('10')).toBeDefined()
    await within(hostRow).findByRole(
      'link',
      { name: /^1 ?in maintenance$/ },
      { timeout: FIND_TIMEOUT_MS },
    )
    const listDomains = mockStorageDomains.filter((domain) => domain.type !== 'image').length
    await within(domainRow).findByText(String(listDomains), undefined, {
      timeout: FIND_TIMEOUT_MS,
    })
    await waitFor(() => expect(screen.queryByText(/ status$/)).toBeNull(), {
      timeout: FIND_TIMEOUT_MS,
    })
    await screen.findByRole('list', { name: 'Inventory issues' }, { timeout: FIND_TIMEOUT_MS })
  })

  it('takes the pending totals from the summary, not the lists', async () => {
    const { release } = holdSummaryLists((root) => ({
      ...root,
      summary: {
        vms: { total: '1234', active: '1000' },
        hosts: { total: 56, active: 50 },
        storage_domains: { total: '78' },
      },
    }))
    renderWithProviders(<DashboardPage />)

    await within(await inventoryRow('Virtual machines')).findByText('1234', undefined, {
      timeout: FIND_TIMEOUT_MS,
    })
    await within(await inventoryRow('Hosts')).findByText('56', undefined, {
      timeout: FIND_TIMEOUT_MS,
    })
    await within(await inventoryRow('Storage domains')).findByText('78', undefined, {
      timeout: FIND_TIMEOUT_MS,
    })

    release()

    const vmRow = await inventoryRow('Virtual machines')
    await within(vmRow).findByText('10', undefined, { timeout: FIND_TIMEOUT_MS })
    expect(within(vmRow).queryByText('1234')).toBeNull()
  })

  it('keeps the skeletons while the lists load when the API root has no summary', async () => {
    const { release } = holdSummaryLists(({ summary: _summary, ...root }) => root)
    renderWithProviders(<DashboardPage />)

    // the root has landed (Details populated) but the totals stay skeletons
    await screen.findByText('oVirt Engine (mock)', undefined, { timeout: FIND_TIMEOUT_MS })
    const vmRow = await inventoryRow('Virtual machines')
    expect(within(vmRow).getByText('Loading Virtual machines')).toBeDefined()
    expect(within(vmRow).queryByText('Loading Virtual machines status')).toBeNull()
    await within(await inventoryRow('Hosts')).findByText('Loading Hosts', undefined, {
      timeout: FIND_TIMEOUT_MS,
    })
    expect(
      within(await inventoryRow('Storage domains')).getByText('Loading Storage domains'),
    ).toBeDefined()

    release()

    await within(vmRow).findByText('10', undefined, { timeout: FIND_TIMEOUT_MS })
    await within(vmRow).findByRole('link', { name: /^4 ?running$/ }, { timeout: FIND_TIMEOUT_MS })
  })

  it('shows a failed list as unavailable even when the summary has its total', async () => {
    failCollection('/vms', new ApiError(503, 'Service Unavailable', 'Engine is restarting'))
    renderWithProviders(<DashboardPage />)

    const vmRow = await inventoryRow('Virtual machines')
    await within(vmRow).findByText('Virtual machines unavailable', undefined, {
      timeout: FIND_TIMEOUT_MS,
    })
    expect(within(vmRow).queryByText('10')).toBeNull()
    expect(within(vmRow).getByText('—')).toBeDefined()
  })

  it('never issues the admin-only host reads for a user-tier session and hides their rows', async () => {
    renderWithProviders(<DashboardPage />, { user: 'demo@internal' })

    await screen.findByText('Standard user', undefined, { timeout: FIND_TIMEOUT_MS })
    expect(screen.getByText('demo@internal')).toBeDefined()
    const inventory = screen.getByRole('grid', { name: 'Resource inventory' })
    await within(inventory).findByRole(
      'link',
      { name: /^4 ?running$/ },
      { timeout: FIND_TIMEOUT_MS },
    )
    expect(within(inventory).queryByText('Hosts')).toBeNull()
    expect(within(inventory).queryByText('Data centers')).toBeNull()
    expect(within(inventory).queryByText('Gluster volumes')).toBeNull()
    // the user tier has no /storage route: the name is plain text
    expect(within(inventory).getByText('Storage domains').closest('a')).toBeNull()
    // and the footer only reports what this tier can see
    const issues = await screen.findByRole(
      'list',
      { name: 'Inventory issues' },
      { timeout: FIND_TIMEOUT_MS },
    )
    expect(within(issues).queryByText(/updates available/)).toBeNull()
    // capacity: storage only; the host-fed tiles and the cluster table are admin-only
    await screen.findByRole('region', { name: 'Storage' }, { timeout: FIND_TIMEOUT_MS })
    expect(screen.queryByRole('region', { name: 'CPU' })).toBeNull()
    expect(screen.queryByRole('grid', { name: 'Utilization by cluster' })).toBeNull()
    expect(requested().some((path) => path.startsWith('/hosts'))).toBe(false)
  })
})
