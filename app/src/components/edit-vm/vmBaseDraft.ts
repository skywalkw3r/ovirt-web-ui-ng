import type { MessageId } from '../../i18n/messages/en'
import { cpuTuneBody, effectiveCpuPinning, formatCpuPinning } from './cpuPinning'

// ── Reusable VmBase sections: the contract ──────────────────────────────────
//
// In the api-model, Vm, Template and InstanceType all extend VmBase, and a pool
// carries its VM configuration as a VmBase too. Webadmin edits every one of
// them with the same UnitVmModel tab set, so the Edit VM sections that cover
// pure VmBase fields are shared:
//
//   SystemSection             SystemFields            (+ overcommitPercent, topologyLocked)
//   ConsoleSection            ConsoleFields           (+ allowHeadless, allContent,
//                                                       videoType: VM-only, opt-in)
//   HighAvailabilitySection   HighAvailabilityFields  (+ watchdog: VM-only, opt-in)
//   ResourceAllocationSection ResourceAllocationFields (+ cpuProfiles query,
//                                                       allContent,
//                                                       tpm: VM-only, opt-in)
//   CustomPropertiesSection   CustomPropertiesFields
//   IconSection               IconFields
//
// Every shared section takes:
//   draft     its slice (the interface named above). Pass the whole form draft:
//             any draft that extends the slice fits.
//   onChange  (patch: Partial<Slice>) => void. Merge the patch into the draft.
//             A patch, not a keyed setter, so a form whose draft is wider than
//             the slice can pass its own merge function unchanged.
//   idPrefix  element-id namespace ('edit-vm' by default), so two forms never
//             share ids.
//   context   the few extra props listed above. Sections never read a form's
//             own state (VM status, template id, ...) directly.
//
// A form adopts the sections in four steps:
//   1. Its draft interface extends VmBaseDraft (or only the slices it shows).
//   2. Seed with vmBaseToDraft(readModel) and keep that seed as the BASELINE.
//   3. Build the body with vmBaseChangedPayload(draft, baseline), which sends
//      only what moved, so the engine's per-field isSet guards keep the rest.
//      (Edit VM keeps its always-sent core body and adds applyVmBaseChanges.)
//   4. Gate Save on vmMemoryError(draft).
// A form that edits an existing entity also seeds the device flags from an
// all_content read (see "All-content device flags" below).
// The cpu-profile list is useCpuProfileOptions(clusterId) (vmBaseQueries.ts).
// TemplateFormModal is the reference consumer outside Edit VM.
//
// ── The depth sections (same contract) ──────────────────────────────────────
//
// Four more tabs, plus CPU pinning, take a slice the same way. They are kept
// out of VmBaseDraft so the forms that do not show them (template, instance
// type) keep their drafts as they are; a form that shows them extends
// VmBaseDepthDraft as well:
//
//   InitialRunSection   InitialRunFields   (+ windows: sysprep vs cloud-init)
//   HostSection         HostFields &       (+ hosts query, clusterId,
//                       CpuTuneFields        dedicatedSupported, numaPinned,
//                                            onPinningPolicyChange, numa slot)
//   BootOptionsSection  BootFields         (+ cd: VM-only, opt-in, CdFields)
//   RngSection          RngFields          (+ allContent, baselineEnabled,
//                                            removalLockedReason)
//
// HostSection reads the topology (SystemFields sockets/cores/threads) for the
// vCPU count the pinning string is checked against. Virtual NUMA is not part
// of any slice: the nodes live in a VM subcollection, so the form renders its
// own NUMA block into HostSection's `numa` slot (Edit VM: PinningFields
// NumaFields; a read-only form: NumaNodesView).
//
// Seed with vmBaseDepthToDraft(readModel) next to vmBaseToDraft. RNG is an
// all_content device: the seed holds placeholders, and the form folds
// rngDeviceFields(read.rng_device) into draft and baseline with the other
// device flags (see "All-content device flags"). Build a diff-only body with
// applyVmBaseDepthChanges on the same payload vmBaseChangedPayload returned
// (they share the cpu block). Gate Save on cpuPinningDraftError (cpuPinning.ts)
// when the Host tab shows. Edit VM keeps its own body and calls the per-slice
// applyInitialRunChanges / applyHostChanges / applyCpuTuneChanges /
// applyBootChanges / applyRngChanges with the options it has always used.

// Memory rides in bytes on the wire and in integer MiB in the draft.
const MiB = 1024 * 1024

// Webadmin's Maximum memory default ratio (VmCommonUtils.getMaxMemorySizeDefault).
export const MAX_MEMORY_RATIO = 4

// Over-commit % assumed when the cluster's is unknown (no over-commit).
const DEFAULT_OVERCOMMIT_PERCENT = 100

// What a section hands back: the changed fields of its slice.
export type SectionChange<S> = (patch: Partial<S>) => void

// A keyed setter over a section's onChange, for one-field inputs.
export function fieldSetter<S>(onChange: SectionChange<S>) {
  return <K extends keyof S>(key: K, value: S[K]) => {
    const patch: Partial<S> = {}
    patch[key] = value
    onChange(patch)
  }
}

// One key/value row in the Custom Properties section. Always strings so the
// row's inputs stay controlled.
export interface CustomPropertyRow {
  name: string
  value: string
}

export interface MemoryFields {
  // integer MiB (the engine granularity); the System section edits it in GiB
  memoryMb: number
  maxMemoryMb: number
  guaranteedMemoryMb: number
}

export interface SystemFields extends MemoryFields {
  sockets: number
  coresPerSocket: number
  threadsPerCore: number
  // hardware-clock time zone ('' = engine default; time_zone.name)
  hardwareClockTimezone: string
  // SMBIOS serial-number policy ('' = cluster default | 'host' | 'vm' |
  // 'custom') with its custom value
  serialNumberPolicy: string
  customSerialNumber: string
  // per-entity overrides of the cluster's machine type / CPU model ('' = cluster default)
  customEmulatedMachine: string
  customCpuModel: string
  // the entity's own compatibility level ('' = cluster's; else "major.minor",
  // custom_compatibility_version)
  customCompatibilityVersion: string
}

export interface ConsoleFields {
  // 'spice' | 'vnc' | 'headless' (headless = no graphics device)
  graphicsProtocol: string
  // '' = engine default
  vncKeyboardLayout: string
  monitors: number
  usbEnabled: boolean
  smartcardEnabled: boolean
  // guest single sign-on (sso.methods carries guest_agent)
  ssoEnabled: boolean
  spiceFileTransfer: boolean
  spiceCopyPaste: boolean
  soundcardEnabled: boolean
  serialConsoleEnabled: boolean
  // '' = engine default
  disconnectAction: string
  // minutes before a SHUTDOWN disconnect action runs (display.disconnect_action_delay)
  disconnectActionDelay: number
  // webadmin's "Disable strict user checking" (display.allow_override, VmBase
  // allowConsoleReconnect): another user may take over an open console without
  // the VM being rebooted first
  allowConsoleReconnect: boolean
}

// VM only: the video device (display.video_type: 'vga' | 'bochs' | 'cirrus' |
// 'qxl'; '' = not reported). Only the VM update path maps it
// (BackendVmResource sets defaultDisplayType from it, ovirt-engine 4.5.7+);
// VmBaseMapper does not, so a template's is read-only. Sending it also
// replaces the graphics devices with the one it implies (DisplayHelper
// .setGraphicsToParams: qxl → SPICE, vga/bochs/cirrus → VNC), so the options
// follow the graphics protocol (videoTypeOptions).
export interface VideoTypeFields {
  videoType: string
}

