import { vmLargeIconId } from '../../api/resources/icons'
import type { VmAllContentDevices } from '../../api/resources/vms'
import { watchdogChangeFor, type WatchdogChange } from '../../api/resources/watchdogs'
import type { Vm } from '../../api/schemas/vm'
import type { Watchdog } from '../../api/schemas/watchdog'
import type { MessageId } from '../../i18n/messages/en'
import { statusKind } from '../../lib/vm-status'
import { buildExternalHostProvider, vmExternalHostProviderId } from './foremanDraft'
import type { NumaNodeDraft } from './numaDraft'
import {
  allContentDeviceFields,
  applyBootChanges,
  applyCpuTuneChanges,
  applyHostChanges,
  applyInitialRunChanges,
  applyRngChanges,
  applyVmBaseChanges,
  changed,
  initializationBody,
  normalizedCustomProperties,
  videoTypeChange,
  rngDeviceBody,
  rngDeviceFields,
  vmBaseDepthToDraft,
  vmBaseToDraft,
  type CdFields,
  type DeviceLoadFields,
  type TpmFields,
  type VideoTypeFields,
  type VmBaseDepthDraft,
  type VmBaseDraft,
  type WatchdogFields,
} from './vmBaseDraft'

// The VmBase helpers moved to vmBaseDraft.ts (the shared-section contract);
// re-exported so existing imports keep working.
export {
  buildLargeIcon,
  buildSerialNumber,
  deriveMemoryOnCommit,
  guaranteedForMemory,
  vmMemoryError,
  type CustomPropertyRow,
  type InitialRunNic,
  type StartRunningOn,
} from './vmBaseDraft'

// Memory is stored in bytes on the wire (see schemas/vm.ts) but edited in MiB
// in the modal — convert at the draft boundary so every section works in MiB.
const MiB = 1024 * 1024

// The System section EDITS memory in GiB (webadmin/admin convention) while the
// draft keeps the authoritative integer MiB. oVirt "GiB" is 1024 MiB regardless
// of the field label wording, so the display divisor is fixed at 1024.
const MIB_PER_GIB = 1024

// The shared, flat draft the Edit Virtual Machine modal owns and each section
// component reads/writes. Every field is always defined (never undefined) so
// controlled inputs never flip between controlled/uncontrolled — optional wire
// values collapse to '' / 0 / false / a sensible default here. The VmBase
// fields the reusable sections edit (System, Console, High Availability,
// Resource Allocation, Custom Properties, Icon) come from VmBaseDraft, those of
// the depth sections (Initial Run, Host with CPU pinning, Boot Options, Random
// Generator) from VmBaseDepthDraft; the next-boot CD from CdFields, the
// watchdog device from WatchdogFields and the TPM device from TpmFields (see
// vmBaseDraft.ts). Only VM-specific fields are declared here.
//
// The all_content device flags: serial console and sound card (Console),
// VirtIO-SCSI and the TPM device (Resource Allocation), and the RNG device
// (Random Generator). The polled vm read never carries them (the engine fills
// them on an all_content read only, see getVmAllContentDevices), so vmToDraft
// seeds "not loaded" and the modal folds the dedicated read in
// (allContentDraftFields) into BOTH draft and baseline. devicesLoaded
// (DeviceLoadFields) keeps those controls disabled and those keys out of the
// payload until then, so an unread device is never written.
export interface EditVmDraft
  extends
    VmBaseDraft,
    VmBaseDepthDraft,
    CdFields,
    WatchdogFields,
    TpmFields,
    VideoTypeFields,
    DeviceLoadFields {
  // General
  name: string
  description: string
  comment: string
  clusterId: string
  osType: string
  optimizedFor: string // 'desktop' | 'server' | 'high_performance'
  stateless: boolean
  deleteProtected: boolean
  // General depth — chipset/firmware (bios.type; 'cluster_default' follows the
  // cluster) and webadmin's Start-in-Pause-Mode toggle.
  biosType: string
  startPaused: boolean
  // The immutable VM id (lets the Boot section's CD picker read the current
  // tray; the attached CD itself is CdFields and rides the vm cdroms
  // subcollection, NOT the vm PUT body).
  id: string
  // Host depth: virtual NUMA nodes. They live in the /vms/{id}/numanodes
  // subcollection, not on the vm read, so vmToDraft seeds "not loaded" and the
  // modal folds the nodes into BOTH draft and baseline once the read lands
  // (numaDraftFields), exactly like the watchdog. numaLoaded gates the controls
  // and the save-time plan so an unread topology is never touched.
  numaLoaded: boolean
  numaNodes: NumaNodeDraft[]
  // Foreman/Satellite — the bound external host provider's id ('' = none).
  // external_host_provider.id; see foremanDraft.ts.
  externalHostProviderId: string
}

// Windows OS types (os.type "windows_*") drive the Initial Run tab to sysprep
// instead of cloud-init — the same prefix convention the osinfo catalog uses.
export function isWindowsOsType(osType: string | undefined): boolean {
  return (osType ?? '').toLowerCase().startsWith('windows')
}

