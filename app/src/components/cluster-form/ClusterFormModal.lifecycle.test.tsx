// @vitest-environment jsdom
import '../../test/env'
import { useState } from 'react'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isSessionAdmin } from '../../api/session'
import { FIND_TIMEOUT_MS, renderWithProviders } from '../../test/render'
import { ClusterFormModal } from './ClusterFormModal'

// The cluster dialog's draft lifecycle against the mock engine (the static
// markup suite in ClusterFormModal.test.tsx cannot click). The management
// network the dialog preselects for the data center it opened on is part of
// the seed, so it does not count as an edit.

const find = { timeout: FIND_TIMEOUT_MS }

// A short test can finish before the sign-in's capability profile lands; let
// it land while the tree is mounted, so its update never outlives jsdom.
afterEach(() => waitFor(() => expect(isSessionAdmin()).toBe(true), find))

const managementNetwork = () =>
  screen.findByRole('combobox', { name: 'Management network' }, find) as Promise<HTMLSelectElement>
const confirmHeading = () => screen.queryByRole('heading', { name: /Discard unsaved changes\?/ })

// ClustersPage keeps New cluster mounted and toggles isOpen.
function Reopenable() {
  const [isOpen, setIsOpen] = useState(true)
  return (
    <>
      <button type="button" onClick={() => setIsOpen(true)}>
        reopen
      </button>
      <ClusterFormModal isOpen={isOpen} onClose={() => setIsOpen(false)} />
    </>
  )
}

describe('ClusterFormModal draft lifecycle', () => {
  it('closes a New cluster scoped to a data center without asking, after the preselection', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithProviders(<ClusterFormModal isOpen initialDataCenterId="dc-01" onClose={onClose} />)
    const select = await managementNetwork()
    await waitFor(() => expect(select.value).not.toBe(''), find)

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(confirmHeading()).toBeNull()
  })

  it('asks before discarding a typed name, then reopens blank', async () => {
    const user = userEvent.setup()
    renderWithProviders(<Reopenable />)
    const name = (await screen.findByRole(
      'textbox',
      { name: 'Cluster name' },
      find,
    )) as HTMLInputElement
    await user.type(name, 'left-over')

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(confirmHeading()).not.toBeNull()
    await user.click(screen.getByRole('button', { name: 'Discard changes' }))

    await user.click(await screen.findByRole('button', { name: 'reopen' }, find))
    const reopened = (await screen.findByRole(
      'textbox',
      { name: 'Cluster name' },
      find,
    )) as HTMLInputElement
    expect(reopened.value).toBe('')
  })
})
