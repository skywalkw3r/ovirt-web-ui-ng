// @vitest-environment jsdom
import '../../test/env'
import { useState } from 'react'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPool, getPool, listPools } from '../../api/resources/pools'
import { getVm, getVmAllContentDevices } from '../../api/resources/vms'
import { setSessionToken } from '../../api/session'
import { FIND_TIMEOUT_MS, renderWithProviders } from '../../test/render'
import { PoolFormModal } from './PoolFormModal'

// The pool dialog against the mock engine. The transport is wrapped, not
// replaced (TemplateFormModal.test.tsx pattern): every request still lands in
// the mock, and the test reads back the bodies that were sent.
type Request = (path: string, opts?: unknown) => Promise<unknown>
const { requestSpy, passthrough } = vi.hoisted(() => ({
  requestSpy: vi.fn<(path: string, opts?: unknown) => Promise<unknown>>(),
  passthrough: { request: null as ((path: string, opts?: unknown) => Promise<unknown>) | null },
}))
vi.mock('../../api/transport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/transport')>()
  passthrough.request = actual.request as Request
  requestSpy.mockImplementation(actual.request as Request)
  return { ...actual, request: requestSpy }
})

// Every write to `path` (whatever its URL flags) with `method`, in order.
const writesTo = (method: string, path: string) =>
  requestSpy.mock.calls.filter(
    ([p, opts]) => p.split('?')[0] === path && (opts as { method?: string })?.method === method,
  )
// The body of every such write.
const bodiesOf = (method: string, path: string) =>
  writesTo(method, path).map(([, opts]) => (opts as { body?: unknown }).body)
// The full request path (with its URL flags) of every such write.
const urlsOf = (method: string, path: string) => writesTo(method, path).map(([p]) => p)

afterEach(() => {
  requestSpy.mockReset()
  requestSpy.mockImplementation(passthrough.request!)
})

const find = { timeout: FIND_TIMEOUT_MS }

// The create dialog as the pools page hosts it: mounted once, opened and
// closed through isOpen.
function ReopenablePoolForm() {
  const [isOpen, setIsOpen] = useState(true)
  return (
    <>
      <button type="button" onClick={() => setIsOpen(true)}>
        reopen
      </button>
      <PoolFormModal isOpen={isOpen} onClose={() => setIsOpen(false)} />
    </>
  )
}
const GiB = 1024 ** 3

// Reads made by the test itself (outside the rendered providers) need a session.
async function asTest<T>(read: () => Promise<T>): Promise<T> {
  setSessionToken('tok-test')
  return read()
}