// Vm read model → fully-populated draft. Every optional wire field is given a
// concrete fallback so the returned draft has no undefined members.
export function vmToDraft(vm: Vm): EditVmDraft {
  return {
    // The VmBase slice the shared sections edit (vmBaseDraft.ts). The VM's
    // large-icon reference is a bare { id } link on a plain read.
    ...vmBaseToDraft(vm, vmLargeIconId(vm) ?? ''),
    // Console depth (VM only): '' when the engine does not report it.
    videoType: (vm.display?.video_type ?? '').toLowerCase(),
    // Initial Run, Host, CPU pinning and Boot Options (vmBaseDraft.ts). The
    // RNG fields it seeds are the all_content placeholders below.
    ...vmBaseDepthToDraft(vm),
    name: vm.name ?? '',
    description: vm.description ?? '',
    comment: vm.comment ?? '',
    clusterId: vm.cluster?.id ?? '',
    osType: vm.os?.type ?? '',
    optimizedFor: vm.type ?? 'server',
    stateless: vm.stateless ?? false,
    deleteProtected: vm.delete_protected ?? false,
    biosType: vm.bios?.type ?? 'cluster_default',
    startPaused: vm.start_paused ?? false,
    id: vm.id ?? '',
    // The vm read carries no cdroms subcollection, so the current tray is
    // unknown until the Boot section fetches it; default to '' (untouched).
    attachedCdId: '',
    cdTouched: false,
    // Seeded from the watchdogs subcollection later (watchdogDraftFields).
    watchdogLoaded: false,
    watchdogId: '',
    watchdogModel: '',
    watchdogAction: DEFAULT_WATCHDOG_ACTION,
    // Serial console, sound card, VirtIO-SCSI, TPM and RNG: not on this read
    // (the engine fills them on an all_content read only), so they start as
    // "not loaded" and the modal folds the all_content read in later.
    ...allContentDraftFields(undefined),
    // Seeded from the numanodes subcollection later (numaDraftFields).
    numaLoaded: false,
    numaNodes: [],
    externalHostProviderId: vmExternalHostProviderId(vm),
  }
}

// The engine's default watchdog action (webadmin preselects it too):
// api-model WatchdogAction.NONE only logs the event.
export const DEFAULT_WATCHDOG_ACTION = 'none'

// The draft fields for the loaded watchdog collection. A VM holds at most one
// watchdog; an empty list maps to "No watchdog" with the default action.
export function watchdogDraftFields(
  watchdogs: Watchdog[],
): Pick<EditVmDraft, 'watchdogLoaded' | 'watchdogId' | 'watchdogModel' | 'watchdogAction'> {
  const device = watchdogs[0]
  return {
    watchdogLoaded: true,
    watchdogId: device?.id ?? '',
    watchdogModel: device?.model ?? '',
    watchdogAction: device?.action ?? DEFAULT_WATCHDOG_ACTION,
  }
}

// The watchdog device operation a save must perform, or undefined when nothing
// moved (or the device was never read, so its state is unknown). Picking "No
// watchdog" removes the loaded device; picking a model on a VM without one adds
// it; a model/action change on an existing device updates it in place.
export function buildWatchdogChange(
  draft: EditVmDraft,
  baseline: EditVmDraft,
): WatchdogChange | undefined {
  if (!baseline.watchdogLoaded || !draft.watchdogLoaded) return undefined
  const current =
    baseline.watchdogId !== ''
      ? {
          id: baseline.watchdogId,
          model: baseline.watchdogModel,
          action: baseline.watchdogAction,
        }
      : undefined
  return watchdogChangeFor(current, { model: draft.watchdogModel, action: draft.watchdogAction })
}

// ── all_content device flags ─────────────────────────────────────────────────

// The VM's all_content draft fields: the shared VmBase device flags (serial
// console, sound card, VirtIO-SCSI) plus the VM-only TPM and RNG devices.
export type AllContentDraftFields = Pick<
  EditVmDraft,
  | 'devicesLoaded'
  | 'serialConsoleEnabled'
  | 'soundcardEnabled'
  | 'virtioScsiEnabled'
  | 'tpmEnabled'
  | 'rngEnabled'
  | 'rngSource'
  | 'rngBytes'
  | 'rngPeriod'
>

// The draft fields for the all_content device read, folded into draft and
// baseline by the modal; undefined (not read yet) gives the "not loaded"
// placeholders vmToDraft starts from. Random Generator: a present rng_device
// means "enabled" (rngDeviceFields).
export function allContentDraftFields(
  devices: VmAllContentDevices | undefined,
): AllContentDraftFields {
  return {
    ...allContentDeviceFields(devices),
    tpmEnabled: devices?.tpmEnabled ?? false,
    ...rngDeviceFields(devices?.rngDevice),
  }
}

// ── TPM device ───────────────────────────────────────────────────────────────

// Whether the TPM toggle can be edited, and why not when it cannot.
// 'unavailable' forces the device off, 'required' forces it on.
export type TpmAvailability =
  | { state: 'editable' }
  | { state: 'unavailable'; reasonId: MessageId }
  | { state: 'required'; reasonId: MessageId }

export interface TpmGateInput {
  // The cluster's compatibility version.
  clusterVersion?: { major?: number; minor?: number }
  // The VM's CPU architecture (else its cluster's).
  architecture?: string
  // The VM's own bios.type; 'cluster_default' / '' follow clusterBiosType.
  biosType: string
  clusterBiosType?: string
  // The guest OS's api-model TpmSupport ('supported' | 'unsupported' |
  // 'required'), from /operatingsystems (4.5.2+).
  osTpmSupport?: string
}

// UEFI firmware (engine BiosType.isOvmf): Q35 with UEFI, with or without
// secure boot.
const UEFI_BIOS_TYPES = ['q35_ovmf', 'q35_secure_boot']

