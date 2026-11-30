import { describe, expect, it } from 'vitest'
import { DiskAttachmentSchema, type DiskAttachment } from '../../api/schemas/disk'
import type { StorageDomain } from '../../api/schemas/storage-domain'
import { domainIsActive, poolDiskAllocations } from './poolStorage'

const GiB = 1024 ** 3

const domains: StorageDomain[] = [
  { id: 'sd-a', name: 'fast', status: 'active' },
  { id: 'sd-b', name: 'bulk', status: 'maintenance' },
  // live top-level read: status only on the followed data center
  { id: 'sd-c', name: 'nfs', data_centers: { data_center: [{ id: 'dc', status: 'active' }] } },
]
const domainOf = (id: string | undefined) => domains.find((domain) => domain.id === id)

function attachment(id: string, domainIds: string[], name = `${id}-disk`): DiskAttachment {
  return DiskAttachmentSchema.parse({
    id,
    disk: {
      id: `${id}-d`,
      name,
      // string scalar, as on the live engine
      provisioned_size: `${10 * GiB}`,
      storage_domains: { storage_domain: domainIds.map((sd) => ({ id: sd })) },
    },
  })
}

describe('domainIsActive', () => {
  it('reads the flat status, then the followed data center status', () => {
    expect(domainIsActive({ id: 'x', name: 'x', status: 'Active' })).toBe(true)
    expect(domainIsActive({ id: 'x', name: 'x', status: 'maintenance' })).toBe(false)
    expect(
      domainIsActive({
        id: 'x',
        name: 'x',
        data_centers: { data_center: [{ id: 'dc', status: 'inactive' }] },
      }),
    ).toBe(false)
  })

  it('reads an attached domain without a status word as active', () => {
    expect(
      domainIsActive({ id: 'x', name: 'x', data_centers: { data_center: [{ id: 'dc' }] } }),
    ).toBe(true)
  })

  it('does not know for an unresolved or unattached domain', () => {
    expect(domainIsActive(undefined)).toBeUndefined()
    expect(domainIsActive({ id: 'x', name: 'x', external_status: 'ok' })).toBeUndefined()
  })
})

describe('poolDiskAllocations', () => {
  it('targets the first candidate that is not known to be inactive', () => {
    const [row] = poolDiskAllocations([attachment('da-1', ['sd-b', 'sd-c', 'sd-a'])], domainOf)
    expect(row).toEqual({
      id: 'da-1',
      name: 'da-1-disk',
      sizeBytes: 10 * GiB,
      candidates: [
        { id: 'sd-b', name: 'bulk' },
        { id: 'sd-c', name: 'nfs' },
        { id: 'sd-a', name: 'fast' },
      ],
      target: { id: 'sd-c', name: 'nfs' },
    })
  })

  it('keeps a domain the inventory cannot resolve as a candidate, under its id', () => {
    const [row] = poolDiskAllocations([attachment('da-1', ['sd-gone', 'sd-a'])], domainOf)
    expect(row?.target).toEqual({ id: 'sd-gone', name: 'sd-gone' })
  })

  it('has no target when every candidate is known to be inactive', () => {
    const [row] = poolDiskAllocations([attachment('da-1', ['sd-b'])], domainOf)
    expect(row?.candidates).toHaveLength(1)
    expect(row?.target).toBeUndefined()
  })

  it('prefers the alias and copes with a disk without storage domains', () => {
    const bare = DiskAttachmentSchema.parse({ id: 'da-2', disk: { id: 'd2', alias: 'root' } })
    expect(poolDiskAllocations([bare], domainOf)).toEqual([
      { id: 'da-2', name: 'root', sizeBytes: undefined, candidates: [], target: undefined },
    ])
  })
})