// The video types to offer for a graphics protocol: SPICE needs QXL; VNC gets
// VGA and Bochs (QXL there would switch the VM to SPICE, see above). Bochs
// needs UEFI firmware (webadmin's getSupportedDisplayTypes), so it is left out
// when the form knows the firmware is BIOS. The loaded value is folded in when
// it falls outside the list, so the select stays controlled and an untouched
// value is never rewritten. Headless has no video device: nothing to offer.
export function videoTypeOptions(protocol: string, current: string, bochs = true): string[] {
  const offered =
    protocol === 'spice' ? ['qxl'] : protocol === 'vnc' ? (bochs ? ['vga', 'bochs'] : ['vga']) : []
  return current !== '' && !offered.includes(current) ? [current, ...offered] : offered
}

// The video type to keep when the graphics protocol changes: the current one
// while the new protocol still offers it, else the first the protocol offers
// ('' for headless). Keeps the pair the body sends consistent, since the
// engine derives the graphics device from video_type when both are set.
export function videoTypeForProtocol(protocol: string, current: string, bochs = true): string {
  const offered = videoTypeOptions(protocol, '', bochs)
  return offered.includes(current) ? current : (offered[0] ?? current)
}

// The display.video_type value to send, or undefined when it is unchanged or
// cannot be sent: nothing was reported (an engine without the field), or the
// draft is headless (no video device; the headless removal is the form's).
export function videoTypeChange(
  draft: VideoTypeFields & Pick<ConsoleFields, 'graphicsProtocol'>,
  baseline: VideoTypeFields,
): string | undefined {
  if (baseline.videoType === '' || draft.videoType === '') return undefined
  if (draft.graphicsProtocol === 'headless') return undefined
  return draft.videoType !== baseline.videoType ? draft.videoType : undefined
}

export interface HighAvailabilityFields {
  haEnabled: boolean
  haPriority: number
  // lease.storage_domain.id ('' = no lease)
  leaseStorageDomainId: string
  // resume behavior after a storage I/O error pause
  storageErrorResumeBehaviour: string
}

// VM only: the watchdog device lives in /vms/{id}/watchdogs, not on the VM
// read. The draft seeds it "not loaded" and the modal folds the device into
// both draft and baseline once the read lands; watchdogLoaded gates the selects
// and the save. watchdogId '' = no device; watchdogModel '' = "No watchdog".
export interface WatchdogFields {
  watchdogLoaded: boolean
  watchdogId: string
  watchdogModel: string
  watchdogAction: string
}

// VM only: the TPM device (tpm_enabled). Like the device flags below it is
// filled on an all_content read only, so Edit VM seeds it with them (its
// devicesLoaded gates the toggle and the payload). Templates and instance types
// do not edit it.
export interface TpmFields {
  tpmEnabled: boolean
}

// ── All-content device flags ─────────────────────────────────────────────────
//
// Serial console, sound card and VirtIO-SCSI are devices, not entity fields:
// the engine sets console, soundcard_enabled and virtio_scsi only in the
// resources' doPopulate, which runs for an all_content read alone, and no
// mapper maps them from the entity (BackendVm/Template(s)/InstanceType(s)
// Resource, ovirt-engine 4.5). A plain read therefore reports them as absent,
// and a form seeded from it would show a device the entity has as off. A form
// that edits an existing entity:
//   1. extends DeviceLoadFields and seeds allContentDeviceFields(undefined)
//      (placeholders, devicesLoaded false) over vmBaseToDraft's values;
//   2. folds allContentDeviceFields(read) into BOTH draft and baseline once its
//      all_content read lands;
//   3. passes allContent={{ loaded: draft.devicesLoaded, failed }} to
//      ConsoleSection and ResourceAllocationSection: a skeleton while loading,
//      the switches disabled until loaded (the form says why when it failed);
//   4. builds the body with { devicesRead: draft.devicesLoaded &&
//      baseline.devicesLoaded }, so an unread device is never written.
// Sections given no allContent show those switches as plain controls (a create
// form whose defaults are its own).

// The device flags an all_content read carries for any VmBase entity.
export interface VmBaseAllContentDevices {
  serialConsoleEnabled: boolean
  soundcardEnabled: boolean
  virtioScsiEnabled: boolean
}

// Whether the form's draft holds the all_content read's device flags yet.
export interface DeviceLoadFields {
  devicesLoaded: boolean
}

// The section prop for those flags: the read landed (and was folded into the
// draft), or it failed.
export interface AllContentState {
  loaded: boolean
  failed: boolean
}

// The draft fields for an all_content read (undefined: not read yet, the
// placeholders a form seeds with).
export function allContentDeviceFields(
  devices: VmBaseAllContentDevices | undefined,
): VmBaseAllContentDevices & DeviceLoadFields {
  return {
    devicesLoaded: devices !== undefined,
    serialConsoleEnabled: devices?.serialConsoleEnabled ?? false,
    soundcardEnabled: devices?.soundcardEnabled ?? false,
    virtioScsiEnabled: devices?.virtioScsiEnabled ?? false,
  }
}

// What applyVmBaseChanges / vmBaseChangedPayload may send. devicesRead false
// keeps the all_content device keys (console, soundcard_enabled, virtio_scsi)
// out of the body: the draft holds placeholders for them, not the entity's
// devices. Absent ⇒ true, for a form whose device values are its own.
export interface VmBaseChangeOptions {
  devicesRead?: boolean
}

export interface ResourceAllocationFields {
  cpuProfileId: string
  cpuShares: number
  memoryBalloonEnabled: boolean
  ioThreads: number
  virtioScsiEnabled: boolean
  // VirtIO-SCSI multi-queue (0 queues = auto-derive) and vNIC multi-queues
  virtioScsiMultiQueuesEnabled: boolean
  virtioScsiMultiQueues: number
  multiQueuesEnabled: boolean
}

export interface CustomPropertiesFields {
  customProperties: CustomPropertyRow[]
}

export interface IconFields {
  // The referenced icon id (large_icon.id) plus an optional custom upload
  // (base64 data + media type). A custom upload wins; picking a catalog icon
  // clears the upload.
  iconId: string
  iconUploadData: string
  iconUploadMediaType: string
}

// Every VmBase field the shared sections edit. Always defined (never undefined)
// so controlled inputs never flip between controlled and uncontrolled.
export interface VmBaseDraft
  extends
    SystemFields,
    ConsoleFields,
    HighAvailabilityFields,
    ResourceAllocationFields,
    CustomPropertiesFields,
    IconFields {}

