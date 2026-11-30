import type { DiskAttachment } from '../../api/schemas/disk'
import type { StorageDomain } from '../../api/schemas/storage-domain'

// Where the disks of a new pool's VMs go (ovirt-engine master sources).
//
// The REST pool model has ONE storage setting: the pool-level
// auto_storage_select (VmPoolMapper). Per-disk targets, formats and disk
// profiles cannot be sent: BackendVmPoolsResource.add never fills
// AddVmPoolParameters.diskInfoDestinationMap (webadmin sets it through its own
// backend call, not REST), so CommonVmPoolCommand.ensureDestinationImageMap
// always takes one of two paths:
//  • auto_storage_select off: ImagesHandler.fillImagesMapBasedOnTemplate puts
//    each disk on the first storage domain, among those holding a copy of the
//    template disk, that is active and a valid destination.
//  • auto_storage_select on: autoSelectTargetDomainAndVolumeFormat picks, for
//    each disk, the domain holding a copy of the template disk with the most
//    free space, charging each placed disk against it.
// Either way the candidates are the template disk's own storage domains.
// auto_storage_select is immutable after create (UpdateVmPoolCommand:
// VM_POOL_CANNOT_CHANGE_AUTO_STORAGE_SELECT); VMs added by growing the pool
// follow the same rule.

export interface PoolDiskDomain {
  id: string
  name: string
}

export interface PoolDiskAllocation {
  id: string
  name: string
  sizeBytes: number | undefined
  // The storage domains that hold a copy of the template disk, in the order
  // the engine lists them.
  candidates: PoolDiskDomain[]
  // With auto select off: the first candidate not known to be inactive.
  // undefined when every candidate is known to be inactive (the engine would
  // then refuse the create).
  target: PoolDiskDomain | undefined
}

// Whether the domain is active in its data center: true / false when the read
// says, undefined when it does not. The DC-scoped read (and the mock) carry a
// flat `status`; the live top-level /storagedomains read carries it only on
// the followed data_centers entries, and an attached domain without a status
// word reads as active, as on the Storage page.
export function domainIsActive(domain: StorageDomain | undefined): boolean | undefined {
  if (domain === undefined) return undefined
  const dataCenters = domain.data_centers?.data_center ?? []
  const word = domain.status ?? dataCenters.find((dc) => dc.status !== undefined)?.status
  if (word !== undefined) return word.toLowerCase() === 'active'
  return dataCenters.length > 0 ? true : undefined
}

// The template's disks with the storage domains a new pool VM's copy can use.
// Domain names come from the cached inventory (the attachment read inlines
// id-only stubs); a domain the inventory cannot resolve stays a candidate
// under its id, since the engine may still find it active.
export function poolDiskAllocations(
  attachments: readonly DiskAttachment[],
  domainOf: (id: string | undefined) => StorageDomain | undefined,
): PoolDiskAllocation[] {
  return attachments.map((attachment) => {
    const disk = attachment.disk
    const refs = disk?.storage_domains?.storage_domain ?? []
    const candidates: (PoolDiskDomain & { active: boolean | undefined })[] = refs.flatMap((ref) => {
      if (ref.id === undefined) return []
      const domain = domainOf(ref.id)
      return [
        {
          id: ref.id,
          name: ref.name ?? domain?.name ?? ref.id,
          active: domainIsActive(domain),
        },
      ]
    })
    const target = candidates.find((candidate) => candidate.active !== false)
    return {
      id: attachment.id,
      name: disk?.alias ?? disk?.name ?? disk?.id ?? '—',
      sizeBytes: disk?.provisioned_size,
      candidates: candidates.map(({ id, name }) => ({ id, name })),
      target: target ? { id: target.id, name: target.name } : undefined,
    }
  })
}
