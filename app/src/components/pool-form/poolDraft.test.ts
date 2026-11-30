import { describe, expect, it } from 'vitest'
import { VmPoolSchema, type VmPool } from '../../api/schemas/pool'
import { TemplateSchema } from '../../api/schemas/template'
import { InstanceTypeSchema } from '../../api/schemas/instance-type'
import {
  BLANK_TEMPLATE_ID,
  blankDraft,
  dataCenterEnforcesQuota,
  effectiveSpiceProxy,
  instanceTypeFields,
  LATEST_TEMPLATE_VERSION,
  newPoolPayload,
  poolAllContentFields,
  poolEditPayload,
  type PoolDraft,
  poolToDraft,
  poolVmBaseDraft,
  poolVmGeneralFields,
  poolVmOverrides,
  poolVmView,
  spiceProxyError,
  templateVersionChanged,
  templateVersionFields,
  templateVersionNumber,
  templateVersions,
  templateVersionValue,
  visibleTemplates,
  withInstanceType,
} from './poolDraft'

const MiB = 1024 * 1024

// A template read with VmBase depth, as the create dialog seeds from it.
const template = TemplateSchema.parse({
  id: 'tpl-02',
  name: 'win2022-base',
  memory: `${8192 * MiB}`,
  memory_policy: { guaranteed: 8192 * MiB, max: `${16384 * MiB}`, ballooning: 'false' },
  cpu: { topology: { sockets: 1, cores: '4', threads: 1 } },
  display: { type: 'spice', monitors: '2' },
  usb: { enabled: 'false' },
  soundcard_enabled: 'true',
  console: { enabled: 'false' },
  virtio_scsi: { enabled: 'true' },
  cpu_shares: '1024',
  custom_properties: { custom_property: [{ name: 'viodiskcache', value: 'writeback' }] },
  large_icon: { id: 'icon-windows' },
  os: { type: 'windows_2022' },
  bios: { type: 'q35_secure_boot' },
  type: 'desktop',
  delete_protected: 'false',
  quota: { id: 'quota-01' },
})

// The template's all_content device flags, as the dialog folds them in.
const templateDevices = poolAllContentFields({
  serialConsoleEnabled: false,
  soundcardEnabled: true,
  virtioScsiEnabled: true,
  tpmEnabled: false,
})

// `template` is a Windows template: Initial Run is sysprep.
const WINDOWS = { windows: true }
const LINUX = { windows: false }

// A Linux template with the depth tabs set: cloud-init with a stored root
// password (read back as "******"), pinned hosts, migration tuning, a boot
// order and an RNG device (the last on the all_content read only).
const linuxTemplate = TemplateSchema.parse({
  id: 'tpl-01',
  name: 'centos-stream-9',
  memory: 2048 * MiB,
  cpu: { mode: 'host_passthrough', topology: { sockets: '2', cores: 2, threads: '1' } },
  cpu_pinning_policy: 'none',
  os: { type: 'other_linux', boot: { devices: { device: ['hd', 'network'] } } },
  bios: { boot_menu: { enabled: 'true' } },
  placement_policy: { affinity: 'migratable', hosts: { host: [{ id: 'host-01' }] } },
  migration: { auto_converge: 'true', compressed: 'inherit', encrypted: 'inherit' },
  migration_downtime: '-1',
  initialization: {
    host_name: 'centos-pool',
    user_name: 'cloud-user',
    root_password: '******',
    regenerate_ssh_keys: 'false',
  },
})

function seededLinux(overrides: Partial<PoolDraft> = {}): {
  draft: PoolDraft
  baseline: PoolDraft
} {
  const baseline: PoolDraft = {
    ...blankDraft(),
    ...poolVmBaseDraft(linuxTemplate),
    ...poolAllContentFields({
      serialConsoleEnabled: false,
      soundcardEnabled: false,
      virtioScsiEnabled: true,
      rngDevice: { source: 'urandom', rate: { bytes: 1024, period: 1000 } },
    }),
    name: 'linux-pool',
    clusterId: 'cluster-01',
    templateId: 'tpl-01',
  }
  return { baseline, draft: { ...baseline, ...overrides } }
}

// A submittable create-mode draft seeded from `template`: the blank pool
// defaults plus the three required fields the modal gates Save on, with the
// template's device flags read. Returns the draft and its baseline (the
// template seed).
function seeded(overrides: Partial<PoolDraft> = {}): { draft: PoolDraft; baseline: PoolDraft } {
  const baseline: PoolDraft = {
    ...blankDraft(),
    ...poolVmBaseDraft(template, 'icon-windows'),
    ...templateDevices,
    name: 'qa-pool',
    clusterId: 'cluster-01',
    templateId: 'tpl-02',
    templateVersionId: 'tpl-02',
  }
  return { baseline, draft: { ...baseline, ...overrides } }
}

// A version chain as the live list carries it (version_number already
// coerced): rocky-9 versions 1-3, listed out of order, plus a lone template
// and Blank.
const chain = [
  { id: 'tpl-00', name: 'Blank', version: { version_number: 1 } },
  {
    id: 'r2',
    name: 'rocky-9',
    version: { version_name: 'hardened', version_number: 2, base_template: { id: 'r1' } },
  },
  {
    id: 'r1',
    name: 'rocky-9',
    version: { version_name: 'base version', version_number: 1, base_template: { id: 'r1' } },
  },
  { id: 'r3', name: 'rocky-9', version: { version_number: 3, base_template: { id: 'r1' } } },
  { id: 'c1', name: 'centos-stream-9' },
]