// The VmBase read-model fields vmBaseToDraft reads. Structural, so the Vm and
// Template read models (and later InstanceType) fit it as they are; booleans
// and numbers are already coerced by the zod schemas.
export interface VmBaseRead {
  memory?: number
  memory_policy?: { guaranteed?: number; max?: number; ballooning?: boolean }
  cpu?: { topology?: { sockets?: number; cores?: number; threads?: number } }
  high_availability?: { enabled?: boolean; priority?: number }
  lease?: { storage_domain?: { id?: string } }
  storage_error_resume_behaviour?: string
  display?: {
    type?: string
    monitors?: number
    disconnect_action?: string
    keyboard_layout?: string
    smartcard_enabled?: boolean
    file_transfer_enabled?: boolean
    copy_paste_enabled?: boolean
    allow_override?: boolean
    disconnect_action_delay?: number
  }
  usb?: { enabled?: boolean }
  soundcard_enabled?: boolean
  console?: { enabled?: boolean }
  sso?: { methods?: { method?: { id?: string }[] } }
  time_zone?: { name?: string }
  serial_number?: { policy?: string; value?: string }
  custom_emulated_machine?: string
  custom_cpu_model?: string
  custom_compatibility_version?: { major?: number; minor?: number }
  cpu_profile?: { id?: string }
  cpu_shares?: number
  io?: { threads?: number }
  virtio_scsi?: { enabled?: boolean }
  multi_queues_enabled?: boolean
  virtio_scsi_multi_queues_enabled?: boolean
  virtio_scsi_multi_queues?: number
  custom_properties?: { custom_property?: { name?: string; value?: string }[] }
}

// Round bytes → MiB; an absent value collapses to 0 rather than NaN.
function bytesToMb(bytes: number | undefined): number {
  return bytes === undefined ? 0 : Math.round(bytes / MiB)
}

// 'spice' / 'vnc' when set, otherwise 'headless' (no graphics device: the type
// is absent, empty, or unknown), as webadmin derives IsHeadlessModeEnabled.
function graphicsProtocolOf(source: VmBaseRead): string {
  const type = source.display?.type
  return type === 'spice' || type === 'vnc' ? type : 'headless'
}

// "major.minor", or '' when the entity follows its cluster (the engine omits
// the element) or the read carries no usable major.
function compatibilityVersionOf(source: VmBaseRead): string {
  const version = source.custom_compatibility_version
  if (version?.major === undefined || Number.isNaN(version.major)) return ''
  return `${version.major}.${version.minor ?? 0}`
}

// The custom_compatibility_version body for a draft value. '' clears the
// override: an element without major/minor maps to Version(-1, -1), which
// VmBaseMapper turns into null (isNotValid), the cluster's level.
export function buildCompatibilityVersion(value: string): Record<string, unknown> {
  const [major, minor] = value.split('.').map(Number)
  if (value === '' || major === undefined || Number.isNaN(major)) return {}
  return { major, minor: minor !== undefined && !Number.isNaN(minor) ? minor : 0 }
}

// The engine omits the wrapper (or the inner array) when no property is set.
function customPropertyRows(source: VmBaseRead): CustomPropertyRow[] {
  const rows = source.custom_properties?.custom_property
  if (!Array.isArray(rows)) return []
  return rows.map((row) => ({ name: row.name ?? '', value: row.value ?? '' }))
}

// VmBase read model → the shared slice of a draft. Every optional wire field
// gets a concrete fallback. iconId is the large_icon link id, which a caller
// passes because not every read model declares large_icon.
export function vmBaseToDraft(source: VmBaseRead, iconId = ''): VmBaseDraft {
  const memoryMb = bytesToMb(source.memory)
  return {
    memoryMb,
    maxMemoryMb: bytesToMb(source.memory_policy?.max),
    // A loaded guaranteed above memory is invalid (the engine requires
    // guaranteed <= memory): clamp it on open, as webadmin recomputes it.
    guaranteedMemoryMb: Math.min(bytesToMb(source.memory_policy?.guaranteed), memoryMb),
    sockets: source.cpu?.topology?.sockets ?? 1,
    coresPerSocket: source.cpu?.topology?.cores ?? 1,
    threadsPerCore: source.cpu?.topology?.threads ?? 1,
    hardwareClockTimezone: source.time_zone?.name ?? '',
    serialNumberPolicy: source.serial_number?.policy ?? '',
    customSerialNumber: source.serial_number?.value ?? '',
    customEmulatedMachine: source.custom_emulated_machine ?? '',
    customCpuModel: source.custom_cpu_model ?? '',
    customCompatibilityVersion: compatibilityVersionOf(source),
    haEnabled: source.high_availability?.enabled ?? false,
    haPriority: source.high_availability?.priority ?? 1,
    leaseStorageDomainId: source.lease?.storage_domain?.id ?? '',
    storageErrorResumeBehaviour: source.storage_error_resume_behaviour ?? 'auto_resume',
    monitors: source.display?.monitors ?? 1,
    usbEnabled: source.usb?.enabled ?? false,
    disconnectAction: source.display?.disconnect_action ?? '',
    disconnectActionDelay: source.display?.disconnect_action_delay ?? 0,
    // Off (strict user checking) is the engine default; a headless entity's
    // read carries no display block at all.
    allowConsoleReconnect: source.display?.allow_override ?? false,
    graphicsProtocol: graphicsProtocolOf(source),
    vncKeyboardLayout: source.display?.keyboard_layout ?? '',
    smartcardEnabled: source.display?.smartcard_enabled ?? false,
    soundcardEnabled: source.soundcard_enabled ?? false,
    serialConsoleEnabled: source.console?.enabled ?? false,
    // SSO is on when the guest_agent method is present; the SPICE channels
    // default ON (the engine's own default when the keys are absent).
    ssoEnabled: (source.sso?.methods?.method ?? []).some((method) => method.id === 'guest_agent'),
    spiceFileTransfer: source.display?.file_transfer_enabled ?? true,
    spiceCopyPaste: source.display?.copy_paste_enabled ?? true,
    multiQueuesEnabled: source.multi_queues_enabled ?? true,
    virtioScsiMultiQueuesEnabled: source.virtio_scsi_multi_queues_enabled ?? false,
    virtioScsiMultiQueues: source.virtio_scsi_multi_queues ?? 0,
    cpuProfileId: source.cpu_profile?.id ?? '',
    cpuShares: source.cpu_shares ?? 0,
    // Ballooning defaults on (webadmin default) when the engine omits it.
    memoryBalloonEnabled: source.memory_policy?.ballooning ?? true,
    ioThreads: source.io?.threads ?? 0,
    virtioScsiEnabled: source.virtio_scsi?.enabled ?? false,
    customProperties: customPropertyRows(source),
    iconId,
    iconUploadData: '',
    iconUploadMediaType: '',
  }
}

// Structural inequality via JSON: the values are plain scalars/arrays/records
// built by the same code path on both sides, so a stringify compare is exact.
export function changed(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) !== JSON.stringify(b)
}

// The nested object `key` of a payload, created when the body does not carry
// it yet (Edit VM's base body always does; a diff-only body may not).
function child(payload: Record<string, unknown>, key: string): Record<string, unknown> {
  const current = payload[key]
  if (current !== null && typeof current === 'object') return current as Record<string, unknown>
  const created: Record<string, unknown> = {}
  payload[key] = created
  return created
}

// The serial_number body. host/vm carry only the policy; custom pairs it with
// the value; '' (the cluster-default choice) maps to policy 'none', which the
// api-model documents as "remove the policy, moving it to the default (null)".
export function buildSerialNumber(draft: SystemFields): Record<string, unknown> {
  if (draft.serialNumberPolicy === '') return { policy: 'none' }
  if (draft.serialNumberPolicy === 'custom') {
    return { policy: 'custom', value: draft.customSerialNumber }
  }
  return { policy: draft.serialNumberPolicy }
}

