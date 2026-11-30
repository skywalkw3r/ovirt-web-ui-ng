import { describe, expect, it, vi } from 'vitest'
import { VmSchema } from '../../api/schemas/vm'
import { TemplateSchema } from '../../api/schemas/template'
import {
  allContentDeviceFields,
  applyBootChanges,
  applyCpuTuneChanges,
  applyHostChanges,
  applyInitialRunChanges,
  applyRngChanges,
  applyVmBaseChanges,
  buildCompatibilityVersion,
  fieldSetter,
  videoTypeChange,
  videoTypeForProtocol,
  videoTypeOptions,
  rngDeviceFields,
  vmBaseChangedPayload,
  vmBaseDepthChangedPayload,
  vmBaseDepthToDraft,
  vmBaseToDraft,
  vmMemoryError,
  type VmBaseDepthDraft,
  type VmBaseDraft,
} from './vmBaseDraft'

const MiB = 1024 * 1024

// A VmBase read with string/number scalars mixed, as the live engine sends
// them; parsed through both schemas so the reader sees coerced values.
const wire = {
  id: 'x',
  name: 'x',
  memory: `${2048 * MiB}`,
  memory_policy: { guaranteed: 4096 * MiB, max: `${8192 * MiB}`, ballooning: 'false' },
  cpu: { topology: { sockets: '2', cores: 2, threads: '1' } },
  high_availability: { enabled: 'true', priority: '50' },
  lease: { storage_domain: { id: 'sd-01' } },
  storage_error_resume_behaviour: 'kill',
  display: {
    type: 'spice',
    monitors: '2',
    smartcard_enabled: 'true',
    copy_paste_enabled: 'false',
    allow_override: 'true',
    disconnect_action_delay: '3',
  },
  custom_compatibility_version: { major: '4', minor: '6' },
  usb: { enabled: 'true' },
  soundcard_enabled: 'true',
  console: { enabled: 'true' },
  sso: { methods: { method: [{ id: 'guest_agent' }] } },
  time_zone: { name: 'Etc/GMT' },
  serial_number: { policy: 'custom', value: 'SN-1' },
  cpu_profile: { id: 'cpuprofile-01' },
  cpu_shares: '512',
  io: { threads: '2' },
  virtio_scsi: { enabled: 'true' },
  multi_queues_enabled: 'false',
  virtio_scsi_multi_queues_enabled: 'true',
  virtio_scsi_multi_queues: '4',
  custom_properties: { custom_property: [{ name: 'sap_agent', value: 'true' }] },
}

describe('vmBaseToDraft', () => {
  it('reads the same slice from a VM and a template read model', () => {
    const fromVm = vmBaseToDraft(VmSchema.parse(wire), 'icon-1')
    const fromTemplate = vmBaseToDraft(TemplateSchema.parse(wire), 'icon-1')
    expect(fromTemplate).toEqual(fromVm)
    expect(fromVm).toMatchObject({
      memoryMb: 2048,
      maxMemoryMb: 8192,
      // clamped to memory, as Edit VM always did
      guaranteedMemoryMb: 2048,
      sockets: 2,
      coresPerSocket: 2,
      haEnabled: true,
      haPriority: 50,
      leaseStorageDomainId: 'sd-01',
      storageErrorResumeBehaviour: 'kill',
      graphicsProtocol: 'spice',
      monitors: 2,
      smartcardEnabled: true,
      spiceCopyPaste: false,
      spiceFileTransfer: true,
      soundcardEnabled: true,
      serialConsoleEnabled: true,
      ssoEnabled: true,
      serialNumberPolicy: 'custom',
      customSerialNumber: 'SN-1',
      cpuProfileId: 'cpuprofile-01',
      cpuShares: 512,
      memoryBalloonEnabled: false,
      ioThreads: 2,
      virtioScsiEnabled: true,
      multiQueuesEnabled: false,
      virtioScsiMultiQueuesEnabled: true,
      virtioScsiMultiQueues: 4,
      customProperties: [{ name: 'sap_agent', value: 'true' }],
      iconId: 'icon-1',
      allowConsoleReconnect: true,
      disconnectActionDelay: 3,
      customCompatibilityVersion: '4.6',
    })
  })

  it('fills every field of an empty read with the engine defaults', () => {
    expect(vmBaseToDraft({})).toMatchObject({
      memoryMb: 0,
      sockets: 1,
      haPriority: 1,
      graphicsProtocol: 'headless',
      monitors: 1,
      storageErrorResumeBehaviour: 'auto_resume',
      spiceFileTransfer: true,
      memoryBalloonEnabled: true,
      multiQueuesEnabled: true,
      customProperties: [],
      iconId: '',
      allowConsoleReconnect: false,
      disconnectActionDelay: 0,
      customCompatibilityVersion: '',
    })
  })
})