describe('PoolFormModal (create)', () => {
  it('seeds the VM tabs from the template and posts only the overrides', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithProviders(<PoolFormModal isOpen onClose={onClose} />)

    // only General until a template is picked
    expect(await screen.findAllByRole('tab', {}, find)).toHaveLength(1)

    await user.type(screen.getByRole('textbox', { name: 'Pool name' }), 'qa-pool')
    const cluster = screen.getByRole('combobox', { name: 'Cluster' })
    await waitFor(() => expect(screen.getByRole('option', { name: 'Default' })).toBeTruthy(), find)
    await user.selectOptions(cluster, 'cluster-01')
    const template = screen.getByRole('combobox', { name: 'Template' })
    await waitFor(
      () => expect(screen.getByRole('option', { name: 'win2022-base' })).toBeTruthy(),
      find,
    )
    // Blank can never anchor a pool
    expect(screen.queryByRole('option', { name: 'Blank' })).toBeNull()
    await user.selectOptions(template, 'tpl-02')
    await user.clear(screen.getByRole('spinbutton', { name: 'Number of VMs' }))
    await user.type(screen.getByRole('spinbutton', { name: 'Number of VMs' }), '2')
    // a Windows template cannot be sealed
    await waitFor(
      () =>
        expect(
          (screen.getByRole('checkbox', { name: /Seal the VMs/ }) as HTMLInputElement).disabled,
        ).toBe(true),
      find,
    )

    // the template seeds Console: two monitors, USB locked to the template
    await user.click(await screen.findByRole('tab', { name: 'Console' }, find))
    const monitors = screen.getByRole('combobox', { name: 'Monitors' })
    expect((monitors as HTMLSelectElement).value).toBe('2')
    await user.selectOptions(monitors, '1')
    const usb = screen.getByRole('switch', { name: 'USB enabled' }) as HTMLInputElement
    expect(usb.disabled).toBe(true)
    // The sound card is on in the template. Only its all_content read says
    // so, and the switch waits for it; turning it off rides at pool level.
    const soundcard = (await screen.findByRole(
      'switch',
      { name: 'Soundcard enabled' },
      find,
    )) as HTMLInputElement
    expect(soundcard.checked).toBe(true)
    await user.click(soundcard)

    await user.click(screen.getByRole('tab', { name: 'Resource Allocation' }))
    // locked to the template's controller, and showing it
    const virtioScsi = screen.getByRole('switch', {
      name: 'VirtIO-SCSI Enabled',
    }) as HTMLInputElement
    expect(virtioScsi.disabled).toBe(true)
    expect(virtioScsi.checked).toBe(true)
    await user.selectOptions(screen.getByRole('combobox', { name: 'CPU Shares' }), '2048')

    await user.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled(), find)

    expect(urlsOf('POST', '/vmpools')).toEqual(['/vmpools?seal=false'])
    expect(bodiesOf('POST', '/vmpools')).toEqual([
      {
        name: 'qa-pool',
        cluster: { id: 'cluster-01' },
        template: { id: 'tpl-02' },
        use_latest_template_version: false,
        type: 'automatic',
        stateful: false,
        description: '',
        comment: '',
        size: 2,
        prestarted_vms: 0,
        max_user_vms: 1,
        soundcard_enabled: false,
        vm: { display: { monitors: 1 }, cpu_shares: 2048 },
      },
    ])

    // the mock builds the members from the template with the overrides on top
    const created = (await asTest(listPools)).find((pool) => pool.name === 'qa-pool')
    expect(created?.vm?.id).toBeDefined()
    const member = await asTest(() => getVm(created!.vm!.id!))
    expect(member).toMatchObject({
      name: 'qa-pool-1',
      memory: 8 * GiB,
      cpu_shares: 2048,
      display: { type: 'spice', monitors: 1 },
    })
    // the devices are on the all_content read only
    expect(await asTest(() => getVmAllContentDevices(created!.vm!.id!))).toMatchObject({
      soundcardEnabled: false,
      virtioScsiEnabled: true,
    })
  })

  it('leaves the device flags out when the template device read fails', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    requestSpy.mockImplementation((path, opts) =>
      path.startsWith('/templates?') && path.includes('all_content=true')
        ? Promise.reject(new Error('boom'))
        : passthrough.request!(path, opts),
    )
    renderWithProviders(<PoolFormModal isOpen onClose={onClose} />)

    await user.type(await screen.findByRole('textbox', { name: 'Pool name' }, find), 'dark-pool')
    await waitFor(() => expect(screen.getByRole('option', { name: 'Default' })).toBeTruthy(), find)
    await user.selectOptions(screen.getByRole('combobox', { name: 'Cluster' }), 'cluster-01')
    await waitFor(
      () => expect(screen.getByRole('option', { name: 'win2022-base' })).toBeTruthy(),
      find,
    )
    await user.selectOptions(screen.getByRole('combobox', { name: 'Template' }), 'tpl-02')

    // the dialog says why, and the device switches stay disabled
    expect(await screen.findByTestId('pool-form-devices-error', {}, find)).toBeTruthy()
    await user.click(screen.getByRole('tab', { name: 'Console' }))
    expect(
      (screen.getByRole('switch', { name: 'Soundcard enabled' }) as HTMLInputElement).disabled,
    ).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled(), find)
    const [body] = bodiesOf('POST', '/vmpools') as Record<string, unknown>[]
    expect(body).not.toHaveProperty('soundcard_enabled')
    expect(body).not.toHaveProperty('vm')
  })

  // rocky-9 is a two-version chain in the fixtures: tpl-03 (base version, 1)
  // and tpl-04 (hardened, 2).
  it('picks a template version or "latest" and sends Sealed as a URL flag', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithProviders(<PoolFormModal isOpen onClose={onClose} />)

    await user.type(await screen.findByRole('textbox', { name: 'Pool name' }, find), 'rocky-pool')
    await waitFor(() => expect(screen.getByRole('option', { name: 'Default' })).toBeTruthy(), find)
    await user.selectOptions(screen.getByRole('combobox', { name: 'Cluster' }), 'cluster-01')
    await waitFor(() => expect(screen.getByRole('option', { name: 'rocky-9' })).toBeTruthy(), find)
    // one entry per chain in the template picker
    expect(screen.getAllByRole('option', { name: 'rocky-9' })).toHaveLength(1)
    await user.selectOptions(screen.getByRole('combobox', { name: 'Template' }), 'tpl-03')

    // the base version is picked first, "latest" and the versions are offered
    const version = screen.getByRole('combobox', { name: 'Template version' }) as HTMLSelectElement
    expect(version.value).toBe('tpl-03')
    expect(Array.from(version.options).map((option) => option.text)).toEqual([
      'Latest version',
      'hardened (2)',
      'base version (1)',
    ])
    await user.selectOptions(version, 'latest')

    // a stateful pool is not offered "latest": it falls back to the version
    await user.click(screen.getByRole('switch', { name: 'Stateful' }))
    expect(version.value).toBe('tpl-04')
    expect(Array.from(version.options).map((option) => option.value)).not.toContain('latest')
    await user.click(screen.getByRole('switch', { name: 'Stateful' }))
    await user.selectOptions(version, 'latest')

    // the VM tabs are seeded from the version "latest" resolves to (4 GiB)
    await user.click(await screen.findByRole('tab', { name: 'System' }, find))
    await waitFor(
      () =>
        expect(
          (screen.getByRole('spinbutton', { name: 'Memory Size (GB)' }) as HTMLInputElement).value,
        ).toBe('4'),
      find,
    )
    await user.click(screen.getByRole('tab', { name: 'General' }))
    await user.click(screen.getByRole('checkbox', { name: /Seal the VMs/ }))

    await user.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled(), find)
    expect(urlsOf('POST', '/vmpools')).toEqual(['/vmpools?seal=true'])
    const [body] = bodiesOf('POST', '/vmpools') as Record<string, unknown>[]
    expect(body).toMatchObject({
      template: { id: 'tpl-04' },
      use_latest_template_version: true,
      stateful: false,
    })
    expect(body).not.toHaveProperty('seal')
    expect(body).not.toHaveProperty('vm')
  })

  it('starts from a blank draft every time it opens', async () => {
    // The pages keep the dialog mounted while closed.
    const user = userEvent.setup()
    renderWithProviders(<ReopenablePoolForm />)
    await user.type(await screen.findByRole('textbox', { name: 'Pool name' }, find), 'left-over')

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(await screen.findByRole('button', { name: 'reopen' }, find))
    const name = (await screen.findByRole(
      'textbox',
      { name: 'Pool name' },
      find,
    )) as HTMLInputElement
    expect(name.value).toBe('')
  })
})