// The large_icon body for save, or undefined when the icon is unchanged. A
// custom upload (base64 data present) takes precedence over a catalog id.
export function buildLargeIcon(
  draft: IconFields,
  baseline: IconFields,
): Record<string, unknown> | undefined {
  if (draft.iconUploadData !== '') {
    return { media_type: draft.iconUploadMediaType, data: draft.iconUploadData }
  }
  if (draft.iconId !== '' && draft.iconId !== baseline.iconId) {
    return { id: draft.iconId }
  }
  return undefined
}

// The wire-shape rows: only named properties count (an unnamed row is UI
// noise, not a directive to the engine).
export function normalizedCustomProperties(draft: CustomPropertiesFields): CustomPropertyRow[] {
  return draft.customProperties.filter((row) => row.name.trim() !== '')
}

// Add the changed VmBase depth fields (everything the shared sections edit
// except the core memory/topology/HA/monitors/USB set) to `payload`. Each key
// rides only when it moved from the baseline: webadmin's omit-unchanged
// discipline, so the engine's per-field isSet guards keep whatever the body
// does not mention. Fields that live in a nested block (display, memory_policy)
// are added to the block the payload already carries, or to a new one.
export function applyVmBaseChanges(
  payload: Record<string, unknown>,
  draft: VmBaseDraft,
  baseline: VmBaseDraft,
  { devicesRead = true }: VmBaseChangeOptions = {},
): void {
  // Resource Allocation.
  if (draft.cpuProfileId && draft.cpuProfileId !== baseline.cpuProfileId) {
    payload.cpu_profile = { id: draft.cpuProfileId }
  }
  if (draft.cpuShares !== baseline.cpuShares) payload.cpu_shares = draft.cpuShares
  if (draft.memoryBalloonEnabled !== baseline.memoryBalloonEnabled) {
    child(payload, 'memory_policy').ballooning = draft.memoryBalloonEnabled
  }
  if (draft.ioThreads !== baseline.ioThreads) payload.io = { threads: draft.ioThreads }
  if (devicesRead && draft.virtioScsiEnabled !== baseline.virtioScsiEnabled) {
    payload.virtio_scsi = { enabled: draft.virtioScsiEnabled }
  }
  // Queue tuning. The VirtIO-SCSI queue COUNT only rides while the multi-queue
  // toggle is on and a positive count is set (0 = auto-derive, the engine
  // default when the key is absent).
  if (draft.multiQueuesEnabled !== baseline.multiQueuesEnabled) {
    payload.multi_queues_enabled = draft.multiQueuesEnabled
  }
  if (
    draft.virtioScsiMultiQueuesEnabled !== baseline.virtioScsiMultiQueuesEnabled ||
    (draft.virtioScsiMultiQueuesEnabled &&
      draft.virtioScsiMultiQueues !== baseline.virtioScsiMultiQueues)
  ) {
    payload.virtio_scsi_multi_queues_enabled = draft.virtioScsiMultiQueuesEnabled
    if (draft.virtioScsiMultiQueuesEnabled && draft.virtioScsiMultiQueues > 0) {
      payload.virtio_scsi_multi_queues = draft.virtioScsiMultiQueues
    }
  }

  // Console. Graphics protocol / VNC keyboard / smartcard / SPICE channels ride
  // the display block; soundcard and serial console are their own keys.
  // spice/vnc set display.type; headless is "remove the graphics device", which
  // display.type cannot express (a graphics_consoles DELETE), so it is never
  // written here. The form either performs that removal itself (Edit VM) or
  // does not offer headless (ConsoleSection allowHeadless).
  if (
    draft.graphicsProtocol !== baseline.graphicsProtocol &&
    draft.graphicsProtocol !== 'headless'
  ) {
    child(payload, 'display').type = draft.graphicsProtocol
  }
  if (draft.vncKeyboardLayout !== baseline.vncKeyboardLayout) {
    // '' clears the stored layout back to the engine default.
    child(payload, 'display').keyboard_layout = draft.vncKeyboardLayout
  }
  if (draft.smartcardEnabled !== baseline.smartcardEnabled) {
    child(payload, 'display').smartcard_enabled = draft.smartcardEnabled
  }
  if (draft.spiceFileTransfer !== baseline.spiceFileTransfer) {
    child(payload, 'display').file_transfer_enabled = draft.spiceFileTransfer
  }
  if (draft.spiceCopyPaste !== baseline.spiceCopyPaste) {
    child(payload, 'display').copy_paste_enabled = draft.spiceCopyPaste
  }
  // Strict user checking and the shutdown delay: VmBaseMapper maps both for
  // VMs, templates and pools (display.allow_override, .disconnect_action_delay).
  if (draft.allowConsoleReconnect !== baseline.allowConsoleReconnect) {
    child(payload, 'display').allow_override = draft.allowConsoleReconnect
  }
  if (
    draft.disconnectActionDelay !== baseline.disconnectActionDelay &&
    draft.disconnectActionDelay >= 0
  ) {
    child(payload, 'display').disconnect_action_delay = draft.disconnectActionDelay
  }
  // Both are all_content device flags: sent only once they were read.
  if (devicesRead && draft.soundcardEnabled !== baseline.soundcardEnabled) {
    payload.soundcard_enabled = draft.soundcardEnabled
  }
  if (devicesRead && draft.serialConsoleEnabled !== baseline.serialConsoleEnabled) {
    payload.console = { enabled: draft.serialConsoleEnabled }
  }
  // Guest single sign-on. Enabling sends the guest_agent method; disabling
  // sends a PRESENT-but-empty method list (the engine's SsoMapper maps a
  // set-but-empty list to "no methods").
  if (draft.ssoEnabled !== baseline.ssoEnabled) {
    payload.sso = {
      methods: { method: draft.ssoEnabled ? [{ id: 'guest_agent' }] : [] },
    }
  }

  // System. '' clears an emulated machine / CPU model override back to the
  // cluster default (the engine stores the empty value as "no override";
  // webadmin sends null, which a JSON body cannot express).
  if (draft.customEmulatedMachine !== baseline.customEmulatedMachine) {
    payload.custom_emulated_machine = draft.customEmulatedMachine
  }
  if (draft.customCpuModel !== baseline.customCpuModel) {
    payload.custom_cpu_model = draft.customCpuModel
  }
  // Custom compatibility version: { major, minor }, or {} to follow the
  // cluster again (buildCompatibilityVersion).
  if (draft.customCompatibilityVersion !== baseline.customCompatibilityVersion) {
    payload.custom_compatibility_version = buildCompatibilityVersion(
      draft.customCompatibilityVersion,
    )
  }
  // Hardware-clock time zone. '' clears it to the engine default.
  if (draft.hardwareClockTimezone !== baseline.hardwareClockTimezone) {
    payload.time_zone = { name: draft.hardwareClockTimezone }
  }
  // SMBIOS serial number: sent when the policy or, for custom, its value moved.
  const serialMoved =
    draft.serialNumberPolicy !== baseline.serialNumberPolicy ||
    (draft.serialNumberPolicy === 'custom' &&
      draft.customSerialNumber !== baseline.customSerialNumber)
  if (serialMoved) payload.serial_number = buildSerialNumber(draft)

  // High Availability. Resume behavior after a storage I/O error pause; the
  // lease target, where clearing it sends the empty-object removal convention
  // (the empty-tag clear the model documents for `initialization`; UNVERIFIED
  // for `lease` against a live engine).
  if (draft.storageErrorResumeBehaviour !== baseline.storageErrorResumeBehaviour) {
    payload.storage_error_resume_behaviour = draft.storageErrorResumeBehaviour
  }
  if (draft.leaseStorageDomainId !== baseline.leaseStorageDomainId) {
    payload.lease =
      draft.leaseStorageDomainId === ''
        ? {}
        : { storage_domain: { id: draft.leaseStorageDomainId } }
  }

  // Custom Properties: CLEAR-TO-NONE. A present-but-empty custom_property list
  // clears every property (webadmin semantics), an absent key preserves them,
  // so the block is only sent when the named rows actually changed.
  const properties = normalizedCustomProperties(draft)
  if (changed(properties, normalizedCustomProperties(baseline))) {
    payload.custom_properties = { custom_property: properties }
  }

  // Icon: a staged custom upload sends the inline { media_type, data } (the
  // engine creates a new icon and binds it); a different catalog icon sends
  // { id }. Absent when nothing changed.
  const icon = buildLargeIcon(draft, baseline)
  if (icon !== undefined) payload.large_icon = icon
}

