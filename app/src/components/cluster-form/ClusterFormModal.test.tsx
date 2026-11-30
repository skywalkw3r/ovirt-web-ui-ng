import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import { IntlProvider } from 'react-intl'
import { ClusterSchema, type Cluster } from '../../api/schemas/cluster'
import { enMessages } from '../../i18n/messages/en'

// vitest env is 'node' (no jsdom); PF react-core's node entry pulls raw .css
// node can't parse, so — like DiskFormModal.test.tsx / AddPermissionModal.test
// .tsx — the PF pieces are stubbed with semantic passthroughs. The real
// ModalVerticalTabs is NOT stubbed, so its Flex/Tabs/Tab/TabTitleText usage must
// be covered here; Tab renders its `title` so every section label shows in the
// static markup, while only the first (General) section's body is rendered in
// the panel — which is why the edit-seed assertion targets a General-tab field
// (switch type). The Save-payload wiring is asserted against the modal's own
// exported buildSavePayload/clusterToDraft (the exact assembly Save calls),
// since renderToStaticMarkup fires no clicks.
vi.mock('@patternfly/react-core', () => ({
  Button: ({
    children,
    isDisabled,
    variant,
  }: {
    children?: ReactNode
    isDisabled?: boolean
    variant?: string
  }) => (
    <button disabled={isDisabled} data-variant={variant}>
      {children}
    </button>
  ),
  Flex: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  FlexItem: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Form: ({ children }: { children?: ReactNode }) => <form>{children}</form>,
  FormGroup: ({
    label,
    children,
    isRequired,
    fieldId,
  }: {
    label?: ReactNode
    children?: ReactNode
    isRequired?: boolean
    fieldId?: string
  }) => (
    <div data-field={fieldId} data-required={isRequired ? 'true' : 'false'}>
      {label !== undefined && <label>{label}</label>}
      {children}
    </div>
  ),
  FormSelect: ({
    children,
    value,
    'aria-label': ariaLabel,
  }: {
    children?: ReactNode
    value?: string
    'aria-label'?: string
  }) => (
    <select aria-label={ariaLabel} data-value={String(value)}>
      {children}
    </select>
  ),
  FormSelectOption: ({ value, label }: { value?: string; label?: string }) => (
    <option value={String(value)}>{label}</option>
  ),
  // The option-list selects (forms/OptionsSelect) render their query state as
  // helper text under the select.
  FormHelperText: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  HelperText: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  HelperTextItem: ({ children, variant }: { children?: ReactNode; variant?: string }) => (
    <div data-variant={variant ?? 'default'}>{children}</div>
  ),
  Modal: ({ children }: { children?: ReactNode }) => <div role="dialog">{children}</div>,
  ModalBody: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  ModalFooter: ({ children }: { children?: ReactNode }) => <footer>{children}</footer>,
  ModalHeader: ({ title }: { title?: ReactNode }) => (
    <header>
      <h1>{title}</h1>
    </header>
  ),
  Skeleton: ({ screenreaderText }: { screenreaderText?: string }) => (
    <span>{screenreaderText ?? 'skeleton'}</span>
  ),
  Switch: ({ label, isChecked, id }: { label?: ReactNode; isChecked?: boolean; id?: string }) => (
    <label data-id={id} data-checked={isChecked ? 'true' : 'false'}>
      <input type="checkbox" checked={Boolean(isChecked)} readOnly />
      {label}
    </label>
  ),
  // ModalVerticalTabs owns the tab rail; Tab exposes its title so all six
  // section labels land in the static markup even though only General's body
  // renders in the panel.
  Tabs: ({ children }: { children?: ReactNode }) => <div role="tablist">{children}</div>,
  Tab: ({
    title,
    id,
    'aria-label': ariaLabel,
  }: {
    title?: ReactNode
    id?: string
    'aria-label'?: string
  }) => (
    <div data-tab={id} aria-label={ariaLabel}>
      {title}
    </div>
  ),
  TabTitleText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  TabTitleIcon: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  TextInput: ({
    value,
    'aria-label': ariaLabel,
    readOnlyVariant,
  }: {
    value?: string
    'aria-label'?: string
    readOnlyVariant?: string
  }) => (
    <input
      aria-label={ariaLabel}
      value={String(value)}
      data-readonly={readOnlyVariant ?? ''}
      readOnly
    />
  ),
}))

