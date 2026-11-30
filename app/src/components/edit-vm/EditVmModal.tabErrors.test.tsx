// @vitest-environment jsdom
import '../../test/env'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { Vm } from '../../api/schemas/vm'
import { FIND_TIMEOUT_MS, renderWithProviders } from '../../test/render'
import { EditVmModal } from './EditVmModal'

const GiB = 1024 * 1024 * 1024
const find = { timeout: FIND_TIMEOUT_MS }

// vm-05 exists in the mock engine; the read model is the pinning test's.
const vm = {
  id: 'vm-05',
  name: 'vm-05',
  status: 'down',
  memory: 4 * GiB,
  memory_policy: { guaranteed: 4 * GiB, max: 16 * GiB },
  cluster: { id: 'cluster-01' },
  cpu: { architecture: 'x86_64', topology: { sockets: 4, cores: 1, threads: 1 } },
} as Vm

// Issue 75: an invalid field on a tab the user is not looking at disables Save;
// the tab rail must say which tab holds it.
describe('EditVmModal tab error markers', () => {
  it('marks General while System is open and Name is empty', async () => {
    const user = userEvent.setup()
    renderWithProviders(<EditVmModal vm={vm} isOpen onClose={vi.fn()} />)

    const name = await screen.findByRole('textbox', { name: 'Virtual machine name' }, find)
    await waitFor(() => expect((name as HTMLInputElement).value).toBe('vm-05'), find)
    expect(screen.getByRole('tab', { name: 'General' })).toBeTruthy()

    await user.clear(name)
    await user.click(screen.getByRole('tab', { name: 'System' }))

    expect(screen.getByRole('tab', { name: 'General (has errors)' })).toBeTruthy()
    expect(screen.getByTestId('edit-vm-tab-general-error')).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'System' })).toBeTruthy()
    expect(screen.queryByTestId('edit-vm-tab-system-error')).toBeNull()
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true)

    await user.click(screen.getByRole('tab', { name: 'General (has errors)' }))
    await user.type(screen.getByRole('textbox', { name: 'Virtual machine name' }), 'vm-05b')

    expect(screen.getByRole('tab', { name: 'General' })).toBeTruthy()
    expect(screen.queryByTestId('edit-vm-tab-general-error')).toBeNull()
  })

  it('marks System, not General, when the memory sizes conflict', async () => {
    const user = userEvent.setup()
    renderWithProviders(<EditVmModal vm={vm} isOpen onClose={vi.fn()} />)

    await user.click(await screen.findByRole('tab', { name: 'System' }, find))
    const max = await screen.findByRole('spinbutton', { name: 'Maximum memory (GB)' }, find)
    await waitFor(() => expect((max as HTMLInputElement).value).toBe('16'), find)
    // a maximum below the 4 GiB memory size fails vmMemoryError
    await user.clear(max)
    await user.type(max, '1')
    await user.click(screen.getByRole('tab', { name: 'General' }))

    expect(screen.getByRole('tab', { name: 'System (has errors)' })).toBeTruthy()
    expect(screen.getByTestId('edit-vm-tab-system-error')).toBeTruthy()
    expect(screen.queryByTestId('edit-vm-tab-general-error')).toBeNull()
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
