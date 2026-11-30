import { describe, expect, it, vi } from 'vitest'
import { Suspense, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { prerender } from 'react-dom/static'
import type { GuideAction } from './guidePlan'

// The step dialogs are lazy, so each is stubbed with a marker of the props
// GuideActionModal scopes it with; prerender waits for the lazy chunks, the
// way the browser does before the dialog appears.
const stub =
  (name: string) =>
  (props: Record<string, unknown>): ReactNode => (
    <div data-dialog={name} data-props={JSON.stringify({ ...props, onClose: undefined })} />
  )
vi.mock('../cluster-form/ClusterFormModal', () => ({ ClusterFormModal: stub('ClusterFormModal') }))
vi.mock('../host-form/NewHostModal', () => ({ NewHostModal: stub('NewHostModal') }))
vi.mock('../storage-domain-form/NewStorageDomainModal', () => ({
  NewStorageDomainModal: stub('NewStorageDomainModal'),
}))
vi.mock('../datacenter-form/AttachDataCenterStorageDomainModal', () => ({
  AttachDataCenterStorageDomainModal: stub('AttachDataCenterStorageDomainModal'),
}))

const { GuideActionModal } = await import('./GuideActionModal')

function element(action: GuideAction) {
  return (
    <Suspense fallback={<span>loading dialog</span>}>
      <GuideActionModal action={action} onClose={() => {}} />
    </Suspense>
  )
}

async function render(action: GuideAction) {
  const { prelude } = await prerender(element(action))
  const html = await new Response(prelude).text()
  const match = html.match(/data-dialog="([^"]+)" data-props="([^"]+)"/)
  if (!match) throw new Error(`no dialog rendered: ${html}`)
  return { dialog: match[1], props: JSON.parse(match[2].replaceAll('&quot;', '"')) }
}

describe('GuideActionModal', () => {
  // first: no dialog chunk has been requested yet
  it('shows the Suspense fallback until the dialog chunk has loaded', () => {
    expect(renderToStaticMarkup(element({ kind: 'newCluster', dataCenterId: 'dc-1' }))).toContain(
      'loading dialog',
    )
  })

  it('opens New cluster scoped to the data center', async () => {
    expect(await render({ kind: 'newCluster', dataCenterId: 'dc-1' })).toEqual({
      dialog: 'ClusterFormModal',
      props: { isOpen: true, initialDataCenterId: 'dc-1' },
    })
  })

  it('opens New host scoped to the cluster', async () => {
    expect(await render({ kind: 'newHost', clusterId: 'cl-1' })).toEqual({
      dialog: 'NewHostModal',
      props: { isOpen: true, initialClusterId: 'cl-1' },
    })
  })

  it('opens New storage domain with the data center, function and host', async () => {
    expect(
      await render({
        kind: 'newStorageDomain',
        dataCenterId: 'dc-1',
        local: true,
        domainType: 'iso',
        hostName: 'host-1',
      }),
    ).toEqual({
      dialog: 'NewStorageDomainModal',
      props: {
        isOpen: true,
        initialDataCenter: { id: 'dc-1', local: true },
        initialDomainFunction: 'iso',
        initialHostName: 'host-1',
      },
    })
  })

  it('opens Attach storage domain for the data center and domain type', async () => {
    expect(
      await render({ kind: 'attachStorageDomain', dataCenterId: 'dc-1', domainType: 'iso' }),
    ).toEqual({
      dialog: 'AttachDataCenterStorageDomainModal',
      props: { isOpen: true, dataCenterId: 'dc-1', domainType: 'iso' },
    })
  })
})