// The gate webadmin puts on "TPM Device Enabled" (UnitVmModel.updateTpmEnabled)
// backed by the engine's own check (VmDeviceUtils.isTpmDeviceSupported):
//  1. cluster level below 4.5: unavailable;
//  2. the guest OS does not allow a TPM: unavailable;
//  3. s390x: unavailable (the engine's TpmDeviceSupported config is false for
//     s390x at every level; webadmin leaves this one to the engine);
//  4. x86 without UEFI firmware: unavailable, with a reason that names the
//     guest OS when it requires a TPM;
//  5. the guest OS requires a TPM: forced on;
//  6. otherwise editable.
// An input that is not known (a catalog read still loading or failed, an
// engine without tpm_support) never blocks: the engine validates the save.
// Webadmin differs in one spot: for an OS that requires a TPM it checks that
// before the firmware and switches the chipset to Q35 with UEFI itself. This
// console never changes another field behind the user's back, so it reports
// the firmware instead (4) and the user picks the chipset; the engine refuses
// a required-TPM OS without UEFI either way (TPM_DEVICE_REQUIRED_BY_OS or
// TPM_DEVICE_REQUESTED_ON_NOT_SUPPORTED_PLATFORM).
// Level 4.5 passes, as in webadmin, although the engine's shipped
// TpmDeviceSupported config only turns TPM on for x86 and ppc from 4.6: an
// admin can enable it at 4.5 with engine-config, and a disabled toggle would
// then hide a device the engine allows. tpmLevelWarning flags that case.
// The VM's custom compatibility version (which the engine prefers over the
// cluster's) is not on the draft, so only the cluster level is checked.
export function tpmAvailability(input: TpmGateInput): TpmAvailability {
  const { major, minor } = input.clusterVersion ?? {}
  if (major !== undefined && minor !== undefined && (major < 4 || (major === 4 && minor < 5))) {
    return { state: 'unavailable', reasonId: 'vm.edit.resources.tpm.reason.version' }
  }
  if (input.osTpmSupport === 'unsupported') {
    return { state: 'unavailable', reasonId: 'vm.edit.resources.tpm.reason.os' }
  }
  if (input.architecture === 's390x') {
    return { state: 'unavailable', reasonId: 'vm.edit.resources.tpm.reason.architecture' }
  }
  const followsCluster = input.biosType === '' || input.biosType === 'cluster_default'
  const firmware = followsCluster ? input.clusterBiosType : input.biosType
  if (
    input.architecture === 'x86_64' &&
    firmware !== undefined &&
    firmware !== '' &&
    firmware !== 'cluster_default' &&
    !UEFI_BIOS_TYPES.includes(firmware)
  ) {
    return {
      state: 'unavailable',
      reasonId:
        input.osTpmSupport === 'required'
          ? 'vm.edit.resources.tpm.reason.requiredUefi'
          : 'vm.edit.resources.tpm.reason.uefi',
    }
  }
  if (input.osTpmSupport === 'required') {
    return { state: 'required', reasonId: 'vm.edit.resources.tpm.reason.required' }
  }
  return { state: 'editable' }
}

// Cluster level 4.5 exactly: the gate lets the toggle through (see
// tpmAvailability), but the engine's default config refuses a TPM there, so
// the toggle warns when it would add one.
export function tpmLevelWarning(clusterVersion: TpmGateInput['clusterVersion']): boolean {
  return clusterVersion?.major === 4 && clusterVersion.minor === 5
}

// The gate the Edit VM modal applies. When the gate already calls the TPM
// unavailable for the VM as loaded although the VM has one, the gate and the
// engine disagree (the engine refuses to add a device it does not support), so
// the engine is trusted: the toggle stays editable and nothing removes the
// device unless the user unticks it. A gate that only turns unavailable through
// this edit (a switch away from UEFI, say) stands.
export function editTpmGate(
  draftGate: TpmAvailability,
  baselineGate: TpmAvailability,
  baseline: EditVmDraft,
): TpmAvailability {
  if (
    draftGate.state === 'unavailable' &&
    baselineGate.state === 'unavailable' &&
    baseline.devicesLoaded &&
    baseline.tpmEnabled
  ) {
    return { state: 'editable' }
  }
  return draftGate
}

// The TPM state the toggle shows and a save results in: the gate's forced
// value, else the user's pick.
export function effectiveTpmEnabled(enabled: boolean, availability: TpmAvailability): boolean {
  if (availability.state === 'unavailable') return false
  if (availability.state === 'required') return true
  return enabled
}

// The draft a save sends, with the TPM gate applied: a required TPM is sent as
// on and an unavailable one as off, as webadmin does. Off has to be explicit:
// UpdateVmCommand.validate treats an absent tpm_enabled as "keep the device
// the VM has" and refuses the whole save when the edited VM cannot hold it
// (TPM_DEVICE_REQUESTED_ON_NOT_SUPPORTED_PLATFORM). A save that removes a
// device this way is confirmed first (tpmRemovalPending), and editTpmGate
// keeps a gate that disagrees with the engine from forcing a removal.
export function gatedTpmDraft(draft: EditVmDraft, availability: TpmAvailability): EditVmDraft {
  if (!draft.devicesLoaded || availability.state === 'editable') return draft
  const tpmEnabled = availability.state === 'required'
  return tpmEnabled === draft.tpmEnabled ? draft : { ...draft, tpmEnabled }
}

// Will this save remove a TPM device the VM has? Either the user unticked it
// or the edit made it unavailable (for example a switch away from UEFI). The
// engine deletes the VM's TPM data with the device, so the modal warns inline
// and confirms before saving (webadmin's "Remove VM TPM data" confirmation).
export function tpmRemovalPending(
  draft: EditVmDraft,
  baseline: EditVmDraft,
  availability: TpmAvailability,
): boolean {
  return (
    draft.devicesLoaded &&
    baseline.devicesLoaded &&
    baseline.tpmEnabled &&
    !effectiveTpmEnabled(draft.tpmEnabled, availability)
  )
}

// The tpm_enabled a New VM create sends, or undefined to let the engine copy
// the template's device (BackendVmsResource: an unset tpm_enabled inherits the
// template's). With the template's device known, only a difference is sent.
// With it unknown (its read still loading or failed) the value is sent only
// when it was decided here: the user touched the toggle or the gate forced it.
export function tpmCreateValue(
  effective: boolean,
  inherited: boolean | undefined,
  decided: boolean,
): boolean | undefined {
  if (inherited !== undefined) return effective !== inherited ? effective : undefined
  return decided ? effective : undefined
}

