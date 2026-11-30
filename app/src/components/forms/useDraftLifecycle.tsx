import { useState, type ReactNode } from 'react'
import { useT } from '../../i18n/useT'
import { ConfirmModal } from '../ConfirmModal'

// True when two drafts differ. Drafts are plain data (strings, numbers,
// booleans, arrays, nested records), so a JSON compare is exact enough, the
// same check as edit-vm/vmBaseDraft's changed().
export function draftChanged(draft: unknown, baseline: unknown): boolean {
  return JSON.stringify(draft) !== JSON.stringify(baseline)
}

// The open/close lifecycle of a form dialog's draft.
//
// 1. `opened` is true on the render in which `isOpen` flips from false to
//    true. Many pages keep a dialog mounted while it is closed, so a dialog
//    that seeds its draft only on mount (or when the entity id changes) would
//    reopen with a cancelled draft. The dialog re-seeds during that render,
//    the same render-time reset it uses for an id change:
//
//      const lifecycle = useDraftLifecycle({ isOpen, isDirty, onClose, labelId })
//      if (lifecycle.opened || seededId !== entity?.id) { ...re-seed... }
//
//    On mount `opened` is false: the dialog's useState initialisers seed the
//    first draft.
//
// 2. `requestClose` closes a clean draft straight away and asks before it
//    discards a dirty one. The dialog passes it as the Modal's onClose (Escape
//    and the header close button) and as its Cancel button's onClick, and
//    renders `discardConfirm` inside its Modal. A successful save calls the
//    dialog's own onClose directly, so it never asks.
//
// `labelId` is the id the dialog's ModalHeader carries (its aria-labelledby).
// The confirmation is portaled into that dialog's box rather than <body>: PF's
// Modal marks every other child of <body> aria-hidden whenever the dialog
// below re-renders (see tags/TagManagerModal), which would hide the
// confirmation from assistive technology.
export function useDraftLifecycle({
  isOpen,
  isDirty,
  onClose,
  labelId,
}: {
  isOpen: boolean
  isDirty: boolean
  onClose: () => void
  labelId: string
}): { opened: boolean; requestClose: () => void; discardConfirm: ReactNode } {
  const t = useT()
  const [wasOpen, setWasOpen] = useState(isOpen)
  const [confirming, setConfirming] = useState(false)
  const opened = isOpen && !wasOpen
  if (wasOpen !== isOpen) setWasOpen(isOpen)
  // a dialog closed from outside (or by a save) drops a pending question
  if (!isOpen && confirming) setConfirming(false)

  const requestClose = () => {
    // Escape on the confirmation also reaches the dialog below; the
    // confirmation answers it, so the dialog ignores it while asking.
    if (confirming) return
    if (isDirty) setConfirming(true)
    else onClose()
  }

  const discardConfirm = confirming ? (
    <ConfirmModal
      isOpen
      title={t('common.discardChanges.title')}
      body={t('common.discardChanges.body')}
      confirmLabel={t('common.action.discardChanges')}
      cancelLabel={t('common.action.keepEditing')}
      appendTo={() =>
        document.getElementById(labelId)?.closest<HTMLElement>('[role="dialog"]') ?? document.body
      }
      onConfirm={() => {
        setConfirming(false)
        onClose()
      }}
      onCancel={() => setConfirming(false)}
    />
  ) : null

  return { opened, requestClose, discardConfirm }
}