describe('template version chains', () => {
  it('offers one template per chain in the template picker', () => {
    expect(visibleTemplates(chain).map((t) => t.id)).toEqual(['r1', 'c1'])
  })

  it('keeps a sub-version whose base is not in the list', () => {
    expect(visibleTemplates([chain[1]!]).map((t) => t.id)).toEqual(['r2'])
  })

  it('lists a chain newest first, from any of its versions', () => {
    expect(templateVersions(chain, 'r1').map((t) => t.id)).toEqual(['r3', 'r2', 'r1'])
    expect(templateVersions(chain, 'r2').map((t) => t.id)).toEqual(['r3', 'r2', 'r1'])
    // a template without a version block is a chain of one
    expect(templateVersions(chain, 'c1').map((t) => t.id)).toEqual(['c1'])
    expect(templateVersionNumber(chain[4]!)).toBe(1)
  })

  it('resolves "latest" to the newest version and maps it back', () => {
    const versions = templateVersions(chain, 'r1')
    const latest = templateVersionFields(LATEST_TEMPLATE_VERSION, versions)
    expect(latest).toEqual({ templateVersionId: 'r3', useLatestVersion: true })
    expect(templateVersionValue(latest)).toBe(LATEST_TEMPLATE_VERSION)
    const pinned = templateVersionFields('r2', versions)
    expect(pinned).toEqual({ templateVersionId: 'r2', useLatestVersion: false })
    expect(templateVersionValue(pinned)).toBe('r2')
  })
})

describe('visibleTemplates', () => {
  it('drops the Blank system template by its all-zero id (live engine form)', () => {
    const templates = [
      { id: BLANK_TEMPLATE_ID, name: 'Blank' },
      { id: 'tpl-01', name: 'centos-stream-9' },
    ]
    expect(visibleTemplates(templates).map((t) => t.id)).toEqual(['tpl-01'])
  })

  it('drops the Blank template by name too (mock fixtures give it a non-zero id)', () => {
    // The mock's Blank is tpl-00 named 'Blank', not the all-zero id — the name
    // guard catches that form so the picker filters it in dev:mock as well.
    const templates = [
      { id: 'tpl-00', name: 'Blank' },
      { id: 'tpl-02', name: 'win2022-base' },
    ]
    expect(visibleTemplates(templates).map((t) => t.id)).toEqual(['tpl-02'])
  })

  it('keeps every real template, order preserved', () => {
    const templates = [
      { id: 'tpl-01', name: 'centos-stream-9' },
      { id: 'tpl-02', name: 'win2022-base' },
    ]
    expect(visibleTemplates(templates)).toEqual(templates)
  })

  it('returns an empty list when only Blank is available', () => {
    expect(visibleTemplates([{ id: BLANK_TEMPLATE_ID, name: 'Blank' }])).toEqual([])
  })
})

