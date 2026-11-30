import { allContentDevicesOf } from '../../api/resources/vms'
import type { PoolVm, VmPool } from '../../api/schemas/pool'
import type { MessageId } from '../../i18n/messages/en'
import { effectiveTpmEnabled, type TpmAvailability } from '../edit-vm/editVmDraft'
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
  type TpmFields,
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

// The slice of a template read the version picker needs. The live list
// carries the version block on every template (TemplateMapper): a sub-version
// links its chain's base template, the base template links itself or nothing.
export interface VersionedTemplate {
  id?: string
  name?: string
  version?: {
    version_name?: string
    version_number?: number
    base_template?: { id?: string }
  }
}

// The base template of a template's version chain.
export function templateBaseId(template: VersionedTemplate): string {
  return template.version?.base_template?.id ?? template.id ?? ''
}

// A template's version number; a template read without a version block is a
// base template, version 1.
export function templateVersionNumber(template: VersionedTemplate): number {
  return template.version?.version_number ?? 1
}

// The template options the create-mode picker offers: one entry per version
// chain (its base template), Blank excepted, matching webadmin's New Pool
// template dropdown; the version picker then picks inside the chain. A
// sub-version whose base is not in the list stands for its chain.
export function visibleTemplates<T extends VersionedTemplate>(templates: readonly T[]): T[] {
  const ids = new Set(templates.map((template) => template.id))
  return templates.filter((template) => {
    if (template.id === BLANK_TEMPLATE_ID || template.name === 'Blank') return false
    const baseId = templateBaseId(template)
    return baseId === template.id || !ids.has(baseId)
  })
}

// The versions in `templateId`'s chain, newest first: the version picker's
// options, and versions[0] is what "latest" resolves to.
export function templateVersions<T extends VersionedTemplate>(
  templates: readonly T[],
  templateId: string,
): T[] {
  const anchor = templates.find((template) => template.id === templateId)
  const baseId = anchor ? templateBaseId(anchor) : templateId
  return templates
    .filter((template) => template.id === baseId || templateBaseId(template) === baseId)
    .sort((a, b) => templateVersionNumber(b) - templateVersionNumber(a))
}

// The version picker's value for "follow the latest version". Template ids are
// GUIDs, so it can never collide with one.
export const LATEST_TEMPLATE_VERSION = 'latest'

type TemplateVersionFields = Pick<PoolFields, 'templateVersionId' | 'useLatestVersion'>

// The version picker's value for the draft's selection.
export function templateVersionValue(fields: TemplateVersionFields): string {
  return fields.useLatestVersion ? LATEST_TEMPLATE_VERSION : fields.templateVersionId
}

// The draft fields a version picker value sets. "Latest" resolves to the
// newest version of the chain (`versions`, newest first).
export function templateVersionFields(
  value: string,
  versions: readonly VersionedTemplate[],
): TemplateVersionFields {
  if (value === LATEST_TEMPLATE_VERSION) {
    return { templateVersionId: versions[0]?.id ?? '', useLatestVersion: true }
  }
  return { templateVersionId: value, useLatestVersion: false }
}

// The pool's own fields. Numeric fields ride as strings (TextInput/FormSelect
// values are strings) and are coerced on the way out; stateful rides as a real
// boolean (it drives a Switch).
export interface PoolFields {
  name: string
  clusterId: string
  templateId: string
  // The template version the pool's VMs are built from (POST/PUT
  // template.id), and whether they follow the chain's latest version
  // (use_latest_template_version). With "latest", templateVersionId is the
  // newest version, as webadmin sends it. In edit both come from the pool read.
  templateVersionId: string
  useLatestVersion: boolean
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
  // "Auto select target" (storage allocation): the engine picks each disk's
  // storage domain by free space instead of the first active one holding the
  // template disk (poolStorage.ts). Immutable after create (UpdateVmPoolCommand:
  // VM_POOL_CANNOT_CHANGE_AUTO_STORAGE_SELECT), so like stateful it rides the
  // create body only and shows read-only in edit.
  autoStorageSelect: boolean
  // Console tab "Override SPICE proxy" and its address: the pool-level
  // display.proxy (not part of `vm`). VmPoolMapper reads it on both POST and
  // PUT, and an empty string clears it, so it stays editable in edit.
  spiceProxyEnabled: boolean
  spiceProxy: string
  // The pool-level instance_type ('' = Custom: none). Create only.
  instanceTypeId: string
  // "Sealed": seal (virt-sysprep) the VMs the pool creates. Not stored on the
  // pool: it rides the POST or PUT as the ?seal URL flag, so it starts off on
  // every open (webadmin's UnitVmModel default).
  seal: boolean
}

