// @vitest-environment jsdom
import '../../test/env'
import { useState } from 'react'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import type { DataCenter } from '../../api/schemas/datacenter'
import { isSessionAdmin } from '../../api/session'
import { FIND_TIMEOUT_MS, renderWithProviders } from '../../test/render'
import { DataCenterFormModal } from './DataCenterFormModal'

// The draft lifecycle of the data center dialog as DataCentersPage and
// DataCenterDetailPage host it: mounted once, opened and closed through isOpen.

const find = { timeout: FIND_TIMEOUT_MS }

// These tests can finish before the sign-in's capability profile lands
// (~300 ms after login); let it land while the tree is still mounted, so its
// state update never outlives the jsdom environment.
afterEach(() => waitFor(() => expect(isSessionAdmin()).toBe(true), find))

const dataCenter = {
  id: 'dc-01',
  name: 'Default',
  description: 'The default data center',
  local: false,
  version: { major: 4, minor: 8 },
  quota_mode: 'disabled',
} as DataCenter

function Reopenable({ dc }: { dc?: DataCenter }) {
  const [isOpen, setIsOpen] = useState(true)
  return (
    <>
      <button type="button" onClick={() => setIsOpen(true)}>
        reopen
      </button>
      <span data-testid="state">{isOpen ? 'open' : 'closed'}</span>
      <DataCenterFormModal dataCenter={dc} isOpen={isOpen} onClose={() => setIsOpen(false)} />
    </>
  )
}

const nameField = () =>
  screen.findByRole('textbox', { name: 'Data center name' }, find) as Promise<HTMLInputElement>
const state = () => screen.getByTestId('state').textContent
const confirmHeading = () => screen.queryByRole('heading', { name: /Discard unsaved changes\?/ })

describe('DataCenterFormModal draft lifecycle', () => {
  it('closes untouched without asking', async () => {
    const user = userEvent.setup()
    renderWithProviders(<Reopenable dc={dataCenter} />)
    await nameField()

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(state()).toBe('closed')
    expect(confirmHeading()).toBeNull()
  })

  it('asks before discarding an edit, and reopens on the data center as it is', async () => {
    const user = userEvent.setup()
    renderWithProviders(<Reopenable dc={dataCenter} />)
    await user.type(await nameField(), '-renamed')

    await user.keyboard('{Escape}')
    expect(confirmHeading()).not.toBeNull()
    expect(state()).toBe('open')
    await user.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(state()).toBe('closed')

    await user.click(screen.getByRole('button', { name: 'reopen' }))
    expect((await nameField()).value).toBe('Default')
  })

  it('reopens New data center blank after a discarded draft', async () => {
    const user = userEvent.setup()
    renderWithProviders(<Reopenable />)
    await user.type(await nameField(), 'left-over')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(screen.getByRole('button', { name: 'Discard changes' }))

    await user.click(screen.getByRole('button', { name: 'reopen' }))
    expect((await nameField()).value).toBe('')
  })
})