// The useQuery calls the modal makes (directly and through
// hooks/useClusterFormNetworking), keyed by queryKey. Only the four-state
// fields the modal reads are modeled; a disabled query reads as pending with no
// data (as TanStack's would on a cold cache) and `select` is applied like the
// real observer. Non-pending empty lists keep the option selects settled
// (placeholder + empty hint, no loading/error branches) for the composition
// assertions.
const state = vi.hoisted(() => ({
  datacenters: [] as { id: string; name?: string }[],
  schedulingPolicies: [] as { id: string; name?: string }[],
  macpools: [] as { id: string; name?: string }[],
  dcNetworks: [] as Record<string, unknown>[],
  providers: [] as Record<string, unknown>[],
  clusterNetworks: [] as Record<string, unknown>[],
  clusterProviders: [] as Record<string, unknown>[],
  pending: false,
}))

vi.mock('@tanstack/react-query', () => ({
  useQuery: ({
    queryKey,
    enabled,
    select,
  }: {
    queryKey: unknown[]
    enabled?: boolean
    select?: (data: unknown[]) => unknown[]
  }) => {
    const [key, , slice] = queryKey
    const raw =
      key === 'datacenters'
        ? state.datacenters
        : key === 'schedulingPolicies'
          ? state.schedulingPolicies
          : key === 'datacenter' && slice === 'networks'
            ? state.dcNetworks
            : key === 'providers'
              ? state.providers
              : key === 'cluster' && slice === 'networks'
                ? state.clusterNetworks
                : key === 'cluster' && slice === 'externalNetworkProviders'
                  ? state.clusterProviders
                  : state.macpools
    const pending = state.pending || enabled === false
    const data = pending ? undefined : select ? select(raw) : raw
    return {
      data,
      isPending: pending,
      isError: false,
      isSuccess: !pending,
      error: null,
      refetch: () => Promise.resolve(),
    }
  },
}))

// The modal owns these two mutations; neither is exercised under
// renderToStaticMarkup (no clicks), so the objects are inert.
vi.mock('../../hooks/useClusterMutations', () => ({
  useCreateCluster: () => ({ mutate: () => {}, isPending: false }),
  useUpdateCluster: () => ({ mutate: () => {}, isPending: false }),
}))

// The option-list resource fns are referenced as queryFn only; the mocked
// useQuery never calls them, but the import must resolve.
vi.mock('../../api/resources/datacenters', () => ({ listDataCenters: () => Promise.resolve([]) }))

const { ClusterFormModal } = await import('./ClusterFormModal')
// The pure draft/payload layer lives in its own module (keeps the component file
// component-only for Fast Refresh); import the builders under test from there.
const { buildSavePayload, clusterToDraft } = await import('./clusterDraft')

// An edit-mode fixture exercising every deepened sub-block, parsed through the
// real ClusterSchema from the live engine's mixed string/number scalar forms so
// CLUSTER is a genuinely coerced read model — exactly what the modal receives.
// This also proves the string→boolean/number coercion end to end (seed-direct).
const CLUSTER: Cluster = ClusterSchema.parse({
  id: 'cluster-1',
  name: 'prod',
  description: 'production cluster',
  comment: 'primary',
  cpu: { type: 'Secure Intel Icelake Server Family', architecture: 'x86_64' },
  version: { major: 4, minor: 8 },
  data_center: { id: 'dc-1', name: 'Default' },
  memory_policy: { over_commit: { percent: '150' } },
  ballooning_enabled: 'true',
  switch_type: 'ovs',
  firewall_type: 'nftables',
  scheduling_policy: { id: 'sp-42' },
  migration: {
    bandwidth: { assignment_method: 'custom', custom_value: '512' },
    encrypted: 'true',
    parallel_migrations_policy: 'custom',
    custom_parallel_migrations: '4',
  },
  fencing_policy: {
    enabled: 'true',
    skip_if_sd_active: { enabled: 'false' },
    skip_if_connectivity_broken: { enabled: 'true', threshold: '75' },
    skip_if_gluster_bricks_up: 'true',
  },
  display: { proxy: 'spice://proxy.lab.local:3128' },
  mac_pool: { id: 'macpool-7' },
  // settings-parity depth — mixed scalar forms prove the extended coercion
  bios_type: 'q35_ovmf',
  fips_mode: 'enabled',
  vnc_encryption: 'true',
  log_max_memory_used_threshold: '95',
  log_max_memory_used_threshold_type: 'percentage',
  ksm: { enabled: 'true', merge_across_nodes: 'false' },
  required_rng_sources: { required_rng_source: ['urandom'] },
  virt_service: 'true',
  gluster_service: 'true',
  threads_as_cores: 'true',
  ha_reservation: 'true',
  error_handling: { on_error: 'migrate_highly_available' },
})

