import type { VmPool } from '../../api/schemas/pool'
import type { MessageId } from '../../i18n/messages/en'
import {
  allContentDeviceFields,
  applyVmBaseDepthChanges,
  MAX_MEMORY_RATIO,
  rngDeviceFields,
  vmBaseChangedPayload,
  vmBaseDepthToDraft,
  vmBaseToDraft,
  type DeviceLoadFields,
  type RngDeviceRead,
  type RngFields,
  type VmBaseAllContentDevices,
  type VmBaseDepthDraft,
  type VmBaseDepthRead,
  type VmBaseDraft,
  type VmBaseRead,
} from '../edit-vm/vmBaseDraft'

// Pool allocation types (VmPoolType, lowercase on the wire). AUTOMATIC is the
// webadmin default: on disconnect the VM reverts to the pool. MANUAL keeps the
// VM assigned to the user until an admin returns it. Immutable after create
// (UpdateVmPoolCommand rejects VM_POOL_CANNOT_CHANGE_POOL_TYPE). Labels ride as
// i18n ids the modal resolves through useT().
export const POOL_TYPES: { value: string; labelId: MessageId }[] = [
  { value: 'automatic', labelId: 'poolForm.type.automatic' },
  { value: 'manual', labelId: 'poolForm.type.manual' },
]

// The Blank system template (all-zero id on a live engine, name 'Blank' in the
// mock fixtures) can never anchor a pool: it has no disks or base VM to clone,
// so POST /vmpools with template.id = Blank fails server-side. Webadmin's New
// Pool dialog never offers it — filter it out of the template picker.
export const BLANK_TEMPLATE_ID = '00000000-0000-0000-0000-000000000000'

// The template options the create-mode picker offers: every template except
// Blank, matching webadmin's New Pool template dropdown.
export function visibleTemplates<T extends { id?: string; name?: string }>(
  templates: readonly T[],
): T[] {
  return templates.filter(
    (template) => template.id !== BLANK_TEMPLATE_ID && template.name !== 'Blank',
  )
}

// The pool's own fields. Numeric fields ride as strings (TextInput/FormSelect
// values are strings) and are coerced on the way out; stateful rides as a real
// boolean (it drives a Switch).
export interface PoolFields {
  name: string
  clusterId: string
  templateId: string
  description: string
  comment: string
  type: string
  size: string
  prestartedVms: string
  maxUserVms: string
  // "Make stateful" — member VMs keep their disks between sessions. Immutable
  // after create (UpdateVmPoolCommand: VM_POOL_CANNOT_CHANGE_POOL_STATEFUL_OPTION),
  // so it rides the create body only, shown read-only in edit.
  stateful: boolean
}

// The flat, always-defined draft the modal owns: the pool's own fields plus
// the VmBase slices the shared Edit VM sections edit (contract in
// edit-vm/vmBaseDraft.ts). A pool carries its VM configuration in the `vm`
// sub-element of POST /vmpools.
//
// What the engine does with that sub-element (ovirt-engine 4.5 sources):
//  • POST /vmpools (BackendVmPoolsResource.add → VmPoolMapper): the template's
//    VmStatic is the base and `vm` is mapped over it by VmMapper, so every
//    VmBase field the System, Console and Resource Allocation sections edit is
//    honoured, plus vm.console.enabled (serial console), vm.display.type
//    (graphics) and vm.custom_properties, which add() reads explicitly. The
//    sound card is the POOL-level soundcard_enabled, not vm.soundcard_enabled.
//    USB policy and the VirtIO-SCSI controller are NOT read from `vm` (they come
//    from the template), and an inline icon upload is dropped (the pool add
//    never calls IconHelper), so those are locked or left out in the dialog.
//    The depth tabs ride the same way (master sources, not tested live):
//    vm.initialization (overlaid on the template's by InitializationMapper; a
//    stored root password is copied from the template by
//    AddVmPoolCommand.updateVmInitPassword, so the dialog never sends one the
//    user did not type), vm.placement_policy, vm.migration and
//    migration_downtime, vm.cpu.mode, cpu_pinning_policy and vm.cpu.cpu_tune,
//    vm.os.boot / kernel / initrd / cmdline and vm.bios.boot_menu (VmBaseMapper),
//    and vm.rng_device, which add() reads explicitly. add() only sets an RNG
//    device it is given, so the template's device cannot be removed (the
//    dialog locks it on). Virtual NUMA nodes are a VM subcollection the pool
//    add does not take: they come from the template, shown read-only.
//  • PUT /vmpools/{id} (BackendVmPoolResource.update): `vm` is ignored. The
//    engine rebuilds the VM configuration from an existing pool VM, so new VMs
//    added by growing the pool copy the current settings. Webadmin's Edit Pool
//    likewise disables every VM tab (PoolEditPopupWidget.disableAllTabs).
//
// Serial console, sound card and VirtIO-SCSI are all_content device flags
// (vmBaseDraft.ts, "All-content device flags"): the template read the tabs are
// seeded from never carries them, so every seed starts them "not loaded"
// (devicesLoaded false) and the dialog folds the template's all_content read
// into draft and baseline.
export interface PoolDraft extends PoolFields, VmBaseDraft, VmBaseDepthDraft, DeviceLoadFields {}