describe('newPoolPayload', () => {
  it('sends the pool fields and no vm block when no VM setting moved', () => {
    const { draft, baseline } = seeded({
      description: 'lab pool',
      comment: 'q3',
      type: 'manual',
      size: '4',
      prestartedVms: '1',
      maxUserVms: '2',
      stateful: true,
      autoStorageSelect: true,
    })
    // Exact equality is the point: anything extra or missing here would ride
    // the POST and either 400 or stomp what the template provides.
    expect(newPoolPayload(draft, baseline, WINDOWS)).toEqual({
      name: 'qa-pool',
      cluster: { id: 'cluster-01' },
      template: { id: 'tpl-02' },
      use_latest_template_version: false,
      type: 'manual',
      stateful: true,
      auto_storage_select: true,
      description: 'lab pool',
      comment: 'q3',
      size: 4,
      prestarted_vms: 1,
      max_user_vms: 2,
    })
  })

  it('always sends auto_storage_select, off by default as in webadmin', () => {
    // The engine reads it on create only, so it rides explicitly like stateful.
    const { draft, baseline } = seeded()
    expect(newPoolPayload(draft, baseline, LINUX).auto_storage_select).toBe(false)
  })

  it('sends the picked template version and the latest flag, never seal', () => {
    const { draft, baseline } = seeded({
      templateVersionId: 'tpl-02-v3',
      useLatestVersion: true,
      seal: true,
    })
    const payload = newPoolPayload(draft, baseline, LINUX)
    expect(payload.template).toEqual({ id: 'tpl-02-v3' })
    expect(payload.use_latest_template_version).toBe(true)
    // Sealed rides as the ?seal URL flag
    expect(payload).not.toHaveProperty('seal')
  })

  it('coerces the string-valued numeric fields to numbers', () => {
    const { draft, baseline } = seeded({ size: '10', prestartedVms: '3', maxUserVms: '5' })
    const payload = newPoolPayload(draft, baseline, WINDOWS)
    expect(payload.size).toBe(10)
    expect(payload.prestarted_vms).toBe(3)
    expect(payload.max_user_vms).toBe(5)
  })

  it('carries the changed VM settings as the vm sub-element', () => {
    const { draft, baseline } = seeded({
      memoryMb: 4096,
      maxMemoryMb: 16384,
      guaranteedMemoryMb: 2048,
      sockets: 2,
      cpuShares: 2048,
      memoryBalloonEnabled: true,
      monitors: 1,
      serialConsoleEnabled: true,
      customProperties: [],
    })
    expect(newPoolPayload(draft, baseline, WINDOWS).vm).toEqual({
      memory: 4096 * MiB,
      memory_policy: { guaranteed: 2048 * MiB, ballooning: true },
      cpu: { topology: { sockets: 2, cores: 4, threads: 1 } },
      display: { monitors: 1 },
      cpu_shares: 2048,
      console: { enabled: true },
      // a present-but-empty list clears the template's properties
      custom_properties: { custom_property: [] },
    })
  })

  it('sends the sound card at pool level, where the pool add reads it', () => {
    const { draft, baseline } = seeded({ soundcardEnabled: false })
    const payload = newPoolPayload(draft, baseline, WINDOWS)
    expect(payload.soundcard_enabled).toBe(false)
    expect(payload).not.toHaveProperty('vm')
  })

  it('sends no device flag until the template all_content read was folded in', () => {
    // Before that read the flags are placeholders (off), not the template's
    // devices: sent as a change they would add or remove a device.
    const baseline: PoolDraft = {
      ...blankDraft(),
      ...poolVmBaseDraft(template, 'icon-windows'),
      name: 'qa-pool',
      clusterId: 'cluster-01',
      templateId: 'tpl-02',
    }
    expect(baseline.devicesLoaded).toBe(false)
    const draft = {
      ...baseline,
      soundcardEnabled: true,
      serialConsoleEnabled: true,
      tpmEnabled: true,
      monitors: 1,
    }
    const payload = newPoolPayload(draft, baseline, WINDOWS)
    expect(payload).not.toHaveProperty('soundcard_enabled')
    expect(payload).not.toHaveProperty('tpm_enabled')
    expect(payload.vm).toEqual({ display: { monitors: 1 } })
  })

  it('sends the TPM at pool level only when it differs from the template device', () => {
    const { draft, baseline } = seeded({ tpmEnabled: true })
    const payload = newPoolPayload(draft, baseline, LINUX)
    expect(payload.tpm_enabled).toBe(true)
    // pool level, never inside vm
    expect(payload).not.toHaveProperty('vm')
    // untouched: the members inherit the template's device
    const untouched = seeded()
    expect(newPoolPayload(untouched.draft, untouched.baseline, LINUX)).not.toHaveProperty(
      'tpm_enabled',
    )
  })

  it('sends a TPM removal from a template that has one', () => {
    const { draft, baseline } = seeded({ tpmEnabled: false })
    const withTpm = { ...baseline, tpmEnabled: true }
    expect(newPoolPayload(draft, withTpm, LINUX).tpm_enabled).toBe(false)
  })

  it('sends the gated TPM value: forced on when required, off when unavailable', () => {
    const { draft, baseline } = seeded()
    expect(
      newPoolPayload(draft, baseline, {
        ...LINUX,
        tpmAvailability: { state: 'required', reasonId: 'vm.edit.resources.tpm.reason.required' },
      }).tpm_enabled,
    ).toBe(true)
    const withTpm = { ...baseline, tpmEnabled: true }
    expect(
      newPoolPayload({ ...draft, tpmEnabled: true }, withTpm, {
        ...LINUX,
        tpmAvailability: { state: 'unavailable', reasonId: 'vm.edit.resources.tpm.reason.uefi' },
      }).tpm_enabled,
    ).toBe(false)
    // a forced value equal to the template's device is not sent
    expect(
      newPoolPayload({ ...draft, tpmEnabled: true }, withTpm, {
        ...LINUX,
        tpmAvailability: { state: 'required', reasonId: 'vm.edit.resources.tpm.reason.required' },
      }),
    ).not.toHaveProperty('tpm_enabled')
  })

  it('sends the SPICE proxy override at pool level, trimmed', () => {
    const { draft, baseline } = seeded({
      spiceProxyEnabled: true,
      spiceProxy: '  http://proxy.example.com:3128 ',
    })
    const payload = newPoolPayload(draft, baseline, LINUX)
    expect(payload.display).toEqual({ proxy: 'http://proxy.example.com:3128' })
    // not the VM's display block
    expect(payload).not.toHaveProperty('vm')
  })

  it('sends no SPICE proxy while the override is off', () => {
    // an address typed and then switched off is not an override
    const { draft, baseline } = seeded({ spiceProxyEnabled: false, spiceProxy: 'proxy:3128' })
    expect(newPoolPayload(draft, baseline, LINUX)).not.toHaveProperty('display')
  })
})

describe('poolVmOverrides', () => {
  it('never sends the keys the pool add does not read from vm', () => {
    // USB and VirtIO-SCSI come from the template, an icon upload is dropped,
    // and HA / lease are not offered for pools: none of them may ride.
    const { draft, baseline } = seeded({
      usbEnabled: true,
      virtioScsiEnabled: false,
      iconUploadData: 'aGVsbG8=',
      iconUploadMediaType: 'image/png',
      haEnabled: true,
      leaseStorageDomainId: 'sd-01',
      storageErrorResumeBehaviour: 'kill',
      soundcardEnabled: false,
    })
    expect(poolVmOverrides(draft, baseline, WINDOWS)).toEqual({})
  })

  it('is empty for an untouched seed', () => {
    const { draft, baseline } = seeded()
    expect(poolVmOverrides(draft, baseline, WINDOWS)).toEqual({})
  })

  it('is empty for an untouched seed with every depth tab set', () => {
    const { draft, baseline } = seededLinux()
    expect(poolVmOverrides(draft, baseline, LINUX)).toEqual({})
  })
})