// The changed core fields (memory, CPU topology, HA, monitors, USB, disconnect
// action) for a diff-only body. Edit VM always sends these in its base body
// instead. Memory limits ride only when positive: 0 means "let the engine
// default it", and a sent 0 would be rejected. The topology goes as a whole
// when any count moved.
export function applyVmBaseCoreChanges(
  payload: Record<string, unknown>,
  draft: VmBaseDraft,
  baseline: VmBaseDraft,
): void {
  if (draft.memoryMb !== baseline.memoryMb) payload.memory = draft.memoryMb * MiB
  if (draft.maxMemoryMb !== baseline.maxMemoryMb && draft.maxMemoryMb > 0) {
    child(payload, 'memory_policy').max = draft.maxMemoryMb * MiB
  }
  if (draft.guaranteedMemoryMb !== baseline.guaranteedMemoryMb && draft.guaranteedMemoryMb > 0) {
    child(payload, 'memory_policy').guaranteed = draft.guaranteedMemoryMb * MiB
  }
  if (
    draft.sockets !== baseline.sockets ||
    draft.coresPerSocket !== baseline.coresPerSocket ||
    draft.threadsPerCore !== baseline.threadsPerCore
  ) {
    child(payload, 'cpu').topology = {
      sockets: draft.sockets,
      cores: draft.coresPerSocket,
      threads: draft.threadsPerCore,
    }
  }
  if (draft.haEnabled !== baseline.haEnabled || draft.haPriority !== baseline.haPriority) {
    payload.high_availability = { enabled: draft.haEnabled, priority: draft.haPriority }
  }
  if (draft.monitors !== baseline.monitors) child(payload, 'display').monitors = draft.monitors
  if (draft.usbEnabled !== baseline.usbEnabled) payload.usb = { enabled: draft.usbEnabled }
  if (draft.disconnectAction && draft.disconnectAction !== baseline.disconnectAction) {
    child(payload, 'display').disconnect_action = draft.disconnectAction
  }
}

// Every changed VmBase field as a diff-only body: {} when nothing moved.
export function vmBaseChangedPayload(
  draft: VmBaseDraft,
  baseline: VmBaseDraft,
  options: VmBaseChangeOptions = {},
): Record<string, unknown> {
  const payload: Record<string, unknown> = {}
  applyVmBaseCoreChanges(payload, draft, baseline)
  applyVmBaseChanges(payload, draft, baseline, options)
  return payload
}

// ── Memory derivation and validation (System section) ────────────────────────

// Physical Memory Guaranteed the way webadmin derives it: floor(memory * 100 /
// over-commit-percent), never above the memory size. (int) truncation in GWT's
// calcMinMemory is mirrored with Math.floor so parity is exact; the engine
// invariant guaranteed <= memory is always satisfied because the factor is <= 1
// for percent >= 100. A 0/undefined percent falls back to 100 (guaranteed ==
// memory) rather than dividing by zero.
export function guaranteedForMemory(memoryMb: number, overcommitPercent?: number): number {
  const percent =
    overcommitPercent !== undefined && overcommitPercent > 0
      ? overcommitPercent
      : DEFAULT_OVERCOMMIT_PERCENT
  return Math.min(Math.floor((memoryMb * 100) / percent), memoryMb)
}

// Re-derive the dependent memory fields when Memory Size is committed, mirroring
// webadmin's memSize_EntityChanged (updateMaxMemory + updateMinAllocatedMemory):
//  • Maximum memory = memory * 4 (getMaxMemorySizeDefault); the client has no
//    OS/arch cap locally, so no Math.min ceiling is applied — the engine rejects
//    an over-cap max. Max is never left below memory.
//  • Physical Memory Guaranteed = guaranteedForMemory(memory, over-commit),
//    which is <= memory, so this also CORRECTS a loaded state where guaranteed
//    exceeded memory (e.g. 4096 guaranteed against 1024 memory).
// Faithful to webadmin's "recompute from the new memory" rather than a per-field
// tracking flag. Returns the whole next draft.
export function deriveMemoryOnCommit<D extends MemoryFields>(
  draft: D,
  overcommitPercent?: number,
): D {
  return {
    ...draft,
    maxMemoryMb: draft.memoryMb * MAX_MEMORY_RATIO,
    guaranteedMemoryMb: guaranteedForMemory(draft.memoryMb, overcommitPercent),
  }
}

// Memory relationship validation (webadmin parity): the engine requires
// guaranteed <= memory <= max. Surface it inline so the user sees why a save
// would bounce rather than eating a raw fault. max is only checked when set
// (0 means "let the engine default it"). Returns undefined when consistent.
export function vmMemoryError(draft: MemoryFields): MessageId | undefined {
  if (draft.memoryMb <= 0) return 'templateForm.memory.error.positive'
  if (draft.guaranteedMemoryMb > draft.memoryMb) {
    return 'templateForm.memory.error.guaranteed'
  }
  if (draft.maxMemoryMb > 0 && draft.maxMemoryMb < draft.memoryMb) {
    return 'templateForm.memory.error.max'
  }
  return undefined
}

// ── Depth sections: Initial Run, Host, CPU pinning, Boot Options, RNG ────────
// (contract at the top of this file)

// One static NIC row in the Initial Run cloud-init network config. Every field
// is always a string so the row's inputs stay controlled.
export interface InitialRunNic {
  name: string
  address: string
  netmask: string
  gateway: string
}

// Initial Run: cloud-init (Linux) or sysprep (Windows OS types). Which set
// applies is the form's context (the guest OS), not part of the slice.
// root_password is write-only on the wire (a read echoes a stored one as
// "******"), so both password fields seed to '' and ride only once typed.
export interface InitialRunFields {
  initialRunEnabled: boolean
  cloudInitHostname: string
  cloudInitUserName: string
  cloudInitPassword: string
  cloudInitSshKeys: string
  cloudInitRegenerateSsh: boolean
  cloudInitDnsServers: string
  cloudInitDnsSearch: string
  cloudInitTimezone: string
  cloudInitCustomScript: string
  cloudInitNics: InitialRunNic[]
  sysprepDomain: string
  sysprepTimezone: string
  sysprepAdminPassword: string
  sysprepCustomScript: string
}

// "Start Running On": any host in the cluster vs a pinned subset. Maps to the
// presence of placement_policy.hosts.
export type StartRunningOn = 'any' | 'specific'

