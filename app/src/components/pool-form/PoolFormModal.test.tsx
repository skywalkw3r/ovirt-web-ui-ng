// @vitest-environment jsdom
import '../../test/env'
import { useState } from 'react'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dataCenterDetails } from '../../api/mock/handlers'
import {
  createPool,
  getPool,
  getPoolAllContent,
  listPools,
  updatePool,
} from '../../api/resources/pools'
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

type User = ReturnType<typeof userEvent.setup>

// Fill General up to a picked template, the way a user starts a New pool.
async function startPool(user: User, name: string, templateId: string) {
  await user.type(await screen.findByRole('textbox', { name: 'Pool name' }, find), name)
  await waitFor(() => expect(screen.getByRole('option', { name: 'Default' })).toBeTruthy(), find)
  await user.selectOptions(screen.getByRole('combobox', { name: 'Cluster' }), 'cluster-01')
  await waitFor(
    () => expect(screen.getByRole('option', { name: 'win2022-base' })).toBeTruthy(),
    find,
  )
  await user.selectOptions(screen.getByRole('combobox', { name: 'Template' }), templateId)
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
        auto_storage_select: false,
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

  it('seeds Initial Run, Host, Boot Options and the RNG from the template', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithProviders(<PoolFormModal isOpen onClose={onClose} />)

    await user.type(await screen.findByRole('textbox', { name: 'Pool name' }, find), 'linux-pool')
    await waitFor(() => expect(screen.getByRole('option', { name: 'Default' })).toBeTruthy(), find)
    await user.selectOptions(screen.getByRole('combobox', { name: 'Cluster' }), 'cluster-01')
    await waitFor(
      () => expect(screen.getByRole('option', { name: 'centos-stream-9' })).toBeTruthy(),
      find,
    )
    await user.selectOptions(screen.getByRole('combobox', { name: 'Template' }), 'tpl-01')

    // Initial Run: the template's cloud-init, its stored password left empty
    await user.click(await screen.findByRole('tab', { name: 'Initial Run' }, find))
    expect(
      (screen.getByRole('switch', { name: 'Configure Initial Run' }) as HTMLInputElement).checked,
    ).toBe(true)
    const hostname = screen.getByRole('textbox', { name: 'VM Hostname' }) as HTMLInputElement
    expect(hostname.value).toBe('centos.example.com')
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('')
    expect(
      screen.getByText('The template has a stored password. Leave this empty to keep it.'),
    ).toBeTruthy()
    await user.clear(hostname)
    await user.type(hostname, 'pool.example.com')

    // Host: pin to node-01, manual CPU pinning, no migration
    await user.click(screen.getByRole('tab', { name: 'Host' }))
    expect(
      screen.getByText('Virtual NUMA nodes come from the template. A pool cannot change them.'),
    ).toBeTruthy()
    await user.click(screen.getByRole('radio', { name: 'Specific Host(s)' }))
    await user.click(await screen.findByRole('checkbox', { name: 'node-01' }, find))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Migration mode' }), 'pinned')
    await user.selectOptions(screen.getByRole('combobox', { name: 'CPU pinning policy' }), 'manual')
    await user.type(screen.getByRole('textbox', { name: 'CPU pinning topology' }), '0#0')

    await user.click(screen.getByRole('tab', { name: 'Boot Options' }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Second Device' }), 'network')

    // RNG: the template's device, which the pool cannot remove
    await user.click(screen.getByRole('tab', { name: 'Random Generator' }))
    const rng = (await screen.findByRole(
      'checkbox',
      { name: 'Enable Random Generator device' },
      find,
    )) as HTMLInputElement
    await waitFor(() => expect(rng.checked).toBe(true), find)
    expect(rng.disabled).toBe(true)
    const bytes = screen.getByRole('spinbutton', { name: 'Bytes per period' })
    await user.clear(bytes)
    await user.type(bytes, '128')

    await user.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled(), find)

    const [body] = bodiesOf('POST', '/vmpools') as { vm: Record<string, unknown> }[]
    expect(body?.vm).toMatchObject({
      initialization: { host_name: 'pool.example.com', user_name: 'cloud-user' },
      // both axes: the engine resets the hosts whenever the element is sent
      placement_policy: { affinity: 'pinned', hosts: { host: [{ id: 'host-01' }] } },
      cpu_pinning_policy: 'manual',
      cpu: { cpu_tune: { vcpu_pins: { vcpu_pin: [{ vcpu: 0, cpu_set: '0' }] } } },
      os: { boot: { devices: { device: ['hd', 'network'] } } },
      rng_device: { source: 'urandom', rate: { bytes: 128, period: 1000 } },
    })
    // never a placeholder for the stored password
    expect(body?.vm.initialization).not.toHaveProperty('root_password')

    // the mock builds the members the engine's way: the stored password stays
    const created = (await asTest(listPools)).find((pool) => pool.name === 'linux-pool')
    const member = await asTest(() => getVm(created!.vm!.id!))
    expect(member).toMatchObject({
      initialization: { host_name: 'pool.example.com', root_password: '******' },
      placement_policy: { affinity: 'pinned', hosts: { host: [{ id: 'host-01' }] } },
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

  it('lists where the template disks go and sends auto_storage_select', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithProviders(<PoolFormModal isOpen onClose={onClose} />)

    await user.type(await screen.findByRole('textbox', { name: 'Pool name' }, find), 'sd-pool')
    await waitFor(() => expect(screen.getByRole('option', { name: 'Default' })).toBeTruthy(), find)
    await user.selectOptions(screen.getByRole('combobox', { name: 'Cluster' }), 'cluster-01')
    await waitFor(
      () => expect(screen.getByRole('option', { name: 'centos-stream-9' })).toBeTruthy(),
      find,
    )
    // tpl-01: centos9_root is copied to data and hosted_storage, centos9_data
    // sits on data only
    await user.selectOptions(screen.getByRole('combobox', { name: 'Template' }), 'tpl-01')
    await user.click(await screen.findByRole('tab', { name: 'Resource Allocation' }, find))

    const autoSelect = screen.getByRole('switch', {
      name: 'Auto select target',
    }) as HTMLInputElement
    expect(autoSelect.checked).toBe(false)
    const table = await screen.findByRole(
      'grid',
      { name: 'Template disks and their storage domains' },
      find,
    )
    const rowText = () =>
      Array.from(table.querySelectorAll('tbody tr')).map((row) =>
        Array.from(row.querySelectorAll('td')).map((cell) => cell.textContent),
      )
    // off: the first active domain holding a copy of each disk
    await waitFor(
      () =>
        expect(rowText()).toEqual([
          ['centos9_root', '20 GiB', 'data'],
          ['centos9_data', '50 GiB', 'data'],
        ]),
      find,
    )
    // on: the engine picks among the domains holding a copy
    await user.click(autoSelect)
    expect(rowText()).toEqual([
      ['centos9_root', '20 GiB', 'One of: data, hosted_storage'],
      ['centos9_data', '50 GiB', 'data'],
    ])

    await user.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled(), find)
    const [body] = bodiesOf('POST', '/vmpools') as Record<string, unknown>[]
    expect(body).toMatchObject({ name: 'sd-pool', auto_storage_select: true })
  })

  it('seeds the TPM from the template and sends a change at pool level', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithProviders(<PoolFormModal isOpen onClose={onClose} />)
    await startPool(user, 'tpm-off-pool', 'tpl-02')

    // tpl-02 has a TPM device (Windows Server 2022 on UEFI with secure boot).
    // Only its all_content read says so; the toggle waits for it.
    await user.click(await screen.findByRole('tab', { name: 'Resource Allocation' }, find))
    const tpm = (await screen.findByRole(
      'switch',
      { name: 'TPM Device Enabled' },
      find,
    )) as HTMLInputElement
    expect(tpm.checked).toBe(true)
    expect(tpm.disabled).toBe(false)
    await user.click(tpm)

    await user.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled(), find)
    const [body] = bodiesOf('POST', '/vmpools') as Record<string, unknown>[]
    expect(body.tpm_enabled).toBe(false)
    expect(body).not.toHaveProperty('vm')

    // the mock gives the members no TPM
    const created = (await asTest(listPools)).find((pool) => pool.name === 'tpm-off-pool')
    expect((await asTest(() => getVmAllContentDevices(created!.vm!.id!))).tpmEnabled).toBe(false)
  })

  it('keeps the TPM off with the reason when the guest OS cannot hold one', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithProviders(<PoolFormModal isOpen onClose={onClose} />)
    // tpl-01's guest OS (other_linux) does not support a TPM
    await startPool(user, 'linux-pool', 'tpl-01')

    await user.click(await screen.findByRole('tab', { name: 'Resource Allocation' }, find))
    await waitFor(
      () => expect(screen.getByText('Guest OS version is not supported')).toBeTruthy(),
      find,
    )
    const tpm = screen.getByRole('switch', { name: 'TPM Device Enabled' }) as HTMLInputElement
    expect(tpm.checked).toBe(false)
    expect(tpm.disabled).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled(), find)
    const [body] = bodiesOf('POST', '/vmpools') as Record<string, unknown>[]
    expect(body).not.toHaveProperty('tpm_enabled')
  })

  it('sends the SPICE proxy override as the pool-level display.proxy', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithProviders(<PoolFormModal isOpen onClose={onClose} />)
    await startPool(user, 'proxy-pool', 'tpl-02')

    await user.click(await screen.findByRole('tab', { name: 'Console' }, find))
    // no address field until the override is on
    expect(screen.queryByRole('textbox', { name: 'Overridden SPICE proxy address' })).toBeNull()
    await user.click(screen.getByRole('switch', { name: 'Override SPICE proxy' }))
    const create = screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement
    // an override needs an address
    expect(
      screen.getByText('Enter the SPICE proxy address, or turn the override off.'),
    ).toBeTruthy()
    expect(create.disabled).toBe(true)
    const address = screen.getByRole('textbox', { name: 'Overridden SPICE proxy address' })
    await user.type(address, 'http://proxy example')
    expect(screen.getByText(/Enter the address as \[protocol:\/\/\]host\[:port\]/)).toBeTruthy()
    expect(create.disabled).toBe(true)
    // the Console tab carries the error marker while the address is invalid
    expect(screen.getByRole('tab', { name: 'Console (has errors)' })).toBeTruthy()
    await user.clear(address)
    await user.type(address, 'http://proxy.example.com:3128')
    expect(create.disabled).toBe(false)
    expect(screen.getByRole('tab', { name: 'Console' })).toBeTruthy()

    await user.click(create)
    await waitFor(() => expect(onClose).toHaveBeenCalled(), find)
    const [body] = bodiesOf('POST', '/vmpools') as Record<string, unknown>[]
    expect(body.display).toEqual({ proxy: 'http://proxy.example.com:3128' })
    // the VM's display block is not touched
    expect(body).not.toHaveProperty('vm')
    const created = (await asTest(listPools)).find((pool) => pool.name === 'proxy-pool')
    expect(created?.display?.proxy).toBe('http://proxy.example.com:3128')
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

    // a typed name is an unsaved change: Cancel asks before discarding it
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(await screen.findByRole('button', { name: 'Discard changes' }, find))
    await user.click(await screen.findByRole('button', { name: 'reopen' }, find))
    const name = (await screen.findByRole(
      'textbox',
      { name: 'Pool name' },
      find,
    )) as HTMLInputElement
    expect(name.value).toBe('')
  })

  it('asks before Escape discards a typed draft, and keeps it on Keep editing', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithProviders(<PoolFormModal isOpen onClose={onClose} />)
    const name = await screen.findByRole('textbox', { name: 'Pool name' }, find)
    await user.type(name, 'draft-pool')

    await user.keyboard('{Escape}')
    await screen.findByRole('heading', { name: /Discard unsaved changes\?/ }, find)
    expect(onClose).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Keep editing' }))
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Discard changes' })).toBeNull(),
    )
    expect(onClose).not.toHaveBeenCalled()
    expect((screen.getByRole('textbox', { name: 'Pool name' }) as HTMLInputElement).value).toBe(
      'draft-pool',
    )
  })

  it('closes an untouched draft without asking', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithProviders(<PoolFormModal isOpen onClose={onClose} />)
    await screen.findByRole('textbox', { name: 'Pool name' }, find)

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'Discard changes' })).toBeNull()
  })
})