describe('vmBaseChangedPayload', () => {
  const baseline: VmBaseDraft = vmBaseToDraft(VmSchema.parse(wire), 'icon-1')

  it('is empty when nothing moved', () => {
    expect(vmBaseChangedPayload(baseline, { ...baseline })).toEqual({})
  })

  it('sends only the moved fields, nested blocks included', () => {
    const draft: VmBaseDraft = {
      ...baseline,
      cpuShares: 2048,
      memoryBalloonEnabled: true,
      monitors: 4,
      smartcardEnabled: false,
      sockets: 4,
    }
    expect(vmBaseChangedPayload(draft, baseline)).toEqual({
      cpu_shares: 2048,
      memory_policy: { ballooning: true },
      display: { monitors: 4, smartcard_enabled: false },
      cpu: { topology: { sockets: 4, cores: 2, threads: 1 } },
    })
  })

  it('clears the lease and the custom properties, and sends an icon upload', () => {
    const draft: VmBaseDraft = {
      ...baseline,
      leaseStorageDomainId: '',
      customProperties: [{ name: '', value: 'half typed' }],
      iconUploadData: 'AAAA',
      iconUploadMediaType: 'image/png',
    }
    expect(vmBaseChangedPayload(draft, baseline)).toEqual({
      lease: {},
      custom_properties: { custom_property: [] },
      large_icon: { media_type: 'image/png', data: 'AAAA' },
    })
  })

  it('never writes headless and never sends a zero memory limit', () => {
    const draft: VmBaseDraft = { ...baseline, graphicsProtocol: 'headless', maxMemoryMb: 0 }
    expect(vmBaseChangedPayload(draft, baseline)).toEqual({})
  })
})

describe('console and compatibility fields', () => {
  const baseline: VmBaseDraft = vmBaseToDraft(VmSchema.parse(wire), 'icon-1')

  it('sends strict user checking and the delay inside display, only when moved', () => {
    const draft: VmBaseDraft = {
      ...baseline,
      allowConsoleReconnect: false,
      disconnectActionDelay: 10,
    }
    expect(vmBaseChangedPayload(draft, baseline)).toEqual({
      display: { allow_override: false, disconnect_action_delay: 10 },
    })
    expect(vmBaseChangedPayload({ ...baseline, disconnectActionDelay: 0 }, baseline)).toEqual({
      display: { disconnect_action_delay: 0 },
    })
  })

  it('sends a picked compatibility version and {} to follow the cluster again', () => {
    expect(
      vmBaseChangedPayload({ ...baseline, customCompatibilityVersion: '4.8' }, baseline),
    ).toEqual({ custom_compatibility_version: { major: 4, minor: 8 } })
    expect(vmBaseChangedPayload({ ...baseline, customCompatibilityVersion: '' }, baseline)).toEqual(
      { custom_compatibility_version: {} },
    )
  })

  it('reads a missing minor as 0 and a version without major as the cluster level', () => {
    expect(vmBaseToDraft({ custom_compatibility_version: { major: 4 } })).toMatchObject({
      customCompatibilityVersion: '4.0',
    })
    expect(vmBaseToDraft({ custom_compatibility_version: {} })).toMatchObject({
      customCompatibilityVersion: '',
    })
    expect(buildCompatibilityVersion('4.7')).toEqual({ major: 4, minor: 7 })
    expect(buildCompatibilityVersion('')).toEqual({})
    expect(buildCompatibilityVersion('bogus')).toEqual({})
  })
})

