import { useQuery, useQueryClient } from '@tanstack/react-query'
import { listVms, listVmsReportedDevices, type VmListPaging } from '../api/resources/vms'
import type { ColumnSort } from './useColumnSort'
import type { Vm } from '../api/schemas/vm'
import { isActiveEngineWan } from '../servers/registry'
import { useSettings } from '../settings/SettingsProvider'

// Query-key builders for the VM collection. `all` is the bare prefix every VM
// mutation invalidates (it covers each searched list entry); `list` the
// per-search entry useVms polls ('' and undefined normalize to the same
// entry — see useVms); `detail` the single-VM read useVm registers, which
// the per-VM subcollection slices nest under (['vm', id, <slice>]) so a
// detail invalidation reaches them by prefix. Every entry mirrors the exact
// shape its read and its invalidations were hand-typing before the builders
// existed — the pins live in queryKeys.test.ts; changing one is a cache-
// contract change.
export const vmKeys = {
  all: ['vms'] as const,
  list: (search = '') => ['vms', search] as const,
  // one server-side window (useVmsPage). The object in second position can
  // never equal a list entry's search string, so windows and full lists
  // never share an entry, while the ['vms'] prefix still covers both.
  page: (search: string, paging: VmListPaging) =>
    [
      'vms',
      {
        search,
        page: paging.page,
        max: paging.max,
        sortBy: `${paging.sortBy.field} ${paging.sortBy.direction}`,
      },
    ] as const,
  // useHostedEngineHostId's bare (no-follow) probe — deliberately NOT a
  // searched list entry, but still under the ['vms'] invalidation prefix
  hostedEngineHost: ['vms', 'hosted-engine-host'] as const,
  // useVmReportedIps' id → reported-devices map (the IP Addresses column). Deliberately
  // OUTSIDE the ['vms'] prefix: prefix readers (FolderTreePanel's
  // getQueriesData over tagKeys.taggedList('vms')) expect Vm[] under it, and
  // this entry is a map. It refreshes on its own poll, not on VM mutations.
  reportedIps: (search = '') => ['vm-reported-ips', search] as const,
  detail: (id: string) => ['vm', id] as const,
  disks: (id: string) => ['vm', id, 'disks'] as const,
  nics: (id: string) => ['vm', id, 'nics'] as const,
  nicStatistics: (id: string, nicId: string) => ['vm', id, 'nics', nicId, 'statistics'] as const,
  snapshots: (id: string) => ['vm', id, 'snapshots'] as const,
  statistics: (id: string) => ['vm', id, 'statistics'] as const,
  consoles: (id: string) => ['vm', id, 'consoles'] as const,
  cdrom: (id: string, current: boolean) => ['vm', id, 'cdrom', current] as const,
  tags: (id: string) => ['vm', id, 'tags'] as const,
  sessions: (id: string) => ['vm', id, 'sessions'] as const,
  applications: (id: string) => ['vm', id, 'applications'] as const,
  hostDevices: (id: string) => ['vm', id, 'hostDevices'] as const,
  mediatedDevices: (id: string) => ['vm', id, 'mediatedDevices'] as const,
  reportedDevices: (id: string) => ['vm', id, 'reportedDevices'] as const,
  affinityLabels: (id: string) => ['vm', id, 'affinityLabels'] as const,
  // the Affinity Labels tab's add-picker reads the GLOBAL label collection,
  // cached per VM so its entry follows the tab's lifetime
  affinityLabelPicker: (id: string) => ['vm', id, 'affinityLabelPicker'] as const,
  // affinity groups live on the cluster; keyed by both ids (useVmAffinityGroups)
  affinityGroups: (id: string, clusterId: string | undefined) =>
    ['vm', id, 'affinityGroups', clusterId] as const,
  affinityGroupPicker: (id: string, clusterId: string) =>
    ['vm', id, 'affinityGroupPicker', clusterId] as const,
  permissions: (id: string) => ['vm', id, 'permissions'] as const,
  errata: (id: string) => ['vm', id, 'errata'] as const,
  // the event feed is the global /events narrowed by vm.name= — keyed by NAME
  events: (name: string) => ['vm', name, 'events'] as const,
}

// Poll cadence mirrors legacy background-refresh (10s); TanStack pauses
// refetching automatically while the tab is hidden. This constant is the
// default — the live cadence comes from useSettings (Preferences).
export const VM_POLL_INTERVAL_MS = 10_000