// Keys vmFieldsChanged ignores: the watchdog, the vNUMA nodes and the CD, which
// each ride their own subcollection (the CD tray id is also seeded into the
// draft alone on open; a real CD pick is cdTouched + attachedCdId, see
// buildCdromChange), and the all_content "loaded" marker, which is read state
// and never part of the body.
const NON_VM_DRAFT_KEYS: ReadonlySet<keyof EditVmDraft> = new Set([
  'devicesLoaded',
  'watchdogLoaded',
  'watchdogId',
  'watchdogModel',
  'watchdogAction',
  'numaLoaded',
  'numaNodes',
  'attachedCdId',
  'cdTouched',
])

// Did anything on the vm PUT body move? When not, a save that only carries a
// watchdog and/or CD change skips the vm PUT (nothing to send), which is also
// what keeps a retry after a partial failure to the step that failed.
export function vmFieldsChanged(draft: EditVmDraft, baseline: EditVmDraft): boolean {
  return (Object.keys(draft) as (keyof EditVmDraft)[]).some(
    (key) => !NON_VM_DRAFT_KEYS.has(key) && changed(draft[key], baseline[key]),
  )
}

// The baseline once the watchdog step landed: its fields describe the device
// the engine now holds (watchdogDraftFields of the applied result).
export function baselineWithWatchdog(
  baseline: EditVmDraft,
  device: Watchdog | undefined,
): EditVmDraft {
  return { ...baseline, ...watchdogDraftFields(device ? [device] : []) }
}

// The baseline once the vm PUT landed: every vm field the draft carries is
// saved. The watchdog, vNUMA nodes and CD keep the baseline's own state (each is
// settled by its own step), and a pending icon upload is spent (the caller clears it from
// the draft too) so it is not re-sent.
export function baselineAfterVmSave(draft: EditVmDraft, baseline: EditVmDraft): EditVmDraft {
  return {
    ...draft,
    iconUploadData: '',
    iconUploadMediaType: '',
    watchdogLoaded: baseline.watchdogLoaded,
    watchdogId: baseline.watchdogId,
    watchdogModel: baseline.watchdogModel,
    watchdogAction: baseline.watchdogAction,
    numaLoaded: baseline.numaLoaded,
    numaNodes: baseline.numaNodes,
    attachedCdId: baseline.attachedCdId,
    cdTouched: baseline.cdTouched,
  }
}

// The VM's initialization (cloud-init / sysprep) body, or undefined when
// Initial Run is off: vmBaseDraft.initializationBody for the VM's guest OS.
export function buildInitialization(draft: EditVmDraft): Record<string, unknown> | undefined {
  return initializationBody(draft, isWindowsOsType(draft.osType))
}

// The VM's rng_device body, or undefined when the device is off
// (vmBaseDraft.rngDeviceBody).
export function buildRngDevice(draft: EditVmDraft): Record<string, unknown> | undefined {
  return rngDeviceBody(draft)
}

// The ISO file id the Boot section's CD picker should insert for the next boot,
// or undefined when the picker was never touched. The attached CD lives in the
// vm cdroms subcollection (PUT /vms/{id}/cdroms/{cdromId}) rather than the vm
// PUT body, so the modal fires this as a separate call on save.
// Guarded by cdTouched so an untouched picker never ejects the current CD, even
// when the Boot tab was opened (which seeds attachedCdId from the current tray).
export function buildCdromChange(draft: EditVmDraft): string | undefined {
  return draft.cdTouched ? draft.attachedCdId : undefined
}

// Did the edit switch the VM into headless mode (graphics device removed)?
// display.type can set spice/vnc on the vm PUT but cannot express "no graphics"
// — that is a graphics_consoles subcollection removal the modal performs
// separately on save. True only on the baseline→headless
// transition, so re-saving an already-headless VM is a no-op.
export function graphicsConsoleRemovalNeeded(draft: EditVmDraft, baseline: EditVmDraft): boolean {
  return baseline.graphicsProtocol !== 'headless' && draft.graphicsProtocol === 'headless'
}

// Append the Initial Run / Host / Resource Allocation sub-objects to the payload
// — but only the ones that actually changed vs the loaded baseline. This is
// webadmin's omit-unchanged discipline: an untouched section is absent from the
// body, so the engine's per-field isSet guards preserve whatever it isn't told
// about (mirrors buildClusterExtrasPayload). Without a baseline these sections
// are skipped entirely, keeping the round-trip contract of the base body intact.
function applyChangedSections(
  payload: Record<string, unknown>,
  draft: EditVmDraft,
  baseline: EditVmDraft,
): void {
  // The all_content device flags (VirtIO-SCSI, TPM, RNG, sound card, serial
  // console) are sent only once the all_content read seeded them into both
  // sides: before that the draft holds placeholders, not the VM's devices.
  const devicesRead = draft.devicesLoaded && baseline.devicesLoaded

  // Initial Run, Host (placement, Pass-Through Host CPU, migration tuning), CPU
  // pinning, Boot Options and Random Generator: the shared depth helpers
  // (vmBaseDraft.ts), same omit-unchanged rule. Edit VM keeps their defaults:
  // the moved placement axis only, and a disabled Initial Run leaves the
  // stored block alone. The pinning and Pass-Through keys ride the cpu block
  // the base body already emits; the boot keys its os and bios blocks.
  applyInitialRunChanges(payload, draft, baseline, {
    windows: isWindowsOsType(draft.osType),
    baselineWindows: isWindowsOsType(baseline.osType),
  })
  applyHostChanges(payload, draft, baseline)
  applyCpuTuneChanges(payload, draft, baseline)
  applyBootChanges(payload, draft, baseline)
  applyRngChanges(payload, draft, baseline, { devicesRead })

  // Resource Allocation depth: the TPM device. Sent only when the device was
  // read and the toggle moved (BackendVmResource applies tpm_enabled when set
  // and leaves the device alone when it is absent). Turning it off deletes the
  // VM's TPM data, which the modal confirms first (tpmRemovalPending).
  if (devicesRead && draft.tpmEnabled !== baseline.tpmEnabled) {
    payload.tpm_enabled = draft.tpmEnabled
  }

  // General depth — chipset/firmware rides the `bios` block the base body
  // already emits (beside boot_menu). 'cluster_default' is a real BiosType
  // value on a VM, so switching back to the cluster's default is expressible.
  if (draft.biosType !== baseline.biosType) {
    ;(payload.bios as Record<string, unknown>).type = draft.biosType
  }
  if (draft.startPaused !== baseline.startPaused) payload.start_paused = draft.startPaused

  // The VmBase depth fields the shared sections edit (Resource Allocation,
  // Console, System and High Availability depth, Custom Properties, Icon):
  // vmBaseDraft.applyVmBaseChanges, same omit-unchanged rule.
  applyVmBaseChanges(payload, draft, baseline, { devicesRead })
  // Console depth, VM only: the video device (vmBaseDraft videoTypeChange).
  const videoType = videoTypeChange(draft, baseline)
  if (videoType !== undefined) {
    ;(payload.display as Record<string, unknown>).video_type = videoType
  }

  // Foreman/Satellite — the bound provider, only when the pick moved.
  const provider = buildExternalHostProvider(
    draft.externalHostProviderId,
    baseline.externalHostProviderId,
  )
  if (provider !== undefined) payload.external_host_provider = provider
}