describe('video type helpers', () => {
  it('offers QXL for SPICE, VGA and Bochs for VNC, nothing for headless', () => {
    expect(videoTypeOptions('spice', 'qxl')).toEqual(['qxl'])
    expect(videoTypeOptions('vnc', 'vga')).toEqual(['vga', 'bochs'])
    expect(videoTypeOptions('vnc', 'vga', false)).toEqual(['vga'])
    expect(videoTypeOptions('headless', '')).toEqual([])
  })

  it('folds in a loaded value the protocol would not offer', () => {
    // A VNC console on a QXL device (webadmin can set it up).
    expect(videoTypeOptions('vnc', 'qxl')).toEqual(['qxl', 'vga', 'bochs'])
    expect(videoTypeOptions('vnc', 'cirrus', false)).toEqual(['cirrus', 'vga'])
  })

  it('follows a protocol change only when the current type no longer fits', () => {
    expect(videoTypeForProtocol('vnc', 'qxl')).toBe('vga')
    expect(videoTypeForProtocol('spice', 'bochs')).toBe('qxl')
    expect(videoTypeForProtocol('vnc', 'bochs')).toBe('bochs')
    expect(videoTypeForProtocol('vnc', 'bochs', false)).toBe('vga')
    // headless keeps the value; the form never sends it while headless
    expect(videoTypeForProtocol('headless', 'qxl')).toBe('qxl')
  })

  it('sends a moved video type unless unreported or headless', () => {
    const baseline = { videoType: 'vga' }
    expect(videoTypeChange({ videoType: 'bochs', graphicsProtocol: 'vnc' }, baseline)).toBe('bochs')
    expect(videoTypeChange({ videoType: 'vga', graphicsProtocol: 'vnc' }, baseline)).toBeUndefined()
    expect(
      videoTypeChange({ videoType: 'bochs', graphicsProtocol: 'headless' }, baseline),
    ).toBeUndefined()
    expect(
      videoTypeChange({ videoType: 'qxl', graphicsProtocol: 'spice' }, { videoType: '' }),
    ).toBeUndefined()
  })
})

describe('all_content device flags', () => {
  const baseline: VmBaseDraft = vmBaseToDraft(VmSchema.parse(wire), 'icon-1')
  const moved: VmBaseDraft = {
    ...baseline,
    soundcardEnabled: !baseline.soundcardEnabled,
    serialConsoleEnabled: !baseline.serialConsoleEnabled,
    virtioScsiEnabled: !baseline.virtioScsiEnabled,
  }

  it('seeds placeholders until the read lands, then its values', () => {
    expect(allContentDeviceFields(undefined)).toEqual({
      devicesLoaded: false,
      serialConsoleEnabled: false,
      soundcardEnabled: false,
      virtioScsiEnabled: false,
    })
    expect(
      allContentDeviceFields({
        serialConsoleEnabled: true,
        soundcardEnabled: false,
        virtioScsiEnabled: true,
      }),
    ).toEqual({
      devicesLoaded: true,
      serialConsoleEnabled: true,
      soundcardEnabled: false,
      virtioScsiEnabled: true,
    })
  })

  it('sends the device keys by default and never while they are unread', () => {
    expect(vmBaseChangedPayload(moved, baseline)).toEqual({
      soundcard_enabled: moved.soundcardEnabled,
      console: { enabled: moved.serialConsoleEnabled },
      virtio_scsi: { enabled: moved.virtioScsiEnabled },
    })
    expect(vmBaseChangedPayload(moved, baseline, { devicesRead: false })).toEqual({})
  })
})

describe('applyVmBaseChanges', () => {
  it('adds to the nested blocks a body already carries', () => {
    const baseline = vmBaseToDraft({})
    const payload: Record<string, unknown> = { display: { monitors: 1 }, memory_policy: { max: 1 } }
    applyVmBaseChanges(
      payload,
      { ...baseline, graphicsProtocol: 'vnc', memoryBalloonEnabled: false },
      baseline,
    )
    expect(payload).toEqual({
      display: { monitors: 1, type: 'vnc' },
      memory_policy: { max: 1, ballooning: false },
    })
  })
})

describe('section helpers', () => {
  it('fieldSetter sends a one-field patch', () => {
    const onChange = vi.fn()
    fieldSetter<VmBaseDraft>(onChange)('cpuShares', 512)
    expect(onChange).toHaveBeenCalledWith({ cpuShares: 512 })
  })

  it('vmMemoryError checks guaranteed <= memory <= max on any slice', () => {
    expect(vmMemoryError({ memoryMb: 1024, maxMemoryMb: 4096, guaranteedMemoryMb: 1024 })).toBe(
      undefined,
    )
    expect(vmMemoryError({ memoryMb: 1024, maxMemoryMb: 512, guaranteedMemoryMb: 0 })).toBe(
      'templateForm.memory.error.max',
    )
  })
})

