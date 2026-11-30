import { useCallback, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Alert,
  AlertActionLink,
  Button,
  Checkbox,
  Form,
  FormGroup,
  FormHelperText,
  FormSelect,
  FormSelectOption,
  HelperText,
  HelperTextItem,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  Skeleton,
  Switch,
  TextInput,
} from '@patternfly/react-core'
import { getDataCenter, listDataCenterQuotas } from '../../api/resources/datacenters'
import { getTemplate } from '../../api/resources/templates'
import { pinnedHostNodeIndices } from '../../api/resources/vmNuma'
import type { VmPool } from '../../api/schemas/pool'
import { useCapabilities } from '../../auth/capabilities'
import { useT } from '../../i18n/useT'
import { BootOptionsSection } from '../edit-vm/BootOptionsSection'
import { ConsoleSection } from '../edit-vm/ConsoleSection'
import { clusterSupportsDedicated, cpuPinningDraftError } from '../edit-vm/cpuPinning'
import { CustomPropertiesSection } from '../edit-vm/CustomPropertiesSection'
import { HostSection } from '../edit-vm/HostSection'
import { InitialRunSection } from '../edit-vm/InitialRunSection'
import { NumaNodesView } from '../edit-vm/PinningFields'
import { ResourceAllocationSection } from '../edit-vm/ResourceAllocationSection'
import { RngSection } from '../edit-vm/RngSection'
import { SystemSection } from '../edit-vm/SystemSection'
import {
  effectiveTpmEnabled,
  isWindowsOsType,
  tpmAvailability,
  tpmLevelWarning,
  type TpmAvailability,
} from '../edit-vm/editVmDraft'
import {
  BiosTypeField,
  DeleteProtectionField,
  OperatingSystemField,
  OptimizedForField,
} from '../edit-vm/VmGeneralFields'
import {
  vmMemoryError,
  type AllContentState,
  type TpmFields,
  type VmBaseDepthDraft,
  type VmBaseDraft,
} from '../edit-vm/vmBaseDraft'
import { useCpuProfileOptions } from '../edit-vm/vmBaseQueries'
import { FieldHelp } from '../forms/FieldHelp'
import { ModalVerticalTabs, type ModalTabSection } from '../forms/ModalVerticalTabs'
import { OptionsHelper, OptionsSelect } from '../forms/OptionsSelect'
import { draftChanged, useDraftLifecycle } from '../forms/useDraftLifecycle'
import { dataCenterKeys } from '../../hooks/useAdminResources'
import { usePoolAllContent, useTemplateAllContentDevices } from '../../hooks/useAllContent'
import {
  templateKeys,
  useClusters,
  useOperatingSystems,
  useTemplates,
} from '../../hooks/useCatalog'
import { useInstanceTypes } from '../../hooks/useCatalogPages'
import { useHosts } from '../../hooks/useHosts'
import { useCreatePool, useUpdatePool } from '../../hooks/usePoolMutations'
import { useVmNumaNodes } from '../../hooks/useVmNumaNodes'
import {
  blankDraft,
  dataCenterEnforcesQuota,
  LATEST_TEMPLATE_VERSION,
  newPoolPayload,
  poolAllContentFields,
  POOL_TYPES,
  poolEditPayload,
  poolToDraft,
  poolVmBaseDraft,
  poolVmView,
  spiceProxyError,
  templateVersionChanged,
  templateVersionFields,
  templateVersionNumber,
  templateVersions,
  templateVersionValue,
  visibleTemplates,
  withInstanceType,
  type PoolDraft,
  type PoolVmGeneralFields,
  type PoolVmSeed,
} from './poolDraft'
import { PoolStorageAllocation } from './PoolStorageAllocation'
import './PoolFormModal.css'

// Element-id namespace of the shared sections inside this dialog.
const SECTION_ID_PREFIX = 'pool-form'

const noChange = () => {}

// The edit view's TPM toggle is display-only (inside the read-only fieldset).
const TPM_READ_ONLY: TpmAvailability = { state: 'editable' }

// A VM tab in edit mode: the engine ignores the VM configuration on PUT
// /vmpools/{id}, so the section is shown for reference only. A disabled
// fieldset disables every control inside it natively, so the shared section
// needs no read-only mode of its own (PoolFormModal.css gives the PF form
// controls their disabled look).
function ReadOnlyVmTab({ note, children }: { note: string; children: ReactNode }) {
  return (
    <>
      <Alert
        variant="info"
        isInline
        isPlain
        title={note}
        style={{ marginBottom: 'var(--pf-t--global--spacer--md)' }}
      />
      <fieldset disabled className="pool-form__read-only">
        {children}
      </fieldset>
    </>
  )
}