describe('poolVmOverrides: the depth tabs', () => {
  it('sends a changed Initial Run whole, without the stored password', () => {
    // The template's root password reads back as "******" and seeds to '':
    // sending nothing for it lets the engine copy the stored one.
    const { draft, baseline } = seededLinux({ cloudInitHostname: 'pool-vm' })
    expect(baseline.cloudInitPassword).toBe('')
    expect(poolVmOverrides(draft, baseline, LINUX)).toEqual({
      initialization: {
        host_name: 'pool-vm',
        user_name: 'cloud-user',
        regenerate_ssh_keys: false,
      },
    })
  })

  it('sends a typed password, and sysprep for a Windows template', () => {
    const { draft, baseline } = seeded({
      initialRunEnabled: true,
      sysprepDomain: 'lab.local',
      sysprepAdminPassword: 'Secret1!',
    })
    expect(poolVmOverrides(draft, baseline, WINDOWS)).toEqual({
      initialization: { domain: 'lab.local', root_password: 'Secret1!' },
    })
  })

  it('clears the template initialization when Initial Run is turned off', () => {
    const { draft, baseline } = seededLinux({ initialRunEnabled: false })
    expect(poolVmOverrides(draft, baseline, LINUX)).toEqual({ initialization: {} })
  })

  it('sends both placement axes when either moved', () => {
    // VmBaseMapper replaces the host list whenever placement_policy rides, so
    // the affinity alone would unpin the template's host.
    const { draft, baseline } = seededLinux({ migrationMode: 'pinned' })
    expect(poolVmOverrides(draft, baseline, LINUX)).toEqual({
      placement_policy: { affinity: 'pinned', hosts: { host: [{ id: 'host-01' }] } },
    })
    const anyHost = seededLinux({ startRunningOn: 'any' })
    expect(poolVmOverrides(anyHost.draft, anyHost.baseline, LINUX)).toEqual({
      placement_policy: { affinity: 'migratable', hosts: { host: [] } },
    })
  })

  it('sends the pass-through, pinning and topology on one cpu block', () => {
    const { draft, baseline } = seededLinux({
      sockets: 1,
      hostPassthroughCpu: false,
      startRunningOn: 'specific',
      cpuPinningPolicy: 'manual',
      cpuPinning: '0#0_1#1',
    })
    expect(poolVmOverrides(draft, baseline, LINUX)).toEqual({
      cpu: {
        topology: { sockets: 1, cores: 2, threads: 1 },
        mode: 'custom',
        cpu_tune: {
          vcpu_pins: {
            vcpu_pin: [
              { vcpu: 0, cpu_set: '0' },
              { vcpu: 1, cpu_set: '1' },
            ],
          },
        },
      },
      cpu_pinning_policy: 'manual',
    })
  })

  it('sends the moved migration tuning and boot options only', () => {
    const { draft, baseline } = seededLinux({
      migrationAutoConverge: 'false',
      migrationDowntimeEnabled: true,
      migrationDowntime: 500,
      secondBootDevice: 'cdrom',
      bootMenuEnabled: false,
      kernelParams: 'console=ttyS0',
    })
    expect(poolVmOverrides(draft, baseline, LINUX)).toEqual({
      migration: { auto_converge: 'false' },
      migration_downtime: 500,
      os: { boot: { devices: { device: ['hd', 'cdrom'] } }, cmdline: 'console=ttyS0' },
      bios: { boot_menu: { enabled: false } },
    })
  })

  it('sends a re-tuned RNG device, never a removal, and nothing before the read', () => {
    const tuned = seededLinux({ rngSource: 'hwrng', rngBytes: 0, rngPeriod: 0 })
    expect(poolVmOverrides(tuned.draft, tuned.baseline, LINUX)).toEqual({
      rng_device: { source: 'hwrng' },
    })
    // add() only sets a device it is given: an empty one is dropped
    const removed = seededLinux({ rngEnabled: false })
    expect(poolVmOverrides(removed.draft, removed.baseline, LINUX)).toEqual({})
    // before the all_content read the device fields are placeholders
    const unread: PoolDraft = { ...blankDraft(), ...poolVmBaseDraft(linuxTemplate) }
    expect(
      poolVmOverrides({ ...unread, rngEnabled: true, rngSource: 'hwrng' }, unread, LINUX),
    ).toEqual({})
  })
})