// The depth tabs' wire fields, mixed string/number scalars as the live engine
// sends them; a stored root password reads back masked.
const depthWire = {
  id: 'x',
  name: 'x',
  os: {
    boot: { devices: { device: ['network', 'hd'] } },
    kernel: '/boot/vmlinuz',
    cmdline: 'quiet',
  },
  bios: { boot_menu: { enabled: 'true' } },
  cpu: {
    mode: 'host_passthrough',
    cpu_tune: { vcpu_pins: { vcpu_pin: [{ vcpu: '0', cpu_set: '0-1' }] } },
  },
  placement_policy: { affinity: 'user_migratable', hosts: { host: [{ id: 'host-01' }] } },
  migration: { auto_converge: 'true', policy: { id: 'policy-01' } },
  migration_downtime: '500',
  initialization: {
    host_name: 'web',
    user_name: 'cloud-user',
    root_password: '******',
    regenerate_ssh_keys: 'true',
    nic_configurations: {
      nic_configuration: [{ name: 'eth0', ip: { address: '10.0.0.5', netmask: '255.0.0.0' } }],
    },
  },
}

describe('vmBaseDepthToDraft', () => {
  it('reads the same depth slices from a VM and a template read model', () => {
    const fromVm = vmBaseDepthToDraft(VmSchema.parse(depthWire))
    const fromTemplate = vmBaseDepthToDraft(TemplateSchema.parse(depthWire))
    expect(fromTemplate).toEqual(fromVm)
    expect(fromVm).toMatchObject({
      initialRunEnabled: true,
      cloudInitHostname: 'web',
      cloudInitUserName: 'cloud-user',
      // write-only: never seeded from the masked read
      cloudInitPassword: '',
      cloudInitRegenerateSsh: true,
      cloudInitNics: [{ name: 'eth0', address: '10.0.0.5', netmask: '255.0.0.0', gateway: '' }],
      startRunningOn: 'specific',
      placementHostIds: ['host-01'],
      migrationMode: 'user_migratable',
      hostPassthroughCpu: true,
      vmMigrationPolicyId: 'policy-01',
      migrationDowntimeEnabled: true,
      migrationDowntime: 500,
      migrationAutoConverge: 'true',
      // no policy on the read: a pinning string means Manual (4.4 engines)
      cpuPinningPolicy: 'manual',
      cpuPinning: '0#0-1',
      firstBootDevice: 'network',
      secondBootDevice: 'hd',
      bootMenuEnabled: true,
      kernelPath: '/boot/vmlinuz',
      kernelParams: 'quiet',
      // all_content only
      rngEnabled: false,
    })
  })

  it('falls back to engine defaults on a bare read', () => {
    expect(vmBaseDepthToDraft({})).toMatchObject({
      initialRunEnabled: false,
      startRunningOn: 'any',
      placementHostIds: [],
      migrationMode: 'migratable',
      migrationDowntimeEnabled: false,
      cpuPinningPolicy: 'none',
      cpuPinning: '',
      firstBootDevice: '',
    })
    // the engine reads an unset downtime back as -1
    expect(vmBaseDepthToDraft({ migration_downtime: -1 })).toMatchObject({
      migrationDowntimeEnabled: false,
      migrationDowntime: 0,
    })
  })

  it('reads an all_content RNG device, absent meaning none', () => {
    expect(rngDeviceFields({ source: 'hwrng', rate: { bytes: 64 } })).toEqual({
      rngEnabled: true,
      rngSource: 'hwrng',
      rngBytes: 64,
      rngPeriod: 0,
    })
    expect(rngDeviceFields(undefined)).toMatchObject({ rngEnabled: false, rngSource: 'urandom' })
  })
})