// ClusterFormModal reads every label through useT/useIntl, so the render needs
// an IntlProvider; feeding it the real en catalog keeps the English assertions
// below meaningful (the section titles and buttons resolve to their en values).
function renderCreate(initialDataCenterId?: string) {
  return renderToStaticMarkup(
    <IntlProvider locale="en" messages={enMessages}>
      <ClusterFormModal isOpen onClose={() => {}} initialDataCenterId={initialDataCenterId} />
    </IntlProvider>,
  )
}

function renderEdit(cluster: Cluster) {
  return renderToStaticMarkup(
    <IntlProvider locale="en" messages={enMessages}>
      <ClusterFormModal cluster={cluster} isOpen onClose={() => {}} />
    </IntlProvider>,
  )
}

describe('ClusterFormModal — layout', () => {
  it('renders all six vertical-tab section titles', () => {
    const html = renderCreate()

    expect(html).toContain('General')
    expect(html).toContain('Optimization')
    expect(html).toContain('Migration')
    expect(html).toContain('Fencing policy')
    expect(html).toContain('Console')
    expect(html).toContain('MAC address pool')
  })

  // A blank create draft fails the name and data center gates, both General
  // fields, so only General carries the has-errors marker.
  it('flags only the General tab while its required fields are empty', () => {
    const html = renderCreate()

    expect(html).toContain('data-tab="cluster-form-tab-general" aria-label="General (has errors)"')
    expect(html).toContain('data-testid="cluster-form-tab-general-error"')
    expect(html).not.toContain('cluster-form-tab-migration-error')
    expect(html).not.toContain('Migration (has errors)')
  })

  it('titles New cluster in create mode with a Save action', () => {
    const html = renderCreate()

    expect(html).toContain('New cluster')
    expect(html).toContain('>Save</button>')
  })
})

describe('ClusterFormModal — edit seeding', () => {
  it('titles Edit with the cluster name and seeds the General-tab deep field (switch type) from the read model', () => {
    const html = renderEdit(CLUSTER)

    expect(html).toContain('Edit cluster — prod')
    // switch type lives on the default-rendered General tab; seeded to the
    // cluster's ovs value (not the create default of legacy)
    expect(html).toContain('aria-label="Switch type"')
    expect(html).toMatch(/aria-label="Switch type" data-value="ovs"/)
    // and the base General fields still prefill
    expect(html).toContain('value="prod"')
    expect(html).toMatch(/aria-label="Firewall type" data-value="nftables"/)
  })
})

