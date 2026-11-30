import {
  Alert,
  Checkbox,
  Form,
  FormGroup,
  FormHelperText,
  FormSelect,
  FormSelectOption,
  HelperText,
  HelperTextItem,
  TextInput,
} from '@patternfly/react-core'
import { FormattedMessage } from 'react-intl'
import { useT } from '../../i18n/useT'
import { FieldHelp } from '../forms/FieldHelp'
import { AllContentField } from './AllContentField'
import { RNG_SOURCE_OPTIONS } from './editVmDraft'
import {
  fieldSetter,
  type AllContentState,
  type RngFields,
  type SectionChange,
} from './vmBaseDraft'

// Random Generator section, one of the shared VmBase sections (contract in
// vmBaseDraft.ts): enable/disable the virtio-rng device, pick the entropy
// source, and optionally rate-limit it (bytes per period; 0 = unlimited).
// Presentational — the form owns the draft.
//
// DISABLING carries a caveat the user must see: the oVirt REST API documents
// no way to remove an rng_device. Saving a disable sends the empty-object
// clearing convention (documented for `initialization`, undocumented here), so
// whenever the draft turns a previously-attached device off, a warning Alert
// tells the user to verify the device actually detached after saving. A form
// whose API cannot send that at all passes removalLockedReason instead: the
// device the entity has then stays on, with the reason underneath.
//
// The device state comes from an all_content read: with `allContent` the
// controls wait for it (vmBaseDraft.ts, "All-content device flags").
export function RngSection({
  draft,
  onChange,
  baselineEnabled,
  allContent,
  removalLockedReason,
  idPrefix = 'edit-vm',
}: {
  draft: RngFields
  onChange: SectionChange<RngFields>
  // whether the entity as loaded has a device
  baselineEnabled: boolean
  allContent?: AllContentState
  removalLockedReason?: string
  idPrefix?: string
}) {
  const t = useT()
  const set = fieldSetter(onChange)
  const devicesPending = allContent !== undefined && !allContent.loaded
  // the loaded device cannot be removed through this form
  const removalLocked = removalLockedReason !== undefined && baselineEnabled && draft.rngEnabled

  const setRate = (key: 'rngBytes' | 'rngPeriod', value: string) => {
    const parsed = value === '' ? 0 : Number(value)
    set(key, Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 0)
  }

  const removalPending = baselineEnabled && !draft.rngEnabled

  return (
    <Form onSubmit={(event) => event.preventDefault()}>
      {removalPending && (
        <Alert
          variant="warning"
          isInline
          title={t('vm.edit.rng.removalWarning.title')}
          data-testid="rng-removal-warning"
        >
          <FormattedMessage id="vm.edit.rng.removalWarning.body" />
        </Alert>
      )}
      <FormGroup fieldId={`${idPrefix}-rng-enabled`}>
        <AllContentField state={allContent}>
          <Checkbox
            id={`${idPrefix}-rng-enabled`}
            label={t('vm.edit.rng.enable')}
            isChecked={draft.rngEnabled}
            isDisabled={devicesPending || removalLocked}
            onChange={(_event, checked) => set('rngEnabled', checked)}
          />
        </AllContentField>
        <FormHelperText>
          <HelperText>
            <HelperTextItem>
              <FormattedMessage id="vm.edit.rng.hint" />
            </HelperTextItem>
            {removalLocked && <HelperTextItem>{removalLockedReason}</HelperTextItem>}
          </HelperText>
        </FormHelperText>
      </FormGroup>
      {draft.rngEnabled && (
        <>
          <FormGroup
            label={t('vm.edit.rng.source')}
            fieldId={`${idPrefix}-rng-source`}
            labelHelp={
              <FieldHelp field={t('vm.edit.rng.source')} content={t('fieldHelp.vm.rngSource')} />
            }
          >
            <FormSelect
              id={`${idPrefix}-rng-source`}
              aria-label={t('vm.edit.rng.source')}
              value={draft.rngSource}
              onChange={(_event, value) => set('rngSource', value)}
            >
              {RNG_SOURCE_OPTIONS.map((option) => (
                <FormSelectOption
                  key={option.value}
                  value={option.value}
                  label={t(option.labelId)}
                />
              ))}
            </FormSelect>
          </FormGroup>
          <FormGroup
            label={t('vm.edit.rng.periodMs')}
            fieldId={`${idPrefix}-rng-period`}
            labelHelp={
              <FieldHelp field={t('vm.edit.rng.periodMs')} content={t('fieldHelp.vm.rngPeriod')} />
            }
          >
            <TextInput
              id={`${idPrefix}-rng-period`}
              type="number"
              aria-label={t('vm.edit.rng.periodMs')}
              value={draft.rngPeriod}
              onChange={(_event, value) => setRate('rngPeriod', value)}
            />
          </FormGroup>
          <FormGroup label={t('vm.edit.rng.bytesPerPeriod')} fieldId={`${idPrefix}-rng-bytes`}>
            <TextInput
              id={`${idPrefix}-rng-bytes`}
              type="number"
              aria-label={t('vm.edit.rng.bytesPerPeriod')}
              value={draft.rngBytes}
              onChange={(_event, value) => setRate('rngBytes', value)}
            />
            <FormHelperText>
              <HelperText>
                <HelperTextItem>
                  <FormattedMessage id="vm.edit.rng.rateHint" />
                </HelperTextItem>
              </HelperText>
            </FormHelperText>
          </FormGroup>
        </>
      )}
    </Form>
  )
}