describe('depth change helpers', () => {
  const base = (): VmBaseDepthDraft => vmBaseDepthToDraft(VmSchema.parse(depthWire))
  const LINUX = { windows: false }

  it('sends nothing when nothing moved', () => {
    expect(vmBaseDepthChangedPayload(base(), base(), LINUX)).toEqual({})
  })

  it('sends the whole initialization block, never an untyped password', () => {
    const draft = { ...base(), cloudInitHostname: 'db' }
    const payload = vmBaseDepthChangedPayload(draft, base(), LINUX)
    expect(payload.initialization).toMatchObject({ host_name: 'db', user_name: 'cloud-user' })
    expect(payload.initialization).not.toHaveProperty('root_password')
    // a typed one rides
    const typed = vmBaseDepthChangedPayload(
      { ...base(), cloudInitPassword: 's3cret' },
      base(),
      LINUX,
    )
    expect(typed.initialization).toMatchObject({ root_password: 's3cret' })
    // sysprep fields for a Windows guest
    const sysprep = vmBaseDepthChangedPayload(
      { ...base(), sysprepDomain: 'corp.example' },
      base(),
      {
        windows: true,
      },
    )
    expect(sysprep.initialization).toEqual({ domain: 'corp.example' })
  })

  it('clears a disabled Initial Run only when asked to', () => {
    const draft = { ...base(), initialRunEnabled: false }
    const legacy: Record<string, unknown> = {}
    applyInitialRunChanges(legacy, draft, base(), LINUX)
    expect(legacy).toEqual({})
    const clearing: Record<string, unknown> = {}
    applyInitialRunChanges(clearing, draft, base(), { ...LINUX, clearOnDisable: true })
    expect(clearing).toEqual({ initialization: {} })
  })

  it('sends the moved placement axis, or both with wholePlacement', () => {
    const draft = { ...base(), migrationMode: 'pinned' }
    const partial: Record<string, unknown> = {}
    applyHostChanges(partial, draft, base())
    expect(partial).toEqual({ placement_policy: { affinity: 'pinned' } })
    const whole: Record<string, unknown> = {}
    applyHostChanges(whole, draft, base(), { wholePlacement: true })
    expect(whole).toEqual({
      placement_policy: { affinity: 'pinned', hosts: { host: [{ id: 'host-01' }] } },
    })
    // "any host" clears the pinned subset with an empty list
    const any: Record<string, unknown> = {}
    applyHostChanges(any, { ...base(), startRunningOn: 'any' }, base(), { wholePlacement: true })
    expect(any).toEqual({ placement_policy: { affinity: 'user_migratable', hosts: { host: [] } } })
  })

  it('sends the cpu mode, migration tuning and downtime that moved', () => {
    const payload: Record<string, unknown> = {}
    applyHostChanges(
      payload,
      {
        ...base(),
        hostPassthroughCpu: false,
        migrationCompressed: 'false',
        migrationDowntimeEnabled: false,
      },
      base(),
    )
    expect(payload).toEqual({
      cpu: { mode: 'custom' },
      migration: { compressed: 'false' },
      migration_downtime: -1,
    })
  })

  it('clears the pinning string when leaving Manual', () => {
    const payload: Record<string, unknown> = {}
    applyCpuTuneChanges(payload, { cpuPinningPolicy: 'none', cpuPinning: '' }, base())
    expect(payload).toEqual({ cpu_pinning_policy: 'none', cpu: { cpu_tune: {} } })
    const edited: Record<string, unknown> = {}
    applyCpuTuneChanges(edited, { cpuPinningPolicy: 'manual', cpuPinning: '0#2' }, base())
    expect(edited).toEqual({
      cpu: { cpu_tune: { vcpu_pins: { vcpu_pin: [{ vcpu: 0, cpu_set: '2' }] } } },
    })
  })

  it('sends the boot order as a whole and the boot fields that moved', () => {
    const payload: Record<string, unknown> = {}
    applyBootChanges(
      payload,
      { ...base(), secondBootDevice: '', bootMenuEnabled: false, initrdPath: '/boot/initrd' },
      base(),
    )
    expect(payload).toEqual({
      os: { boot: { devices: { device: ['network'] } }, initrd: '/boot/initrd' },
      bios: { boot_menu: { enabled: false } },
    })
  })

  it('sends the RNG device once read, and the empty object to remove it', () => {
    const on = { ...base(), ...rngDeviceFields({ source: 'urandom', rate: { bytes: 64 } }) }
    const retuned: Record<string, unknown> = {}
    applyRngChanges(retuned, { ...on, rngPeriod: 1000 }, on)
    expect(retuned).toEqual({
      rng_device: { source: 'urandom', rate: { bytes: 64, period: 1000 } },
    })
    const removed: Record<string, unknown> = {}
    applyRngChanges(removed, { ...on, rngEnabled: false }, on)
    expect(removed).toEqual({ rng_device: {} })
    const unread: Record<string, unknown> = {}
    applyRngChanges(unread, { ...on, rngPeriod: 1000 }, on, { devicesRead: false })
    expect(unread).toEqual({})
  })
})