describe('poolEditPayload', () => {
  const pool: VmPool = {
    id: 'pool-01',
    name: 'dev-pool',
    description: 'developer sandboxes',
    comment: 'shared',
    type: 'manual',
    size: 5,
    prestarted_vms: 2,
    max_user_vms: 3,
    stateful: true,
    cluster: { id: 'cluster-01', name: 'Default' },
    vm: { id: 'vm-09' },
    template: { id: 'r1' },
    use_latest_template_version: false,
  }

  it('sends the template version, with the latest flag, only when it moved', () => {
    const baseline = poolToDraft(pool)
    expect(templateVersionChanged(baseline, baseline)).toBe(false)
    expect(poolEditPayload({ ...baseline, templateVersionId: 'r2' }, baseline)).toEqual({
      template: { id: 'r2' },
      use_latest_template_version: false,
    })
    // "latest" resolving to the same version still moves the selection
    expect(poolEditPayload({ ...baseline, useLatestVersion: true }, baseline)).toEqual({
      template: { id: 'r1' },
      use_latest_template_version: true,
    })
    // Sealed alone is not a change: it rides a PUT as a URL flag
    expect(poolEditPayload({ ...baseline, seal: true }, baseline)).toEqual({})
    // "latest" kept is no move, even when it now resolves to a newer version
    const onLatest = { ...baseline, useLatestVersion: true }
    expect(poolEditPayload({ ...onLatest, templateVersionId: 'r3' }, onLatest)).toEqual({})
  })

  it('sends only the pool fields that moved', () => {
    const baseline = poolToDraft(pool)
    const draft = { ...baseline, size: '8', comment: 'edited' }
    expect(poolEditPayload(draft, baseline)).toEqual({ size: 8, comment: 'edited' })
  })

  it('is empty when nothing moved', () => {
    const baseline = poolToDraft(pool)
    expect(poolEditPayload({ ...baseline }, baseline)).toEqual({})
  })

  it('never sends the immutable fields or any VM setting', () => {
    // The engine's UpdateVmPoolCommand hard-rejects a change to the pool's
    // identity fields and auto_storage_select, and BackendVmPoolResource.update ignores `vm`.
    const baseline = poolToDraft(pool)
    const draft: PoolDraft = {
      ...baseline,
      name: 'renamed',
      clusterId: 'cluster-02',
      templateId: 'tpl-02',
      type: 'automatic',
      stateful: false,
      autoStorageSelect: true,
      memoryMb: 4096,
      soundcardEnabled: true,
      description: 'grown',
      prestartedVms: '1',
      maxUserVms: '2',
    }
    expect(poolEditPayload(draft, baseline)).toEqual({
      description: 'grown',
      prestarted_vms: 1,
      max_user_vms: 2,
    })
  })
})

describe('poolEditPayload (SPICE proxy)', () => {
  const pool: VmPool = {
    id: 'pool-01',
    name: 'dev-pool',
    size: 5,
    display: { proxy: 'http://proxy.example.com:3128' },
  }

  it('sends a changed proxy (PUT reads display.proxy)', () => {
    const baseline = poolToDraft(pool)
    const draft = { ...baseline, spiceProxy: 'spice://other.example.com:3129' }
    expect(poolEditPayload(draft, baseline)).toEqual({
      display: { proxy: 'spice://other.example.com:3129' },
    })
  })

  it('clears the proxy with an empty string when the override is turned off', () => {
    const baseline = poolToDraft(pool)
    expect(poolEditPayload({ ...baseline, spiceProxyEnabled: false }, baseline)).toEqual({
      display: { proxy: '' },
    })
  })

  it('sets an override on a pool without one', () => {
    const baseline = poolToDraft({ id: 'pool-02', name: 'class-lab' })
    const draft = { ...baseline, spiceProxyEnabled: true, spiceProxy: '10.0.0.5:3128' }
    expect(poolEditPayload(draft, baseline)).toEqual({ display: { proxy: '10.0.0.5:3128' } })
  })

  it('sends nothing for an untouched proxy or one only re-spaced', () => {
    const baseline = poolToDraft(pool)
    expect(poolEditPayload({ ...baseline }, baseline)).toEqual({})
    expect(
      poolEditPayload({ ...baseline, spiceProxy: ' http://proxy.example.com:3128 ' }, baseline),
    ).toEqual({})
  })

  it('never sends the TPM, which PUT does not read', () => {
    const baseline = poolToDraft(pool)
    expect(poolEditPayload({ ...baseline, tpmEnabled: !baseline.tpmEnabled }, baseline)).toEqual({})
  })
})

describe('spiceProxyError', () => {
  const off = { ...blankDraft() }
  const on = (spiceProxy: string) => ({ ...off, spiceProxyEnabled: true, spiceProxy })

  it('is clear while the override is off', () => {
    expect(spiceProxyError({ ...off, spiceProxy: 'not a proxy' }, off)).toBeUndefined()
  })

  it('requires an address once the override is on', () => {
    expect(spiceProxyError(on(''), off)).toBe('poolForm.spiceProxy.error.required')
    expect(spiceProxyError(on('   '), off)).toBe('poolForm.spiceProxy.error.required')
  })

  it.each([
    'proxy.example.com',
    'proxy.example.com:3128',
    'http://proxy.example.com:3128',
    'spice://proxy:3129',
    '192.168.1.10:3128',
    'http://[2001:db8::1]:3128',
    '[fe80::1]',
  ])('accepts %s ([protocol://]host[:port], as webadmin does)', (address) => {
    expect(spiceProxyError(on(address), off)).toBeUndefined()
  })

  it.each([
    'http://',
    'proxy.example.com:',
    'proxy.example.com:123456',
    'http://proxy.example.com:3128/path',
    'proxy example.com',
    '-proxy.example.com',
    '2001:db8::1',
    'ht-tp://proxy',
  ])('rejects %s', (address) => {
    expect(spiceProxyError(on(address), off)).toBe('poolForm.spiceProxy.error.format')
  })

  it('does not re-check a stored proxy the edit leaves as it is', () => {
    // a proxy set through the API in a form this check does not know never
    // blocks an unrelated save
    const stored = on('proxy.example.com/odd')
    expect(spiceProxyError(stored, stored)).toBeUndefined()
    expect(spiceProxyError(stored, off)).toBe('poolForm.spiceProxy.error.format')
  })
})

