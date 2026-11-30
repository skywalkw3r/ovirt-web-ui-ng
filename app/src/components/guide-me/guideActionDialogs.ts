import { lazy, type ComponentType } from 'react'

// The dialogs Guide Me steps open, code-split out of the first load:
// GuideMeProvider sits in AppShell, so static imports put NewHostModal,
// ClusterFormModal, NewStorageDomainModal, AttachDataCenterStorageDomainModal
// and their data hooks into the entry's import graph, although no first screen
// needs them. Each is React.lazy over a named export (the lazyRouteComponent
// convention of routes/router.tsx). The pages that import them statically
// share the same chunks. GuideMe calls preloadGuideActionDialogs() when the
// guide opens, so by the time a step can be picked its dialog is downloaded.
function lazyNamed<P extends object>(importer: () => Promise<ComponentType<P>>) {
  let loading: Promise<{ default: ComponentType<P> }> | undefined
  const load = () =>
    (loading ??= importer().then(
      (component) => ({ default: component }),
      (error: unknown) => {
        // forget a failed download so the dialog's own render tries again
        loading = undefined
        throw error
      },
    ))
  return { Component: lazy(load), preload: load }
}

export const ClusterFormDialog = lazyNamed(() =>
  import('../cluster-form/ClusterFormModal').then((m) => m.ClusterFormModal),
)
export const NewHostDialog = lazyNamed(() =>
  import('../host-form/NewHostModal').then((m) => m.NewHostModal),
)
export const NewStorageDomainDialog = lazyNamed(() =>
  import('../storage-domain-form/NewStorageDomainModal').then((m) => m.NewStorageDomainModal),
)
export const AttachStorageDomainDialog = lazyNamed(() =>
  import('../datacenter-form/AttachDataCenterStorageDomainModal').then(
    (m) => m.AttachDataCenterStorageDomainModal,
  ),
)

// Starts every step dialog's download. A failure is left to the dialog's
// render, which retries and, failing again, reaches the nearest error boundary.
export function preloadGuideActionDialogs() {
  for (const dialog of [
    ClusterFormDialog,
    NewHostDialog,
    NewStorageDomainDialog,
    AttachStorageDomainDialog,
  ]) {
    dialog.preload().catch(() => {})
  }
}
