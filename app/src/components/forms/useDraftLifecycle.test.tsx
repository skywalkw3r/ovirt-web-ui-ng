// @vitest-environment jsdom
import '../../test/env'
import { useState, type ReactElement } from 'react'
import {
  Button,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  TextInput,
} from '@patternfly/react-core'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { FIND_TIMEOUT_MS, renderWithProviders } from '../../test/render'
import { draftChanged, useDraftLifecycle } from './useDraftLifecycle'

const find = { timeout: FIND_TIMEOUT_MS }

// The harness dialog reads nothing from the engine, so it renders signed out:
// a sign-in would resolve the capability tier ~300 ms later, after these short
// tests and their jsdom environment are gone.
const render = (ui: ReactElement) => renderWithProviders(ui, { user: null })

// A minimal form dialog wired the way the app's dialogs use the hook: a draft
// and a baseline seeded from `value`, re-seeded on open, the Modal's onClose
// and Cancel through requestClose, and Save closing directly.
function NameDialog({
  value,
  isOpen,
  onClose,
  onSave,
}: {
  value: string
  isOpen: boolean
  onClose: () => void
  onSave: (name: string) => void
}) {
  const [baseline, setBaseline] = useState(value)
  const [draft, setDraft] = useState(value)
  const lifecycle = useDraftLifecycle({
    isOpen,
    isDirty: draftChanged(draft, baseline),
    onClose,
    labelId: 'name-dialog-title',
  })
  if (lifecycle.opened) {
    setBaseline(value)
    setDraft(value)
  }
  return (
    <Modal isOpen={isOpen} onClose={lifecycle.requestClose} aria-labelledby="name-dialog-title">
      <ModalHeader title="Rename" labelId="name-dialog-title" />
      <ModalBody>
        <TextInput aria-label="Name" value={draft} onChange={(_event, next) => setDraft(next)} />
      </ModalBody>
      <ModalFooter>
        <Button
          onClick={() => {
            onSave(draft)
            onClose()
          }}
        >
          Save
        </Button>
        <Button variant="secondary" onClick={lifecycle.requestClose}>
          Cancel
        </Button>
      </ModalFooter>
      {lifecycle.discardConfirm}
    </Modal>
  )
}

// The dialog as the list pages host it: mounted once, toggled through isOpen,
// with the entity's current value passed in.
function Host({ onSave = () => {} }: { onSave?: (name: string) => void }) {
  const [isOpen, setIsOpen] = useState(true)
  const [value, setValue] = useState('alpha')
  return (
    <>
      <button type="button" onClick={() => setIsOpen(true)}>
        open
      </button>
      <span data-testid="state">{isOpen ? 'open' : 'closed'}</span>
      <NameDialog
        value={value}
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        onSave={(name) => {
          setValue(name)
          onSave(name)
        }}
      />
    </>
  )
}

const nameField = () => screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement
const state = () => screen.getByTestId('state').textContent
const confirmHeading = () => screen.queryByRole('heading', { name: /Discard unsaved changes\?/ })

describe('draftChanged', () => {
  it('compares drafts by value', () => {
    expect(draftChanged({ a: 1, b: ['x'] }, { a: 1, b: ['x'] })).toBe(false)
    expect(draftChanged({ a: 1, b: ['x'] }, { a: 1, b: ['y'] })).toBe(true)
  })
})

describe('useDraftLifecycle', () => {
  it('closes a clean draft without asking', async () => {
    const user = userEvent.setup()
    render(<Host />)
    await screen.findByRole('textbox', { name: 'Name' }, find)

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(state()).toBe('closed')
    expect(confirmHeading()).toBeNull()
  })

  it('asks before Cancel discards a dirty draft', async () => {
    const user = userEvent.setup()
    render(<Host />)
    await user.type(await screen.findByRole('textbox', { name: 'Name' }, find), '-edited')

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(confirmHeading()).not.toBeNull()
    expect(state()).toBe('open')
    // portaled inside the dialog box, not beside it under <body>
    const dialog = screen.getByText('Rename').closest('[role="dialog"]')
    expect(dialog?.contains(confirmHeading())).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(state()).toBe('closed')
  })

  it('asks on Escape and on the header close button, and Keep editing keeps the draft', async () => {
    const user = userEvent.setup()
    render(<Host />)
    await user.type(await screen.findByRole('textbox', { name: 'Name' }, find), '-edited')

    await user.keyboard('{Escape}')
    expect(confirmHeading()).not.toBeNull()
    await user.click(screen.getByRole('button', { name: 'Keep editing' }))
    await waitFor(() => expect(confirmHeading()).toBeNull())
    expect(state()).toBe('open')
    expect(nameField().value).toBe('alpha-edited')

    // the header's close (X) button is the Modal's onClose too
    const closeButtons = screen.getAllByRole('button', { name: 'Close' })
    await user.click(closeButtons[0])
    expect(confirmHeading()).not.toBeNull()
    expect(state()).toBe('open')
  })

  it('Escape on the confirmation returns to the dialog instead of closing it', async () => {
    const user = userEvent.setup()
    render(<Host />)
    await user.type(await screen.findByRole('textbox', { name: 'Name' }, find), '-edited')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(confirmHeading()).not.toBeNull()

    await user.keyboard('{Escape}')
    await waitFor(() => expect(confirmHeading()).toBeNull())
    expect(state()).toBe('open')
    expect(nameField().value).toBe('alpha-edited')
  })

  it('a save closes without asking', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn()
    render(<Host onSave={onSave} />)
    await user.type(await screen.findByRole('textbox', { name: 'Name' }, find), '-saved')

    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(onSave).toHaveBeenCalledWith('alpha-saved')
    expect(state()).toBe('closed')
    expect(confirmHeading()).toBeNull()
  })

  it('re-seeds on every open: a discarded draft does not come back, a saved value does', async () => {
    const user = userEvent.setup()
    render(<Host />)
    await user.type(await screen.findByRole('textbox', { name: 'Name' }, find), '-discarded')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(screen.getByRole('button', { name: 'Discard changes' }))

    await user.click(screen.getByRole('button', { name: 'open' }))
    expect(nameField().value).toBe('alpha')

    await user.type(nameField(), '-saved')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await user.click(screen.getByRole('button', { name: 'open' }))
    expect(nameField().value).toBe('alpha-saved')
  })
})