// Draft → PUT body for updateVm. Memory fields go back to bytes; empty-string
// optional scalars (osType/disconnectAction/clusterId) are omitted rather than
// sent as '' so a partial update never blanks a field the user left untouched.
// A baseline (the draft the modal seeded from) enables the omit-unchanged path
// for the Initial Run / Host / Resource Allocation sections — omit it (tests,
// round-trip) and those sections stay out of the body.
export function draftToPayload(
  draft: EditVmDraft,
  baseline?: EditVmDraft,
): Record<string, unknown> {
  const bootDeviceList = [draft.firstBootDevice, draft.secondBootDevice].filter(Boolean)

  const payload: Record<string, unknown> = {
    name: draft.name,
    description: draft.description,
    comment: draft.comment,
    os: {
      ...(draft.osType ? { type: draft.osType } : {}),
      boot: { devices: { device: bootDeviceList } },
    },
    type: draft.optimizedFor,
    stateless: draft.stateless,
    delete_protected: draft.deleteProtected,
    memory: draft.memoryMb * MiB,
    memory_policy: {
      max: draft.maxMemoryMb * MiB,
      guaranteed: draft.guaranteedMemoryMb * MiB,
    },
    cpu: {
      topology: {
        sockets: draft.sockets,
        cores: draft.coresPerSocket,
        threads: draft.threadsPerCore,
      },
    },
    high_availability: { enabled: draft.haEnabled, priority: draft.haPriority },
    display: {
      monitors: draft.monitors,
      ...(draft.disconnectAction ? { disconnect_action: draft.disconnectAction } : {}),
    },
    usb: { enabled: draft.usbEnabled },
    bios: { boot_menu: { enabled: draft.bootMenuEnabled } },
  }

  if (draft.clusterId) payload.cluster = { id: draft.clusterId }

  if (baseline) applyChangedSections(payload, draft, baseline)

  return payload
}

// The subset of draft fields whose change only takes effect after a reboot
// (webadmin's next-run matrix, kept conservative). When a running VM's edit
// touches any of these the modal offers the Next-Run dialog. Hot-pluggable
// fields — name/description/comment, Memory Size, HA, CPU shares, ballooning,
// placement/migration — are deliberately absent, so editing only those saves
// straight through even on a running VM.
const NEXT_RUN_KEYS: (keyof EditVmDraft)[] = [
  'osType',
  'clusterId',
  'optimizedFor',
  'maxMemoryMb',
  'guaranteedMemoryMb',
  'sockets',
  'coresPerSocket',
  'threadsPerCore',
  'monitors',
  'usbEnabled',
  'disconnectAction',
  // Console depth — every graphics/console device change lands on next start.
  'graphicsProtocol',
  'vncKeyboardLayout',
  'smartcardEnabled',
  'soundcardEnabled',
  'serialConsoleEnabled',
  'firstBootDevice',
  'secondBootDevice',
  'bootMenuEnabled',
  // Boot depth — a custom kernel/initrd/cmdline only applies on the next boot.
  'kernelPath',
  'initrdPath',
  'kernelParams',
  // HA depth — a VM lease change is applied on next run for a running VM.
  'leaseStorageDomainId',
  // System depth — clock time zone + SMBIOS serial number are boot-time values.
  'hardwareClockTimezone',
  'serialNumberPolicy',
  'customSerialNumber',
  // General/System depth — chipset, pause-on-start and the machine/CPU-model
  // overrides all bind at boot.
  'biosType',
  'startPaused',
  'customEmulatedMachine',
  'customCpuModel',
  // Console depth — SSO + the SPICE channel toggles are device config.
  'ssoEnabled',
  'spiceFileTransfer',
  'spiceCopyPaste',
  // Console/System depth: the engine edits the video device and the custom
  // compatibility version on a Down VM only (VmBase @EditableVmField(onStatuses
  // = VMStatus.Down)). Strict user checking and the shutdown delay are hot.
  'videoType',
  'customCompatibilityVersion',
  // Host/HA depth — migration tuning + resume behavior; conservative next-run
  // (the engine hot-applies some of these, but offering the dialog is safe).
  'vmMigrationPolicyId',
  'migrationDowntimeEnabled',
  'migrationDowntime',
  'migrationAutoConverge',
  'migrationCompressed',
  'migrationEncrypted',
  'parallelMigrationsPolicy',
  'customParallelMigrations',
  'storageErrorResumeBehaviour',
  // HA depth: the watchdog is a device; its add/update/remove commands only
  // write the vm_device table and the engine marks the device editable on
  // status Down only (VmManagementParametersBase @EditableDeviceOnVmStatusField),
  // so a running VM picks the change up on its next start.
  'watchdogModel',
  'watchdogAction',
  // Resource Allocation depth: the TPM is a device the engine marks editable
  // on status Down only (VmManagementParametersBase.tpmEnabled carries
  // @EditableDeviceOnVmStatusField with the default statuses), so on a running
  // VM the change is staged for the next start.
  'tpmEnabled',
  // Resource Allocation depth — queue counts bind to devices at boot.
  'multiQueuesEnabled',
  'virtioScsiMultiQueuesEnabled',
  'virtioScsiMultiQueues',
  'hostPassthroughCpu',
  // Host depth: the engine marks both CPU pinning fields editable on status
  // Down only (VmBase @EditableVmField(onStatuses = VMStatus.Down)).
  'cpuPinningPolicy',
  'cpuPinning',
  'virtioScsiEnabled',
  'ioThreads',
  'cpuProfileId',
  'initialRunEnabled',
  'cloudInitHostname',
  'cloudInitUserName',
  'cloudInitPassword',
  'cloudInitSshKeys',
  'cloudInitRegenerateSsh',
  'cloudInitDnsServers',
  'cloudInitDnsSearch',
  'cloudInitTimezone',
  'cloudInitCustomScript',
  'sysprepDomain',
  'sysprepTimezone',
  'sysprepAdminPassword',
  'sysprepCustomScript',
  'rngEnabled',
  'rngSource',
  'rngBytes',
  'rngPeriod',
]

