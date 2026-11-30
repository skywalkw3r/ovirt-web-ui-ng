import { ApiError, request } from '../transport'
import { VmPoolListSchema, VmPoolSchema, type VmPool } from '../schemas/pool'
import { PermissionListSchema, type Permission } from './permissions'

// The list read stays bare — never ?follow= the pool's optional vm/cluster
// links: on a partially-configured pool the live engine answers a followed read
// with HTTP 500 rather than omitting the key (same trap as templates.ts).
export async function listPools(): Promise<VmPool[]> {
  const data = VmPoolListSchema.parse(await request('/vmpools'))
  return data.vm_pool ?? []
}

// GET /vmpools/{id} — the single pool for the detail page. Stays bare for the
// same reason listPools does: VmPoolService.Get supports ?follow=, but following
// the optional cluster/template links on a partially-configured pool 500s on a
// live engine, so we read flat and resolve the cluster name client-side against
// the clusters inventory (VmPoolMapper only sets cluster as an id link anyway).
// A missing id 404s — the detail page maps that to its not-found state.
export async function getPool(id: string): Promise<VmPool> {
  return VmPoolSchema.parse(await request(`/vmpools/${encodeURIComponent(id)}`))
}

// GET /vmpools/{id}?all_content=true — the pool read Edit pool's VM tabs show.
// Its `vm` is the pool's VM configuration (GetVmDataByPoolId: what new members
// get, which can differ from any one member's current settings) and, with
// all_content, BackendVmPoolsResource.doPopulate adds that VM's console,
// VirtIO-SCSI, sound card, RNG and TPM devices (allContentDevicesOf). Read
// only for a pool whose plain read carries `vm`: doPopulate looks the pool VM
// up whether or not the pool has any, and on an empty one that lookup has no
// VM to find (ovirt-engine master sources, not tested live). Bare otherwise,
// like getPool.
export async function getPoolAllContent(id: string): Promise<VmPool> {
  return VmPoolSchema.parse(await request(`/vmpools/${encodeURIComponent(id)}?all_content=true`))
}

// The URL flags POST and PUT /vmpools read. `seal` is not a body field: both
// BackendVmPoolsResource.add and BackendVmPoolResource.update read it from the
// URL (setupSealing). Left out, the engine passes null, and AddVmCommand
// .shouldSealVm never seals a pool VM on null, so false and absent mean the
// same. request() appends the path verbatim to the API base, so the flag is
// composed into the path, as in createTemplate.
export interface PoolWriteOptions {
  seal?: boolean
}

function poolWriteQuery(opts: PoolWriteOptions): string {
  return opts.seal === undefined ? '' : `?seal=${opts.seal ? 'true' : 'false'}`
}

// Webadmin-style create: POST the new pool's fields (name, cluster.{id},
// template.{id} (a template version), use_latest_template_version, size,
// prestarted_vms?, max_user_vms?, type, and the pool-level soundcard_enabled?,
// tpm_enabled? and display.proxy?), plus a `vm` sub-element with the VM
// settings that override the template's (see components/pool-form/poolDraft.ts
// for what the engine reads). The engine answers with the full created pool,
// which we parse through VmPoolSchema so the create modal gets a coerced read
// model — mirror resources/clusters.ts createCluster.
export async function createPool(
  body: Record<string, unknown>,
  opts: PoolWriteOptions = {},
): Promise<VmPool> {
  return VmPoolSchema.parse(
    await request(`/vmpools${poolWriteQuery(opts)}`, { method: 'POST', body }),
  )
}

// Webadmin-style edit: PUT the changed fields back. name/cluster/type are
// immutable after create (UpdateVmPoolCommand rejects them) and `vm` is
// ignored on PUT, so the edit modal only sends the changed
// description/comment/size/prestarted_vms/max_user_vms, the pool-level SPICE
// proxy (display.proxy, '' to clear it), plus template and
// use_latest_template_version when the template version moved (the engine
// then moves the pool's existing VMs to it). The engine answers with the full
// updated pool, parsed through VmPoolSchema — mirror resources/clusters.ts
// updateCluster.
export async function updatePool(
  id: string,
  body: Record<string, unknown>,
  opts: PoolWriteOptions = {},
): Promise<VmPool> {
  return VmPoolSchema.parse(
    await request(`/vmpools/${encodeURIComponent(id)}${poolWriteQuery(opts)}`, {
      method: 'PUT',
      body,
    }),
  )
}

// Webadmin-style remove: DELETE the pool. Destructive — the engine force-stops
// and cascade-removes every member VM, then the pool itself, answering with an
// empty body, so the promise only needs to settle — mirror deleteCluster.
export async function deletePool(id: string): Promise<void> {
  await request(`/vmpools/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

// GET /vmpools/{id}/permissions — the grants on a pool. VmPoolService exposes a
// real AssignedPermissionsService (permissions() locator). Only the role is
// followed — follow=user,group makes live engines answer HTTP 500 (see
// listSystemPermissions in resources/permissions.ts); the shared
// PermissionsPanel joins principal names client-side. Tolerates the 404 an
// engine with no assigned grants returns for the whole subcollection. Parsed
// through the shared PermissionListSchema so the pool Permissions tab feeds
// the shared PermissionsPanel.
export async function listPoolPermissions(id: string): Promise<Permission[]> {
  try {
    const data = PermissionListSchema.parse(
      await request(`/vmpools/${encodeURIComponent(id)}/permissions?follow=role`),
    )
    return data.permission ?? []
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return []
    throw error
  }
}
