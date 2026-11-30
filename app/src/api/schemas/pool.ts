import { z } from 'zod'
import { VmSchema } from './vm'

// The pool's VM configuration as the pool read carries it: a full VM
// representation (VmPoolMapper maps the VM from GetVmDataByPoolId through
// VmMapper), so it parses through the VM schema. id/name are optional here:
// the configuration is what the pool reports, not a VM the caller asked for.
export const PoolVmSchema = VmSchema.extend({
  id: z.string().optional(),
  name: z.string().optional(),
})

export const VmPoolSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  comment: z.string().optional(),
  // Assigned VM count — REST 'size' maps from AssignedVmsCount (VmPoolMapper),
  // so it IS webadmin's "Assigned VMs" column. Live engine serializes numeric
  // scalars as JSON strings.
  size: z.coerce.number().optional(),
  // 'automatic' | 'manual'
  type: z.string().optional(),
  // The pool's cluster. VmPoolMapper reads it back on the pool entity even
  // though the create body applies template only to the base VM. Live engine
  // returns it as a bare { id, name } link, so keep both optional.
  cluster: z.looseObject({ id: z.string().optional(), name: z.string().optional() }).optional(),
  // Number of VMs kept powered-on and ready (maps from prestartedVms). Live
  // engine serializes numeric scalars as JSON strings — coerce.
  prestarted_vms: z.coerce.number().optional(),
  // Cap on VMs one user may hold from the pool at once (maps from
  // maxAssignedVmsPerUser). String scalar on the wire — coerce.
  max_user_vms: z.coerce.number().optional(),
  // Stateful pool: member VMs keep their disks between sessions (webadmin's
  // "Make stateful" checkbox). VmPoolMapper maps it on the read; immutable
  // after create (UpdateVmPoolCommand: VM_POOL_CANNOT_CHANGE_POOL_STATEFUL_OPTION).
  // Live engine serializes it as a JSON string — accept both forms.
  stateful: z.union([z.boolean(), z.stringbool()]).optional(),
  // The pool's SPICE proxy override (webadmin's Console tab "Override SPICE
  // proxy"). VmPoolMapper sets display only when the pool has a non-blank
  // proxy, so an absent display (or proxy) means "no override".
  display: z.looseObject({ proxy: z.string().optional() }).optional(),
  // Auto select target: the engine picks, per disk, the storage domain with
  // the most free space among those holding a copy of the template disk;
  // otherwise each disk goes to the first active one
  // (CommonVmPoolCommand.ensureDestinationImageMap). VmPoolMapper maps it both
  // ways; immutable after create (UpdateVmPoolCommand:
  // VM_POOL_CANNOT_CHANGE_AUTO_STORAGE_SELECT). JSON string on the live
  // engine — accept both forms.
  auto_storage_select: z.union([z.boolean(), z.stringbool()]).optional(),
  // The pool's VM configuration: what new member VMs get. Every pool read
  // (BackendVmPoolsResource.deprecatedPopulate, list and single, when size > 0)
  // maps it from GetVmDataByPoolId, a member VM's data with the template's
  // overlaid when the pool uses the latest template version or has a pending
  // template change. On that plain read cluster/template/vm_pool are cleared
  // and the device flags are absent; an all_content read (doPopulate) replaces
  // it with the same VM plus console, virtio_scsi, soundcard_enabled,
  // rng_device and tpm_enabled (getPoolAllContent). Absent on an empty pool.
  vm: PoolVmSchema.optional(),
  // Whether new member VMs follow the template's latest version (set from the
  // pool VM on the same populate as `vm`). JSON string on the live engine.
  use_latest_template_version: z.union([z.boolean(), z.stringbool()]).optional(),
  // The instance type the pool was created with (POST /vmpools instance_type),
  // read back from the pool VM's instance type id (BackendVmPoolsResource
  // populate). Absent when the pool was created without one ("Custom").
  instance_type: z.looseObject({ id: z.string().optional() }).optional(),
  // The pool's source template: deprecatedPopulate sets it to the pool VM's
  // template (vmtGuid) as a bare { id } link whenever the pool has VMs, so the
  // name is resolved client-side. Absent on an empty pool.
  template: z.looseObject({ id: z.string().optional(), name: z.string().optional() }).optional(),
})

// JSON quirk: the "vm_pool" key is omitted when the list is empty.
export const VmPoolListSchema = z.looseObject({
  vm_pool: z.array(VmPoolSchema).optional(),
})

export type VmPool = z.infer<typeof VmPoolSchema>
export type PoolVm = z.infer<typeof PoolVmSchema>
