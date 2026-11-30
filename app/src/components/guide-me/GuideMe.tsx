import { Backdrop, Bullseye, Spinner } from '@patternfly/react-core'
import { Suspense, useEffect, useState, useTransition } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'
import { useT } from '../../i18n/useT'
import { GuideActionModal } from './GuideActionModal'
import { preloadGuideActionDialogs } from './guideActionDialogs'
import { GuideMeModal } from './GuideMeModal'
import type { GuideAction } from './guidePlan'
import type { GuideState } from './guideState'

// The dialog plus the step it launched. While a step's dialog is up the guide
// steps aside (two stacked modals would fight over focus), and comes back,
// re-read, when that dialog closes — webadmin's guide refreshes the same way.
//
// The step dialogs are lazy (see guideActionDialogs.ts). Their chunks start
// downloading when the guide opens, and a step is opened in a transition under
// a Suspense boundary that is already mounted, so if a chunk is still loading
// React keeps the guide on screen until the dialog can render, instead of
// flashing a fallback between the two modals. The fallback (a backdrop and a
// spinner, where the dialog will appear) only shows for an update outside a
// transition.
export function GuideMe({
  title,
  createdText,
  configuredText,
  state,
  queries,
  onClose,
}: {
  title: string
  createdText?: string
  configuredText: string
  state: GuideState
  // re-read when a step's dialog closes (the mutations invalidate most of
  // these already; the hosts and storage lists may not be among them)
  queries: UseQueryResult<unknown>[]
  onClose: () => void
}) {
  const t = useT()
  const [action, setAction] = useState<GuideAction | null>(null)
  const [, startTransition] = useTransition()
  useEffect(preloadGuideActionDialogs, [])
  return (
    <Suspense
      fallback={
        <Backdrop>
          <Bullseye>
            <Spinner aria-label={t('viewState.loading')} />
          </Bullseye>
        </Backdrop>
      }
    >
      <GuideMeModal
        isOpen={action === null}
        title={title}
        createdText={createdText}
        configuredText={configuredText}
        state={state}
        onStep={(step) => startTransition(() => setAction(step.action))}
        onClose={onClose}
      />
      {action && (
        <GuideActionModal
          action={action}
          onClose={() => {
            setAction(null)
            queries.forEach((query) => void query.refetch())
          }}
        />
      )}
    </Suspense>
  )
}
