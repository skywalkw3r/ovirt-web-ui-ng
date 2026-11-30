// @vitest-environment jsdom
import '../../test/env'
import { useState } from 'react'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetVmRouteMocks } from '../../api/mock/routes/vm'
import type { Vm } from '../../api/schemas/vm'
import { FIND_TIMEOUT_MS, renderWithProviders } from '../../test/render'
import { EditVmModal } from './EditVmModal'

// The Edit VM draft lifecycle (forms/useDraftLifecycle): closing a dirty draft
// asks first, an untouched one closes straight away, and a reopened dialog
// starts from the VM again, its subcollection folds included.

const find = { timeout: FIND_TIMEOUT_MS }
const GiB = 1024 * 1024 * 1024

// vm-02 carries a watchdog in the mock engine (routes/vm.ts).
const vm = {
  id: 'vm-02',
  name: 'web-02',
  status: 'down',
  memory: 4 * GiB,
  memory_policy: { guaranteed: 4 * GiB, max: 16 * GiB },
  cluster: { id: 'cluster-01' },
  cpu: { architecture: 'x86_64', topology: { sockets: 1, cores: 1, threads: 1 } },
} as Vm

afterEach(() => resetVmRouteMocks())

const nameField = () =>
  screen.findByRole('textbox', { name: 'Virtual machine name' }, find) as Promise<HTMLInputElement>
const confirmHeading = () => screen.queryByRole('heading', { name: /Discard unsaved changes\?/ })

// Waits for the watchdog read to be folded into draft and baseline, so the
// "untouched" checks run after every seed has landed.
async function watchdogSeeded(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('tab', { name: 'High Availability' }, find))
  const model = (await screen.findByRole(
    'combobox',
    { name: 'Watchdog model' },
    find,
  )) as HTMLSelectElement
  await waitFor(() => expect(model.value).toBe('i6300esb'), find)
  await user.click(screen.getByRole('tab', { name: 'General' }))
}

// The modal as a page hosts it when it keeps it mounted: toggled by isOpen.
function Reopenable() {
  const [isOpen, setIsOpen] = useState(true)
  return (
    <>
      <button type="button" onClick={() => setIsOpen(true)}>
        reopen
      </button>
      <EditVmModal vm={vm} isOpen={isOpen} onClose={() => setIsOpen(false)} />
    </>
  )
}

describe('EditVmModal draft lifecycle', () => {
  it('closes an untouched dialog without asking, once every seed has landed', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithProviders(<EditVmModal vm={vm} isOpen onClose={onClose} />)
    await watchdogSeeded(user)

    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(confirmHeading()).toBeNull()
  })

  it('asks before Escape or Cancel discards an edit', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithProviders(<EditVmModal vm={vm} isOpen onClose={onClose} />)
    await user.type(await nameField(), '-renamed')

    await user.keyboard('{Escape}')
    expect(confirmHeading()).not.toBeNull()
    await user.click(screen.getByRole('button', { name: 'Keep editing' }))
    await waitFor(() => expect(confirmHeading()).toBeNull())
    expect((await nameField()).value).toBe('web-02-renamed')
    expect(onClose).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(await screen.findByRole('button', { name: 'Discard changes' }, find))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('reopens on the VM as it is, not the discarded draft', async () => {
    const user = userEvent.setup()
    renderWithProviders(<Reopenable />)
    await watchdogSeeded(user)
    await user.type(await nameField(), '-discarded')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(await screen.findByRole('button', { name: 'Discard changes' }, find))

    await user.click(await screen.findByRole('button', { name: 'reopen' }, find))
    expect((await nameField()).value).toBe('web-02')
    // the watchdog fold runs again for the fresh draft, which is clean
    await watchdogSeeded(user)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(confirmHeading()).toBeNull()
    await waitFor(() =>
      expect(screen.queryByRole('textbox', { name: 'Virtual machine name' })).toBeNull(),
    )
  })
})