// A read whose max is absent or 0 shows webadmin's 4x default, so the System
// section never presents "max 0" (max is only sent when the user changes it).
function withMaxDefault(base: VmBaseDraft): VmBaseDraft {
  return base.maxMemoryMb > 0 ? base : { ...base, maxMemoryMb: base.memoryMb * MAX_MEMORY_RATIO }
}

// The VM slices of a pool draft, read from a template (create: the base the
// engine maps `vm` over) or from a pool VM (edit: the read-only view). The
// device flags (RNG among them) are placeholders until the entity's
// all_content read is folded in with poolAllContentFields.
export function poolVmBaseDraft(
  source: VmBaseRead & VmBaseDepthRead,
  iconId = '',
): VmBaseDraft & VmBaseDepthDraft & DeviceLoadFields {
  return {
    ...withMaxDefault(vmBaseToDraft(source, iconId)),
    ...vmBaseDepthToDraft(source),
    ...allContentDeviceFields(undefined),
  }
}

// What a template's or a VM's all_content read gives the pool tabs.
export interface PoolAllContentDevices extends VmBaseAllContentDevices {
  rngDevice?: RngDeviceRead
}

// The draft fields for that read (undefined: not read yet): the shared device
// flags and the RNG device.
export function poolAllContentFields(
  devices: PoolAllContentDevices | undefined,
): VmBaseAllContentDevices & DeviceLoadFields & RngFields {
  return { ...allContentDeviceFields(devices), ...rngDeviceFields(devices?.rngDevice) }
}

// Pool read model → pool fields. Every optional field gets a concrete fallback
// so the draft has no undefined members. cluster/template ride from the read
// model only to render the read-only edit rows — they are never sent back.
function poolFieldsOf(pool: VmPool): PoolFields {
  return {
    name: pool.name ?? '',
    clusterId: pool.cluster?.id ?? '',
    templateId: pool.vm?.id ?? '',
    description: pool.description ?? '',
    comment: pool.comment ?? '',
    type: pool.type ?? 'automatic',
    size: pool.size !== undefined ? String(pool.size) : '1',
    prestartedVms: pool.prestarted_vms !== undefined ? String(pool.prestarted_vms) : '0',
    maxUserVms: pool.max_user_vms !== undefined ? String(pool.max_user_vms) : '1',
    stateful: pool.stateful === true,
  }
}

// Pool read model → draft (edit mode). PUT never reads the VmBase slice, so
// it keeps its defaults here; the dialog shows the pool VM's settings
// read-only from a poolVmBaseDraft of that VM instead.
export function poolToDraft(pool: VmPool): PoolDraft {
  return { ...poolVmBaseDraft({}), ...poolFieldsOf(pool) }
}

// Blank create-mode defaults matching PoolModel: no cluster/template chosen yet,
// automatic allocation, one VM, none prestarted, one VM per user. The VmBase
// slice is re-seeded from the template once one is picked.
export function blankDraft(): PoolDraft {
  return {
    ...poolVmBaseDraft({}),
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
  }
}

