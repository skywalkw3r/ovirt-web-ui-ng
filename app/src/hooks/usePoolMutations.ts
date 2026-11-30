import { useMutation, useQueryClient } from '@tanstack/react-query'
import { createPool, deletePool, updatePool, type PoolWriteOptions } from '../api/resources/pools'
import { useNotify } from '../notifications/context'
import { poolKeys } from './useAdminResources'

// The Create Pool modal's save mutation. Mirrors useCreateCluster: notify on
// success/failure and invalidate the pool list query so the refetch shows the
// new one. The list key is ['pools'] — the key usePools registers.
export function useCreatePool() {
  const queryClient = useQueryClient()
  const { notify } = useNotify()

  return useMutation({
    mutationFn: ({
      payload,
      opts,
    }: {
      payload: Record<string, unknown>
      opts?: PoolWriteOptions
    }) => createPool(payload, opts),
    onSuccess: (pool) => {
      notify({ title: `Pool ${pool.name} created`, variant: 'success' })
    },
    onError: (error) => {
      // ApiError.message carries the engine fault detail verbatim
      notify({ title: error.message, variant: 'danger' })
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: poolKeys.all })
    },
  })
}

// The Edit Pool modal's save mutation. Mirrors useUpdateCluster: notify on
// success/failure and invalidate the pool list query (['pools']) so the refetch
// shows the edit.
export function useUpdatePool() {
  const queryClient = useQueryClient()
  const { notify } = useNotify()

  return useMutation({
    mutationFn: ({
      id,
      payload,
      opts,
    }: {
      id: string
      payload: Record<string, unknown>
      opts?: PoolWriteOptions
    }) => updatePool(id, payload, opts),
    onSuccess: (pool) => {
      notify({ title: `Changes to ${pool.name} saved`, variant: 'success' })
    },
    onError: (error) => {
      // ApiError.message carries the engine fault detail verbatim
      notify({ title: error.message, variant: 'danger' })
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: poolKeys.all })
    },
  })
}

// The pool row's Remove mutation. Mirrors useDeleteCluster: notify on
// success/failure and invalidate the pool list query so the refetch drops the
// removed one. Takes { id, name } — the id drives the request, the name the
// success toast. The list key is ['pools'] — the key usePools registers.
export function useDeletePool() {
  const queryClient = useQueryClient()
  const { notify } = useNotify()

  return useMutation({
    mutationFn: ({ id }: { id: string; name: string }) => deletePool(id),
    onSuccess: (_data, { name }) => {
      notify({ title: `Pool ${name} removed`, variant: 'success' })
    },
    onError: (error) => {
      // ApiError.message carries the engine fault detail verbatim
      notify({ title: error.message, variant: 'danger' })
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: poolKeys.all })
    },
  })
}
