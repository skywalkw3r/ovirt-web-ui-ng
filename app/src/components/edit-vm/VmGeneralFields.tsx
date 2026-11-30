import { FormGroup, FormSelect, FormSelectOption, Switch } from '@patternfly/react-core'
import { useT } from '../../i18n/useT'
import { FieldHelp } from '../forms/FieldHelp'
import { OPTIMIZED_FOR_OPTIONS, VM_BIOS_TYPE_OPTIONS } from './editVmDraft'

// The VmBase "General" fields Edit VM and the pool dialog share: operating
// system (os.type), chipset/firmware (bios.type), Optimized for (type) and
// delete protection (delete_protected). Each is one presentational FormGroup:
// the value comes in, a change goes out, and idPrefix namespaces the element
// ids ('edit-vm' by default, which is what GeneralSection renders).

interface FieldProps<V> {
  value: V
  onChange: (value: V) => void
  idPrefix?: string
}

export function OperatingSystemField({
  value,
  onChange,
  operatingSystems,
  idPrefix = 'edit-vm',
}: FieldProps<string> & { operatingSystems: { name: string; description?: string }[] }) {
  const t = useT()
  return (
    <FormGroup
      label={t('vmGeneral.term.operatingSystem')}
      fieldId={`${idPrefix}-os`}
      labelHelp={
        <FieldHelp
          field={t('vmGeneral.term.operatingSystem')}
          content={t('fieldHelp.vm.operatingSystem')}
        />
      }
    >
      <FormSelect
        id={`${idPrefix}-os`}
        aria-label={t('vm.edit.general.os.aria')}
        value={value}
        onChange={(_event, next) => onChange(next)}
      >
        {operatingSystems.map((os) => (
          <FormSelectOption key={os.name} value={os.name} label={os.description ?? os.name} />
        ))}
      </FormSelect>
    </FormGroup>
  )
}

export function BiosTypeField({ value, onChange, idPrefix = 'edit-vm' }: FieldProps<string>) {
  const t = useT()
  return (
    <FormGroup
      label={t('vm.edit.general.biosType')}
      fieldId={`${idPrefix}-bios-type`}
      labelHelp={
        <FieldHelp field={t('vm.edit.general.biosType')} content={t('fieldHelp.vm.biosType')} />
      }
    >
      <FormSelect
        id={`${idPrefix}-bios-type`}
        aria-label={t('vm.edit.general.biosType')}
        value={value}
        onChange={(_event, next) => onChange(next)}
      >
        {VM_BIOS_TYPE_OPTIONS.map((option) => (
          <FormSelectOption key={option.value} value={option.value} label={t(option.labelId)} />
        ))}
      </FormSelect>
    </FormGroup>
  )
}

export function OptimizedForField({ value, onChange, idPrefix = 'edit-vm' }: FieldProps<string>) {
  const t = useT()
  return (
    <FormGroup
      label={t('templateForm.optimizedFor')}
      fieldId={`${idPrefix}-optimized-for`}
      labelHelp={
        <FieldHelp
          field={t('templateForm.optimizedFor')}
          content={t('fieldHelp.vm.optimizedFor')}
        />
      }
    >
      <FormSelect
        id={`${idPrefix}-optimized-for`}
        aria-label={t('templateForm.optimizedFor')}
        value={value}
        onChange={(_event, next) => onChange(next)}
      >
        {OPTIMIZED_FOR_OPTIONS.map((option) => (
          <FormSelectOption key={option.value} value={option.value} label={t(option.labelId)} />
        ))}
      </FormSelect>
    </FormGroup>
  )
}

export function DeleteProtectionField({
  value,
  onChange,
  idPrefix = 'edit-vm',
}: FieldProps<boolean>) {
  const t = useT()
  return (
    <FormGroup
      label={t('templateForm.deleteProtection')}
      fieldId={`${idPrefix}-delete-protected`}
      labelHelp={
        <FieldHelp
          field={t('templateForm.deleteProtection')}
          content={t('fieldHelp.vm.deleteProtection')}
        />
      }
    >
      <Switch
        id={`${idPrefix}-delete-protected`}
        aria-label={t('templateForm.aria.deleteProtection')}
        isChecked={value}
        onChange={(_event, checked) => onChange(checked)}
      />
    </FormGroup>
  )
}
