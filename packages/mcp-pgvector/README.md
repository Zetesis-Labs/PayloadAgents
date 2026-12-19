# @zetesis/mcp-pgvector

A deliberately **thin** MCP server over a pgvector-backed index
(`@zetesis/payload-pgvector`). Built for **A/B comparison against
`@zetesis/mcp-typesense`** — it does NOT share a search contract with it
(score scale, total counts, no hybrid/RRF on purpose). Private/internal (not published).

Four read tools: `search_collections`, `get_chunks_by_parent`, `get_chunks_by_ids`,
`get_filter_criteria`.

## Run (standalone, for evaluation)

Index some content into the `pgvector` schema (via `@zetesis/payload-pgvector` +
`createIndexerPlugin`, or a seed that calls `adapter.upsertDocuments`), then:

```bash
DATABASE_URL=postgres://... \
LITELLM_PROXY_URL=http://litellm:4000/v1 \
LITELLM_MASTER_KEY=... \
MCP_PGVECTOR_PORT=3041 \
node dist/standalone.mjs
# → [mcp-pgvector] running on http://0.0.0.0:3041/mcp
```

Then point an MCP client (or LiteLLM) at `http://localhost:3041/mcp` and compare
results against the Typesense MCP for the same queries.

## `get_filter_criteria` — topic facets

How many distinct works back a topic, before searching passages? If a book holds
twenty fragments of a topic and an article holds one, the reader sees
**2 works and 21 fragments**.

The counts are computed in PostgreSQL by
`PgvectorAdapter.countTaxonomyFacets(collections, scope)` (`@zetesis/payload-pgvector`),
so they cover every visible topic, not just one search page. The MCP applies the
per-request permissions and presents the result.

### Arguments (both optional)

- `collection` — one configured collection; omit it for all configured collections.
- `retrieval_profile` — must equal the request's `x-retrieval-profile` header.

Client arguments never widen access.

### Result

On success, JSON text with two lists:

- `collections` — one entry per selected collection, in configured order:
  `collection`, `displayName` (falls back to the collection name) and `facets`.
  A collection with matches has one facet `{ "field": "taxonomy_slugs", "values": [...] }`;
  with no matches `facets` is `[]`.
- `totals` — the same grouping over the whole selected set (`[]` when empty).

Every entry in `values` and `totals` has only `value` (topic id), `count`
(fragments) and `document_count` (works). Entries are ordered by `count`
descending, then `value` ascending.

Counting rules: a fragment counts once per distinct topic; a work is identified by
collection + parent id (`parent_doc_id`); a fragment without a usable parent id
only adds to `count`. Totals sum the per-collection counts.

### Errors

An MCP error (`isError: true`) whose text is JSON with the single key `error`:

- `Unavailable facet scope` — missing tenant, empty restriction, profile mismatch or
  profile without filters, unknown/unauthorized collection.
- `Unable to count taxonomy facets` — query failure, including a missing required column.

No partial results and no internal details are returned.

## Permissions (all four tools)

Trusted headers are read on every request, also on reused sessions, and apply to
`search_collections`, `get_chunks_by_parent`, `get_chunks_by_ids` and `get_filter_criteria`:

| Header | Effect |
| --- | --- |
| `x-tenant-slug` | Hard tenant boundary. **Required** by `get_filter_criteria`. |
| `x-taxonomy-slugs` | Optional list; a fragment must carry any listed topic. Facets show **only those topics**. |
| `x-folder-slugs` | Optional list; a fragment must be in any listed folder. |
| `x-retrieval-profile` | Optional profile name (facets only). A named profile is valid only together with resolved folder or taxonomy filters. |

When several restrictions are sent, all must hold. Client arguments and filters never
widen them. A restriction header that is **sent but empty** (including only spaces or
commas) denies access in every tool, even next to a valid tenant or another restriction:
the older tools return zero rows, `get_filter_criteria` returns `Unavailable facet scope`.
Absent headers mean no restriction (the full authorized library), unless
`MCP_PGVECTOR_REQUIRE_SCOPE=true`.