// Payload-aware poll floor: /vms is an unbounded full-collection read (plus
// the server-side follow=tags join), so on a large install every tick
// re-downloads MB-scale JSON and re-parses it on the main thread. Small
// installs keep the snappy user-set cadence exactly; past the thresholds the
// interval floors at the infra (30s) / admin (60s) cadences so the poll cost
// scales with the payload instead of hammering the engine every 10s.
// Exported for the unit test; undefined count (nothing fetched yet) keeps
// the user cadence so the first load isn't slowed.
// `wan` (deployer-marked high-latency engine — isActiveEngineWan) floors the
// cadence at the 30s infra rate regardless of count: on such a link even a
// small collection's round-trip is seconds-scale, and a 10s cadence just
// queues overlapping waits. The size floors still apply on top.
export function vmPollIntervalMs(
  settingMs: number,
  vmCount: number | undefined,
  wan = false,
): number {
  const sizeFloor = vmCount === undefined ? 0 : vmCount > 2000 ? 60_000 : vmCount > 500 ? 30_000 : 0
  return Math.max(settingMs, sizeFloor, wan ? 30_000 : 0)
}

// Payload-aware follow shape, same philosophy as the poll floor above:
// follow=statistics multiplies both the engine's assembly work (a per-VM
// stat collection, server-side) and the payload several-fold, and it feeds
// exactly one list consumer — the Uptime column (elapsed.time; vm.start_time
// is creation/import, not the current run — see vmUptimeSeconds). On a large
// install, or over a WAN hop to a remote engine, that one follow term turns
// the seconds-scale bare list into a read that outruns the 30s transport
// timeout (observed: 500+ VMs on an engine reached over a WAN hop —
// the bare list answered in ~2s while follow=tags,statistics never
// finished). So statistics rides only while the collection is provably
// small; sharing the 500 threshold with the poll floor keeps "big install"
// meaning one thing. An unknown count (nothing fetched yet — possibly a huge
// install behind a slow link) starts light rather than gambling the first
// paint on the heaviest shape; a small install upgrades on the next tick,
// and Uptime renders its em dash for that one interval (the same rendering a
// degraded read produces, so no new UI state). tags always rides: folder
// membership, per-folder counts and label chips derive from it, and it is a
// cheap server-side join. Exported for the unit test.
export const VM_STATISTICS_FOLLOW_MAX = 500

// `wan` (deployer-marked engine — isActiveEngineWan) pins the light shape
// unconditionally: the observed WAN failure was exactly follow=statistics
// outrunning the transport timeout, so a marked engine never probes it at
// any collection size — Uptime shows its em dash there, tags still ride.
export function vmListFollow(vmCount: number | undefined, wan = false): string {
  if (wan) return 'tags'
  return vmCount !== undefined && vmCount <= VM_STATISTICS_FOLLOW_MAX ? 'tags,statistics' : 'tags'
}

// Search is part of the key so each query gets its own cache entry; the
// mutation hooks invalidate the bare ['vms'] prefix, which covers them all.
// follow=tags rides on every list read so folder membership, per-folder
// counts and label chips derive from the rows themselves instead of N+1
// per-VM tag queries (see followedTagsOf in useTags); follow=statistics is
// payload-aware (vmListFollow above). A 5xx or transport timeout on the
// followed read degrades to a bare list inside listVms — tags and uptime go
// absent rather than the list failing.
// `enabled` lets an opt-in consumer (the Pools grid's Running VMs column)
// share the list entry only while it needs it; every other caller omits it.
export function useVms(search?: string, { enabled = true }: { enabled?: boolean } = {}) {
  const { refreshIntervalMs } = useSettings()
  const queryClient = useQueryClient()
  // '' and undefined share the ['vms', ''] cache entry (empty search box,
  // membership tabs, no-arg callers) — normalize so every observer of that
  // key issues the identical URL (same-key-same-fn invariant; an empty
  // search= param would otherwise ride on some observers' reads). The follow
  // shape reads the CACHED count at fetch time, so it too is identical for
  // every observer of the key.
  const queryKey = vmKeys.list(search)
  return useQuery({
    queryKey,
    // isActiveEngineWan is read at fetch/interval time (not render) so every
    // observer of the key stays identical, mirroring the cached-count read.
    queryFn: () =>
      listVms({
        search: search || undefined,
        follow: vmListFollow(queryClient.getQueryData<Vm[]>(queryKey)?.length, isActiveEngineWan()),
      }),
    refetchInterval: (query) =>
      vmPollIntervalMs(refreshIntervalMs, query.state.data?.length, isActiveEngineWan()),
    enabled,
  })
}

// ---- Server-side paging (issue #79) ----------------------------------------
//
// Above VM_STATISTICS_FOLLOW_MAX VMs the full-collection read above is MB-scale
// per poll. The paged read asks the engine for ONE window instead, with the
// engine's search doing the sort and the windowing (listVms' `paging`). This
// is the read path only: the VMs page still observes useVms, because several
// things it derives today need the whole collection (folder counts in
// FolderTreePanel, the folder-subtree OR filter, folder:/tag: tokens, sorts
// on client-side joins, cross-page selection, CSV export of every filtered
// row) — see the pull request for #79 for what is left.
//
// "Large" means the same thing it means for the poll floor and the follow
// shape, so one threshold decides all three. Unknown count is NOT large: the
// caller has to learn the size from somewhere real first.
export function isLargeVmCollection(vmCount: number | undefined): boolean {
  return vmCount !== undefined && vmCount > VM_STATISTICS_FOLLOW_MAX
}