// Does the pending edit contain any reboot-required change vs the loaded
// baseline? Drives whether the modal shows the Next-Run dialog on a running VM.
// The two array-valued fields (cloud-init NICs, custom properties) compare
// structurally.
export function editRequiresRestart(draft: EditVmDraft, baseline: EditVmDraft): boolean {
  return (
    NEXT_RUN_KEYS.some((key) => draft[key] !== baseline[key]) ||
    changed(draft.cloudInitNics, baseline.cloudInitNics) ||
    changed(normalizedCustomProperties(draft), normalizedCustomProperties(baseline))
  )
}

// The VM is "not powered off" — the Next-Run dialog only matters then, since a
// down VM applies every change on its next start regardless.
export function vmIsRunning(status: string | undefined): boolean {
  const kind = statusKind(status)
  return kind === 'running' || kind === 'paused' || kind === 'transitional'
}

// Migration mode → placement_policy.affinity. Webadmin's three choices; labels
// resolve per-locale at the render site (HostSection) via the labelId.
export const MIGRATION_MODE_OPTIONS: { value: string; labelId: MessageId }[] = [
  { value: 'migratable', labelId: 'vm.edit.host.migrationMode.migratable' },
  { value: 'user_migratable', labelId: 'vm.edit.host.migrationMode.userMigratable' },
  { value: 'pinned', labelId: 'vm.edit.host.migrationMode.pinned' },
]

// RNG entropy sources — webadmin's two live options (the deprecated RANDOM
// source was retired in 4.1; urandom is the default). Labels resolve per-locale
// at the render site (RngSection) via the labelId.
export const RNG_SOURCE_OPTIONS: { value: string; labelId: MessageId }[] = [
  { value: 'urandom', labelId: 'vm.edit.rng.source.urandom' },
  { value: 'hwrng', labelId: 'vm.edit.rng.source.hwrng' },
]

// Chipset/firmware choices for a VM (api-model types/BiosType) — unlike the
// cluster form, cluster_default is offered and is the usual value. Labels
// resolve per-locale at the render site (GeneralSection) via the labelId.
export const VM_BIOS_TYPE_OPTIONS: { value: string; labelId: MessageId }[] = [
  { value: 'cluster_default', labelId: 'vm.edit.general.bios.clusterDefault' },
  { value: 'i440fx_sea_bios', labelId: 'clusterForm.bios.i440fx' },
  { value: 'q35_sea_bios', labelId: 'clusterForm.bios.q35SeaBios' },
  { value: 'q35_ovmf', labelId: 'clusterForm.bios.q35Ovmf' },
  { value: 'q35_secure_boot', labelId: 'clusterForm.bios.q35SecureBoot' },
]

// Resume behavior after a storage-error pause (api-model
// types/VmStorageErrorResumeBehaviour). auto_resume is the engine default.
export const STORAGE_ERROR_RESUME_OPTIONS: { value: string; labelId: MessageId }[] = [
  { value: 'auto_resume', labelId: 'vm.edit.ha.resume.autoResume' },
  { value: 'leave_paused', labelId: 'vm.edit.ha.resume.leavePaused' },
  { value: 'kill', labelId: 'vm.edit.ha.resume.kill' },
]

// api-model types/InheritableBoolean for the per-VM migration toggles —
// 'inherit' follows the cluster's setting.
export const INHERITABLE_BOOLEAN_OPTIONS: { value: string; labelId: MessageId }[] = [
  { value: 'inherit', labelId: 'vm.edit.host.inherit' },
  { value: 'true', labelId: 'vm.edit.host.inheritable.on' },
  { value: 'false', labelId: 'vm.edit.host.inheritable.off' },
]

