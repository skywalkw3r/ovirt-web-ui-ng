import { useEffect } from 'react'
import {
  Button,
  Form,
  FormGroup,
  FormHelperText,
  FormSelect,
  FormSelectOption,
  HelperText,
  HelperTextItem,
  Switch,
  TextInput,
} from '@patternfly/react-core'
import { useIsoImages, useVmCdrom } from '../../hooks/useVmCd'
import { useT } from '../../i18n/useT'
import { FieldHelp } from '../forms/FieldHelp'
import { BOOT_DEVICE_OPTIONS } from './editVmDraft'
import { fieldSetter, type BootFields, type CdFields, type SectionChange } from './vmBaseDraft'

// The next-boot CD of a VM (VM only: the /vms/{id}/cdroms subcollection).
export interface BootCdContext {
  vmId: string
  draft: CdFields
  onChange: SectionChange<CdFields>
}

// The Attach CD picker. The current tray isn't on the vm read, so it fetches
// the ISO catalog + the persisted CD (read-only reuse of the Change CD hooks)
// and seeds the draft once.
function AttachCdField({ cd, idPrefix }: { cd: BootCdContext; idPrefix: string }) {
  const t = useT()
  const { vmId, draft, onChange } = cd
  const isos = useIsoImages(true)
  // current=false → the persisted next-boot CD (Edit VM persists for next boot),
  // matching Change CD's stopped-VM path.
  const currentCd = useVmCdrom(vmId, false, vmId !== '')

  // Seed the picker from the persisted tray exactly once — only while the user
  // hasn't touched it (cdTouched), so switching away and back to the Boot tab
  // (sections unmount on switch) never clobbers a pending choice. Idempotent:
  // once the draft already matches the tray this is a no-op.
  useEffect(() => {
    if (!draft.cdTouched && currentCd.isSuccess) {
      const current = currentCd.data ?? ''
      if (draft.attachedCdId !== current) onChange({ attachedCdId: current })
    }
  }, [draft.cdTouched, draft.attachedCdId, currentCd.isSuccess, currentCd.data, onChange])

  return (
    <FormGroup label={t('vm.edit.boot.attachCd')} fieldId={`${idPrefix}-boot-attach-cd`}>
      <FormSelect
        id={`${idPrefix}-boot-attach-cd`}
        aria-label={t('vm.edit.boot.attachCd')}
        value={draft.attachedCdId}
        isDisabled={isos.isPending || isos.isError}
        onChange={(_event, value) => onChange({ attachedCdId: value, cdTouched: true })}
      >
        <FormSelectOption value="" label={t('vm.edit.boot.attachCd.none')} />
        {isos.data?.map((iso) => (
          <FormSelectOption key={iso.id} value={iso.id} label={iso.name} />
        ))}
      </FormSelect>
      {isos.isError && (
        <FormHelperText>
          <HelperText>
            <HelperTextItem variant="error">
              {t('vm.edit.boot.attachCd.error')}{' '}
              <Button variant="link" isInline onClick={() => void isos.refetch()}>
                {t('common.action.retry')}
              </Button>
            </HelperTextItem>
          </HelperText>
        </FormHelperText>
      )}
      {isos.isSuccess && isos.data.length === 0 && (
        <FormHelperText>
          <HelperText>
            <HelperTextItem variant="warning">{t('vm.edit.boot.attachCd.empty')}</HelperTextItem>
          </HelperText>
        </FormHelperText>
      )}
    </FormGroup>
  )
}