// VMs page column key → engine search sort field (`sortby <field>`). Only
// columns whose value is a plain VM attribute the search grammar can order by
// are listed; the rest (status renders without header sort; vCPUs, graphics,
// FQDN, IPs and the live gauges have no confirmed search field) are absent,
// and a paged read must not offer their header sort. UNVERIFIED against a
// live engine — the names follow webadmin's VM search vocabulary.
export const VM_SEARCH_SORT_FIELDS: Readonly<Record<string, string>> = {
  name: 'name',
  type: 'type',
  comment: 'comment',
  host: 'host',
  cluster: 'cluster',
  datacenter: 'datacenter',
  memory: 'memory',
  uptime: 'uptime',
  created: 'creationdate',
  description: 'description',
}

// The engine sort for a header sort; no header clicked pages by name so the
// windows are stable. undefined = this column cannot be sorted server-side.
export function vmSearchSortBy(sort: ColumnSort | null): VmListPaging['sortBy'] | undefined {
  if (sort === null) return { field: 'name', direction: 'asc' }
  const field = VM_SEARCH_SORT_FIELDS[sort.key]
  return field === undefined ? undefined : { field, direction: sort.direction }
}

export interface VmPage {
  rows: Vm[]
  // The engine reports no total for a searched collection (the list body is
  // just the rows), so "is there a next window" is inferred the way
  // webadmin's grid does it: a full window may have a successor, a short one
  // does not. A full last window therefore leads to one empty window.
  hasNextPage: boolean
}

// One window of the (searched) collection. Lives under the ['vms'] prefix so
// every VM mutation's invalidation reaches it, and stores plain Vm[] like the
// list entries, because prefix readers (FolderTreePanel's id lookups,
// VmTagsField) expect Vm[] under ['vms', …]; the window shape is applied in
// `select`. A page of at most a few hundred rows is cheap, so it follows
// statistics and polls at the user cadence under the same rules as a small
// collection (vmListFollow / vmPollIntervalMs with the window size as count).
export function useVmsPage(
  search: string | undefined,
  {
    page,
    perPage,
    sortBy,
    enabled = true,
  }: { page: number; perPage: number; sortBy: VmListPaging['sortBy']; enabled?: boolean },
) {
  const { refreshIntervalMs } = useSettings()
  const paging: VmListPaging = { page, max: perPage, sortBy }
  return useQuery({
    queryKey: vmKeys.page(search ?? '', paging),
    queryFn: ({ signal }) =>
      listVms({
        search: search || undefined,
        follow: vmListFollow(perPage, isActiveEngineWan()),
        paging,
        signal,
      }),
    select: (rows): VmPage => ({ rows, hasNextPage: rows.length >= perPage }),
    refetchInterval: () => vmPollIntervalMs(refreshIntervalMs, perPage, isActiveEngineWan()),
    placeholderData: (previous) => previous,
    enabled,
  })
}

// Guest IPs change on DHCP renewals and NIC hot-plugs, not every few seconds,
// so the IP map polls at the admin-collection floor instead of the VM cadence.
export const VM_REPORTED_IPS_POLL_INTERVAL_MS = 60_000

// The VMs grid's IP Addresses column (vm id → guest-reported devices; the
// page flattens them with lib/vmIps).
// follow=reported_devices costs the engine one guest-interface query per VM on
// every read, so this second /vms read only runs while the column is visible
// (`enabled`), and only under the same size/WAN gate as follow=statistics
// (vmListFollow): past VM_STATISTICS_FOLLOW_MAX VMs, or on a WAN-marked
// engine, the read is skipped and the column shows em dashes, like Uptime.
// `vmCount` is the page's current row count (undefined before the first list
// read lands, which also holds the read back).
export function useVmReportedIps(
  search: string | undefined,
  { enabled, vmCount }: { enabled: boolean; vmCount: number | undefined },
) {
  const { refreshIntervalMs } = useSettings()
  const small = vmCount !== undefined && vmCount <= VM_STATISTICS_FOLLOW_MAX
  return useQuery({
    queryKey: vmKeys.reportedIps(search),
    queryFn: ({ signal }) => listVmsReportedDevices({ search: search || undefined, signal }),
    refetchInterval: Math.max(refreshIntervalMs, VM_REPORTED_IPS_POLL_INTERVAL_MS),
    enabled: enabled && small && !isActiveEngineWan(),
  })
}