// Host: placement (placement_policy hosts + affinity), Pass-Through Host CPU
// (cpu.mode) and the per-entity migration tuning. Policy '' = cluster default;
// the InheritableBoolean trio rides as its string enum ('inherit'|'true'|
// 'false'); the downtime is ms with an enable toggle (off = engine default).
export interface HostFields {
  startRunningOn: StartRunningOn
  placementHostIds: string[]
  migrationMode: string
  hostPassthroughCpu: boolean
  vmMigrationPolicyId: string
  migrationDowntimeEnabled: boolean
  migrationDowntime: number
  migrationAutoConverge: string
  migrationCompressed: string
  migrationEncrypted: string
  parallelMigrationsPolicy: string
  customParallelMigrations: number
}

// CPU pinning: the 4.5 policy (api-model CpuPinningPolicy) and, for Manual,
// the pinning string in webadmin's format ("0#0_1#1-3"), which maps 1:1 to
// cpu.cpu_tune.vcpu_pins (cpuPinning.ts). '' under every other policy.
// Webadmin edits these on Resource Allocation; HostSection shows them because
// the rules they obey (a specific host, pinned vNUMA nodes) are edited there.
export interface CpuTuneFields {
  cpuPinningPolicy: string
  cpuPinning: string
}

// Boot Options: the two ordered boot devices (os.boot.devices), the boot menu
// (bios.boot_menu) and the custom direct-kernel boot (os.kernel / os.initrd /
// os.cmdline, '' = none).
export interface BootFields {
  firstBootDevice: string
  secondBootDevice: string
  bootMenuEnabled: boolean
  kernelPath: string
  initrdPath: string
  kernelParams: string
}

// VM only: the CD to insert on the next boot. It rides the /vms/{id}/cdroms
// subcollection, not the entity body, so only Edit VM passes BootOptionsSection
// its `cd` context. attachedCdId is seeded from the tray by the section;
// cdTouched guards an untouched picker from ejecting the current CD.
export interface CdFields {
  attachedCdId: string
  cdTouched: boolean
}

// Random Generator: the virtio-rng device. rngEnabled = a device is present;
// 0 on either rate field means "unlimited / not set". An all_content device
// (see "All-content device flags"): seeded as placeholders, folded in from the
// all_content read with rngDeviceFields.
export interface RngFields {
  rngEnabled: boolean
  rngSource: string
  rngBytes: number
  rngPeriod: number
}

// Every field the depth sections edit.
export interface VmBaseDepthDraft
  extends InitialRunFields, HostFields, CpuTuneFields, BootFields, RngFields {}

// The read-model fields vmBaseDepthToDraft reads (structural, like VmBaseRead:
// the Vm and Template read models fit it as they are).
export interface VmBaseDepthRead {
  os?: { boot?: { devices?: unknown }; kernel?: string; initrd?: string; cmdline?: string }
  bios?: { boot_menu?: { enabled?: boolean } }
  cpu?: {
    mode?: string
    cpu_tune?: { vcpu_pins?: { vcpu_pin?: { vcpu?: number; cpu_set?: string }[] } }
  }
  cpu_pinning_policy?: string
  placement_policy?: { affinity?: string; hosts?: { host?: { id?: string }[] } }
  migration?: {
    auto_converge?: string
    compressed?: string
    encrypted?: string
    policy?: { id?: string }
    parallel_migrations_policy?: string
    custom_parallel_migrations?: number
  }
  migration_downtime?: number
  initialization?: {
    host_name?: string
    user_name?: string
    authorized_ssh_keys?: string
    regenerate_ssh_keys?: boolean
    dns_servers?: string
    dns_search?: string
    timezone?: string
    custom_script?: string
    domain?: string
    nic_configurations?: {
      nic_configuration?: {
        name?: string
        ip?: { address?: string; netmask?: string; gateway?: string }
      }[]
    }
  }
}

// The rng_device of an all_content read (absent = no device).
export interface RngDeviceRead {
  source?: string
  rate?: { bytes?: number; period?: number }
}

// Boot devices arrive as os.boot.devices.device: string[]; the schemas type
// that inner object loosely, so read it defensively.
function bootDevicesOf(source: VmBaseDepthRead): string[] {
  const devices = (source.os?.boot?.devices as { device?: unknown } | undefined)?.device
  return Array.isArray(devices) ? devices.filter((d): d is string => typeof d === 'string') : []
}

// The static NIC rows of a loaded initialization block, each collapsed to the
// four editable strings.
function initialNicsOf(source: VmBaseDepthRead): InitialRunNic[] {
  const rows = source.initialization?.nic_configurations?.nic_configuration
  if (!Array.isArray(rows)) return []
  return rows.map((nic) => ({
    name: nic.name ?? '',
    address: nic.ip?.address ?? '',
    netmask: nic.ip?.netmask ?? '',
    gateway: nic.ip?.gateway ?? '',
  }))
}

// The pinned host ids. The engine returns bare { id, href } links; names are
// resolved client-side in the Host section.
function placementHostIdsOf(source: VmBaseDepthRead): string[] {
  const hosts = source.placement_policy?.hosts?.host
  if (!Array.isArray(hosts)) return []
  return hosts.map((host) => host.id ?? '').filter(Boolean)
}

// The loaded manual pinning as webadmin's string (the engine's stored form).
function loadedCpuPinningOf(source: VmBaseDepthRead): string {
  const pins = source.cpu?.cpu_tune?.vcpu_pins?.vcpu_pin ?? []
  return formatCpuPinning(
    pins.flatMap((pin) =>
      pin.vcpu !== undefined && pin.cpu_set !== undefined
        ? [{ vcpu: pin.vcpu, cpuSet: pin.cpu_set }]
        : [],
    ),
  )
}

// The draft fields for an all_content rng_device (undefined: no device, or
// not read yet). urandom is the engine default source (RANDOM was retired in
// 4.1); absent rate fields collapse to 0 = unlimited.
export function rngDeviceFields(rng: RngDeviceRead | undefined): RngFields {
  return {
    rngEnabled: rng !== undefined,
    rngSource: rng?.source ?? 'urandom',
    rngBytes: rng?.rate?.bytes ?? 0,
    rngPeriod: rng?.rate?.period ?? 0,
  }
}