// The General-tab VM fields: VmBase fields the pool's `vm` sub-element carries
// (VmBaseMapper maps os.type, bios.type, type, delete_protected and quota),
// seeded from the template like the other VM tabs. Not part of VmBaseDraft:
// Edit VM keeps its own copies of the first four in EditVmDraft.
export interface PoolVmGeneralFields {
  osType: string
  // 'cluster_default' follows the cluster's chipset/firmware
  biosType: string
  // 'desktop' | 'server' | 'high_performance'
  optimizedFor: string
  deleteProtected: boolean
  // '' = the template has none
  quotaId: string
}

// The read-model fields PoolVmGeneralFields come from (a template or a VM read).
export interface PoolVmGeneralRead {
  os?: { type?: string }
  bios?: { type?: string }
  type?: string
  delete_protected?: boolean
  quota?: { id?: string }
}

export function poolVmGeneralFields(source: PoolVmGeneralRead): PoolVmGeneralFields {
  return {
    osType: source.os?.type ?? '',
    biosType: source.bios?.type ?? 'cluster_default',
    optimizedFor: source.type ?? 'server',
    deleteProtected: source.delete_protected ?? false,
    quotaId: source.quota?.id ?? '',
  }
}

// Quota enforcement modes in which a VM consumes a quota (DataCenter
// quota_mode). Webadmin shows the quota picker whenever enforcement is not
// DISABLED, audit included, and then requires a quota.
export function dataCenterEnforcesQuota(quotaMode: string | undefined): boolean {
  return quotaMode === 'enabled' || quotaMode === 'audit'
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
//
// The TPM device rides with them (TpmFields): the same all_content read fills
// tpm_enabled, and POST /vmpools reads it at pool level (BackendVmPoolsResource
// .add: an absent tpm_enabled gives the members the template's device). PUT
// does not read it, so in edit it is shown read-only like the other VM tabs.
export interface PoolDraft
  extends
    PoolFields,
    VmBaseDraft,
    VmBaseDepthDraft,
    TpmFields,
    DeviceLoadFields,
    PoolVmGeneralFields {}

// The device flags the dialog folds in from an all_content read: the template's
// (create) or the pool VM's (edit). Both reads carry tpm_enabled, and
// rng_device when there is one.
export interface PoolAllContentDevices extends VmBaseAllContentDevices {
  // Absent (an engine older than 4.4.5) = no TPM.
  tpmEnabled?: boolean
  // Absent = no RNG device.
  rngDevice?: RngDeviceRead
}

// The draft fields for that read (undefined: not read yet, the placeholders a
// seed starts from): the shared device flags, the TPM and the RNG device.
export function poolAllContentFields(
  devices: PoolAllContentDevices | undefined,
): VmBaseAllContentDevices & TpmFields & DeviceLoadFields & RngFields {
  return {
    ...allContentDeviceFields(devices),
    tpmEnabled: devices?.tpmEnabled ?? false,
    ...rngDeviceFields(devices?.rngDevice),
  }
}

// Everything a pool's VM configuration seeds: the VmBase slice the shared tabs
// edit, the depth tabs (Initial Run, Host, CPU pinning, Boot, RNG) and the
// General-tab VM fields.
export type PoolVmSeed = VmBaseDraft &
  VmBaseDepthDraft &
  TpmFields &
  DeviceLoadFields &
  PoolVmGeneralFields

// A read whose max is absent or 0 shows webadmin's 4x default, so the System
// section never presents "max 0" (max is only sent when the user changes it).
function withMaxDefault(base: VmBaseDraft): VmBaseDraft {
  return base.maxMemoryMb > 0 ? base : { ...base, maxMemoryMb: base.memoryMb * MAX_MEMORY_RATIO }
}

// The VM configuration of a pool draft, read from a template (create: the base
// the engine maps `vm` over) or from a pool VM (edit: the read-only view). The
// device flags (the TPM and the RNG among them) are placeholders until the
// entity's all_content read is folded in with poolAllContentFields.
export function poolVmBaseDraft(
  source: VmBaseRead & VmBaseDepthRead & PoolVmGeneralRead,
  iconId = '',
): PoolVmSeed {
  return {
    ...withMaxDefault(vmBaseToDraft(source, iconId)),
    ...vmBaseDepthToDraft(source),
    ...poolAllContentFields(undefined),
    ...poolVmGeneralFields(source),
  }
}

// Edit mode's read-only view of the pool's VM configuration: the `vm` of the
// pool's all_content read (getPoolAllContent), which carries the device flags
// itself (TPM included), so the view is complete (devicesLoaded) as soon as
// the read lands.
export function poolVmView(vm: PoolVm): PoolVmSeed {
  const iconId = (vm as { large_icon?: { id?: string } }).large_icon?.id ?? ''
  return {
    ...poolVmBaseDraft(vm, iconId),
    ...poolAllContentFields(allContentDevicesOf(vm)),
  }
}

// ── Instance type ───────────────────────────────────────────────────────────
//
// POST /vmpools with a pool-level instance_type applies the instance type's
// hardware over the template before `vm` is mapped (BackendVmPoolsResource
// .mapToVM → VmMapper.map(InstanceType, VmStatic) → doMapVmBaseHwPartToVmStatic,
// ovirt-engine master). Of what that copies, these are the fields the dialog
// shows: memory, maximum memory, guaranteed memory (min allocated), the CPU
// topology, monitors, smartcard and IO threads. (It also copies HA priority,
// auto-startup, USB policy, migration support and the boot sequence, which the
// dialog does not offer or locks to the template.) Picking an instance type
// refills these fields in the draft, as webadmin's InstanceTypeManager does,
// and overlays them on the BASELINE too, because the instance type, not the
// template, is then what `vm` is mapped over.
export const INSTANCE_TYPE_KEYS = [
  'memoryMb',
  'maxMemoryMb',
  'guaranteedMemoryMb',
  'sockets',
  'coresPerSocket',
  'threadsPerCore',
  'monitors',
  'smartcardEnabled',
  'ioThreads',
] as const

export type InstanceTypeFields = Pick<VmBaseDraft, (typeof INSTANCE_TYPE_KEYS)[number]>

// The instance-type fields of a read (an instance type, or the template when
// going back to Custom), with the same defaults the seed applies.
export function instanceTypeFields(source: VmBaseRead): InstanceTypeFields {
  const base = withMaxDefault(vmBaseToDraft(source))
  const fields: Partial<InstanceTypeFields> = {}
  for (const key of INSTANCE_TYPE_KEYS) (fields as Record<string, unknown>)[key] = base[key]
  return fields as InstanceTypeFields
}

// Draft and baseline after choosing `instanceTypeId`. With an instance type
// (`instanceType`, its read), both take its fields: the draft shows what the
// pool VMs get, and the baseline is what the engine builds before `vm`. Back
// to Custom ('' and `template`, the template read), the baseline takes the
// template's fields again and the draft keeps what it shows, so those values
// ride in `vm` where they differ from the template.
export function withInstanceType(
  draft: PoolDraft,
  baseline: PoolDraft,
  instanceTypeId: string,
  source: VmBaseRead,
): { draft: PoolDraft; baseline: PoolDraft } {
  const fields = instanceTypeFields(source)
  return {
    draft: { ...draft, ...(instanceTypeId !== '' ? fields : {}), instanceTypeId },
    baseline: { ...baseline, ...fields, instanceTypeId },
  }
}

// Pool read model → pool fields. Every optional field gets a concrete fallback
// so the draft has no undefined members. cluster/templateId ride from the read
// model only to render the read-only edit rows — they are never sent back. The
// template version comes from the read's template link and
// use_latest_template_version, which a pool with VMs carries.
function poolFieldsOf(pool: VmPool): PoolFields {
  return {
    name: pool.name ?? '',
    clusterId: pool.cluster?.id ?? '',
    // The template link is the version the pool's VMs use; templateVersions
    // resolves its chain from any version, so it anchors the edit rows too.
    templateId: pool.template?.id ?? '',
    templateVersionId: pool.template?.id ?? '',
    useLatestVersion: pool.use_latest_template_version === true,
    seal: false,
    description: pool.description ?? '',
    comment: pool.comment ?? '',
    type: pool.type ?? 'automatic',
    size: pool.size !== undefined ? String(pool.size) : '1',
    prestartedVms: pool.prestarted_vms !== undefined ? String(pool.prestarted_vms) : '0',
    maxUserVms: pool.max_user_vms !== undefined ? String(pool.max_user_vms) : '1',
    stateful: pool.stateful === true,
    autoStorageSelect: pool.auto_storage_select === true,
    // VmPoolMapper sets display.proxy only when the pool has one.
    spiceProxyEnabled: (pool.display?.proxy ?? '') !== '',
    spiceProxy: pool.display?.proxy ?? '',
    instanceTypeId: pool.instance_type?.id ?? '',
  }
}

// Pool read model → draft (edit mode). PUT never reads the VmBase slice, so
// it keeps its defaults here; the dialog shows the pool's VM configuration
// read-only from poolVmView instead.
export function poolToDraft(pool: VmPool): PoolDraft {
  return { ...poolVmBaseDraft({}), ...poolFieldsOf(pool) }
}

// Blank create-mode defaults matching PoolModel: no cluster/template chosen yet,
// automatic allocation, one VM, none prestarted, one VM per user, not sealed.
// The VmBase slice is re-seeded from the template version once one is picked.
export function blankDraft(): PoolDraft {
  return {
    ...poolVmBaseDraft({}),
    name: '',
    clusterId: '',
    templateId: '',
    templateVersionId: '',
    useLatestVersion: false,
    seal: false,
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
    instanceTypeId: '',
  }
}

// ── SPICE proxy override ─────────────────────────────────────────────────────

// The proxy the pool ends up with: the address while the override is on, else
// none ('' — the engine stores it as null, so the cluster's or the global
// proxy applies).
export function effectiveSpiceProxy(draft: PoolFields): string {
  return draft.spiceProxyEnabled ? draft.spiceProxy.trim() : ''
}

// The address format webadmin accepts (HostWithProtocolAndPortAddressValidation):
// an optional letters-only protocol, a host name, IPv4 address or bracketed IPv6
// address (ValidationUtils.HOSTNAME_FOR_URI), and an optional port.
const HOST_LABEL = '[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?'
const FQDN = `${HOST_LABEL}(?:\\.${HOST_LABEL})*`
const IPV6_BLOCK = '[0-9a-fA-F]{1,4}'
const IPV6_GROUPS = `(?:${IPV6_BLOCK}(?::${IPV6_BLOCK})*)?`
const IPV6 = `(?:(?:${IPV6_BLOCK}:){7}${IPV6_BLOCK}|${IPV6_GROUPS}::${IPV6_GROUPS})`
const SPICE_PROXY_PATTERN = new RegExp(
  `^(?:[a-zA-Z]+://)?(?:${FQDN}|\\[${IPV6}\\])(?::[0-9]{1,5})?$`,
)

// Why the override cannot be saved, or undefined when it can. An override
// that is on needs an address. The format is checked only for an address this
// edit sets, so a proxy stored through the API in a form this check does not
// know never blocks an unrelated save.
export function spiceProxyError(draft: PoolFields, baseline: PoolFields): MessageId | undefined {
  if (!draft.spiceProxyEnabled) return undefined
  const proxy = effectiveSpiceProxy(draft)
  if (proxy === '') return 'poolForm.spiceProxy.error.required'
  if (proxy !== effectiveSpiceProxy(baseline) && !SPICE_PROXY_PATTERN.test(proxy)) {
    return 'poolForm.spiceProxy.error.format'
  }
  return undefined
}

// The pool-level display block when the proxy moved, else undefined. '' clears
// a stored proxy (VmPoolMapper maps an empty string to null).
function spiceProxyChange(draft: PoolFields, baseline: PoolFields): { proxy: string } | undefined {
  const proxy = effectiveSpiceProxy(draft)
  return proxy !== effectiveSpiceProxy(baseline) ? { proxy } : undefined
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

// The General-tab VM fields that moved from the template, added to `payload`.
// An empty OS or quota is never sent: the seed is '' only when the template
// carries none, and the pickers cannot choose ''.
function applyPoolVmGeneralChanges(
  payload: Record<string, unknown>,
  draft: PoolVmGeneralFields,
  baseline: PoolVmGeneralFields,
): void {
  if (draft.osType !== '' && draft.osType !== baseline.osType) {
    payload.os = { type: draft.osType }
  }
  if (draft.biosType !== baseline.biosType) payload.bios = { type: draft.biosType }
  if (draft.optimizedFor !== baseline.optimizedFor) payload.type = draft.optimizedFor
  if (draft.deleteProtected !== baseline.deleteProtected) {
    payload.delete_protected = draft.deleteProtected
  }
  if (draft.quotaId !== '' && draft.quotaId !== baseline.quotaId) {
    payload.quota = { id: draft.quotaId }
  }
}

// What the pool's VM payload needs beyond the drafts.
export interface PoolVmOptions {
  // the guest OS is Windows (Initial Run sends sysprep)
  windows: boolean
}

// The `vm` sub-element of POST /vmpools: the VM fields that moved from the
// baseline (the template, with the instance type's hardware over it when one
// is chosen), without the keys the pool add ignores. {} when nothing moved.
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
  applyPoolVmGeneralChanges(overrides, draft, baseline)
  return overrides
}

// What newPoolPayload needs beyond the draft: the TPM gate the dialog derives
// from the cluster, firmware and guest OS (tpmAvailability in editVmDraft).
// Absent ⇒ editable.
export interface NewPoolPayloadOptions extends PoolVmOptions {
  tpmAvailability?: TpmAvailability
}

// POST /vmpools body. The pool's own fields always ride (the engine has no
// other source for them); template is the picked version and
// use_latest_template_version whether the VMs follow the chain's latest
// (VmPoolMapper), as webadmin always sends both. The VM configuration rides as
// `vm` with only what the user changed from the template version, so
// everything else comes from it as before. The sound card toggle maps to the
// pool-level soundcard_enabled, which add() reads instead of the template's
// device, and the TPM toggle to the pool-level tpm_enabled: sent only when the
// gated value differs from the template's device (absent, the members inherit
// it). The SPICE proxy override rides as the pool-level display.proxy when
// set, and a chosen instance type as the pool-level instance_type. Sealed is
// not a body field: it rides as the ?seal URL flag.
export function newPoolPayload(
  draft: PoolDraft,
  baseline: PoolDraft,
  { tpmAvailability = { state: 'editable' }, ...vmOptions }: NewPoolPayloadOptions,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    name: draft.name,
    cluster: { id: draft.clusterId },
    template: { id: draft.templateVersionId },
    use_latest_template_version: draft.useLatestVersion,
    type: draft.type,
    stateful: draft.stateful,
    auto_storage_select: draft.autoStorageSelect,
    description: draft.description,
    comment: draft.comment,
    size: Number(draft.size),
    prestarted_vms: Number(draft.prestartedVms),
    max_user_vms: Number(draft.maxUserVms),
  }
  if (draft.instanceTypeId !== '') payload.instance_type = { id: draft.instanceTypeId }
  if (devicesRead(draft, baseline) && draft.soundcardEnabled !== baseline.soundcardEnabled) {
    payload.soundcard_enabled = draft.soundcardEnabled
  }
  if (devicesRead(draft, baseline)) {
    const tpmEnabled = effectiveTpmEnabled(draft.tpmEnabled, tpmAvailability)
    if (tpmEnabled !== baseline.tpmEnabled) payload.tpm_enabled = tpmEnabled
  }
  const display = spiceProxyChange(draft, baseline)
  if (display !== undefined) payload.display = display
  const vm = poolVmOverrides(draft, baseline, vmOptions)
  if (Object.keys(vm).length > 0) payload.vm = vm
  return payload
}

