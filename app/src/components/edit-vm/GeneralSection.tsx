import {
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
import { useT } from '../../i18n/useT'
import { FieldHelp } from '../forms/FieldHelp'
import { vmNameError, type EditVmDraft } from './editVmDraft'
import {
  BiosTypeField,
  DeleteProtectionField,
  OperatingSystemField,
  OptimizedForField,
} from './VmGeneralFields'

// Presentational "General" section of the Edit Virtual Machine modal. It owns
// no state and fetches nothing — the modal passes the shared draft plus the
// already-loaded cluster and operating-system option lists, and every change
// flows back up through set(). templateName is display-only (a VM's template
// binding is fixed at creation; webadmin shows it disabled too).
export function GeneralSection({
  draft,
  set,
  clusters,
  operatingSystems,
  templateName,
}: {
  draft: EditVmDraft
  set: <K extends keyof EditVmDraft>(key: K, value: EditVmDraft[K]) => void
  clusters: { id: string; name?: string }[]
  operatingSystems: { name: string; description?: string }[]
  templateName?: string
}) {
  const t = useT()
  // Inline field validation (webadmin parity) — the modal's Save gate uses the
  // same vmNameError, so an invalid name both shows why and blocks the save.
  // vmNameError returns English (a shared validator; see editVmDraft).
  const nameError = vmNameError(draft.name)

  return (
    <Form onSubmit={(event) => event.preventDefault()}>
      <FormGroup label={t('common.field.name')} isRequired fieldId="edit-vm-name">
        <TextInput
          id="edit-vm-name"
          isRequired
          aria-label={t('vm.edit.general.name.aria')}
          validated={nameError !== undefined ? 'error' : 'default'}
          value={draft.name}
          onChange={(_event, value) => set('name', value)}
        />
        {nameError !== undefined && (
          <FormHelperText>
            <HelperText>
              <HelperTextItem variant="error">{nameError}</HelperTextItem>
            </HelperText>
          </FormHelperText>
        )}
      </FormGroup>

      <FormGroup label={t('common.field.description')} fieldId="edit-vm-description">
        <TextInput
          id="edit-vm-description"
          aria-label={t('vm.edit.general.description.aria')}
          value={draft.description}
          onChange={(_event, value) => set('description', value)}
        />
      </FormGroup>

      <FormGroup label={t('common.field.comment')} fieldId="edit-vm-comment">
        <TextInput
          id="edit-vm-comment"
          aria-label={t('vm.edit.general.comment.aria')}
          value={draft.comment}
          onChange={(_event, value) => set('comment', value)}
        />
      </FormGroup>

      <FormGroup label={t('common.field.cluster')} fieldId="edit-vm-cluster">
        <FormSelect
          id="edit-vm-cluster"
          aria-label={t('common.field.cluster')}
          value={draft.clusterId}
          onChange={(_event, value) => set('clusterId', value)}
        >
          {clusters.map((cluster) => (
            <FormSelectOption
              key={cluster.id}
              value={cluster.id}
              label={cluster.name ?? cluster.id}
            />
          ))}
        </FormSelect>
      </FormGroup>

      <OperatingSystemField
        value={draft.osType}
        onChange={(value) => set('osType', value)}
        operatingSystems={operatingSystems}
      />

      <BiosTypeField value={draft.biosType} onChange={(value) => set('biosType', value)} />

      <OptimizedForField
        value={draft.optimizedFor}
        onChange={(value) => set('optimizedFor', value)}
      />

      <FormGroup
        label={t('templateForm.stateless')}
        fieldId="edit-vm-stateless"
        labelHelp={
          <FieldHelp field={t('templateForm.stateless')} content={t('fieldHelp.vm.stateless')} />
        }
      >
        <Switch
          id="edit-vm-stateless"
          aria-label={t('templateForm.stateless')}
          isChecked={draft.stateless}
          onChange={(_event, checked) => set('stateless', checked)}
        />
      </FormGroup>

      <FormGroup
        label={t('vm.edit.general.startPaused')}
        fieldId="edit-vm-start-paused"
        labelHelp={
          <FieldHelp
            field={t('vm.edit.general.startPaused')}
            content={t('fieldHelp.vm.startPaused')}
          />
        }
      >
        <Switch
          id="edit-vm-start-paused"
          aria-label={t('vm.edit.general.startPaused')}
          isChecked={draft.startPaused}
          onChange={(_event, checked) => set('startPaused', checked)}
        />
      </FormGroup>

      <DeleteProtectionField
        value={draft.deleteProtected}
        onChange={(checked) => set('deleteProtected', checked)}
      />

      {/* Read-only identity rows, mirroring webadmin: the template binding is
          fixed at creation and the VM ID is immutable. */}
      <FormGroup label={t('vmGeneral.term.template')} fieldId="edit-vm-template">
        <TextInput
          id="edit-vm-template"
          aria-label={t('vmGeneral.term.template')}
          value={templateName ?? '—'}
          readOnlyVariant="default"
        />
      </FormGroup>

      <FormGroup label={t('vm.edit.general.vmId')} fieldId="edit-vm-id">
        <TextInput
          id="edit-vm-id"
          aria-label={t('vm.edit.general.vmId')}
          value={draft.id}
          readOnlyVariant="default"
        />
      </FormGroup>
    </Form>
  )
}