// Read model → the depth slices of a draft. Every optional wire field gets a
// concrete fallback; the RNG fields are placeholders (rngDeviceFields).
export function vmBaseDepthToDraft(source: VmBaseDepthRead): VmBaseDepthDraft {
  const devices = bootDevicesOf(source)
  const init = source.initialization
  const hostIds = placementHostIdsOf(source)
  const cpuPinning = loadedCpuPinningOf(source)
  // An engine that predates cpu_pinning_policy (4.4) derives it the same way:
  // a pinning string means Manual, none means None.
  const cpuPinningPolicy = source.cpu_pinning_policy ?? (cpuPinning !== '' ? 'manual' : 'none')
  return {
    // Initial Run: an entity that carries an initialization block is
    // "enabled". The passwords are write-only, so they seed to ''.
    initialRunEnabled: init !== undefined,
    cloudInitHostname: init?.host_name ?? '',
    cloudInitUserName: init?.user_name ?? '',
    cloudInitPassword: '',
    cloudInitSshKeys: init?.authorized_ssh_keys ?? '',
    cloudInitRegenerateSsh: init?.regenerate_ssh_keys ?? false,
    cloudInitDnsServers: init?.dns_servers ?? '',
    cloudInitDnsSearch: init?.dns_search ?? '',
    cloudInitTimezone: init?.timezone ?? '',
    cloudInitCustomScript: init?.custom_script ?? '',
    cloudInitNics: initialNicsOf(source),
    sysprepDomain: init?.domain ?? '',
    sysprepTimezone: init?.timezone ?? '',
    sysprepAdminPassword: '',
    sysprepCustomScript: init?.custom_script ?? '',
    // Host
    startRunningOn: hostIds.length > 0 ? 'specific' : 'any',
    placementHostIds: hostIds,
    // Default migration affinity is 'migratable' when the engine omits it.
    migrationMode: source.placement_policy?.affinity ?? 'migratable',
    hostPassthroughCpu: source.cpu?.mode === 'host_passthrough',
    vmMigrationPolicyId: source.migration?.policy?.id ?? '',
    // A positive stored downtime is an explicit override; absent/non-positive
    // (the engine reads "unset" back as -1) means the engine default applies.
    migrationDowntimeEnabled: (source.migration_downtime ?? 0) > 0,
    migrationDowntime:
      source.migration_downtime !== undefined ? Math.max(source.migration_downtime, 0) : 0,
    migrationAutoConverge: source.migration?.auto_converge ?? 'inherit',
    migrationCompressed: source.migration?.compressed ?? 'inherit',
    migrationEncrypted: source.migration?.encrypted ?? 'inherit',
    parallelMigrationsPolicy: source.migration?.parallel_migrations_policy ?? 'inherit',
    customParallelMigrations: source.migration?.custom_parallel_migrations ?? 0,
    // CPU pinning. Webadmin only shows the string under Manual
    // (CpuPinningVmBaseToUnitBuilder).
    cpuPinningPolicy,
    cpuPinning: cpuPinningPolicy === 'manual' ? cpuPinning : '',
    // Boot Options
    firstBootDevice: devices[0] ?? '',
    secondBootDevice: devices[1] ?? '',
    bootMenuEnabled: source.bios?.boot_menu?.enabled ?? false,
    kernelPath: source.os?.kernel ?? '',
    initrdPath: source.os?.initrd ?? '',
    kernelParams: source.os?.cmdline ?? '',
    // Random Generator: not on a plain read (all_content only).
    ...rngDeviceFields(undefined),
  }
}

// The initialization (cloud-init / sysprep) body, or undefined when Initial
// Run is off. Empty fields are omitted, so a body never blanks a write-only
// secret: the passwords ride only once typed, which also keeps a stored root
// password the entity (or, on a pool add, the template) already has. Windows
// OS types emit the sysprep subset; everything else emits cloud-init.
export function initializationBody(
  draft: InitialRunFields,
  windows: boolean,
): Record<string, unknown> | undefined {
  if (!draft.initialRunEnabled) return undefined
  const init: Record<string, unknown> = {}
  if (windows) {
    if (draft.sysprepDomain) init.domain = draft.sysprepDomain
    if (draft.sysprepTimezone) init.timezone = draft.sysprepTimezone
    if (draft.sysprepAdminPassword) init.root_password = draft.sysprepAdminPassword
    if (draft.sysprepCustomScript) init.custom_script = draft.sysprepCustomScript
    return init
  }
  if (draft.cloudInitHostname) init.host_name = draft.cloudInitHostname
  if (draft.cloudInitUserName) init.user_name = draft.cloudInitUserName
  if (draft.cloudInitPassword) init.root_password = draft.cloudInitPassword
  if (draft.cloudInitSshKeys) init.authorized_ssh_keys = draft.cloudInitSshKeys
  init.regenerate_ssh_keys = draft.cloudInitRegenerateSsh
  if (draft.cloudInitDnsServers) init.dns_servers = draft.cloudInitDnsServers
  if (draft.cloudInitDnsSearch) init.dns_search = draft.cloudInitDnsSearch
  if (draft.cloudInitTimezone) init.timezone = draft.cloudInitTimezone
  if (draft.cloudInitCustomScript) init.custom_script = draft.cloudInitCustomScript
  const nics = draft.cloudInitNics.filter((nic) => nic.name.trim() !== '')
  if (nics.length > 0) {
    init.nic_configurations = {
      nic_configuration: nics.map((nic) => ({
        name: nic.name,
        on_boot: true,
        boot_protocol: 'static',
        ip: {
          address: nic.address,
          netmask: nic.netmask,
          gateway: nic.gateway,
          version: 'v4',
        },
      })),
    }
  }
  return init
}

export interface InitialRunChangeOptions {
  // sysprep (true) or cloud-init for the draft, and for the baseline when the
  // guest OS can change in the same form (Edit VM). baselineWindows defaults
  // to windows.
  windows: boolean
  baselineWindows?: boolean
  // Turning Initial Run off sends an empty initialization, which clears it:
  // InitializationMapper maps an initialization with no field set to null,
  // which VmMapper then stores as "no VmInit". Off by default, which leaves
  // the stored block alone (Edit VM's behaviour).
  clearOnDisable?: boolean
}

// The initialization block when it moved: the whole block (the engine overlays
// it on the stored one, InitializationMapper), never a password that was not
// typed.
export function applyInitialRunChanges(
  payload: Record<string, unknown>,
  draft: InitialRunFields,
  baseline: InitialRunFields,
  { windows, baselineWindows = windows, clearOnDisable = false }: InitialRunChangeOptions,
): void {
  if (clearOnDisable && !draft.initialRunEnabled && baseline.initialRunEnabled) {
    payload.initialization = {}
    return
  }
  const init = initializationBody(draft, windows)
  if (init !== undefined && changed(init, initializationBody(baseline, baselineWindows))) {
    payload.initialization = init
  }
}

export interface HostChangeOptions {
  // Send both placement axes whenever either moved. VmBaseMapper replaces the
  // stored host list whenever placement_policy is present (an absent hosts
  // list counts as an empty one), so a body with the affinity alone would also
  // unpin the entity. Off by default: Edit VM's body has always sent the moved
  // axis only.
  wholePlacement?: boolean
}