describe('effectiveSpiceProxy', () => {
  it('is the trimmed address while the override is on, else none', () => {
    const draft = { ...blankDraft(), spiceProxy: ' proxy:3128 ' }
    expect(effectiveSpiceProxy(draft)).toBe('')
    expect(effectiveSpiceProxy({ ...draft, spiceProxyEnabled: true })).toBe('proxy:3128')
  })
})

describe('poolToDraft', () => {
  it('reads the SPICE proxy override from the pool read (display.proxy)', () => {
    expect(
      poolToDraft({ id: 'p', name: 'n', display: { proxy: 'http://proxy:3128' } }),
    ).toMatchObject({ spiceProxyEnabled: true, spiceProxy: 'http://proxy:3128' })
    // VmPoolMapper omits display when the pool has no proxy
    expect(poolToDraft({ id: 'p', name: 'n' })).toMatchObject({
      spiceProxyEnabled: false,
      spiceProxy: '',
    })
  })

  it('maps a fully populated pool read model onto the pool fields', () => {
    const pool: VmPool = {
      id: 'pool-01',
      name: 'dev-pool',
      description: 'developer sandboxes',
      comment: 'shared',
      type: 'manual',
      size: 5,
      prestarted_vms: 2,
      max_user_vms: 3,
      stateful: true,
      cluster: { id: 'cluster-01', name: 'Default' },
      // the template link the pool read carries (not the pool VM's id)
      template: { id: 'tpl-01' },
      vm: { id: 'vm-03' },
    }
    expect(poolToDraft(pool)).toMatchObject({
      name: 'dev-pool',
      clusterId: 'cluster-01',
      templateId: 'tpl-01',
      description: 'developer sandboxes',
      comment: 'shared',
      type: 'manual',
      size: '5',
      prestartedVms: '2',
      maxUserVms: '3',
      stateful: true,
    })
  })

  it('fills every optional field with a concrete fallback so the draft is never undefined', () => {
    // A sparse pool (only id/name) must still yield a fully controlled draft —
    // undefined members would flip the inputs controlled/uncontrolled.
    const draft = poolToDraft({ id: 'pool-99', name: 'bare' })
    expect(draft).toMatchObject({
      name: 'bare',
      clusterId: '',
      templateId: '',
      description: '',
      comment: '',
      type: 'automatic',
      size: '1',
      prestartedVms: '0',
      maxUserVms: '1',
      stateful: false,
    })
    expect(Object.values(draft).every((value) => value !== undefined)).toBe(true)
  })

  it('reads the template version from the pool read, and starts unsealed', () => {
    expect(
      poolToDraft({
        id: 'p',
        name: 'n',
        template: { id: 'r2' },
        use_latest_template_version: true,
      }),
    ).toMatchObject({ templateVersionId: 'r2', useLatestVersion: true, seal: false })
    // a pool without VMs carries neither
    expect(poolToDraft({ id: 'p', name: 'n' })).toMatchObject({
      templateVersionId: '',
      useLatestVersion: false,
    })
  })

  it('reads the coerced stateful boolean from the pool read model', () => {
    expect(poolToDraft({ id: 'p', name: 'n', stateful: true }).stateful).toBe(true)
    expect(poolToDraft({ id: 'p', name: 'n', stateful: false }).stateful).toBe(false)
    // absent on the read → defaults off
    expect(poolToDraft({ id: 'p', name: 'n' }).stateful).toBe(false)
  })

  it('reads the coerced auto_storage_select boolean from the pool read model', () => {
    expect(poolToDraft({ id: 'p', name: 'n', auto_storage_select: true }).autoStorageSelect).toBe(
      true,
    )
    expect(poolToDraft({ id: 'p', name: 'n', auto_storage_select: false }).autoStorageSelect).toBe(
      false,
    )
    // absent on the read → defaults off
    expect(poolToDraft({ id: 'p', name: 'n' }).autoStorageSelect).toBe(false)
  })
})

