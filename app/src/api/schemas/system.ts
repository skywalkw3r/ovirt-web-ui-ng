import { z } from 'zod'

// ApiSummary.{vms,hosts,storage_domains,users}: { total, active }. The live
// engine serializes numeric scalars as strings, so coerce like the other
// schemas. The shape follows the oVirt api-model (no recorded live payload in
// this repo confirms it), so every level is optional and a malformed summary
// is dropped (.catch) rather than failing the whole API root — the brand probe,
// Details card and About dialog read the same parse.
const ApiSummaryItemSchema = z
  .looseObject({
    total: z.coerce.number().optional(),
    active: z.coerce.number().optional(),
  })
  .optional()

export const ApiSummarySchema = z.looseObject({
  vms: ApiSummaryItemSchema,
  hosts: ApiSummaryItemSchema,
  storage_domains: ApiSummaryItemSchema,
  users: ApiSummaryItemSchema,
})

// Loose objects throughout: the oVirt API is XML-first and its JSON carries
// many fields we don't model. Validate what we consume, pass the rest.
export const ApiRootSchema = z.looseObject({
  product_info: z.looseObject({
    name: z.string(),
    vendor: z.string().optional(),
    version: z
      .looseObject({
        full_version: z.string().optional(),
        major: z.union([z.string(), z.number()]).optional(),
        minor: z.union([z.string(), z.number()]).optional(),
      })
      .optional(),
  }),
  authenticated_user: z.looseObject({ id: z.string() }).optional(),
  summary: ApiSummarySchema.optional().catch(undefined),
})

export type ApiRoot = z.infer<typeof ApiRootSchema>
export type ApiSummary = z.infer<typeof ApiSummarySchema>
