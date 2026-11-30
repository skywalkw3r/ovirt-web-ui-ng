// @vitest-environment jsdom
import '../../test/env'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getVm } from '../../api/resources/vms'
import type { Vm } from '../../api/schemas/vm'
import { setSessionToken } from '../../api/session'
import { FIND_TIMEOUT_MS, renderWithProviders } from '../../test/render'
import { EditVmModal } from './EditVmModal'

// Video type, strict user checking, the disconnect delay and the custom
// compatibility version in the Edit VM modal against the mock engine. The
// transport is wrapped (EditVmModal.devices.test.tsx pattern) to read the PUT.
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

beforeEach(() => setSessionToken('tok-test'))

afterEach(() => {
  requestSpy.mockReset()
  requestSpy.mockImplementation(passthrough.request!)
})

const vmPutBodies = () =>
  requestSpy.mock.calls
    .filter(([path, opts]) => {
      const method = (opts as { method?: string } | undefined)?.method
      return method === 'PUT' && /^\/vms\/[^/]+(\?.*)?$/.test(path)
    })
    .map(([, opts]) => (opts as { body?: unknown }).body as Record<string, unknown>)

const find = { timeout: FIND_TIMEOUT_MS }

// vm-01 in the fixtures: VNC on a VGA device, BIOS firmware (q35_sea_bios),
// strict user checking on, pinned to compatibility level 4.7. Down, so a save
// goes straight through.
async function plainRead(id: string): Promise<Vm> {
  return { ...(await getVm(id)), status: 'down' }
}

const tab = async (user: ReturnType<typeof userEvent.setup>, name: string) =>
  user.click(await screen.findByRole('tab', { name }, find))

const select = async (name: string) =>
  (await screen.findByRole('combobox', { name }, find)) as HTMLSelectElement

const optionLabels = (element: HTMLSelectElement) =>
  Array.from(element.options).map((option) => option.textContent)

async function save(user: ReturnType<typeof userEvent.setup>, onClose: () => void) {
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(onClose).toHaveBeenCalled(), find)
}

describe('EditVmModal Console and System fields (#74)', () => {
  it('carries the video type along with the graphics protocol', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithProviders(<EditVmModal vm={await plainRead('vm-01')} isOpen onClose={onClose} />)

    await tab(user, 'Console')
    const video = await select('Video type')
    expect(video.value).toBe('vga')
    // BIOS firmware: no Bochs, and VNC never offers QXL
    expect(optionLabels(video)).toEqual(['VGA'])

    await user.selectOptions(await select('Graphics protocol'), 'spice')
    expect((await select('Video type')).value).toBe('qxl')
    await save(user, onClose)

    expect(vmPutBodies()).toHaveLength(1)
    expect(vmPutBodies()[0]!.display).toMatchObject({ type: 'spice', video_type: 'qxl' })
    expect((await getVm('vm-01')).display).toMatchObject({ type: 'spice', video_type: 'qxl' })
  })

  it('enables the delay for Shut down only and saves it with strict user checking', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithProviders(<EditVmModal vm={await plainRead('vm-01')} isOpen onClose={onClose} />)

    await tab(user, 'Console')
    const delay = (await screen.findByRole('spinbutton', {
      name: 'Disconnect action delay (minutes)',
    })) as HTMLInputElement
    expect(delay.disabled).toBe(true)
    await user.selectOptions(await select('Console disconnect action'), 'SHUTDOWN')
    expect(delay.disabled).toBe(false)
    await user.clear(delay)
    await user.type(delay, '10')

    const strict = screen.getByRole('switch', {
      name: 'Disable strict user checking',
    }) as HTMLInputElement
    expect(strict.checked).toBe(false)
    await user.click(strict)
    await save(user, onClose)

    expect(vmPutBodies()[0]!.display).toMatchObject({
      disconnect_action: 'SHUTDOWN',
      disconnect_action_delay: 10,
      allow_override: true,
    })
    // nothing else on the Console tab moved
    expect(vmPutBodies()[0]!.display).not.toHaveProperty('video_type')
    expect((await getVm('vm-01')).display).toMatchObject({
      allow_override: true,
      disconnect_action_delay: 10,
      // the display block merges: the untouched keys survive
      keyboard_layout: 'en-us',
    })
  })

  it('clears the custom compatibility version back to the cluster level', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithProviders(<EditVmModal vm={await plainRead('vm-01')} isOpen onClose={onClose} />)

    await tab(user, 'System')
    const version = await select('Custom compatibility version')
    expect(version.value).toBe('4.7')
    await user.selectOptions(version, '')
    await save(user, onClose)

    expect(vmPutBodies()[0]!.custom_compatibility_version).toEqual({})
    expect(await getVm('vm-01')).not.toHaveProperty('custom_compatibility_version')
  })

  it('leaves every new field out of a save that did not touch them', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithProviders(<EditVmModal vm={await plainRead('vm-01')} isOpen onClose={onClose} />)

    await tab(user, 'Resource Allocation')
    await user.click(
      await screen.findByRole('switch', { name: 'Memory Balloon Device Enabled' }, find),
    )
    await save(user, onClose)

    const body = vmPutBodies()[0]!
    expect(body).not.toHaveProperty('custom_compatibility_version')
    for (const key of ['video_type', 'allow_override', 'disconnect_action_delay']) {
      expect(body.display).not.toHaveProperty(key)
    }
  })

  it('hides the video type when the engine does not report one', async () => {
    const user = userEvent.setup()
    const vm = await plainRead('vm-01')
    const { video_type: _videoType, ...display } = vm.display ?? {}
    renderWithProviders(<EditVmModal vm={{ ...vm, display }} isOpen onClose={vi.fn()} />)

    await tab(user, 'Console')
    await select('Graphics protocol')
    expect(screen.queryByRole('combobox', { name: 'Video type' })).toBeNull()
  })
})