describe('poolVmBaseDraft', () => {
  it('reads the template slice and defaults an absent max to 4x memory', () => {
    expect(poolVmBaseDraft(template, 'icon-windows')).toMatchObject({
      memoryMb: 8192,
      maxMemoryMb: 16384,
      sockets: 1,
      coresPerSocket: 4,
      graphicsProtocol: 'spice',
      monitors: 2,
      cpuShares: 1024,
      iconId: 'icon-windows',
    })
    expect(
      poolVmBaseDraft(TemplateSchema.parse({ id: 't', name: 't', memory: 1024 * MiB })),
    ).toMatchObject({ memoryMb: 1024, maxMemoryMb: 4096 })
  })

  it('seeds the depth tabs from the template', () => {
    expect(poolVmBaseDraft(linuxTemplate)).toMatchObject({
      initialRunEnabled: true,
      cloudInitHostname: 'centos-pool',
      cloudInitPassword: '',
      startRunningOn: 'specific',
      placementHostIds: ['host-01'],
      hostPassthroughCpu: true,
      migrationAutoConverge: 'true',
      // -1 is the engine's "unset" read-back
      migrationDowntimeEnabled: false,
      cpuPinningPolicy: 'none',
      firstBootDevice: 'hd',
      secondBootDevice: 'network',
      bootMenuEnabled: true,
      // RNG is an all_content device: a placeholder until that read
      rngEnabled: false,
    })
  })

  it('folds the all_content RNG device in with the other device flags', () => {
    expect(
      poolAllContentFields({
        serialConsoleEnabled: true,
        soundcardEnabled: false,
        virtioScsiEnabled: false,
        rngDevice: { source: 'hwrng' },
      }),
    ).toEqual({
      devicesLoaded: true,
      serialConsoleEnabled: true,
      soundcardEnabled: false,
      virtioScsiEnabled: false,
      tpmEnabled: false,
      rngEnabled: true,
      rngSource: 'hwrng',
      rngBytes: 0,
      rngPeriod: 0,
    })
    expect(poolAllContentFields(undefined)).toMatchObject({
      devicesLoaded: false,
      rngEnabled: false,
    })
  })

  it('leaves the device flags as placeholders, whatever the read carries', () => {
    // A live template read never carries them; only the all_content read does.
    expect(
      poolVmBaseDraft(
        TemplateSchema.parse({ id: 't', name: 't', tpm_enabled: 'true', soundcard_enabled: true }),
      ),
    ).toMatchObject({
      devicesLoaded: false,
      soundcardEnabled: false,
      serialConsoleEnabled: false,
      virtioScsiEnabled: false,
      tpmEnabled: false,
      rngEnabled: false,
      rngSource: 'urandom',
      rngBytes: 0,
      rngPeriod: 0,
    })
  })
})

describe('poolAllContentFields', () => {
  it('folds the all_content read in, the TPM included', () => {
    expect(
      poolAllContentFields({
        serialConsoleEnabled: true,
        soundcardEnabled: false,
        virtioScsiEnabled: true,
        tpmEnabled: true,
      }),
    ).toEqual({
      devicesLoaded: true,
      serialConsoleEnabled: true,
      soundcardEnabled: false,
      virtioScsiEnabled: true,
      tpmEnabled: true,
      rngEnabled: false,
      rngSource: 'urandom',
      rngBytes: 0,
      rngPeriod: 0,
    })
  })

  it('gives the not-loaded placeholders before the read', () => {
    expect(poolAllContentFields(undefined)).toEqual({
      devicesLoaded: false,
      serialConsoleEnabled: false,
      soundcardEnabled: false,
      virtioScsiEnabled: false,
      tpmEnabled: false,
      rngEnabled: false,
      rngSource: 'urandom',
      rngBytes: 0,
      rngPeriod: 0,
    })
  })
})

describe('poolVmView', () => {
  // The `vm` of a pool's all_content read, in the live engine's string forms.
  const read = (vm: Record<string, unknown>) =>
    VmPoolSchema.parse({ id: 'pool-01', name: 'dev-pool', vm }).vm!

  it('reads the VM slice and its device flags in one go', () => {
    const view = poolVmView(
      read({
        id: 'vm-03',
        name: 'db-01',
        memory: `${16384 * MiB}`,
        memory_policy: { guaranteed: `${8192 * MiB}`, max: `${32768 * MiB}` },
        cpu: { topology: { sockets: '2', cores: '4', threads: '1' } },
        display: { type: 'vnc', monitors: '1' },
        large_icon: { id: 'icon-linux' },
        console: { enabled: 'true' },
        virtio_scsi: { enabled: 'false' },
        soundcard_enabled: 'true',
      }),
    )
    expect(view).toMatchObject({
      memoryMb: 16384,
      maxMemoryMb: 32768,
      guaranteedMemoryMb: 8192,
      sockets: 2,
      coresPerSocket: 4,
      graphicsProtocol: 'vnc',
      iconId: 'icon-linux',
      devicesLoaded: true,
      serialConsoleEnabled: true,
      virtioScsiEnabled: false,
      soundcardEnabled: true,
    })
  })

  it('reads absent device keys as no device, with the 4x max default', () => {
    // doPopulate always sets console/virtio_scsi/soundcard_enabled; a key
    // missing from the all_content read still means "none".
    expect(poolVmView(read({ memory: 1024 * MiB }))).toMatchObject({
      memoryMb: 1024,
      maxMemoryMb: 4096,
      iconId: '',
      devicesLoaded: true,
      serialConsoleEnabled: false,
      virtioScsiEnabled: false,
      soundcardEnabled: false,
    })
  })
})

describe('blankDraft', () => {
  it('starts empty with the webadmin PoolModel defaults', () => {
    expect(blankDraft()).toMatchObject({
      name: '',
      clusterId: '',
      templateId: '',
      description: '',
      comment: '',
      type: 'automatic',
      size: '1',
      prestartedVms: '0',
      maxUserVms: '1',
      stateful: false,
      autoStorageSelect: false,
      spiceProxyEnabled: false,
      spiceProxy: '',
      tpmEnabled: false,
      instanceTypeId: '',
    })
  })
})