// The keys of a VmBase changed-fields body that POST /vmpools does not read
// from `vm`: USB and VirtIO-SCSI come from the template, the icon upload is
// dropped, and the sound card is a pool-level field. High availability and the
// lease are not offered (webadmin's New Pool hides that tab), so they never
// move; they are listed so a stray change can never ride either.
const VM_KEYS_NOT_READ_BY_POOL_ADD = [
  'usb',
  'virtio_scsi',
  'large_icon',
  'soundcard_enabled',
  'high_availability',
  'lease',
  'storage_error_resume_behaviour',
] as const

// Whether both sides hold the template's all_content device flags. Until they
// do, the serial console and sound card are placeholders, and a placeholder
// sent as a change would add or remove a device the user never touched.
function devicesRead(draft: PoolDraft, baseline: PoolDraft): boolean {
  return draft.devicesLoaded && baseline.devicesLoaded
}

// What the pool's VM payload needs beyond the drafts.
export interface PoolVmOptions {
  // the template's guest OS is Windows (Initial Run sends sysprep)
  windows: boolean
}

// The `vm` sub-element of POST /vmpools: the VmBase fields that moved from the
// template, without the keys the pool add ignores. {} when nothing moved.
export function poolVmOverrides(
  draft: PoolDraft,
  baseline: PoolDraft,
  { windows }: PoolVmOptions,
): Record<string, unknown> {
  const read = devicesRead(draft, baseline)
  const overrides = vmBaseChangedPayload(draft, baseline, { devicesRead: read })
  applyVmBaseDepthChanges(overrides, draft, baseline, { windows, devicesRead: read })
  for (const key of VM_KEYS_NOT_READ_BY_POOL_ADD) delete overrides[key]
  // add() only sets an RNG device it is given, so an empty one (a removal)
  // is never sent; the dialog keeps the template's device on anyway.
  const rng = overrides.rng_device
  if (rng !== undefined && Object.keys(rng as object).length === 0) delete overrides.rng_device
  return overrides
}

// POST /vmpools body. The pool's own fields always ride (the engine has no
// other source for them); the VM configuration rides as `vm` with only what
// the user changed from the template, so everything else comes from the
// template as before. The sound card toggle maps to the pool-level
// soundcard_enabled, which add() reads instead of the template's device.
export function newPoolPayload(
  draft: PoolDraft,
  baseline: PoolDraft,
  options: PoolVmOptions,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    name: draft.name,
    cluster: { id: draft.clusterId },
    template: { id: draft.templateId },
    type: draft.type,
    stateful: draft.stateful,
    description: draft.description,
    comment: draft.comment,
    size: Number(draft.size),
    prestarted_vms: Number(draft.prestartedVms),
    max_user_vms: Number(draft.maxUserVms),
  }
  if (devicesRead(draft, baseline) && draft.soundcardEnabled !== baseline.soundcardEnabled) {
    payload.soundcard_enabled = draft.soundcardEnabled
  }
  const vm = poolVmOverrides(draft, baseline, options)
  if (Object.keys(vm).length > 0) payload.vm = vm
  return payload
}

// PUT /vmpools/{id} body: only the pool fields that moved ({} when nothing
// did). name/cluster/template/type/stateful are immutable (UpdateVmPoolCommand
// hard-rejects a change to any of them) and the VM configuration is not read on
// PUT at all, so neither ever rides.
export function poolEditPayload(draft: PoolDraft, baseline: PoolDraft): Record<string, unknown> {
  const payload: Record<string, unknown> = {}
  if (draft.description !== baseline.description) payload.description = draft.description
  if (draft.comment !== baseline.comment) payload.comment = draft.comment
  if (draft.size !== baseline.size) payload.size = Number(draft.size)
  if (draft.prestartedVms !== baseline.prestartedVms) {
    payload.prestarted_vms = Number(draft.prestartedVms)
  }
  if (draft.maxUserVms !== baseline.maxUserVms) payload.max_user_vms = Number(draft.maxUserVms)
  return payload
}