describe('PoolFormModal (edit)', () => {
  it('shows the VM tabs read-only and sends only the changed pool fields', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const pool = await asTest(() => getPool('pool-01'))
    renderWithProviders(<PoolFormModal pool={pool} isOpen onClose={onClose} />)

    await user.click(await screen.findByRole('tab', { name: 'System' }, find))
    const memory = screen.getByRole('spinbutton', { name: 'Memory Size (GB)' })
    expect(memory.closest('fieldset')?.disabled).toBe(true)
    // the device switches show the pool VM's all_content read
    const devices = await asTest(() => getVmAllContentDevices(pool.vm!.id!))
    await user.click(screen.getByRole('tab', { name: 'Console' }))
    const soundcard = (await screen.findByRole(
      'switch',
      { name: 'Soundcard enabled' },
      find,
    )) as HTMLInputElement
    expect(soundcard.checked).toBe(devices.soundcardEnabled)
    expect(
      screen.getByText(
        'VM settings are fixed when the pool is created. VMs added by growing the pool copy them.',
      ),
    ).toBeTruthy()

    await user.click(screen.getByRole('tab', { name: 'General' }))
    const size = screen.getByRole('spinbutton', { name: 'Number of VMs' })
    await user.clear(size)
    await user.type(size, '6')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled(), find)

    expect(bodiesOf('PUT', '/vmpools/pool-01')).toEqual([{ size: 6 }])
    expect(urlsOf('PUT', '/vmpools/pool-01')).toEqual(['/vmpools/pool-01?seal=false'])
  })

  it('moves the pool to another template version, sending it only when changed', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const created = await asTest(() =>
      createPool({
        name: 'rocky-edit',
        cluster: { id: 'cluster-01' },
        template: { id: 'tpl-03' },
        use_latest_template_version: false,
        size: 2,
      }),
    )
    const pool = await asTest(() => getPool(created.id))
    renderWithProviders(<PoolFormModal pool={pool} isOpen onClose={onClose} />)

    // seeded from the pool read; the chain is offered, with "latest"
    const version = (await screen.findByRole(
      'combobox',
      { name: 'Template version' },
      find,
    )) as HTMLSelectElement
    await waitFor(() => expect(version.disabled).toBe(false), find)
    expect(version.value).toBe('tpl-03')
    expect(Array.from(version.options).map((option) => option.value)).toEqual([
      'latest',
      'tpl-04',
      'tpl-03',
    ])
    expect(screen.queryByTestId('pool-form-version-moved')).toBeNull()

    await user.selectOptions(version, 'tpl-04')
    expect(screen.getByTestId('pool-form-version-moved').textContent).toContain(
      "Saving moves the pool's existing VMs to this version.",
    )
    // back to the pool's own version: nothing to move
    await user.selectOptions(version, 'tpl-03')
    expect(screen.queryByTestId('pool-form-version-moved')).toBeNull()
    await user.selectOptions(version, 'tpl-04')
    await user.click(screen.getByRole('checkbox', { name: /Seal the VMs/ }))

    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled(), find)
    expect(bodiesOf('PUT', `/vmpools/${created.id}`)).toEqual([
      { template: { id: 'tpl-04' }, use_latest_template_version: false },
    ])
    expect(urlsOf('PUT', `/vmpools/${created.id}`)).toEqual([`/vmpools/${created.id}?seal=true`])

    // the mock moved the pool's VMs too
    const moved = await asTest(() => getPool(created.id))
    expect(moved.template?.id).toBe('tpl-04')
    const member = await asTest(() => getVm(moved.vm!.id!))
    expect(member.template?.id).toBe('tpl-04')
  })

  it('closes without a request when nothing changed', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const pool = await asTest(() => getPool('pool-02'))
    renderWithProviders(<PoolFormModal pool={pool} isOpen onClose={onClose} />)

    await user.click(await screen.findByRole('button', { name: 'Save' }, find))
    expect(onClose).toHaveBeenCalled()
    expect(bodiesOf('PUT', '/vmpools/pool-02')).toEqual([])
  })
})