// The changed Host fields: placement policy, Pass-Through Host CPU (on the cpu
// block, beside the topology a body may already carry) and migration tuning.
export function applyHostChanges(
  payload: Record<string, unknown>,
  draft: HostFields,
  baseline: HostFields,
  { wholePlacement = false }: HostChangeOptions = {},
): void {
  // Placement: affinity (migration mode) and the pinned host set. "Any host"
  // clears the pinned subset with a present-but-empty list.
  const affinityMoved = draft.migrationMode !== '' && draft.migrationMode !== baseline.migrationMode
  const hostsMoved =
    draft.startRunningOn !== baseline.startRunningOn ||
    changed(draft.placementHostIds, baseline.placementHostIds)
  const placement: Record<string, unknown> = {}
  if (affinityMoved || (wholePlacement && hostsMoved && draft.migrationMode !== '')) {
    placement.affinity = draft.migrationMode
  }
  if (hostsMoved || (wholePlacement && affinityMoved)) {
    placement.hosts =
      draft.startRunningOn === 'specific'
        ? { host: draft.placementHostIds.map((id) => ({ id })) }
        : { host: [] }
  }
  if (Object.keys(placement).length > 0) payload.placement_policy = placement

  // Pass-Through Host CPU rides the cpu block.
  if (draft.hostPassthroughCpu !== baseline.hostPassthroughCpu) {
    child(payload, 'cpu').mode = draft.hostPassthroughCpu ? 'host_passthrough' : 'custom'
  }

  // Migration tuning. Only the touched keys ride inside a single migration
  // object. Clearing the policy back to "cluster default" sends policy: {}
  // (the empty-object removal convention lease/rng use; UNVERIFIED against a
  // live engine, same caveat as those).
  const migration: Record<string, unknown> = {}
  if (draft.vmMigrationPolicyId !== baseline.vmMigrationPolicyId) {
    migration.policy = draft.vmMigrationPolicyId === '' ? {} : { id: draft.vmMigrationPolicyId }
  }
  if (draft.migrationAutoConverge !== baseline.migrationAutoConverge) {
    migration.auto_converge = draft.migrationAutoConverge
  }
  if (draft.migrationCompressed !== baseline.migrationCompressed) {
    migration.compressed = draft.migrationCompressed
  }
  if (draft.migrationEncrypted !== baseline.migrationEncrypted) {
    migration.encrypted = draft.migrationEncrypted
  }
  if (
    draft.parallelMigrationsPolicy !== baseline.parallelMigrationsPolicy ||
    (draft.parallelMigrationsPolicy === 'custom' &&
      draft.customParallelMigrations !== baseline.customParallelMigrations)
  ) {
    migration.parallel_migrations_policy = draft.parallelMigrationsPolicy
    if (draft.parallelMigrationsPolicy === 'custom' && draft.customParallelMigrations > 0) {
      migration.custom_parallel_migrations = draft.customParallelMigrations
    }
  }
  if (Object.keys(migration).length > 0) payload.migration = migration

  // Custom migration downtime (ms). Disabling the override sends -1, which
  // VmBaseMapper maps back to "unset" (mapMinusOneToNull); webadmin sends null,
  // which a JSON body cannot express.
  if (
    draft.migrationDowntimeEnabled !== baseline.migrationDowntimeEnabled ||
    (draft.migrationDowntimeEnabled && draft.migrationDowntime !== baseline.migrationDowntime)
  ) {
    payload.migration_downtime = draft.migrationDowntimeEnabled ? draft.migrationDowntime : -1
  }
}

// CPU pinning. The policy is its own top-level key; the manual string rides
// the cpu block as cpu_tune (cpuPinning.ts). Leaving Manual must also CLEAR the
// stored string: the engine rejects a string under any other policy, and its
// REST layer flips a None policy that still has a string back to Manual
// (BackendVmsResource.updateCpuPinningFields). So a policy change to anything
// but Manual always sends the clearing cpu_tune.
export function applyCpuTuneChanges(
  payload: Record<string, unknown>,
  draft: CpuTuneFields,
  baseline: CpuTuneFields,
): void {
  const policyMoved = draft.cpuPinningPolicy !== baseline.cpuPinningPolicy
  if (policyMoved) payload.cpu_pinning_policy = draft.cpuPinningPolicy
  const pinning = effectiveCpuPinning(draft)
  if (
    pinning !== effectiveCpuPinning(baseline) ||
    (policyMoved && draft.cpuPinningPolicy !== 'manual')
  ) {
    child(payload, 'cpu').cpu_tune = cpuTuneBody(pinning)
  }
}

// The changed Boot Options. The boot order rides as a whole when either device
// moved (VmBaseMapper maps a non-empty os.boot.devices list only, so clearing
// both keeps what is stored); the boot menu on the bios block; kernel, initrd
// and command line on the os block, where '' clears the stored value.
export function applyBootChanges(
  payload: Record<string, unknown>,
  draft: BootFields,
  baseline: BootFields,
): void {
  if (
    draft.firstBootDevice !== baseline.firstBootDevice ||
    draft.secondBootDevice !== baseline.secondBootDevice
  ) {
    child(child(payload, 'os'), 'boot').devices = {
      device: [draft.firstBootDevice, draft.secondBootDevice].filter(Boolean),
    }
  }
  if (draft.bootMenuEnabled !== baseline.bootMenuEnabled) {
    child(child(payload, 'bios'), 'boot_menu').enabled = draft.bootMenuEnabled
  }
  if (draft.kernelPath !== baseline.kernelPath) child(payload, 'os').kernel = draft.kernelPath
  if (draft.initrdPath !== baseline.initrdPath) child(payload, 'os').initrd = draft.initrdPath
  if (draft.kernelParams !== baseline.kernelParams) {
    child(payload, 'os').cmdline = draft.kernelParams
  }
}

// The rng_device body, or undefined when the device is off. The optional rate
// limit rides only with a positive value, and only the set half (0 =
// unlimited = absent, the engine default).
export function rngDeviceBody(draft: RngFields): Record<string, unknown> | undefined {
  if (!draft.rngEnabled) return undefined
  const device: Record<string, unknown> = { source: draft.rngSource }
  const rate: Record<string, unknown> = {}
  if (draft.rngBytes > 0) rate.bytes = draft.rngBytes
  if (draft.rngPeriod > 0) rate.period = draft.rngPeriod
  if (Object.keys(rate).length > 0) device.rate = rate
  return device
}

// Random Generator: enabling or re-tuning sends the device; DISABLING sends
// the EMPTY object. The api-model documents no removal semantics for
// rng_device; the empty object mirrors the clear-by-empty-tag convention it
// documents for `initialization` (UNVERIFIED against a live engine; Edit VM's
// RngSection warns the user to check). A form whose API cannot remove the
// device (POST /vmpools) locks the switch instead (RngSection
// removalLockedReason). Sent only once the device was read (devicesRead).
export function applyRngChanges(
  payload: Record<string, unknown>,
  draft: RngFields,
  baseline: RngFields,
  { devicesRead = true }: VmBaseChangeOptions = {},
): void {
  const rng = rngDeviceBody(draft)
  if (devicesRead && changed(rng, rngDeviceBody(baseline))) {
    payload.rng_device = rng ?? {}
  }
}

export interface VmBaseDepthChangeOptions extends VmBaseChangeOptions {
  // the guest OS is Windows (Initial Run sends sysprep)
  windows: boolean
}

// Every changed depth field, added to `payload` (a diff-only body, usually the
// one vmBaseChangedPayload built: they share the cpu block). Unlike Edit VM's
// per-slice calls, a diff-only body sends the placement as a whole and clears
// a disabled Initial Run, so what it says is what the entity ends up with.
export function applyVmBaseDepthChanges(
  payload: Record<string, unknown>,
  draft: VmBaseDepthDraft,
  baseline: VmBaseDepthDraft,
  { windows, devicesRead = true }: VmBaseDepthChangeOptions,
): void {
  applyInitialRunChanges(payload, draft, baseline, { windows, clearOnDisable: true })
  applyHostChanges(payload, draft, baseline, { wholePlacement: true })
  applyCpuTuneChanges(payload, draft, baseline)
  applyBootChanges(payload, draft, baseline)
  applyRngChanges(payload, draft, baseline, { devicesRead })
}

// The depth changes alone as a diff-only body: {} when nothing moved.
export function vmBaseDepthChangedPayload(
  draft: VmBaseDepthDraft,
  baseline: VmBaseDepthDraft,
  options: VmBaseDepthChangeOptions,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {}
  applyVmBaseDepthChanges(payload, draft, baseline, options)
  return payload
}
