import {
  AttachStorageDomainDialog,
  ClusterFormDialog,
  NewHostDialog,
  NewStorageDomainDialog,
} from './guideActionDialogs'
import type { GuideAction } from './guidePlan'

// Opens the existing dialog a Guide Me step names, pre-scoped to the guided
// entity. Mounted per step (the guide unmounts it on close), so each dialog
// starts from a fresh draft and NewHostModal drops its root password. The
// dialogs are lazy (guideActionDialogs.ts): render this inside a Suspense
// boundary (GuideMe provides one).
export function GuideActionModal({
  action,
  onClose,
}: {
  action: GuideAction
  onClose: () => void
}) {
  switch (action.kind) {
    case 'newCluster':
      return (
        <ClusterFormDialog.Component
          isOpen
          initialDataCenterId={action.dataCenterId}
          onClose={onClose}
        />
      )
    case 'newHost':
      return (
        <NewHostDialog.Component isOpen initialClusterId={action.clusterId} onClose={onClose} />
      )
    case 'newStorageDomain':
      return (
        <NewStorageDomainDialog.Component
          isOpen
          initialDataCenter={{ id: action.dataCenterId, local: action.local }}
          initialDomainFunction={action.domainType}
          initialHostName={action.hostName}
          onClose={onClose}
        />
      )
    case 'attachStorageDomain':
      return (
        <AttachStorageDomainDialog.Component
          isOpen
          dataCenterId={action.dataCenterId}
          domainType={action.domainType}
          onClose={onClose}
        />
      )
  }
}
