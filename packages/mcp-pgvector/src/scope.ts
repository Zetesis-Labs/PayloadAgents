/**
 * Trusted scope logic for mcp-pgvector, kept pure and unit-testable. The
 * security-critical decision of WHAT a request may read lives here, not inline
 * in the HTTP/tool handlers.
 *
 * Trusted headers (injected by the Payload proxy / forwarded by LiteLLM):
 *   - `x-tenant-slug`       → a HARD tenant boundary (a single slug)
 *   - `x-taxonomy-slugs`    → an OPTIONAL content refinement (a slug list)
 *   - `x-folder-slugs`      → an OPTIONAL folder restriction (a slug list)
 *   - `x-retrieval-profile` → the resolved retrieval profile name (optional)
 * They are forced as NON-overridable restrictions — a client cannot widen them.
 */

export interface RequestScope {
  /** Hard tenant boundary; null on a single-tenant deployment. */
  tenant: string | null
  /** Optional taxonomy refinement; empty = the whole (tenant's) corpus. */
  taxonomySlugs: string[]
  /** Optional folder restriction; empty/absent = no folder restriction. */
  folderSlugs?: string[]
  /** True when a taxonomy/folder restriction header was sent but resolved to no values. */
  emptyRestriction?: boolean
  /** Retrieval profile named by the trusted header, if any. */
  retrievalProfile?: string | null
}

/** Parse the `x-taxonomy-slugs` header into a clean slug list. */
export function parseScopeHeader(raw: string | string[] | undefined): string[] {
  const value = Array.isArray(raw) ? raw.join(',') : raw
  if (!value) return []
  return value
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
}

/**
 * Parse a restriction header (`x-taxonomy-slugs` / `x-folder-slugs`) keeping
 * track of whether it was sent at all, so an explicitly empty restriction can
 * be told apart from an absent one.
 */
export function parseRestrictionHeader(raw: string | string[] | undefined): { slugs: string[]; empty: boolean } {
  const slugs = [...new Set(parseScopeHeader(raw))]
  return { slugs, empty: raw !== undefined && slugs.length === 0 }
}

/** Parse the `x-retrieval-profile` header into a profile name (or null). */
export function parseProfileHeader(raw: string | string[] | undefined): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw
  const profile = value?.trim()
  return profile ? profile : null
}

/** Parse the `x-tenant-slug` header into a single slug (or null). */
export function parseTenantHeader(raw: string | string[] | undefined): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw
  const tenant = value?.trim()
  return tenant ? tenant : null
}

/**
 * Force the scope onto a filter as NON-overridable filters — the trusted scope
 * always wins over any client-supplied `tenant` / `taxonomy_slugs` /
 * `folder_slugs`. A null tenant / empty list leaves that dimension
 * unconstrained (single-tenant deployment / a deliberately broad token).
 * {@link scopeDenied} guards the fully-unscoped and explicitly-empty cases.
 */
export function scopeFilter(filter: Record<string, unknown>, scope: RequestScope): Record<string, unknown> {
  const out: Record<string, unknown> = { ...filter }
  if (scope.tenant) out.tenant = scope.tenant
  if (scope.taxonomySlugs.length > 0) out.taxonomy_slugs = scope.taxonomySlugs
  if (scope.folderSlugs && scope.folderSlugs.length > 0) out.folder_slugs = scope.folderSlugs
  return out
}

/**
 * Deny-by-default guard. A request with an explicitly empty restriction always
 * reads nothing. When the server requires a scope and a request carries NONE
 * (no tenant, taxonomy or folder), it must read nothing rather than the whole
 * corpus. Callers check this before querying and short-circuit to empty.
 */
export function scopeDenied(scope: RequestScope, requireScope: boolean): boolean {
  if (scope.emptyRestriction) return true
  return requireScope && !scope.tenant && scope.taxonomySlugs.length === 0 && (scope.folderSlugs ?? []).length === 0
}

/** A facet restriction accepted by the adapter, derived from the trusted scope. */
export interface FacetScope {
  tenant: string
  taxonomy_slugs?: string[]
  folder_slugs?: string[]
}

/**
 * Resolve the facet scope for a request, or null when facets are unavailable:
 * no tenant, an explicitly empty restriction, a requested profile that differs
 * from the trusted header, or a named profile without resolved folder/taxonomy
 * filters. Client arguments never widen the result.
 */
export function resolveFacetScope(scope: RequestScope, requestedProfile?: string): FacetScope | null {
  if (!scope.tenant) return null
  if (scope.emptyRestriction) return null
  const folders = scope.folderSlugs ?? []
  const headerProfile = scope.retrievalProfile ?? null
  if (requestedProfile !== undefined && requestedProfile.trim() !== headerProfile) return null
  if (headerProfile !== null && scope.taxonomySlugs.length === 0 && folders.length === 0) return null
  const out: FacetScope = { tenant: scope.tenant }
  if (scope.taxonomySlugs.length > 0) out.taxonomy_slugs = scope.taxonomySlugs
  if (folders.length > 0) out.folder_slugs = folders
  return out
}