describe('PoolFormModal (edit)', () => {
  const POOL_READ = '/vmpools/pool-01?all_content=true'
  const readPaths = () => requestSpy.mock.calls.map(([path]) => path)

  it('closes untouched once the pool read has landed, asks for an edit, and reopens as stored', async () => {
    const user = userEvent.setup()
    const pool = await asTest(() => getPool('pool-01'))
    function ReopenableEdit() {
      const [isOpen, setIsOpen] = useState(true)
      return (
        <>
          <button type="button" onClick={() => setIsOpen(true)}>
            reopen
          </button>
          <span data-testid="state">{isOpen ? 'open' : 'closed'}</span>
          <PoolFormModal pool={pool} isOpen={isOpen} onClose={() => setIsOpen(false)} />
        </>
      )
    }
    renderWithProviders(<ReopenableEdit />)
    // every read behind the VM tabs has landed
    await user.click(await screen.findByRole('tab', { name: 'System' }, find))
    await waitFor(() => expect(readPaths()).toContain(POOL_READ), find)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByTestId('state').textContent).toBe('closed')
    expect(screen.queryByRole('button', { name: 'Discard changes' })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'reopen' }))
    await user.click(await screen.findByRole('tab', { name: 'General' }, find))
    const size = (await screen.findByRole(
      'spinbutton',
      { name: 'Number of VMs' },
      find,
    )) as HTMLInputElement
    const stored = size.value
    await user.clear(size)
    await user.type(size, '9')
    await user.keyboard('{Escape}')
    await user.click(await screen.findByRole('button', { name: 'Discard changes' }, find))
    expect(screen.getByTestId('state').textContent).toBe('closed')

    await user.click(screen.getByRole('button', { name: 'reopen' }))
    expect(
      ((await screen.findByRole('spinbutton', { name: 'Number of VMs' }, find)) as HTMLInputElement)
        .value,
    ).toBe(stored)
    expect(bodiesOf('PUT', '/vmpools/pool-01')).toEqual([])
  })

  it('shows the pool VM configuration read-only and sends only the changed pool fields', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const pool = await asTest(() => getPool('pool-01'))
    renderWithProviders(<PoolFormModal pool={pool} isOpen onClose={onClose} />)

    await user.click(await screen.findByRole('tab', { name: 'System' }, find))
    const memory = screen.getByRole('spinbutton', { name: 'Memory Size (GB)' }) as HTMLInputElement
    expect(memory.closest('fieldset')?.disabled).toBe(true)
    // the pool read's VM configuration (db-01, 16 GiB), not a member VM read
    expect(memory.value).toBe('16')
    expect(readPaths()).toContain(POOL_READ)
    // (only the Host tab's NUMA view reads the member VM: the pool read has no
    // NUMA nodes)
    expect(
      readPaths().some((path) => path.startsWith('/vms/') && !path.endsWith('/numanodes')),
    ).toBe(false)
    await user.click(screen.getByRole('tab', { name: 'Console' }))
    expect(
      screen.getByText(
        'VM settings are fixed when the pool is created. VMs added by growing the pool copy them.',
      ),
    ).toBeTruthy()

    // General names the template the pool read links by id
    await user.click(screen.getByRole('tab', { name: 'General' }))
    const template = screen.getByRole('textbox', { name: 'Template' }) as HTMLInputElement
    await waitFor(() => expect(template.value).toBe('centos-stream-9'), find)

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

  it('shows the Initial Run, Host, Boot Options and RNG tabs read-only', async () => {
    const user = userEvent.setup()
    const pool = await asTest(() => getPool('pool-01'))
    renderWithProviders(<PoolFormModal pool={pool} isOpen onClose={vi.fn()} />)

    await user.click(await screen.findByRole('tab', { name: 'Initial Run' }, find))
    expect(
      screen.getByRole('switch', { name: 'Configure Initial Run' }).closest('fieldset')?.disabled,
    ).toBe(true)
    await user.click(screen.getByRole('tab', { name: 'Host' }))
    expect(
      screen.getByRole('radio', { name: 'Any Host in Cluster' }).closest('fieldset')?.disabled,
    ).toBe(true)
    await user.click(screen.getByRole('tab', { name: 'Boot Options' }))
    expect(
      screen.getByRole('combobox', { name: 'First Device' }).closest('fieldset')?.disabled,
    ).toBe(true)
    await user.click(screen.getByRole('tab', { name: 'Random Generator' }))
    expect(
      screen.getByRole('checkbox', { name: 'Enable Random Generator device' }).closest('fieldset')
        ?.disabled,
    ).toBe(true)
  })

  it('shows auto select target read-only, outside the VM fieldset', async () => {
    // pool-01 carries auto_storage_select: 'true' in the fixtures; the engine
    // refuses a change, so it is never sent
    const user = userEvent.setup()
    const pool = await asTest(() => getPool('pool-01'))
    renderWithProviders(<PoolFormModal pool={pool} isOpen onClose={vi.fn()} />)

    await user.click(await screen.findByRole('tab', { name: 'Resource Allocation' }, find))
    const autoSelect = screen.getByRole('textbox', {
      name: 'Auto select target',
    }) as HTMLInputElement
    expect(autoSelect.value).toBe('Yes')
    expect(autoSelect.readOnly).toBe(true)
    expect(autoSelect.closest('fieldset')).toBeNull()
    expect(screen.queryByRole('switch', { name: 'Auto select target' })).toBeNull()
  })

  it('shows the device flags the pool read carries', async () => {
    // The pool VM's devices as doPopulate serves them, in string form.
    requestSpy.mockImplementation(async (path, opts) => {
      const body = await passthrough.request!(path, opts)
      if (path !== POOL_READ) return body
      const read = body as { vm: Record<string, unknown> }
      return {
        ...read,
        vm: { ...read.vm, console: { enabled: 'true' }, soundcard_enabled: 'true' },
      }
    })
    const user = userEvent.setup()
    const pool = await asTest(() => getPool('pool-01'))
    renderWithProviders(<PoolFormModal pool={pool} isOpen onClose={vi.fn()} />)

    await user.click(await screen.findByRole('tab', { name: 'Console' }, find))
    const soundcard = (await screen.findByRole(
      'switch',
      { name: 'Soundcard enabled' },
      find,
    )) as HTMLInputElement
    expect(soundcard.checked).toBe(true)
    const serial = screen.getByRole('switch', {
      name: 'Enable VirtIO serial console',
    }) as HTMLInputElement
    expect(serial.checked).toBe(true)
    expect(screen.queryByTestId('pool-form-devices-error')).toBeNull()
  })

  it('offers a retry when the pool read fails, then shows the VM tabs', async () => {
    let failures = 1
    requestSpy.mockImplementation((path, opts) => {
      if (path === POOL_READ && failures > 0) {
        failures -= 1
        return Promise.reject(new Error('boom'))
      }
      return passthrough.request!(path, opts)
    })
    const user = userEvent.setup()
    const pool = await asTest(() => getPool('pool-01'))
    renderWithProviders(<PoolFormModal pool={pool} isOpen onClose={vi.fn()} />)

    expect(
      await screen.findByText('The pool VM settings could not be loaded.', { exact: false }, find),
    ).toBeTruthy()
    // General, plus a Console tab holding only the pool's own SPICE proxy
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['General', 'Console'])
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('tab', { name: 'System' }, find)).toBeTruthy()
  })

  it('shows General alone for a pool whose read carries no VM, and reads no more', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const pool = await asTest(() => getPool('pool-02'))
    expect(pool.vm).toBeUndefined()
    renderWithProviders(<PoolFormModal pool={pool} isOpen onClose={onClose} />)

    await user.click(await screen.findByRole('button', { name: 'Save' }, find))
    expect(onClose).toHaveBeenCalled()
    expect(bodiesOf('PUT', '/vmpools/pool-02')).toEqual([])
    // General, plus a Console tab holding only the pool's own SPICE proxy
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['General', 'Console'])
    expect(readPaths().some((path) => path.includes('all_content'))).toBe(false)
  })

  it('shows the pool VM TPM read-only', async () => {
    const user = userEvent.setup()
    const pool = await asTest(() => getPool('pool-01'))
    const full = await asTest(() => getPoolAllContent('pool-01'))
    renderWithProviders(<PoolFormModal pool={pool} isOpen onClose={vi.fn()} />)

    await user.click(await screen.findByRole('tab', { name: 'Resource Allocation' }, find))
    const tpm = (await screen.findByRole(
      'switch',
      { name: 'TPM Device Enabled' },
      find,
    )) as HTMLInputElement
    expect(tpm.checked).toBe(full.vm?.tpm_enabled ?? false)
    expect(tpm.closest('fieldset')?.disabled).toBe(true)
  })

  it('cannot turn the SPICE proxy override on for a pool without a graphical console', async () => {
    const user = userEvent.setup()
    // pool-01's VM (vm-03, db-01) has no graphics device in the fixtures
    const pool = await asTest(() => getPool('pool-01'))
    renderWithProviders(<PoolFormModal pool={pool} isOpen onClose={vi.fn()} />)

    await user.click(await screen.findByRole('tab', { name: 'System' }, find))
    await user.click(screen.getByRole('tab', { name: 'Console' }))
    const override = screen.getByRole('switch', { name: 'Override SPICE proxy' })
    expect((override as HTMLInputElement).disabled).toBe(true)
    expect(
      screen.getByText('Not available while the pool VMs have no graphical console.'),
    ).toBeTruthy()
  })

  it('keeps the SPICE proxy editable and sends it when it changed', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    // a pool whose VMs have a SPICE console (built from tpl-02)
    const created = await asTest(() =>
      createPool({
        name: 'spice-pool',
        cluster: { id: 'cluster-01' },
        template: { id: 'tpl-02' },
        size: 1,
      }),
    )
    const pool = await asTest(() => getPool(created.id))
    requestSpy.mockClear()
    renderWithProviders(<PoolFormModal pool={pool} isOpen onClose={onClose} />)

    await user.click(await screen.findByRole('tab', { name: 'System' }, find))
    await user.click(screen.getByRole('tab', { name: 'Console' }))
    const override = screen.getByRole('switch', { name: 'Override SPICE proxy' })
    // outside the read-only fieldset the other Console fields sit in
    expect(override.closest('fieldset')).toBeNull()
    expect((override as HTMLInputElement).disabled).toBe(false)
    await user.click(override)
    await user.type(
      screen.getByRole('textbox', { name: 'Overridden SPICE proxy address' }),
      'spice://proxy.example.com:3129',
    )
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled(), find)

    expect(bodiesOf('PUT', `/vmpools/${pool.id}`)).toEqual([
      { display: { proxy: 'spice://proxy.example.com:3129' } },
    ])
    expect((await asTest(() => getPool(pool.id))).display?.proxy).toBe(
      'spice://proxy.example.com:3129',
    )
  })

  it('clears a stored SPICE proxy with an empty string', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    // pool-02 has no pool VM link, so only the pool's own Console field shows
    await asTest(() => updatePool('pool-02', { display: { proxy: 'http://old.example.com:3128' } }))
    const pool = await asTest(() => getPool('pool-02'))
    requestSpy.mockClear()
    renderWithProviders(<PoolFormModal pool={pool} isOpen onClose={onClose} />)

    await user.click(await screen.findByRole('tab', { name: 'Console' }, find))
    const address = screen.getByRole('textbox', {
      name: 'Overridden SPICE proxy address',
    }) as HTMLInputElement
    expect(address.value).toBe('http://old.example.com:3128')
    await user.click(screen.getByRole('switch', { name: 'Override SPICE proxy' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled(), find)

    expect(bodiesOf('PUT', '/vmpools/pool-02')).toEqual([{ display: { proxy: '' } }])
    expect((await asTest(() => getPool('pool-02'))).display).toBeUndefined()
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
})