// api-model types/ParallelMigrationsPolicy (4.7+) at the VM level — 'inherit'
// follows the cluster; 'custom' reveals the connection-count input (2..255).
export const VM_PARALLEL_MIGRATION_OPTIONS: { value: string; labelId: MessageId }[] = [
  { value: 'inherit', labelId: 'vm.edit.host.inherit' },
  { value: 'disabled', labelId: 'vm.edit.host.parallel.disabled' },
  { value: 'auto', labelId: 'vm.edit.host.parallel.auto' },
  { value: 'auto_parallel', labelId: 'vm.edit.host.parallel.autoParallel' },
  { value: 'custom', labelId: 'vm.edit.host.parallel.custom' },
]

// CPU shares presets (webadmin buckets); anything else is "Custom" and edited as
// a raw integer. CPU_SHARES_CUSTOM marks the Custom select option (never sent).
export const CPU_SHARES_CUSTOM = -1
export const CPU_SHARES_PRESETS: { value: number; labelId: MessageId }[] = [
  { value: 0, labelId: 'vm.edit.resources.cpuShares.disabled' },
  { value: 512, labelId: 'vm.edit.resources.cpuShares.low' },
  { value: 1024, labelId: 'vm.edit.resources.cpuShares.medium' },
  { value: 2048, labelId: 'vm.edit.resources.cpuShares.high' },
]

// Is a stored CPU-shares value one of the presets (so the select shows it) or a
// custom integer (so the Custom option + number input take over)?
export function isCpuSharesPreset(shares: number): boolean {
  return CPU_SHARES_PRESETS.some((preset) => preset.value === shares)
}

// ── Memory GiB display layer + reactive derivation ────────────────────────────
// The draft stays in integer MiB (the engine granularity); the System section
// only VIEWS/EDITS it in GiB. These are pure conversions so the component file
// stays component-only (no Fast-refresh export warnings) and the math is unit-
// tested here.

// MiB → GiB display string. Renders an integer when exact (4096 → "4") and up to
// three decimals otherwise (1536 → "1.5", 3333 → "3.255"), stripping trailing
// zeros so the field never shows float noise. Three decimals resolves to ~1 MiB
// granularity around the 1 GiB range.
export function mibToGib(mib: number): string {
  if (!Number.isFinite(mib)) return '0'
  return String(Number((mib / MIB_PER_GIB).toFixed(3)))
}

// GiB edit string → integer MiB. Empty collapses to 0 (keeps the input
// controlled, mirroring the old setNumber convention) and a non-numeric string
// is treated as 0; otherwise round to the nearest MiB — the draft/engine quantum
// — so 1.5 GiB → 1536 MiB exactly and 1.1 GiB → 1126 MiB.
export function gibToMib(value: string): number {
  if (value === '') return 0
  const gib = Number(value)
  if (!Number.isFinite(gib)) return 0
  return Math.round(gib * MIB_PER_GIB)
}

// Webadmin's VM-name validation (UnitVmModel/CloneVmModel.validate):
// NotEmptyValidation + LengthValidation(64, getMaxVmNameLength) +
// I18NNameValidation — unicode letters, digits, '-', '_' and '.', no spaces.
// Shared by the Edit VM General section and the Clone VM dialog so both mark
// the field invalid inline instead of bouncing a raw engine fault.
//
// i18n: this deliberately returns an English string, NOT a MessageId. Several
// consumers outside this feature dir render the return value directly as text
// (CloneVmModal, TemplateFormModal, instanceTypeDraft's re-export), so returning
// an id here would surface a raw id to those users. Left English for backward
// compatibility until those call sites move to a MessageId contract in one pass.
export const MAX_VM_NAME_LENGTH = 64
const VM_NAME_PATTERN = /^[\p{L}\p{Nd}_.-]+$/u

export function vmNameError(name: string): string | undefined {
  if (name.trim() === '') return 'Name is required'
  if (name.length > MAX_VM_NAME_LENGTH) {
    return `Name must be ${MAX_VM_NAME_LENGTH} characters or fewer`
  }
  if (!VM_NAME_PATTERN.test(name)) {
    return "Name may contain only letters, digits, '-', '_' and '.' — no spaces"
  }
  return undefined
}

// "Optimized for" (vm.type) — webadmin's three profiles. Shared so the General
// section's select and any label lookup stay in sync. Each option carries both
// a plain `label` (kept for out-of-dir consumers like TemplateFormModal that
// render it directly) and a `labelId` the Edit VM sections resolve via t().
export const OPTIMIZED_FOR_OPTIONS: { value: string; label: string; labelId: MessageId }[] = [
  { value: 'desktop', label: 'Desktop', labelId: 'vm.edit.optimizedFor.desktop' },
  { value: 'server', label: 'Server', labelId: 'vm.edit.optimizedFor.server' },
  {
    value: 'high_performance',
    label: 'High Performance',
    labelId: 'vm.edit.optimizedFor.highPerformance',
  },
]

// Boot device select options — a blank placeholder plus the three orderable
// devices the Boot Options section offers for first/second boot. Labels resolve
// per-locale at the render site (BootOptionsSection) via the labelId.
export const BOOT_DEVICE_OPTIONS: { value: string; labelId: MessageId }[] = [
  { value: '', labelId: 'vm.edit.boot.device.none' },
  { value: 'hd', labelId: 'vm.edit.boot.device.hd' },
  { value: 'cdrom', labelId: 'vm.edit.boot.device.cdrom' },
  { value: 'network', labelId: 'vm.edit.boot.device.network' },
]

// Console "disconnect action" options — a blank placeholder plus the engine's
// four console-disconnect behaviors. Labels resolve per-locale at the render
// site (ConsoleSection) via the labelId.
export const DISCONNECT_ACTION_OPTIONS: { value: string; labelId: MessageId }[] = [
  { value: '', labelId: 'vm.edit.console.disconnect.none' },
  { value: 'LOCK_SCREEN', labelId: 'vm.edit.console.disconnect.lock' },
  { value: 'LOGOUT', labelId: 'vm.edit.console.disconnect.logout' },
  { value: 'REBOOT', labelId: 'action.reboot' },
  { value: 'SHUTDOWN', labelId: 'vm.edit.console.disconnect.shutdown' },
]

