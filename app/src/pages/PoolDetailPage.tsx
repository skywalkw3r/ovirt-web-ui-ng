import { useState } from 'react'
import {
  Breadcrumb,
  BreadcrumbItem,
  Button,
  EmptyState,
  EmptyStateActions,
  EmptyStateBody,
  EmptyStateFooter,
  FormGroup,
  PageSection,
  Skeleton,
  Stack,
  StackItem,
  Tab,
  TabContentBody,
  Tabs,
  TabTitleText,
  TextInput,
} from '@patternfly/react-core'
import { Link, useNavigate } from '@tanstack/react-router'
import { ApiError } from '../api/transport'
import { ConfirmModal } from '../components/ConfirmModal'
import { ListPageHeader } from '../components/ListPageHeader'
import { PoolFormModal } from '../components/pool-form/PoolFormModal'
import { PoolGeneralTab } from '../components/pool-tabs/PoolGeneralTab'
import { PoolPermissionsTab } from '../components/pool-tabs/PoolPermissionsTab'
import { PoolVmsTab } from '../components/pool-tabs/PoolVmsTab'
import { useClusters, useTemplates } from '../hooks/useCatalog'
import { usePool } from '../hooks/usePoolDetail'
import { useDeletePool } from '../hooks/usePoolMutations'
import { useT } from '../i18n/useT'
import { poolDetailRoute } from '../routes/router'

export function PoolDetailPage() {
  const t = useT()
  const { poolId } = poolDetailRoute.useParams()
  const navigate = useNavigate()
  const pool = usePool(poolId)

  // The pool read returns cluster as an id-only link (VmPoolMapper), so resolve
  // the display name client-side against the clusters catalog — the same
  // unsearched, ungated ['clusters', ''] cache PoolFormModal seeds its picker
  // from (user-tier pool consumers can read it too).
  const clusters = useClusters()
  const clusterId = pool.data?.cluster?.id
  const clusterName =
    clusterId === undefined ? undefined : clusters.data?.find((c) => c.id === clusterId)?.name
  // The template link is id-only too (deprecatedPopulate, when the pool has
  // VMs): resolve it against the shared templates catalog the same way.
  const templates = useTemplates()
  const templateId = pool.data?.template?.id
  const templateName =
    templateId === undefined ? undefined : templates.data?.find((t) => t.id === templateId)?.name

  const [activeKey, setActiveKey] = useState<string | number>('general')
  const [editing, setEditing] = useState(false)
  // non-null while the remove confirm is up; holds the typed-name gate
  const [removing, setRemoving] = useState<{ nameInput: string } | null>(null)
  const remove = useDeletePool()

  const notFound = pool.error instanceof ApiError && pool.error.status === 404

  return (
    <PageSection>
      {pool.isPending && (
        <>
          <Skeleton
            width="30%"
            height="2rem"
            style={{ marginBottom: '1rem' }}
            screenreaderText={t('poolDetail.loading')}
          />
          <Skeleton height="12rem" />
        </>
      )}

      {pool.isError && notFound && (
        <EmptyState titleText={t('poolDetail.notFound.title')} status="warning">
          <EmptyStateBody>{t('poolDetail.notFound.body', { id: poolId })}</EmptyStateBody>
          <EmptyStateFooter>
            <EmptyStateActions>
              <Button variant="primary" onClick={() => void navigate({ to: '/pools' })}>
                {t('poolDetail.breadcrumb')}
              </Button>
            </EmptyStateActions>
          </EmptyStateFooter>
        </EmptyState>
      )}

      {pool.isError && !notFound && (
        <EmptyState titleText={t('poolDetail.error.title')} status="danger">
          <EmptyStateBody>
            {pool.error instanceof Error ? pool.error.message : t('common.error.unknown')}
          </EmptyStateBody>
          <EmptyStateFooter>
            <EmptyStateActions>
              <Button variant="primary" onClick={() => void pool.refetch()}>
                {t('common.action.retry')}
              </Button>
            </EmptyStateActions>
          </EmptyStateFooter>
        </EmptyState>
      )}

      {pool.isSuccess && (
        <>
          <ListPageHeader
            title={pool.data.name}
            breadcrumb={
              <Breadcrumb>
                <BreadcrumbItem
                  render={({ className }) => (
                    <Link to="/pools" className={className}>
                      {t('poolDetail.breadcrumb')}
                    </Link>
                  )}
                />
                <BreadcrumbItem isActive>{pool.data.name}</BreadcrumbItem>
              </Breadcrumb>
            }
            actions={
              <>
                <Button variant="secondary" onClick={() => setEditing(true)}>
                  {t('common.action.edit')}
                </Button>
                <Button
                  variant="secondary"
                  isDanger
                  isDisabled={remove.isPending}
                  onClick={() => setRemoving({ nameInput: '' })}
                >
                  {t('common.action.remove')}
                </Button>
              </>
            }
          />

          <PoolFormModal pool={pool.data} isOpen={editing} onClose={() => setEditing(false)} />

          {removing && (
            <ConfirmModal
              isOpen
              title={t('pools.remove.confirm.title', { name: pool.data.name })}
              body={
                <Stack hasGutter>
                  <StackItem>{t('pools.remove.confirm.body')}</StackItem>
                  <StackItem>
                    <FormGroup
                      label={t('pools.remove.confirm.typeLabel', { name: pool.data.name })}
                      isRequired
                      fieldId="remove-confirm-name"
                    >
                      <TextInput
                        id="remove-confirm-name"
                        aria-label={t('pools.remove.confirm.inputAria')}
                        value={removing.nameInput}
                        onChange={(_event, value) => setRemoving({ nameInput: value })}
                      />
                    </FormGroup>
                  </StackItem>
                </Stack>
              }
              confirmLabel={t('common.action.remove')}
              isConfirmDisabled={removing.nameInput !== pool.data.name}
              onConfirm={() => {
                setRemoving(null)
                remove.mutate(
                  { id: poolId, name: pool.data.name },
                  { onSuccess: () => void navigate({ to: '/pools' }) },
                )
              }}
              onCancel={() => setRemoving(null)}
            />
          )}

          {/* unmountOnExit keeps hidden tabs from polling — a mounted tab's
              query observers would otherwise keep their refetchInterval alive */}
          <Tabs
            activeKey={activeKey}
            onSelect={(_event, tabKey) => setActiveKey(tabKey)}
            mountOnEnter
            unmountOnExit
            aria-label={t('poolDetail.tabs.ariaLabel')}
          >
            <Tab
              eventKey="general"
              title={<TabTitleText>{t('poolDetail.tab.general')}</TabTitleText>}
            >
              <TabContentBody hasPadding>
                <PoolGeneralTab
                  pool={pool.data}
                  clusterName={clusterName}
                  templateName={templateName}
                />
              </TabContentBody>
            </Tab>
            <Tab eventKey="vms" title={<TabTitleText>{t('poolDetail.tab.vms')}</TabTitleText>}>
              <TabContentBody hasPadding>
                <PoolVmsTab poolId={poolId} />
              </TabContentBody>
            </Tab>
            <Tab
              eventKey="permissions"
              title={<TabTitleText>{t('poolDetail.tab.permissions')}</TabTitleText>}
            >
              <TabContentBody hasPadding>
                <PoolPermissionsTab poolId={poolId} />
              </TabContentBody>
            </Tab>
          </Tabs>
        </>
      )}
    </PageSection>
  )
}
