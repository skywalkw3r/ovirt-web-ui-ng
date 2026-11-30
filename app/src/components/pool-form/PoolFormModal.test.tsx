// @vitest-environment jsdom
import '../../test/env'
import { useState } from 'react'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dataCenterDetails } from '../../api/mock/handlers'
import { getPool, listPools } from '../../api/resources/pools'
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

// The body of every write to `path` with `method`, in order.
const bodiesOf = (method: string, path: string) =>
  requestSpy.mock.calls
    .filter(([p, opts]) => p === path && (opts as { method?: string })?.method === method)
    .map(([, opts]) => (opts as { body?: unknown }).body)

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

// Fill in the create dialog's required General fields with win2022-base as
// the template, and wait for the VM tabs it seeds.
async function pickTemplate(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.type(await screen.findByRole('textbox', { name: 'Pool name' }, find), name)
  await waitFor(() => expect(screen.getByRole('option', { name: 'Default' })).toBeTruthy(), find)
  await user.selectOptions(screen.getByRole('combobox', { name: 'Cluster' }), 'cluster-01')
  await waitFor(
    () => expect(screen.getByRole('option', { name: 'win2022-base' })).toBeTruthy(),
    find,
  )
  await user.selectOptions(screen.getByRole('combobox', { name: 'Template' }), 'tpl-02')
  await screen.findByRole('tab', { name: 'System' }, find)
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

    expect(bodiesOf('POST', '/vmpools')).toEqual([
      {
        name: 'qa-pool',
        cluster: { id: 'cluster-01' },
        template: { id: 'tpl-02' },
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

  it('seeds the General VM fields from the template and sends only the changed ones', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithProviders(<PoolFormModal isOpen onClose={onClose} />)
    await pickTemplate(user, 'general-pool')

    // win2022-base: Windows Server 2022, Q35 secure boot, desktop
    const os = (await screen.findByRole('combobox', {
      name: 'Operating system',
    })) as HTMLSelectElement
    await waitFor(() => expect(os.value).toBe('windows_2022'), find)
    const bios = screen.getByRole('combobox', { name: 'Chipset/Firmware type' })
    expect((bios as HTMLSelectElement).value).toBe('q35_secure_boot')
    const optimizedFor = screen.getByRole('combobox', { name: 'Optimized for' })
    expect((optimizedFor as HTMLSelectElement).value).toBe('desktop')
    // the mock data center does not enforce quota: no Quota row
    expect(screen.queryByRole('combobox', { name: 'Quota' })).toBeNull()

    await user.selectOptions(optimizedFor, 'server')
    await user.click(screen.getByRole('switch', { name: 'Delete protection' }))

    await user.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled(), find)
    const [body] = bodiesOf('POST', '/vmpools') as Record<string, unknown>[]
    expect(body.vm).toEqual({ type: 'server', delete_protected: true })
    expect(body).not.toHaveProperty('instance_type')

    const created = (await asTest(listPools)).find((pool) => pool.name === 'general-pool')
    const member = await asTest(() => getVm(created!.vm!.id!))
    expect(member).toMatchObject({
      os: { type: 'windows_2022' },
      type: 'server',
      delete_protected: true,
    })
  })

  it('refills the System fields from a chosen instance type and sends it at pool level', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithProviders(<PoolFormModal isOpen onClose={onClose} />)
    await pickTemplate(user, 'typed-pool')

    await user.click(await screen.findByRole('tab', { name: 'System' }, find))
    const memory = screen.getByRole('spinbutton', { name: 'Memory Size (GB)' }) as HTMLInputElement
    expect(memory.value).toBe('8')
    const instanceType = screen.getByRole('combobox', { name: 'Instance type' })
    await waitFor(() => expect(screen.getByRole('option', { name: 'Large' })).toBeTruthy(), find)
    expect((instanceType as HTMLSelectElement).value).toBe('')
    await user.selectOptions(instanceType, 'instance-type-large')
    // Large: 4 GiB, 2 sockets x 2 cores
    expect(memory.value).toBe('4')

    await user.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled(), find)
    const [body] = bodiesOf('POST', '/vmpools') as Record<string, unknown>[]
    expect(body.instance_type).toEqual({ id: 'instance-type-large' })
    // the engine applies the instance type itself: nothing in vm repeats it
    expect(body).not.toHaveProperty('vm')

    const created = (await asTest(listPools)).find((pool) => pool.name === 'typed-pool')
    const member = await asTest(() => getVm(created!.vm!.id!))
    expect(member).toMatchObject({
      memory: 4 * GiB,
      cpu: { topology: { sockets: 2, cores: 2 } },
    })
  })

  it('asks for a quota where the data center enforces one', async () => {
    dataCenterDetails['dc-01'].quota_mode = 'enabled'
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithProviders(<PoolFormModal isOpen onClose={onClose} />)
    await pickTemplate(user, 'quota-pool')

    const quota = await screen.findByRole('combobox', { name: 'Quota' }, find)
    await waitFor(
      () => expect(screen.getByRole('option', { name: 'dev-quota' })).toBeTruthy(),
      find,
    )
    // the template has no quota, and webadmin requires one
    expect((quota as HTMLSelectElement).value).toBe('')
    const create = screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement
    expect(create.disabled).toBe(true)

    await user.selectOptions(quota, 'quota-02')
    await waitFor(() => expect(create.disabled).toBe(false), find)
    await user.click(create)
    await waitFor(() => expect(onClose).toHaveBeenCalled(), find)
    const [body] = bodiesOf('POST', '/vmpools') as Record<string, unknown>[]
    expect(body.vm).toEqual({ quota: { id: 'quota-02' } })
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
  })

  it('shows the General VM fields and the instance type read-only', async () => {
    const user = userEvent.setup()
    const pool = await asTest(() => getPool('pool-01'))
    const vm = await asTest(() => getVm(pool.vm!.id!))
    renderWithProviders(<PoolFormModal pool={pool} isOpen onClose={vi.fn()} />)

    const optimizedFor = (await screen.findByRole(
      'combobox',
      { name: 'Optimized for' },
      find,
    )) as HTMLSelectElement
    expect(optimizedFor.value).toBe(vm.type ?? 'server')
    expect(optimizedFor.closest('fieldset')?.disabled).toBe(true)
    const deleteProtection = screen.getByRole('switch', {
      name: 'Delete protection',
    }) as HTMLInputElement
    expect(deleteProtection.checked).toBe(vm.delete_protected === true)
    expect(deleteProtection.matches(':disabled')).toBe(true)

    await user.click(screen.getByRole('tab', { name: 'System' }))
    const instanceType = screen.getByRole('combobox', { name: 'Instance type' })
    expect(instanceType.closest('fieldset')?.disabled).toBe(true)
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
