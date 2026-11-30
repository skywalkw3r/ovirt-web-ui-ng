// @vitest-environment jsdom
import '../../test/env'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { IntlProvider } from 'react-intl'
import { describe, expect, it } from 'vitest'
import { enMessages } from '../../i18n/messages/en'
import { ModalVerticalTabs, type ModalTabSection } from './ModalVerticalTabs'

function renderTabs(sections: ModalTabSection[]) {
  return render(
    <IntlProvider locale="en" messages={enMessages}>
      <ModalVerticalTabs idPrefix="test" ariaLabel="Test sections" sections={sections} />
    </IntlProvider>,
  )
}

const sections = (invalid: Partial<Record<string, boolean>>): ModalTabSection[] => [
  { key: 'general', title: 'General', content: <p>General body</p>, invalid: invalid.general },
  { key: 'system', title: 'System', content: <p>System body</p>, invalid: invalid.system },
]

describe('ModalVerticalTabs', () => {
  it('leaves a valid tab with its plain title and no error icon', () => {
    renderTabs(sections({}))

    expect(screen.getByRole('tab', { name: 'General' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'System' })).toBeTruthy()
    expect(screen.queryByTestId('test-tab-general-error')).toBeNull()
    expect(screen.queryByTestId('test-tab-system-error')).toBeNull()
  })

  it('marks an invalid tab with an error icon and a has-errors accessible name', () => {
    renderTabs(sections({ general: true }))

    const general = screen.getByRole('tab', { name: 'General (has errors)' })
    // the icon is decorative: the accessible name carries the meaning
    const icon = screen.getByTestId('test-tab-general-error')
    expect(general.contains(icon)).toBe(true)
    expect(icon.getAttribute('aria-hidden')).toBe('true')
    expect(screen.getByRole('tab', { name: 'System' })).toBeTruthy()
    expect(screen.queryByTestId('test-tab-system-error')).toBeNull()
  })

  it('keeps the marker on an invalid tab while another tab is open', async () => {
    const user = userEvent.setup()
    renderTabs(sections({ general: true }))

    await user.click(screen.getByRole('tab', { name: 'System' }))

    expect(screen.getByText('System body')).toBeTruthy()
    expect(screen.queryByText('General body')).toBeNull()
    expect(screen.getByRole('tab', { name: 'General (has errors)' })).toBeTruthy()
    expect(screen.getByTestId('test-tab-general-error')).toBeTruthy()
  })

  it('drops the marker once the section is valid again', () => {
    const view = renderTabs(sections({ general: true }))

    view.rerender(
      <IntlProvider locale="en" messages={enMessages}>
        <ModalVerticalTabs idPrefix="test" ariaLabel="Test sections" sections={sections({})} />
      </IntlProvider>,
    )

    expect(screen.getByRole('tab', { name: 'General' })).toBeTruthy()
    expect(screen.queryByTestId('test-tab-general-error')).toBeNull()
  })
})