// The modal's Save calls buildSavePayload(clusterToDraft(cluster), true); these
// assert the assembled body carries the deepened sub-blocks with omit-unchanged
// discipline (the resource-layer clusters.test.ts covers buildClusterExtras in
// isolation — here we prove the modal wires the whole path).
describe('ClusterFormModal — save payload wiring', () => {
  it('assembles a deep-keyed body from an edit-mode draft', () => {
    const payload = buildSavePayload(clusterToDraft(CLUSTER), true) as Record<string, unknown>

    // base fields
    expect(payload.name).toBe('prod')
    expect(payload.version).toEqual({ major: 4, minor: 8 })
    // data_center is create-only — never in an edit body
    expect(payload.data_center).toBeUndefined()

    // deepened sub-blocks (the load-bearing deep keys)
    expect(payload.switch_type).toBe('ovs')
    expect(payload.firewall_type).toBe('nftables')
    expect(payload.scheduling_policy).toEqual({ id: 'sp-42' })
    expect(payload.mac_pool).toEqual({ id: 'macpool-7' })
    expect(payload.migration).toEqual({
      bandwidth: { assignment_method: 'custom', custom_value: 512 },
      encrypted: 'true',
      parallel_migrations_policy: 'custom',
      custom_parallel_migrations: 4,
    })
    expect(payload.fencing_policy).toEqual({
      enabled: true,
      skip_if_sd_active: { enabled: false },
      skip_if_connectivity_broken: { enabled: true, threshold: 75 },
      skip_if_gluster_bricks_up: true,
      skip_if_gluster_quorum_not_met: false,
    })
    expect(payload.display).toEqual({ proxy: 'spice://proxy.lab.local:3128' })

    // settings-parity base fields — always-defined scalars seeded from the read
    expect(payload.comment).toBe('primary')
    expect(payload.cpu).toEqual({
      architecture: 'x86_64',
      type: 'Secure Intel Icelake Server Family',
    })
    expect(payload.virt_service).toBe(true)
    expect(payload.gluster_service).toBe(true)
    expect(payload.threads_as_cores).toBe(true)
    expect(payload.ha_reservation).toBe(true)
    expect(payload.ksm).toEqual({ enabled: true, merge_across_nodes: false })
    expect(payload.vnc_encryption).toBe(true)
    expect(payload.fips_mode).toBe('enabled')
    expect(payload.error_handling).toEqual({ on_error: 'migrate_highly_available' })
    // omit-unless-set extras seeded from the read
    expect(payload.bios_type).toBe('q35_ovmf')
    expect(payload.log_max_memory_used_threshold).toBe(95)
    expect(payload.log_max_memory_used_threshold_type).toBe('percentage')
    // hwrng untouched ⇒ the source list is NOT re-sent (preserve on the engine)
    expect(payload.required_rng_sources).toBeUndefined()
  })

  it('re-sends the full entropy-source list only when hwrng membership changes', () => {
    const draft = clusterToDraft(CLUSTER)
    expect(
      (buildSavePayload(draft, true) as Record<string, unknown>).required_rng_sources,
    ).toBeUndefined()

    const toggled = { ...draft, hwrngRequired: true }
    expect(
      (buildSavePayload(toggled, true) as Record<string, unknown>).required_rng_sources,
    ).toEqual({ required_rng_source: ['urandom', 'hwrng'] })

    // and un-toggling from a loaded hwrng list drops just that source
    const loadedWithHwrng = {
      ...draft,
      loadedRngSources: ['urandom', 'hwrng'],
      hwrngRequired: false,
    }
    expect(
      (buildSavePayload(loadedWithHwrng, true) as Record<string, unknown>).required_rng_sources,
    ).toEqual({ required_rng_source: ['urandom'] })
  })

  it('omits inherit scheduling policy / MAC pool and clears an unset SPICE proxy in create mode', () => {
    // clusterToDraft({}) yields the same deep-field inherit values the modal's
    // create path (blankDraft) does: empty scheduling/MAC ⇒ omitted, and the
    // webadmin defaults for switch/firewall/fencing/bandwidth.
    const create = buildSavePayload(clusterToDraft({} as Cluster), false) as Record<string, unknown>

    // scheduling policy + MAC pool stay at inherit ('') so they are omitted, not
    // sent as empty ids
    expect(create.scheduling_policy).toBeUndefined()
    expect(create.mac_pool).toBeUndefined()
    // webadmin create defaults ride
    expect(create.switch_type).toBe('legacy')
    expect(create.firewall_type).toBe('firewalld')
    expect(create.migration).toEqual({
      bandwidth: { assignment_method: 'auto' },
      encrypted: 'inherit',
      parallel_migrations_policy: 'inherit',
    })
    // fencing default: enabled + skip-if-SD-active, skip-if-conn-broken off (so
    // no threshold rides); gluster guards default off
    expect(create.fencing_policy).toEqual({
      enabled: true,
      skip_if_sd_active: { enabled: true },
      skip_if_connectivity_broken: { enabled: false },
      skip_if_gluster_bricks_up: false,
      skip_if_gluster_quorum_not_met: false,
    })
    // SPICE override off ⇒ cleared with an empty-string proxy (clear-to-none)
    expect(create.display).toEqual({ proxy: '' })
    // settings-parity defaults: unset chipset/log-threshold are OMITTED, the
    // always-defined scalars carry the webadmin create defaults
    expect(create.bios_type).toBeUndefined()
    expect(create.log_max_memory_used_threshold).toBeUndefined()
    expect(create.required_rng_sources).toBeUndefined()
    expect(create.fips_mode).toBe('undefined')
    expect(create.virt_service).toBe(true)
    expect(create.gluster_service).toBe(false)
    expect(create.ksm).toEqual({ enabled: false, merge_across_nodes: true })
    expect(create.error_handling).toEqual({ on_error: 'migrate' })
    // full auto-detect CPU (no type, undefined arch) omits the cpu block
    expect(create.cpu).toBeUndefined()
  })
})