// Whether the template version selection moved from the pool read. "Latest"
// on both sides is no move, even when the newest version is not the one the
// pool read reports (a pool VM not yet restarted onto it).
export function templateVersionChanged(draft: PoolFields, baseline: PoolFields): boolean {
  if (draft.useLatestVersion !== baseline.useLatestVersion) return true
  return !draft.useLatestVersion && draft.templateVersionId !== baseline.templateVersionId
}

// PUT /vmpools/{id} body: only the pool fields that moved ({} when nothing
// did). name/cluster/type/stateful/auto_storage_select are immutable
// (UpdateVmPoolCommand hard-rejects a change to any of them) and the VM
// configuration (TPM included) is not read on PUT at all, so neither ever
// rides. The SPICE proxy is a pool field PUT does read: it rides when it
// moved, '' to clear it. The template version rides only when it moved, and
// then as both template and use_latest_template_version:
// BackendVmPoolResource.update builds the VM afresh when template is set, so
// a template without the flag would drop "latest", and UpdateVmPoolCommand
// moves the pool's VMs when either differs from a pool VM.
export function poolEditPayload(draft: PoolDraft, baseline: PoolDraft): Record<string, unknown> {
  const payload: Record<string, unknown> = {}
  if (templateVersionChanged(draft, baseline) && draft.templateVersionId !== '') {
    payload.template = { id: draft.templateVersionId }
    payload.use_latest_template_version = draft.useLatestVersion
  }
  if (draft.description !== baseline.description) payload.description = draft.description
  if (draft.comment !== baseline.comment) payload.comment = draft.comment
  if (draft.size !== baseline.size) payload.size = Number(draft.size)
  if (draft.prestartedVms !== baseline.prestartedVms) {
    payload.prestarted_vms = Number(draft.prestartedVms)
  }
  if (draft.maxUserVms !== baseline.maxUserVms) payload.max_user_vms = Number(draft.maxUserVms)
  const display = spiceProxyChange(draft, baseline)
  if (display !== undefined) payload.display = display
  return payload
}