// Watchdog models (api-model types/WatchdogModel). i6300esb is the PCI model
// for x86_64 and ppc64 guests; diag288 is the s390x facility (4.2+). The
// option list narrows by CPU architecture (watchdogModelOptions); model names
// are technical tokens rendered verbatim, only "No watchdog" is translatable.
export const WATCHDOG_MODELS: { value: string; architectures: string[] }[] = [
  { value: 'i6300esb', architectures: ['x86_64', 'ppc64'] },
  { value: 'diag288', architectures: ['s390x'] },
]

// The model values to offer for an architecture: the matching models, all of
// them when the architecture is unknown, plus the loaded value when it falls
// outside the list so the select stays controlled and an edit never silently
// rewrites it.
export function watchdogModelOptions(architecture: string | undefined, current: string): string[] {
  const arch = (architecture ?? '').toLowerCase()
  const matching = WATCHDOG_MODELS.filter(
    (model) => arch === '' || model.architectures.includes(arch),
  ).map((model) => model.value)
  const models = matching.length > 0 ? matching : WATCHDOG_MODELS.map((model) => model.value)
  return current !== '' && !models.includes(current) ? [current, ...models] : models
}

// Watchdog actions (api-model types/WatchdogAction), in webadmin's order.
// Labels resolve at render (t(option.labelId)); the field copy itself (label,
// help, "No watchdog") is the vm.edit.ha.watchdog* / fieldHelp.vm.watchdog*
// ids, shared by the Edit VM HA tab and the New VM wizard.
export const WATCHDOG_ACTION_OPTIONS: { value: string; labelId: MessageId }[] = [
  { value: 'none', labelId: 'vm.edit.ha.watchdogAction.none' },
  { value: 'reset', labelId: 'vm.edit.ha.watchdogAction.reset' },
  { value: 'poweroff', labelId: 'vm.edit.ha.watchdogAction.poweroff' },
  { value: 'pause', labelId: 'vm.edit.ha.watchdogAction.pause' },
  { value: 'dump', labelId: 'vm.edit.ha.watchdogAction.dump' },
]

// Graphics protocol options — SPICE/VNC map to display.type; Headless removes
// the graphics device (webadmin's IsHeadlessModeEnabled). SPICE/VNC are product
// tokens kept verbatim (a plain `label`); only "Headless mode" is translatable,
// so it carries a `labelId` the Console section resolves via t().
export const GRAPHICS_PROTOCOL_OPTIONS: {
  value: string
  label?: string
  labelId?: MessageId
}[] = [
  { value: 'spice', label: 'SPICE' },
  { value: 'vnc', label: 'VNC' },
  { value: 'headless', labelId: 'vm.edit.console.headless' },
]

// VNC keyboard-layout codes the Console section offers (the QEMU/libvirt keymap
// set webadmin's VncKeyMapType exposes). '' (engine default) is prepended by the
// section, and a loaded value outside this list is folded in there so the select
// stays controlled.
export const VNC_KEYBOARD_LAYOUTS: string[] = [
  'ar',
  'de',
  'de-ch',
  'en-gb',
  'en-us',
  'es',
  'fi',
  'fr',
  'fr-be',
  'fr-ca',
  'fr-ch',
  'hr',
  'hu',
  'is',
  'it',
  'ja',
  'lt',
  'lv',
  'mk',
  'nl',
  'no',
  'pl',
  'pt',
  'pt-br',
  'ru',
  'sl',
  'sv',
  'th',
  'tr',
]

// Curated hardware-clock time zones (time_zone.name). A representative set is
// enough — webadmin loads the full engine list asynchronously; the System
// section prepends the engine-default ('') option and folds in any loaded value
// not present here so the select stays controlled.
export const HARDWARE_CLOCK_TIMEZONES: string[] = [
  'Etc/GMT',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Sao_Paulo',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Paris',
  'Europe/Madrid',
  'Europe/Moscow',
  'Asia/Jerusalem',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Shanghai',
  'Asia/Tokyo',
  'Asia/Seoul',
  'Australia/Sydney',
]

// Custom compatibility versions the System section offers: the engine's
// Version.ALL (4.2-4.8, ovirt-engine compat Version). Webadmin narrows it to
// the data center's supported versions (getDataCenterVersions); this list is
// static, so the engine validates the pick (documented divergence). '' (the
// cluster's level) is prepended by the section, and a loaded value outside
// the list is folded in there.
export const CUSTOM_COMPATIBILITY_VERSIONS: string[] = [
  '4.8',
  '4.7',
  '4.6',
  '4.5',
  '4.4',
  '4.3',
  '4.2',
]

// Bochs needs UEFI firmware (webadmin's getSupportedDisplayTypes). False only
// when the chipset is known to be BIOS; cluster default could be either.
export function bochsAllowed(biosType: string): boolean {
  return !biosType.endsWith('_sea_bios')
}

// Serial-number policy options — '' (cluster default → policy 'none' on the
// wire) plus the three api-model SerialNumberPolicy values the System section
// offers. Custom reveals the free-text serial input. Labels resolve per-locale
// at the render site (SystemSection) via the labelId.
export const SERIAL_NUMBER_POLICY_OPTIONS: { value: string; labelId: MessageId }[] = [
  { value: '', labelId: 'vm.edit.system.serialPolicy.default' },
  { value: 'host', labelId: 'vm.edit.system.serialPolicy.host' },
  { value: 'vm', labelId: 'vm.edit.system.serialPolicy.vm' },
  { value: 'custom', labelId: 'vm.edit.system.serialPolicy.custom' },
]