describe('General VM fields', () => {
  it('seeds OS, BIOS type, Optimized for, delete protection and quota from the template', () => {
    expect(poolVmBaseDraft(template)).toMatchObject({
      osType: 'windows_2022',
      biosType: 'q35_secure_boot',
      optimizedFor: 'desktop',
      deleteProtected: false,
      quotaId: 'quota-01',
    })
  })

  it('falls back to the engine defaults when the read carries none', () => {
    expect(poolVmGeneralFields({})).toEqual({
      osType: '',
      biosType: 'cluster_default',
      optimizedFor: 'server',
      deleteProtected: false,
      quotaId: '',
    })
  })

  it('sends each one in vm only when it moved', () => {
    const { draft, baseline } = seeded({
      osType: 'rhel_9x64',
      biosType: 'cluster_default',
      optimizedFor: 'high_performance',
      deleteProtected: true,
      quotaId: 'quota-02',
    })
    expect(newPoolPayload(draft, baseline, LINUX).vm).toEqual({
      os: { type: 'rhel_9x64' },
      bios: { type: 'cluster_default' },
      type: 'high_performance',
      delete_protected: true,
      quota: { id: 'quota-02' },
    })
    expect(poolVmOverrides(baseline, baseline, LINUX)).toEqual({})
  })

  it('never sends an empty OS or quota', () => {
    const { draft, baseline } = seeded({ osType: '', quotaId: '' })
    expect(poolVmOverrides(draft, baseline, LINUX)).toEqual({})
  })

  it('is never sent on edit', () => {
    const baseline = poolToDraft({ id: 'pool-01', name: 'dev-pool', size: 5 })
    const draft = { ...baseline, osType: 'rhel_9x64', deleteProtected: true, quotaId: 'q' }
    expect(poolEditPayload(draft, baseline)).toEqual({})
  })
})

describe('dataCenterEnforcesQuota', () => {
  it('is true for audit and enforced, false for disabled or unknown', () => {
    expect(dataCenterEnforcesQuota('enabled')).toBe(true)
    expect(dataCenterEnforcesQuota('audit')).toBe(true)
    expect(dataCenterEnforcesQuota('disabled')).toBe(false)
    expect(dataCenterEnforcesQuota(undefined)).toBe(false)
  })
})

describe('instance type', () => {
  // The mock's Large: string and number scalars mixed.
  const large = InstanceTypeSchema.parse({
    id: 'instance-type-large',
    name: 'Large',
    memory: `${4096 * MiB}`,
    memory_policy: { guaranteed: `${2048 * MiB}` },
    cpu: { topology: { sockets: '2', cores: 2, threads: 1 } },
    display: { type: 'spice', monitors: 2, smartcard_enabled: 'true' },
    io: { threads: 2 },
    custom_cpu_model: 'Skylake-Server',
  })

  it('reads the hardware fields the engine applies, max defaulting to 4x memory', () => {
    expect(instanceTypeFields(large)).toEqual({
      memoryMb: 4096,
      maxMemoryMb: 16384,
      guaranteedMemoryMb: 2048,
      sockets: 2,
      coresPerSocket: 2,
      threadsPerCore: 1,
      monitors: 2,
      smartcardEnabled: true,
      ioThreads: 2,
    })
  })

  it('refills draft and baseline, so only later edits ride in vm', () => {
    const { draft, baseline } = seeded({ cpuShares: 2048 })
    const next = withInstanceType(draft, baseline, 'instance-type-large', large)
    expect(next.draft).toMatchObject({ memoryMb: 4096, sockets: 2, monitors: 2, cpuShares: 2048 })
    // the engine applies the instance type itself: its values are not resent
    expect(newPoolPayload(next.draft, next.baseline, LINUX)).toMatchObject({
      instance_type: { id: 'instance-type-large' },
      vm: { cpu_shares: 2048 },
    })
    expect(poolVmOverrides(next.draft, next.baseline, LINUX)).toEqual({ cpu_shares: 2048 })
    // a field set back to the template's value differs from the instance
    // type's, so it rides
    const reverted = { ...next.draft, memoryMb: 8192, maxMemoryMb: 16384 }
    expect(poolVmOverrides(reverted, next.baseline, LINUX)).toMatchObject({ memory: 8192 * MiB })
    // the CPU model is not an instance-type field the engine applies
    expect(next.draft.customCpuModel).toBe(baseline.customCpuModel)
  })

  it('back to Custom keeps the shown values and sends them over the template', () => {
    const seed = seeded()
    const typed = withInstanceType(seed.draft, seed.baseline, 'instance-type-large', large)
    const custom = withInstanceType(typed.draft, typed.baseline, '', template)
    expect(custom.draft).toMatchObject({ memoryMb: 4096, sockets: 2, instanceTypeId: '' })
    expect(custom.baseline).toMatchObject({ memoryMb: 8192, sockets: 1 })
    const payload = newPoolPayload(custom.draft, custom.baseline, LINUX)
    expect(payload).not.toHaveProperty('instance_type')
    expect(payload.vm).toMatchObject({
      memory: 4096 * MiB,
      cpu: { topology: { sockets: 2, cores: 2, threads: 1 } },
      // the template has two monitors too, so they do not ride
      display: { smartcard_enabled: true },
      io: { threads: 2 },
    })
    expect(payload.vm).not.toHaveProperty('display.monitors')
  })

  it('is read back from the pool on edit and never sent on PUT', () => {
    const baseline = poolToDraft({
      id: 'pool-01',
      name: 'dev-pool',
      instance_type: { id: 'instance-type-small' },
    })
    expect(baseline.instanceTypeId).toBe('instance-type-small')
    expect(poolEditPayload({ ...baseline, instanceTypeId: '' }, baseline)).toEqual({})
  })
})