// General tab: Management Network + Default Network Provider. Selects on New
// (add-only over REST), read-only echoes with a set-at-creation hint on Edit.
describe('ClusterFormModal: create-time networking', () => {
  afterEach(() => {
    state.dcNetworks = []
    state.providers = []
    state.clusterNetworks = []
    state.clusterProviders = []
  })

  it('asks for a data center before offering management networks', () => {
    const html = renderCreate()
    expect(html).toMatch(/aria-label="Management network" data-value=""/)
    expect(html).toContain('Select a data center first')
  })

  it("preselects the data center's ovirtmgmt and drops external networks from the list", () => {
    state.dcNetworks = [
      { id: 'net-02', name: 'vm-prod' },
      { id: 'net-01', name: 'ovirtmgmt' },
      { id: 'net-ovn', name: 'ovn-overlay', external_provider: { id: 'onp-01' } },
    ]
    const html = renderCreate('dc-01')

    expect(html).toMatch(/aria-label="Management network" data-value="net-01"/)
    expect(html).toContain('<option value="net-02">vm-prod</option>')
    expect(html).not.toContain('ovn-overlay')
    // '' stays available as the engine-default choice
    expect(html).toContain('<option value="">Engine default</option>')
  })

  it('offers only network-type providers, defaulting to none', () => {
    state.providers = [
      { id: 'onp-01', name: 'ovirt-provider-ovn', providerType: 'network' },
      { id: 'ehp-01', name: 'foreman', providerType: 'host' },
    ]
    const html = renderCreate('dc-01')

    expect(html).toMatch(/aria-label="Default network provider" data-value=""/)
    expect(html).toContain('<option value="">No default provider</option>')
    expect(html).toContain('<option value="onp-01">ovirt-provider-ovn</option>')
    expect(html).not.toContain('foreman')
  })

  it('shows both read-only on Edit with the set-at-creation hint', () => {
    state.clusterNetworks = [
      { id: 'net-02', name: 'vm-prod', usages: { usage: ['vm'] } },
      { id: 'net-01', name: 'ovirtmgmt', usages: { usage: ['vm', 'management'] } },
    ]
    state.clusterProviders = [{ id: 'onp-01', name: 'ovirt-provider-ovn' }]
    const html = renderEdit(CLUSTER)

    expect(html).toMatch(
      /aria-label="Management network" data-readonly="default"[^>]*value="ovirtmgmt"/,
    )
    expect(html).toMatch(
      /aria-label="Default network provider" data-readonly="default"[^>]*value="ovirt-provider-ovn"/,
    )
    expect(html).toContain('Set when the cluster is created; it cannot be changed here.')
    // no selects for either field in edit mode
    expect(html).not.toMatch(/<select aria-label="Management network"/)
    expect(html).not.toMatch(/<select aria-label="Default network provider"/)
  })

  it('reads a cluster without a default provider as "No default provider" on Edit', () => {
    const html = renderEdit(CLUSTER)
    expect(html).toMatch(/aria-label="Default network provider"[^>]*value="No default provider"/)
  })
})
