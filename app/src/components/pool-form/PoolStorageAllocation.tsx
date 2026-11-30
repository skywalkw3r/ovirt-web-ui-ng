import { useQuery } from '@tanstack/react-query'
import {
  Button,
  Form,
  FormGroup,
  FormSection,
  HelperText,
  HelperTextItem,
  Skeleton,
  Switch,
  TextInput,
} from '@patternfly/react-core'
import { Table, Tbody, Td, Th, Thead, Tr } from '@patternfly/react-table'
import { listTemplateDiskAttachments } from '../../api/resources/templates'
import { templateKeys } from '../../hooks/useCatalog'
import { useStorageDomainLookup } from '../../hooks/useStorageDomainLookup'
import { useT } from '../../i18n/useT'
import { formatBytes } from '../../lib/format'
import { FieldHelp } from '../forms/FieldHelp'
import { poolDiskAllocations, type PoolDiskAllocation } from './poolStorage'

const FIELD_ID = 'pool-form-auto-storage-select'

// The template's disks and the storage domain each pool VM copy will use
// (create only). Same key and queryFn as the template Disks tab.
function TemplateDiskTargets({
  templateId,
  autoSelect,
}: {
  templateId: string
  autoSelect: boolean
}) {
  const t = useT()
  const attachments = useQuery({
    queryKey: templateKeys.diskAttachments(templateId),
    queryFn: () => listTemplateDiskAttachments(templateId),
    enabled: templateId !== '',
  })
  const domainOf = useStorageDomainLookup()

  if (attachments.isPending) {
    return <Skeleton height="2.5rem" screenreaderText={t('poolForm.storage.disks.loading')} />
  }
  if (attachments.isError) {
    return (
      <HelperText>
        <HelperTextItem variant="error">
          {t('poolForm.storage.disks.error')}{' '}
          <Button variant="link" isInline onClick={() => void attachments.refetch()}>
            {t('common.action.retry')}
          </Button>
        </HelperTextItem>
      </HelperText>
    )
  }
  const rows = poolDiskAllocations(attachments.data, domainOf)
  if (rows.length === 0) {
    return (
      <HelperText>
        <HelperTextItem>{t('poolForm.storage.disks.empty')}</HelperTextItem>
      </HelperText>
    )
  }

  const targetCell = (row: PoolDiskAllocation): string => {
    if (row.candidates.length === 0) return '—'
    if (autoSelect) {
      const names = row.candidates.map((candidate) => candidate.name)
      return names.length === 1
        ? names.join('')
        : t('poolForm.storage.disks.oneOf', { domains: names.join(', ') })
    }
    return row.target?.name ?? t('poolForm.storage.disks.noActive')
  }

  return (
    <>
      <HelperText>
        <HelperTextItem>
          {autoSelect
            ? t('poolForm.storage.disks.hint.auto')
            : t('poolForm.storage.disks.hint.manual')}
        </HelperTextItem>
      </HelperText>
      <Table aria-label={t('poolForm.storage.disks.ariaLabel')} variant="compact">
        <Thead>
          <Tr>
            <Th>{t('storageDisks.column.aliasName')}</Th>
            <Th>{t('vmDisks.column.provisionedSize')}</Th>
            <Th>{t('vmDisks.column.storageDomain')}</Th>
          </Tr>
        </Thead>
        <Tbody>
          {rows.map((row) => (
            <Tr key={row.id}>
              <Td dataLabel={t('storageDisks.column.aliasName')}>{row.name}</Td>
              <Td dataLabel={t('vmDisks.column.provisionedSize')}>{formatBytes(row.sizeBytes)}</Td>
              <Td dataLabel={t('vmDisks.column.storageDomain')}>{targetCell(row)}</Td>
            </Tr>
          ))}
        </Tbody>
      </Table>
    </>
  )
}

// The pool dialog's storage allocation block (Resource Allocation tab), as in
// webadmin's pool dialog. The only setting REST carries is the pool-level
// auto_storage_select (see poolStorage.ts for what the engine does with it and
// why per-disk targets are not offered). Create: a switch plus the template's
// disks and where each will go. Edit: the setting read-only, since the engine
// refuses a change.
export function PoolStorageAllocation(
  props:
    | { mode: 'create'; templateId: string; autoSelect: boolean; onChange: (on: boolean) => void }
    | { mode: 'edit'; autoSelect: boolean },
) {
  const t = useT()
  const label = t('poolForm.storage.autoSelect')
  return (
    <Form
      onSubmit={(event) => event.preventDefault()}
      style={{ marginTop: 'var(--pf-t--global--spacer--lg)' }}
    >
      <FormSection title={t('poolForm.storage.title')} titleElement="h3">
        <FormGroup
          label={label}
          fieldId={FIELD_ID}
          labelHelp={<FieldHelp field={label} content={t('fieldHelp.pool.autoStorageSelect')} />}
        >
          {props.mode === 'edit' ? (
            <TextInput
              id={FIELD_ID}
              aria-label={label}
              value={props.autoSelect ? t('common.yes') : t('common.no')}
              readOnlyVariant="default"
            />
          ) : (
            <Switch
              id={FIELD_ID}
              label={t('poolForm.storage.autoSelect.switchLabel')}
              aria-label={label}
              isChecked={props.autoSelect}
              onChange={(_event, checked) => props.onChange(checked)}
            />
          )}
        </FormGroup>
        {props.mode === 'create' && (
          <TemplateDiskTargets templateId={props.templateId} autoSelect={props.autoSelect} />
        )}
      </FormSection>
    </Form>
  )
}