The three older tools return a generic `Unable to read collections` error (no collection
name echoed) when `collection` is not one of the configured tables.

## Collection requirements

Every configured collection table needs the columns `tenant` (text), `taxonomy_slugs`
(`text[]`), `folder_slugs` (`text[]`) and `parent_doc_id`. `folder_slugs` is required
by all four tools **even when no `x-folder-slugs` header is sent**, and even if the
table has no matching rows. If a selected collection lacks it, the whole call fails with
an MCP error and no data (`Unable to count taxonomy facets` for facets,
`Unable to read collections` for the other tools). Fragments with null or empty folders
stay readable on unrestricted calls.

## Server-side diagnostics

Clients only ever see the generic errors above. Operators get one line per failed or
denied tool call on the server's `console.error` (stderr):

```text
[mcp-pgvector] tool=<tool> cause=<cause>
```

Both values come from fixed lists; the line never contains error objects or messages,
stacks, SQL, filters, identifiers, connection details, headers, session ids or data.
Successful reads (including legitimately empty results) log nothing.

| `cause` | Meaning |
| --- | --- |
| `missing_column` | A selected collection lacks a required column (e.g. `folder_slugs`). Fix the table schema. |
| `query_failed` | Database or other backend failure. Check PostgreSQL availability and logs. |
| `embedding_failed` | The embedding provider could not be reached, timed out, answered with an HTTP error or invalid JSON, or returned a mismatched count (search only). Check the gateway. |
| `non_error_throw` | Something that is not an `Error` was thrown. |
| `empty_restriction` | A restriction header was sent but empty. Fix the proxy that injects it. |
| `scope_required` | `MCP_PGVECTOR_REQUIRE_SCOPE=true` and the request had no scope. |
| `collection_not_allowed` | The requested collection is not configured. |
| `facet_scope_unavailable` | Facets: missing tenant, profile mismatch, or named profile without filters. |

An unexpected request-level failure logs `[mcp-pgvector] request failed cause=unhandled_request_error`.

## Tests

```bash
# From the repository root, run the permission suite without a database
pnpm test packages/mcp-pgvector/src/permissions.spec.ts
```

CI runs `pnpm test` from the repository root and discovers this suite automatically.
It drives the real server on loopback with the MCP SDK client and fakes only
the `@zetesis/payload-pgvector` adapter. It covers all four
tools: scope enforcement, empty restrictions, reused sessions, failures, redacted
diagnostics and valid empty results.

The PostgreSQL suites (`src/taxonomy-facets.spec.ts` here and
`packages/payload-pgvector/src/adapter/taxonomy-facets.spec.ts`) are skipped unless
`PGVECTOR_FACET_TEST_URL` is set. Use it **only** with a disposable pgvector database;
each run creates and drops its own random schema.

```bash
# Once PGVECTOR_FACET_TEST_URL is exported, run the full suite from the repository root
pnpm test
```

## Security

- Trusted headers scope every query as **non-overridable** filters (a client cannot
  widen them): `x-tenant-slug` → a hard `tenant` boundary, `x-taxonomy-slugs` → a
  `taxonomy_slugs` restriction, `x-folder-slugs` → a `folder_slugs` restriction. For a
  multi-tenant deployment the proxy must always inject `x-tenant-slug`.
- A request whose scope cannot be determined is denied (fail closed).
- `MCP_PGVECTOR_REQUIRE_SCOPE=true` denies unscoped requests (deny-by-default) where
  every caller is expected to be tenant-scoped.
- Collection names are **allowlisted** to the configured tables; the SQL identifier
  guard alone would otherwise let any table in the schema be queried.
- Listens on `0.0.0.0` with no auth of its own — run it behind a trusted proxy /
  NetworkPolicy, never directly exposed.