// Boot Options section, one of the shared VmBase sections (contract in
// vmBaseDraft.ts). Every control is draft-backed: first/second boot device
// drive os.boot.devices, the boot-menu switch bios.boot_menu, kernel/initrd/
// cmdline os.*. With `cd` (Edit VM) it also offers the Attach CD picker.
export function BootOptionsSection({
  draft,
  onChange,
  cd,
  idPrefix = 'edit-vm',
}: {
  draft: BootFields
  onChange: SectionChange<BootFields>
  cd?: BootCdContext
  idPrefix?: string
}) {
  const t = useT()
  const set = fieldSetter(onChange)

  return (
    <Form onSubmit={(event) => event.preventDefault()}>
      <FormGroup
        label={t('vm.edit.boot.firstDevice')}
        fieldId={`${idPrefix}-boot-first-device`}
        labelHelp={
          <FieldHelp
            field={t('vm.edit.boot.firstDevice')}
            content={t('fieldHelp.vm.bootFirstDevice')}
          />
        }
      >
        <FormSelect
          id={`${idPrefix}-boot-first-device`}
          aria-label={t('vm.edit.boot.firstDevice')}
          value={draft.firstBootDevice}
          onChange={(_event, value) => set('firstBootDevice', value)}
        >
          {BOOT_DEVICE_OPTIONS.map((option) => (
            <FormSelectOption key={option.value} value={option.value} label={t(option.labelId)} />
          ))}
        </FormSelect>
      </FormGroup>

      <FormGroup label={t('vm.edit.boot.secondDevice')} fieldId={`${idPrefix}-boot-second-device`}>
        <FormSelect
          id={`${idPrefix}-boot-second-device`}
          aria-label={t('vm.edit.boot.secondDevice')}
          value={draft.secondBootDevice}
          onChange={(_event, value) => set('secondBootDevice', value)}
        >
          {BOOT_DEVICE_OPTIONS.map((option) => (
            <FormSelectOption key={option.value} value={option.value} label={t(option.labelId)} />
          ))}
        </FormSelect>
      </FormGroup>

      <FormGroup
        label={t('vm.edit.boot.bootMenu')}
        fieldId={`${idPrefix}-boot-menu-enabled`}
        labelHelp={
          <FieldHelp field={t('vm.edit.boot.bootMenu')} content={t('fieldHelp.vm.bootMenu')} />
        }
      >
        <Switch
          id={`${idPrefix}-boot-menu-enabled`}
          aria-label={t('vm.edit.boot.bootMenu')}
          isChecked={draft.bootMenuEnabled}
          onChange={(_event, checked) => set('bootMenuEnabled', checked)}
        />
      </FormGroup>

      {cd !== undefined && <AttachCdField cd={cd} idPrefix={idPrefix} />}

      <FormGroup
        label={t('vm.edit.boot.kernelPath')}
        fieldId={`${idPrefix}-boot-kernel-path`}
        labelHelp={
          <FieldHelp field={t('vm.edit.boot.kernelPath')} content={t('fieldHelp.vm.kernelPath')} />
        }
      >
        <TextInput
          id={`${idPrefix}-boot-kernel-path`}
          aria-label={t('vm.edit.boot.kernelPath')}
          value={draft.kernelPath}
          onChange={(_event, value) => set('kernelPath', value)}
        />
      </FormGroup>

      <FormGroup
        label={t('vm.edit.boot.initrdPath')}
        fieldId={`${idPrefix}-boot-initrd-path`}
        labelHelp={
          <FieldHelp field={t('vm.edit.boot.initrdPath')} content={t('fieldHelp.vm.initrdPath')} />
        }
      >
        <TextInput
          id={`${idPrefix}-boot-initrd-path`}
          aria-label={t('vm.edit.boot.initrdPath')}
          value={draft.initrdPath}
          onChange={(_event, value) => set('initrdPath', value)}
        />
      </FormGroup>

      <FormGroup
        label={t('vm.edit.boot.kernelParams')}
        fieldId={`${idPrefix}-boot-kernel-params`}
        labelHelp={
          <FieldHelp
            field={t('vm.edit.boot.kernelParams')}
            content={t('fieldHelp.vm.kernelParams')}
          />
        }
      >
        <TextInput
          id={`${idPrefix}-boot-kernel-params`}
          aria-label={t('vm.edit.boot.kernelParams')}
          value={draft.kernelParams}
          onChange={(_event, value) => set('kernelParams', value)}
        />
      </FormGroup>
    </Form>
  )
}