// The Create/Edit pool modal. With `pool` it edits that pool (PUT
// /vmpools/{id}); without it it creates one (POST /vmpools).
//
// The tab set follows webadmin's pool dialog (PoolNewPopupWidget over
// UnitVmModel), as far as the pool REST model carries it: General is the
// pool's own; System, Initial Run, Console, Host (admin only, like Edit VM:
// the host list is an admin read), Resource Allocation, Boot Options, Random
// Generator and Custom Properties are the shared Edit VM sections (contract in
// edit-vm/vmBaseDraft.ts). Webadmin hides High Availability for pools, and the
// pool add drops an icon upload, so neither tab is offered. See poolDraft.ts
// for what the engine reads.
//
// Create: picking a template seeds every VM tab from it and keeps that seed as
// the BASELINE; the POST carries only what moved from it, as the `vm`
// sub-element. Edit: the pool's own fields are diffed the same way; the VM
// tabs show the pool's VM configuration read-only (the engine does not read it
// on PUT, and webadmin's Edit Pool disables those tabs too).
//
// Two General fields stay editable in edit, as in webadmin's Edit Pool
// (PoolEditPopupWidget.enableEditPoolFields): the template version (create
// picks it too, a specific version or "latest") and Sealed, which rides both
// the POST and the PUT as the ?seal URL flag.
//
// Serial console, sound card, VirtIO-SCSI, the RNG device and the TPM are not
// on a plain read (the engine fills them on an all_content read only), so create folds in
// the template's all_content read, as in the template dialog, and edit reads
// the pool with all_content, whose `vm` carries them.
//
// One Console field is the pool's own and stays editable in edit: the SPICE
// proxy override (pool-level display.proxy, which PUT reads too).
export function PoolFormModal({
  pool,
  isOpen,
  onClose,
}: {
  pool?: VmPool
  isOpen: boolean
  onClose: () => void
}) {
  const t = useT()
  const isEdit = pool !== undefined
  const { isAdmin } = useCapabilities()
  const [baseline, setBaseline] = useState<PoolDraft>(() =>
    pool ? poolToDraft(pool) : blankDraft(),
  )
  const [draft, setDraft] = useState<PoolDraft>(baseline)
  // Re-seed when the modal is pointed at a different pool (or flips between
  // create and edit), and every time it opens: the pages keep it mounted while
  // closed, so without this a cancelled draft (with its overrides in the other
  // tabs) would come back on the next New pool. Tracking what we last seeded
  // from and resetting during render keeps the draft in sync without an extra
  // commit/flicker.
  const [seededId, setSeededId] = useState(pool?.id)
  // The template the VM tabs were last seeded from (create mode), and the
  // template whose all_content device flags were last folded in.
  const [seededTemplateId, setSeededTemplateId] = useState('')
  const [devicesSeededFor, setDevicesSeededFor] = useState('')
  // Closing a dirty draft asks first. A create re-baselines on the template
  // pick, so its draft is dirty against the blank form instead. Edit shows the
  // pool VM's configuration from its own read, outside the draft.
  const lifecycle = useDraftLifecycle({
    isOpen,
    isDirty: draftChanged(draft, pool ? baseline : blankDraft()),
    onClose,
    labelId: 'pool-form-title',
  })
  if (seededId !== pool?.id || lifecycle.opened) {
    setSeededId(pool?.id)
    const seeded = pool ? poolToDraft(pool) : blankDraft()
    setBaseline(seeded)
    setDraft(seeded)
    setSeededTemplateId('')
    setDevicesSeededFor('')
  }

  const patch = useCallback((changes: Partial<PoolDraft>) => {
    setDraft((current) => ({ ...current, ...changes }))
  }, [])
  const set = <K extends keyof PoolDraft>(key: K, value: PoolDraft[K]) => {
    patch({ [key]: value } as Partial<PoolDraft>)
  }

  // Shared catalog hooks, not private reads: the unsearched list entries are
  // the same cache entries ClustersPage / the inventory views observe, and a
  // shared key demands an identical queryFn — a bare listTemplates() here
  // used to overwrite the follow=tags payload those views rely on (template
  // folders blanked until the next poll). Deferred until the picker shows.
  // Edit reads the template list too, for the version picker's chain, when
  // the pool read names its template version (a pool with VMs).
  const pickersEnabled = isOpen && !isEdit
  // Clusters also feed the edit view: the pool's cluster names its data
  // center, whose quota mode decides whether the Quota row shows, and gives
  // the Host tab its compatibility level.
  const clusters = useClusters('', { enabled: isOpen })
  const editVersionId = isEdit ? baseline.templateVersionId : ''
  const templates = useTemplates('', {
    enabled: pickersEnabled || (isOpen && editVersionId !== ''),
  })
  const operatingSystems = useOperatingSystems({ enabled: isOpen })
  const instanceTypes = useInstanceTypes('', { enabled: isOpen })

  // Quota: shown only when the pool's data center enforces quota (audit or
  // enforced), as webadmin does. Same keys and queryFns as the data center
  // detail page.
  const dataCenterId =
    clusters.data?.find((cluster) => cluster.id === draft.clusterId)?.data_center?.id ?? ''
  const dataCenter = useQuery({
    queryKey: dataCenterKeys.detail(dataCenterId),
    queryFn: () => getDataCenter(dataCenterId),
    enabled: isOpen && dataCenterId !== '',
  })
  const quotaShown = dataCenterEnforcesQuota(dataCenter.data?.quota_mode)
  const quotas = useQuery({
    queryKey: dataCenterKeys.quotas(dataCenterId),
    queryFn: () => listDataCenterQuotas(dataCenterId),
    enabled: isOpen && quotaShown,
  })

  // The template version the pool is built from: the version picker's choice
  // (create) or the pool read's (edit).
  const versionId = draft.templateVersionId

  // ── Create: the picked template version's full read seeds the VM tabs.
  // Same key and queryFn as the template detail page (useTemplate). Edit reads
  // it too, for the name alone: the pool read links its template by id only.
  const template = useQuery({
    queryKey: templateKeys.detail(versionId),
    queryFn: () => getTemplate(versionId),
    enabled: isOpen && versionId !== '',
  })
  if (
    !isEdit &&
    template.isSuccess &&
    template.data.id === versionId &&
    seededTemplateId !== versionId
  ) {
    // Picking (another) template or version re-seeds every VM tab from it, as
    // webadmin does; the pool's own fields (General) are kept. The device
    // flags go back to "not loaded" until that version's all_content read is
    // folded in below. A chosen instance type stays chosen and its hardware
    // goes back over the new seed.
    setSeededTemplateId(versionId)
    setDevicesSeededFor('')
    const seed = {
      ...draft,
      ...poolVmBaseDraft(template.data, template.data.large_icon?.id ?? ''),
    }
    const instanceType = instanceTypes.data?.find((item) => item.id === draft.instanceTypeId)
    const next = instanceType
      ? withInstanceType(seed, seed, instanceType.id, instanceType)
      : { draft: { ...seed, instanceTypeId: '' }, baseline: { ...seed, instanceTypeId: '' } }
    setBaseline(next.baseline)
    setDraft(next.draft)
  }
  const templateSeeded = !isEdit && versionId !== '' && seededTemplateId === versionId
  const editTemplateName =
    pool?.template?.name ??
    (template.data?.id === draft.templateId ? template.data.name : undefined) ??
    (draft.templateId || '—')

  // Choosing an instance type refills the fields it sets from it (draft and
  // baseline: see withInstanceType); Custom ('') puts the template's values
  // back in the baseline and keeps what the draft shows.
  const chooseInstanceType = (instanceTypeId: string) => {
    const source =
      instanceTypeId === ''
        ? template.data
        : instanceTypes.data?.find((item) => item.id === instanceTypeId)
    if (source === undefined) return
    const next = withInstanceType(draft, baseline, instanceTypeId, source)
    setBaseline(next.baseline)
    setDraft(next.draft)
  }

  // The template's serial console, sound card, VirtIO-SCSI, RNG device and
  // TPM, folded into BOTH draft and baseline once the tabs are seeded. The
  // seed waits out a
  // fetch in flight. A failed read leaves the switches disabled and their keys
  // out of the POST, so the engine takes the devices from the template.
  const templateDevices = useTemplateAllContentDevices(versionId, pickersEnabled)
  if (
    templateSeeded &&
    templateDevices.isSuccess &&
    !templateDevices.isFetching &&
    devicesSeededFor !== versionId
  ) {
    setDevicesSeededFor(versionId)
    const fields = poolAllContentFields(templateDevices.data)
    setBaseline((current) => ({ ...current, ...fields }))
    setDraft((current) => ({ ...current, ...fields }))
  }

  // ── Edit: the pool's VM configuration (what new members get) from the
  // pool's own all_content read, device flags included, shown read-only. Only
  // a pool whose read carries `vm` has one: an empty pool shows General alone.
  const poolHasVm = isEdit && pool.vm !== undefined
  const poolRead = usePoolAllContent(isEdit ? pool.id : '', isOpen && poolHasVm)
  const poolVm = poolHasVm ? poolRead.data?.vm : undefined
  const vmView: PoolVmSeed | undefined = poolVm ? poolVmView(poolVm) : undefined
  // The pool VM's virtual NUMA nodes, for the read-only Host tab (admin only,
  // like that tab). The pool read's `vm` is a member VM, so its id reads them.
  const poolVmId = poolVm?.id ?? ''
  const poolVmNuma = useVmNumaNodes(poolVmId, isOpen && poolVmId !== '' && isAdmin)

  // The device switches of the tabs on show. In edit they come with the
  // configuration itself, so they are loaded whenever the tabs are shown.
  const devicesLoaded = isEdit ? vmView !== undefined : draft.devicesLoaded
  const allContent: AllContentState = {
    loaded: devicesLoaded,
    failed: !isEdit && templateDevices.isError && !devicesLoaded,
  }

  // Section context: the pool's cluster feeds the CPU-profile list and the
  // memory over-commit derivation (create only; edit is a read-only view).
  const clusterId = draft.clusterId
  const chosenCluster = clusters.data?.find((cluster) => cluster.id === clusterId)
  const overcommitPercent = chosenCluster?.memory_policy?.over_commit?.percent
  const showVmTabs = templateSeeded || vmView !== undefined
  const cpuProfiles = useCpuProfileOptions(showVmTabs ? clusterId : '')
  // The Host tab's specific-host picker (admin only, see useHosts).
  const hosts = useHosts('', { enabled: isOpen && showVmTabs })
  // The guest OS decides cloud-init vs sysprep on Initial Run: the General OS
  // in create (seeded from the template), the pool's VM configuration in edit.
  const windows = isWindowsOsType(isEdit ? vmView?.osType : draft.osType)

  // ── Create: the TPM gate, as the New VM wizard derives it. The members take
  // the chipset and guest OS chosen in General (seeded from the template) and
  // the chosen cluster's level, default firmware and architecture. The POST
  // carries the gated value, and only when it differs from the template's
  // device.
  const templateRead = templateSeeded ? template.data : undefined
  const tpmGate = tpmAvailability({
    clusterVersion: chosenCluster?.version,
    architecture: chosenCluster?.cpu?.architecture ?? templateRead?.cpu?.architecture,
    biosType: draft.biosType,
    clusterBiosType: chosenCluster?.bios_type,
    osTpmSupport: operatingSystems.data?.find((os) => os.name === draft.osType)?.tpm_support,
  })
  const tpmLevelNotice =
    effectiveTpmEnabled(draft.tpmEnabled, tpmGate) && tpmLevelWarning(chosenCluster?.version)

  // ── Template version (webadmin's template-with-version field): the versions
  // in the chain of the picked template (create) or of the pool's version
  // (edit), newest first, behind a "latest" entry. Webadmin's
  // NewPoolModelBehavior offers "latest" only while Stateful is off; a pool
  // that already uses it keeps it on offer.
  const chainAnchor = isEdit ? editVersionId : draft.templateId
  const showVersionPicker = chainAnchor !== ''
  const versions =
    templates.data && chainAnchor !== '' ? templateVersions(templates.data, chainAnchor) : []
  const versionLabel = (version: (typeof versions)[number]) => {
    const number = templateVersionNumber(version)
    const name = version.version?.version_name
    return name
      ? t('poolForm.templateVersion.option', { name, number })
      : t('poolForm.templateVersion.numbered', { number })
  }
  const versionOptions: { value: string; label: string }[] = [
    ...(!draft.stateful || baseline.useLatestVersion
      ? [{ value: LATEST_TEMPLATE_VERSION, label: t('poolForm.templateVersion.latest') }]
      : []),
    ...versions.map((version) => ({ value: version.id, label: versionLabel(version) })),
  ]
  // The pool's own version stays selectable even when the list does not show
  // it, so the picker never reads as a different version than the pool's.
  if (isEdit && editVersionId !== '' && !versions.some((version) => version.id === editVersionId)) {
    versionOptions.push({ value: editVersionId, label: editVersionId })
  }
  const versionMoved = isEdit && templateVersionChanged(draft, baseline)

  // Sealed is unavailable for a Windows OS (webadmin's updateSeal), read from
  // the General OS (create, seeded from the template version) or the pool's
  // VM configuration (edit).
  const osType = isEdit ? vmView?.osType : draft.osType
  const sealUnavailable = isWindowsOsType(osType)
  const seal = draft.seal && !sealUnavailable

  const create = useCreatePool()
  const update = useUpdatePool()
  const pending = create.isPending || update.isPending

  const save = () => {
    if (isEdit) {
      const payload = poolEditPayload(draft, baseline)
      // nothing moved: there is nothing to send (Sealed alone changes nothing,
      // as it applies only to the VMs a save adds)
      if (Object.keys(payload).length === 0) {
        onClose()
        return
      }
      update.mutate({ id: pool.id, payload, opts: { seal } }, { onSuccess: () => onClose() })
    } else {
      create.mutate(
        {
          payload: newPoolPayload(draft, baseline, { tpmAvailability: tpmGate, windows }),
          opts: { seal },
        },
        { onSuccess: () => onClose() },
      )
    }
  }

  // Validation mirrors PoolModelBehaviorBase.validate. On create the size floor
  // is 1; on edit it is the pool's current size (grow-only). prestarted and
  // per-user cap are bounded by size. A non-numeric field reads as NaN and
  // trips its bound, keeping Save disabled until it parses.
  const sizeFloor = isEdit ? (pool.size ?? 1) : 1
  const size = Number(draft.size)
  const prestarted = Number(draft.prestartedVms)
  const maxUser = Number(draft.maxUserVms)
  const nameEmpty = draft.name.trim() === ''
  const clusterMissing = !isEdit && draft.clusterId === ''
  const templateMissing = !isEdit && draft.templateId === ''
  const sizeInvalid = !Number.isInteger(size) || size < sizeFloor
  const prestartedInvalid = !Number.isInteger(prestarted) || prestarted < 0 || prestarted > size
  const maxUserInvalid = !Number.isInteger(maxUser) || maxUser < 1 || maxUser > size
  // The VM tabs only validate in create; in edit they are a read-only view.
  const memoryInvalid = !isEdit && templateSeeded && vmMemoryError(draft) !== undefined
  // The SPICE proxy is a pool field: checked in both modes.
  const proxyError = spiceProxyError(draft, baseline)
  // Where the data center enforces quota, webadmin requires one
  // (NotEmptyQuotaValidation): one of that data center's quotas must be chosen.
  const quotaListed = (quotas.data ?? []).some((quota) => quota.id === draft.quotaId)
  const quotaInvalid = !isEdit && templateSeeded && quotaShown && !quotaListed
  // The Host tab renders the pinning error inline; admin only, like the tab.
  const pinningInvalid =
    !isEdit && templateSeeded && isAdmin && cpuPinningDraftError(draft) !== undefined
  const invalid =
    (!isEdit && (nameEmpty || clusterMissing || templateMissing || !templateSeeded)) ||
    sizeInvalid ||
    prestartedInvalid ||
    maxUserInvalid ||
    memoryInvalid ||
    proxyError !== undefined ||
    quotaInvalid ||
    pinningInvalid

  const title = isEdit ? t('poolForm.title.edit', { name: pool.name }) : t('poolForm.title.new')
  const currentType = POOL_TYPES.find((poolType) => poolType.value === draft.type)

  // The General-tab VM fields: editable from the template seed in create,
  // read-only from the pool VM in edit (PUT ignores `vm`). Until the OS list
  // has loaded, or when the seed's OS is not in it, the seed's OS stands in;
  // a template with no OS shows "Not set" (and sends nothing).
  const generalView: PoolVmGeneralFields | undefined = isEdit
    ? vmView
    : templateSeeded
      ? draft
      : undefined
  const generalOnChange = isEdit ? noChange : patch
  const osOptions = (() => {
    const list = operatingSystems.data ?? []
    const osType = generalView?.osType ?? ''
    if (osType === '') return [{ name: '', description: t('templateForm.osType.notSet') }, ...list]
    return list.some((os) => os.name === osType) ? list : [{ name: osType }, ...list]
  })()
  const quotaValue = (quotas.data ?? []).some((quota) => quota.id === generalView?.quotaId)
    ? (generalView?.quotaId ?? '')
    : ''
  const vmGeneralFields = generalView && (
    <fieldset
      disabled={isEdit}
      className={`pool-form__vm-fields${isEdit ? ' pool-form__read-only' : ''}`}
      data-testid="pool-form-vm-general"
    >
      <OperatingSystemField
        idPrefix={SECTION_ID_PREFIX}
        value={generalView.osType}
        onChange={(osType) => generalOnChange({ osType })}
        operatingSystems={osOptions}
      />
      {!isEdit && (
        <OptionsHelper query={operatingSystems} label={t('vmGeneral.term.operatingSystem')} />
      )}
      <BiosTypeField
        idPrefix={SECTION_ID_PREFIX}
        value={generalView.biosType}
        onChange={(biosType) => generalOnChange({ biosType })}
      />
      <OptimizedForField
        idPrefix={SECTION_ID_PREFIX}
        value={generalView.optimizedFor}
        onChange={(optimizedFor) => generalOnChange({ optimizedFor })}
      />
      <DeleteProtectionField
        idPrefix={SECTION_ID_PREFIX}
        value={generalView.deleteProtected}
        onChange={(deleteProtected) => generalOnChange({ deleteProtected })}
      />
      {quotaShown && (
        <FormGroup
          label={t('poolForm.quota')}
          isRequired={!isEdit}
          fieldId="pool-form-quota"
          labelHelp={<FieldHelp field={t('poolForm.quota')} content={t('fieldHelp.pool.quota')} />}
        >
          <OptionsSelect
            id="pool-form-quota"
            ariaLabel={t('poolForm.quota')}
            value={quotaValue}
            onChange={(quotaId) => generalOnChange({ quotaId })}
            query={quotas}
            placeholder={{ label: t('poolForm.quota.placeholder'), isDisabled: true }}
          >
            {(items) =>
              items.map((quota) => (
                <FormSelectOption key={quota.id} value={quota.id} label={quota.name} />
              ))
            }
          </OptionsSelect>
        </FormGroup>
      )}
      {isEdit && (
        <FormHelperText>
          <HelperText>
            <HelperTextItem>{t('poolForm.vmSettings.readOnly')}</HelperTextItem>
          </HelperText>
        </FormHelperText>
      )}
    </fieldset>
  )

  // The instance type picker heading the System tab. In edit it shows the
  // instance type the pool was created with, inside the read-only tab.
  const instanceTypePicker = (
    <Form
      onSubmit={(event) => event.preventDefault()}
      style={{ marginBottom: 'var(--pf-t--global--spacer--md)' }}
    >
      <FormGroup
        label={t('poolForm.instanceType')}
        fieldId="pool-form-instance-type"
        labelHelp={
          <FieldHelp
            field={t('poolForm.instanceType')}
            content={t('fieldHelp.pool.instanceType')}
          />
        }
      >
        <OptionsSelect
          id="pool-form-instance-type"
          ariaLabel={t('poolForm.instanceType')}
          value={draft.instanceTypeId}
          onChange={chooseInstanceType}
          query={instanceTypes}
          placeholder={{ label: t('poolForm.instanceType.custom') }}
        >
          {(items) => {
            // An instance type deleted since the pool was created still shows.
            const listed = items.some((item) => item.id === draft.instanceTypeId)
            return [
              ...(draft.instanceTypeId !== '' && !listed
                ? [{ id: draft.instanceTypeId, name: draft.instanceTypeId }]
                : []),
              ...items,
            ].map((item) => <FormSelectOption key={item.id} value={item.id} label={item.name} />)
          }}
        </OptionsSelect>
        {!isEdit && (
          <FormHelperText>
            <HelperText>
              <HelperTextItem>{t('poolForm.instanceType.hint')}</HelperTextItem>
            </HelperText>
          </FormHelperText>
        )}
      </FormGroup>
    </Form>
  )

  const general = (
    <Form onSubmit={(event) => event.preventDefault()}>
      <FormGroup label={t('common.field.name')} isRequired={!isEdit} fieldId="pool-name">
        {isEdit ? (
          <TextInput
            id="pool-name"
            aria-label={t('poolForm.aria.name')}
            value={draft.name}
            readOnlyVariant="default"
          />
        ) : (
          <TextInput
            id="pool-name"
            isRequired
            aria-label={t('poolForm.aria.name')}
            value={draft.name}
            onChange={(_event, value) => set('name', value)}
          />
        )}
      </FormGroup>

      <FormGroup label={t('common.field.cluster')} isRequired={!isEdit} fieldId="pool-cluster">
        {isEdit ? (
          <TextInput
            id="pool-cluster"
            aria-label={t('common.field.cluster')}
            value={pool.cluster?.name ?? pool.cluster?.id ?? '—'}
            readOnlyVariant="default"
          />
        ) : (
          <OptionsSelect
            id="pool-cluster"
            ariaLabel={t('common.field.cluster')}
            value={draft.clusterId}
            // A CPU profile and the pinned hosts belong to one cluster and a
            // quota to one data center: picks made under the previous cluster
            // go back to the template's.
            onChange={(value) =>
              patch({
                clusterId: value,
                cpuProfileId: baseline.cpuProfileId,
                quotaId: baseline.quotaId,
                startRunningOn: baseline.startRunningOn,
                placementHostIds: baseline.placementHostIds,
              })
            }
            query={clusters}
            placeholder={{ label: t('poolForm.cluster.placeholder'), isDisabled: true }}
          >
            {(items) =>
              items.map((cluster) => (
                <FormSelectOption
                  key={cluster.id}
                  value={cluster.id}
                  label={cluster.name ?? cluster.id}
                />
              ))
            }
          </OptionsSelect>
        )}
      </FormGroup>

      {/* In edit the pool read links its template by id only (absent on an
          empty pool), so the row shows the name from the template read, and
          the id until (or unless) that read lands. */}
      <FormGroup label={t('poolForm.template')} isRequired={!isEdit} fieldId="pool-template">
        {isEdit ? (
          <TextInput
            id="pool-template"
            aria-label={t('poolForm.template')}
            value={editTemplateName}
            readOnlyVariant="default"
          />
        ) : (
          <>
            <OptionsSelect
              id="pool-template"
              ariaLabel={t('poolForm.template')}
              value={draft.templateId}
              // A new template starts at its base version, webadmin's default
              // pick (computeNewTemplateWithVersionToSelect).
              onChange={(value) =>
                patch({ templateId: value, templateVersionId: value, useLatestVersion: false })
              }
              query={templates}
              placeholder={{ label: t('poolForm.template.placeholder'), isDisabled: true }}
            >
              {(items) =>
                visibleTemplates(items).map((item) => (
                  <FormSelectOption key={item.id} value={item.id} label={item.name ?? item.id} />
                ))
              }
            </OptionsSelect>
            <FormHelperText>
              <HelperText>
                <HelperTextItem>
                  {draft.templateId === ''
                    ? t('poolForm.template.hint')
                    : t('poolForm.template.overrideNote')}
                </HelperTextItem>
              </HelperText>
            </FormHelperText>
            {draft.templateId !== '' && !templateSeeded && !template.isError && (
              <Skeleton
                height="2.25rem"
                screenreaderText={t('poolForm.template.loading')}
                style={{ marginTop: 'var(--pf-t--global--spacer--sm)' }}
              />
            )}
            {template.isError && (
              <FormHelperText>
                <HelperText>
                  <HelperTextItem variant="error">
                    {t('poolForm.template.error')}{' '}
                    <Button variant="link" isInline onClick={() => void template.refetch()}>
                      {t('common.action.retry')}
                    </Button>
                  </HelperTextItem>
                </HelperText>
              </FormHelperText>
            )}
          </>
        )}
        {poolHasVm && poolRead.isPending && (
          <Skeleton
            height="2.25rem"
            screenreaderText={t('poolForm.vmSettings.loading')}
            style={{ marginTop: 'var(--pf-t--global--spacer--sm)' }}
          />
        )}
        {poolHasVm && poolRead.isError && (
          <FormHelperText>
            <HelperText>
              <HelperTextItem variant="error">
                {t('poolForm.vmSettings.error')}{' '}
                <Button variant="link" isInline onClick={() => void poolRead.refetch()}>
                  {t('common.action.retry')}
                </Button>
              </HelperTextItem>
            </HelperText>
          </FormHelperText>
        )}
      </FormGroup>

      {/* Editable in edit too (webadmin's enableEditPoolFields): PUT moves
          the pool's existing VMs to the picked version. */}
      {showVersionPicker && (
        <FormGroup
          label={t('poolForm.templateVersion')}
          isRequired={!isEdit}
          fieldId="pool-template-version"
          labelHelp={
            <FieldHelp
              field={t('poolForm.templateVersion')}
              content={t('fieldHelp.pool.templateVersion')}
            />
          }
        >
          <OptionsSelect
            id="pool-template-version"
            ariaLabel={t('poolForm.templateVersion')}
            value={templateVersionValue(draft)}
            onChange={(value) => patch(templateVersionFields(value, versions))}
            query={templates}
          >
            {() =>
              versionOptions.map((option) => (
                <FormSelectOption key={option.value} value={option.value} label={option.label} />
              ))
            }
          </OptionsSelect>
          {versionMoved && (
            <FormHelperText>
              <HelperText>
                <HelperTextItem variant="warning" data-testid="pool-form-version-moved">
                  {t('poolForm.templateVersion.moveNote')}
                </HelperTextItem>
              </HelperText>
            </FormHelperText>
          )}
        </FormGroup>
      )}

      {vmGeneralFields}

      <FormGroup label={t('common.field.description')} fieldId="pool-description">
        <TextInput
          id="pool-description"
          aria-label={t('poolForm.aria.description')}
          value={draft.description}
          onChange={(_event, value) => set('description', value)}
        />
      </FormGroup>

      <FormGroup label={t('common.field.comment')} fieldId="pool-comment">
        <TextInput
          id="pool-comment"
          aria-label={t('poolForm.aria.comment')}
          value={draft.comment}
          onChange={(_event, value) => set('comment', value)}
        />
      </FormGroup>

      <FormGroup
        label={t('common.field.type')}
        fieldId="pool-type"
        labelHelp={<FieldHelp field={t('common.field.type')} content={t('fieldHelp.pool.type')} />}
      >
        {isEdit ? (
          <TextInput
            id="pool-type"
            aria-label={t('poolForm.aria.type')}
            value={currentType ? t(currentType.labelId) : draft.type}
            readOnlyVariant="default"
          />
        ) : (
          <FormSelect
            id="pool-type"
            aria-label={t('poolForm.aria.type')}
            value={draft.type}
            onChange={(_event, value) => set('type', value)}
          >
            {POOL_TYPES.map((poolType) => (
              <FormSelectOption
                key={poolType.value}
                value={poolType.value}
                label={t(poolType.labelId)}
              />
            ))}
          </FormSelect>
        )}
      </FormGroup>

      {/* Stateful is immutable after create (UpdateVmPoolCommand rejects a
          change: VM_POOL_CANNOT_CHANGE_POOL_STATEFUL_OPTION), so it edits as
          a Switch on create and shows read-only in edit — same posture as
          name/cluster/type above. */}
      <FormGroup
        label={t('poolForm.stateful')}
        fieldId="pool-stateful"
        labelHelp={
          <FieldHelp field={t('poolForm.stateful')} content={t('fieldHelp.pool.stateful')} />
        }
      >
        {isEdit ? (
          <TextInput
            id="pool-stateful"
            aria-label={t('poolForm.stateful')}
            value={draft.stateful ? t('common.yes') : t('common.no')}
            readOnlyVariant="default"
          />
        ) : (
          <Switch
            id="pool-stateful"
            label={t('poolForm.stateful.switchLabel')}
            aria-label={t('poolForm.stateful')}
            isChecked={draft.stateful}
            // a stateful pool is not offered "latest": fall back to the
            // version it resolved to
            onChange={(_event, checked) =>
              patch(
                checked && draft.useLatestVersion
                  ? { stateful: checked, useLatestVersion: false }
                  : { stateful: checked },
              )
            }
          />
        )}
      </FormGroup>

      {/* Sealed is not stored on the pool: it rides each POST/PUT as the
          ?seal URL flag (setupSealing), and the engine seals only the VMs
          that request adds, so it starts off on every open. */}
      <FormGroup
        label={t('poolForm.seal')}
        fieldId="pool-seal"
        labelHelp={<FieldHelp field={t('poolForm.seal')} content={t('fieldHelp.pool.seal')} />}
      >
        <Checkbox
          id="pool-seal"
          label={t('poolForm.seal.checkboxLabel')}
          isChecked={seal}
          isDisabled={sealUnavailable}
          onChange={(_event, checked) => set('seal', checked)}
        />
        {(sealUnavailable || isEdit) && (
          <FormHelperText>
            <HelperText>
              <HelperTextItem>
                {sealUnavailable ? t('poolForm.seal.windows') : t('poolForm.seal.editNote')}
              </HelperTextItem>
            </HelperText>
          </FormHelperText>
        )}
      </FormGroup>

      <FormGroup
        label={t('poolForm.size')}
        isRequired
        fieldId="pool-size"
        labelHelp={<FieldHelp field={t('poolForm.size')} content={t('fieldHelp.pool.size')} />}
      >
        <TextInput
          id="pool-size"
          type="number"
          min={sizeFloor}
          isRequired
          aria-label={t('poolForm.size')}
          value={draft.size}
          validated={sizeInvalid ? 'error' : 'default'}
          onChange={(_event, value) => set('size', value)}
        />
      </FormGroup>

      <FormGroup
        label={t('poolForm.prestarted')}
        fieldId="pool-prestarted"
        labelHelp={
          <FieldHelp field={t('poolForm.prestarted')} content={t('fieldHelp.pool.prestarted')} />
        }
      >
        <TextInput
          id="pool-prestarted"
          type="number"
          min={0}
          max={size}
          aria-label={t('poolForm.prestarted')}
          value={draft.prestartedVms}
          validated={prestartedInvalid ? 'error' : 'default'}
          onChange={(_event, value) => set('prestartedVms', value)}
        />
      </FormGroup>

      <FormGroup
        label={t('poolForm.maxUser')}
        fieldId="pool-max-user"
        labelHelp={
          <FieldHelp field={t('poolForm.maxUser')} content={t('fieldHelp.pool.maxUser')} />
        }
      >
        <TextInput
          id="pool-max-user"
          type="number"
          min={1}
          max={size}
          aria-label={t('poolForm.maxUser')}
          value={draft.maxUserVms}
          validated={maxUserInvalid ? 'error' : 'default'}
          onChange={(_event, value) => set('maxUserVms', value)}
        />
      </FormGroup>
    </Form>
  )

  // The Console tab's pool-level SPICE proxy override (webadmin's "Override
  // SPICE proxy"), outside the read-only fieldset so it stays editable in edit.
  // Like webadmin, a pool without a graphical console cannot turn it on (one
  // that has it on can still turn it off).
  const spiceProxy = (headless: boolean) => (
    <Form onSubmit={(event) => event.preventDefault()}>
      <FormGroup
        label={t('poolForm.spiceProxyEnabled')}
        fieldId={`${SECTION_ID_PREFIX}-spice-proxy-enabled`}
        labelHelp={
          <FieldHelp
            field={t('poolForm.spiceProxyEnabled')}
            content={t('fieldHelp.pool.spiceProxy')}
          />
        }
      >
        <Switch
          id={`${SECTION_ID_PREFIX}-spice-proxy-enabled`}
          aria-label={t('poolForm.spiceProxyEnabled')}
          isChecked={draft.spiceProxyEnabled}
          isDisabled={headless && !draft.spiceProxyEnabled}
          onChange={(_event, checked) => set('spiceProxyEnabled', checked)}
        />
        {headless && !draft.spiceProxyEnabled && (
          <FormHelperText>
            <HelperText>
              <HelperTextItem>{t('poolForm.spiceProxy.headless')}</HelperTextItem>
            </HelperText>
          </FormHelperText>
        )}
      </FormGroup>
      {draft.spiceProxyEnabled && (
        <FormGroup
          label={t('poolForm.spiceProxy')}
          isRequired
          fieldId={`${SECTION_ID_PREFIX}-spice-proxy`}
        >
          <TextInput
            id={`${SECTION_ID_PREFIX}-spice-proxy`}
            isRequired
            aria-label={t('poolForm.spiceProxy')}
            placeholder="http://proxy.example.com:3128"
            value={draft.spiceProxy}
            validated={proxyError !== undefined ? 'error' : 'default'}
            onChange={(_event, value) => set('spiceProxy', value)}
          />
          {proxyError !== undefined && (
            <FormHelperText>
              <HelperText>
                <HelperTextItem variant="error">{t(proxyError)}</HelperTextItem>
              </HelperText>
            </FormHelperText>
          )}
        </FormGroup>
      )}
    </Form>
  )

  // The VM tabs: editable from the template seed in create, read-only from the
  // pool VM in edit.
  const sections: ModalTabSection[] = [
    {
      key: 'general',
      title: t('vm.edit.section.general'),
      content: general,
      // Every gate field but the template-seed wait lives on General.
      invalid:
        (!isEdit && (nameEmpty || clusterMissing || templateMissing)) ||
        sizeInvalid ||
        prestartedInvalid ||
        maxUserInvalid ||
        quotaInvalid,
    },
  ]
  const vmDraft: (VmBaseDraft & VmBaseDepthDraft & TpmFields) | undefined = isEdit
    ? vmView
    : templateSeeded
      ? draft
      : undefined
  if (showVmTabs && vmDraft) {
    const onChange = isEdit ? noChange : patch
    const fromTemplate = t('poolForm.fromTemplate')
    // what the entity the tabs show was loaded with
    const loaded = isEdit ? vmDraft : baseline
    const wrap = (content: ReactNode) =>
      isEdit ? (
        <ReadOnlyVmTab note={t('poolForm.vmSettings.readOnly')}>{content}</ReadOnlyVmTab>
      ) : (
        content
      )
    sections.push(
      {
        key: 'system',
        title: t('vm.edit.section.system'),
        invalid: memoryInvalid,
        content: wrap(
          <>
            {instanceTypePicker}
            <SystemSection
              draft={vmDraft}
              onChange={onChange}
              overcommitPercent={overcommitPercent}
              topologyLocked={vmDraft.cpuPinningPolicy === 'resize_and_pin_numa'}
              idPrefix={SECTION_ID_PREFIX}
            />
          </>,
        ),
      },
      {
        key: 'initial-run',
        title: t('vm.edit.section.initialRun'),
        content: wrap(
          <InitialRunSection
            draft={vmDraft}
            onChange={onChange}
            windows={windows}
            // the engine copies a stored password from the template while
            // the field stays empty (AddVmPoolCommand.updateVmInitPassword)
            passwordHelp={
              !isEdit && template.data?.initialization?.root_password
                ? t('poolForm.initialRun.storedPassword')
                : undefined
            }
            idPrefix={SECTION_ID_PREFIX}
          />,
        ),
      },
      {
        key: 'console',
        title: t('vm.edit.section.console'),
        invalid: proxyError !== undefined,
        content: (
          <>
            {wrap(
              <ConsoleSection
                draft={vmDraft}
                onChange={onChange}
                // Removing the graphics device is not expressible in POST
                // /vmpools (display.type only sets one), so headless is offered
                // only when the template already is headless.
                allowHeadless={loaded.graphicsProtocol === 'headless'}
                allContent={allContent}
                usbLockedReason={isEdit ? undefined : fromTemplate}
                idPrefix={SECTION_ID_PREFIX}
              />,
            )}
            {spiceProxy(vmDraft.graphicsProtocol === 'headless')}
          </>
        ),
      },
      // Host placement needs the host inventory, an admin-only read, so the
      // tab is admin-only as in Edit VM.
      ...(isAdmin
        ? [
            {
              key: 'host',
              title: t('vm.edit.section.host'),
              invalid: pinningInvalid,
              content: wrap(
                <HostSection
                  draft={vmDraft}
                  onChange={onChange}
                  hosts={hosts}
                  clusterId={isEdit ? (pool.cluster?.id ?? '') : clusterId}
                  dedicatedSupported={clusterSupportsDedicated(
                    clusters.data?.find(
                      (candidate) => candidate.id === (isEdit ? pool.cluster?.id : clusterId),
                    )?.version,
                  )}
                  // The template's NUMA nodes cannot be read (no template
                  // numanodes service), so the engine checks a Dedicated pick
                  // against them; edit shows the pool VM's.
                  numaPinned={
                    isEdit &&
                    (poolVmNuma.data ?? []).some((node) => pinnedHostNodeIndices(node).length > 0)
                  }
                  numa={
                    isEdit ? (
                      <NumaNodesView nodes={poolVmNuma} />
                    ) : (
                      <NumaNodesView note={t('poolForm.numa.fromTemplate')} />
                    )
                  }
                  idPrefix={SECTION_ID_PREFIX}
                />,
              ),
            },
          ]
        : []),
      {
        key: 'resource-allocation',
        title: t('vm.edit.section.resourceAllocation'),
        content: (
          <>
            {wrap(
              <ResourceAllocationSection
                draft={vmDraft}
                onChange={onChange}
                cpuProfiles={cpuProfiles}
                // The pool-level tpm_enabled POST reads; the edit view shows the
                // pool VM's device (PUT does not read it).
                tpm={
                  isEdit
                    ? {
                        draft: vmDraft,
                        onChange: noChange,
                        availability: TPM_READ_ONLY,
                        removalPending: false,
                      }
                    : {
                        draft,
                        onChange: patch,
                        availability: tpmGate,
                        removalPending: false,
                        levelWarning: tpmLevelNotice,
                      }
                }
                allContent={allContent}
                virtioScsiLockedReason={isEdit ? undefined : fromTemplate}
                idPrefix={SECTION_ID_PREFIX}
              />,
            )}
            {/* A pool-level setting, not part of the VM configuration, so it
                sits outside the read-only VM fieldset in edit. */}
            {isEdit ? (
              <PoolStorageAllocation mode="edit" autoSelect={draft.autoStorageSelect} />
            ) : (
              <PoolStorageAllocation
                mode="create"
                templateId={draft.templateId}
                autoSelect={draft.autoStorageSelect}
                onChange={(on) => set('autoStorageSelect', on)}
              />
            )}
          </>
        ),
      },
      {
        key: 'boot-options',
        title: t('vm.edit.section.bootOptions'),
        content: wrap(
          <BootOptionsSection draft={vmDraft} onChange={onChange} idPrefix={SECTION_ID_PREFIX} />,
        ),
      },
      {
        key: 'rng',
        title: t('vm.edit.section.rng'),
        content: wrap(
          <RngSection
            draft={vmDraft}
            onChange={onChange}
            baselineEnabled={loaded.rngEnabled}
            allContent={allContent}
            removalLockedReason={isEdit ? undefined : t('poolForm.rng.removalLocked')}
            idPrefix={SECTION_ID_PREFIX}
          />,
        ),
      },
      {
        key: 'custom-properties',
        title: t('vm.edit.section.customProperties'),
        content: wrap(
          <CustomPropertiesSection
            draft={vmDraft}
            onChange={onChange}
            idPrefix={SECTION_ID_PREFIX}
          />,
        ),
      },
    )
  } else if (isEdit) {
    // Edit without the pool VM's settings (still loading, failed, or a pool
    // with no VM): the Console tab still carries the pool's own SPICE proxy.
    sections.push({
      key: 'console',
      title: t('vm.edit.section.console'),
      content: spiceProxy(false),
      invalid: proxyError !== undefined,
    })
  }

  return (
    <Modal
      variant="large"
      isOpen={isOpen}
      onClose={lifecycle.requestClose}
      aria-labelledby="pool-form-title"
      aria-describedby="pool-form-body"
    >
      <ModalHeader title={title} labelId="pool-form-title" />
      <ModalBody id="pool-form-body">
        {showVmTabs && allContent.failed && (
          <Alert
            variant="warning"
            isInline
            title={t('vmBase.devices.error.title')}
            data-testid="pool-form-devices-error"
            style={{ marginBottom: 'var(--pf-t--global--spacer--md)' }}
            actionLinks={
              <AlertActionLink onClick={() => void templateDevices.refetch()}>
                {t('common.action.retry')}
              </AlertActionLink>
            }
          >
            {t('vmBase.devices.error.body')}
            {templateDevices.error instanceof Error ? ` (${templateDevices.error.message})` : ''}
          </Alert>
        )}
        <ModalVerticalTabs
          idPrefix="pool-form"
          ariaLabel={t('poolForm.sections.ariaLabel')}
          sections={sections}
        />
      </ModalBody>
      <ModalFooter>
        <Button
          variant="primary"
          onClick={save}
          isLoading={pending}
          isDisabled={pending || invalid}
        >
          {isEdit ? t('common.action.save') : t('common.action.create')}
        </Button>
        <Button variant="secondary" onClick={lifecycle.requestClose} isDisabled={pending}>
          {t('common.action.cancel')}
        </Button>
      </ModalFooter>
      {lifecycle.discardConfirm}
    </Modal>
  )
}
