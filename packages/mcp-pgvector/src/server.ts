/**
 * createPgvectorMcpServer: a deliberately thin MCP server over a pgvector index.
 *
 * Built for A/B comparison against @zetesis/mcp-typesense. It does NOT share a
 * search contract with it — semantics (score scale, total counts, no
 * hybrid/RRF) are pgvector-native on purpose. Four read tools:
 * search_collections, get_chunks_by_parent, get_chunks_by_ids and
 * get_filter_criteria (per-topic fragment/work counts).
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { createServer, type Server as HttpServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import {
  createPgvectorAdapter,
  type OpenAICompatibleEmbeddingConfig,
  type PgFieldSchema,
  type PgFieldType,
  type PgvectorAdapter,
  type PgvectorCollectionSchema
} from '@zetesis/payload-pgvector'
import { z } from 'zod'
import {
  parseProfileHeader,
  parseRestrictionHeader,
  parseTenantHeader,
  type RequestScope,
  resolveFacetScope,
  scopeDenied,
  scopeFilter
} from './scope'

/** A searchable pgvector table exposed by the MCP. */
export interface PgvectorMcpCollection {
  /** Table name, e.g. `posts_pgvector_chunk`. */
  name: string
  displayName?: string
  /** Vector column. Defaults to `embedding`. */
  embeddingField?: string
  /** Distance metric (must match how the table was indexed). Defaults to `cosine`. */
  distance?: 'cosine' | 'l2' | 'ip'
  /** Primary key column. Defaults to `id`. */
  idField?: string
  /** Columns usable in `filters`, mapped to their SQL type (picks the operator). */
  filterColumns?: Record<string, PgFieldType>
}

export interface PgvectorMcpConfig {
  server: { name: string; version: string; instructions?: string }
  transport?: { port?: number; host?: string }
  /** Postgres connection string. */
  connectionString: string
  /** Required dedicated Postgres schema the tables live in (e.g. `pgvector`). Must match how they were indexed. */
  schema: string
  /** Embedding config (OpenAI-compatible, e.g. a LiteLLM gateway). */
  embedding: OpenAICompatibleEmbeddingConfig
  collections: PgvectorMcpCollection[]
  /**
   * Deny-by-default defense in depth: when true, a request that arrives WITHOUT
   * an `x-taxonomy-slugs` scope reads nothing instead of the whole corpus. The
   * Payload proxy already refuses unscoped tokens, so this guards the case where
   * the MCP is reached directly. Default false to keep the package generic (a
   * deployment where some callers are legitimately unscoped). Enable it whenever
   * every caller is expected to be tenant-scoped.
   */
  requireScope?: boolean
}

export interface PgvectorMcpHandle {
  readonly port: number
  listen(): Promise<void>
  close(): Promise<void>
}

const DEFAULT_PORT = 3041
const DEFAULT_HOST = '0.0.0.0'

/** Fixed tool names that may appear in a server-side diagnostic. */
type DiagnosticTool = 'search_collections' | 'get_chunks_by_parent' | 'get_chunks_by_ids' | 'get_filter_criteria'

/** Fixed cause codes that may appear in a server-side diagnostic. Never derived from error content. */
type DiagnosticCause =
  | 'missing_column'
  | 'query_failed'
  | 'embedding_failed'
  | 'non_error_throw'
  | 'empty_restriction'
  | 'scope_required'
  | 'collection_not_allowed'
  | 'facet_scope_unavailable'

/**
 * Map a thrown value to a fixed cause code. The message is only inspected for
 * stable fragments, never logged. Anything that is not an Error is a separate
 * safe fallback.
 */
function classifyFailure(err: unknown): DiagnosticCause {
  if (!(err instanceof Error)) return 'non_error_throw'
  const message = err.message
  if (message.includes('is missing required column(s):')) return 'missing_column'
  if (message.includes('Embedding request failed (') || message.includes('Embedding response count mismatch:')) {
    return 'embedding_failed'
  }
  return 'query_failed'
}

/**
 * Single diagnostic channel: one line made only of literals (tool + cause code).
 * No error object, message, stack, SQL, filter, identifier, header or data.
 */
function logDiagnostic(tool: DiagnosticTool, cause: DiagnosticCause): void {
  console.error(`[mcp-pgvector] tool=${tool} cause=${cause}`)
}

const buildSchema = (c: PgvectorMcpCollection, dimensions: number): PgvectorCollectionSchema => {
  const embeddingField = c.embeddingField ?? 'embedding'
  // The permission columns always have their real types, whatever the config says,
  // so array restrictions use overlap (`&&`) and the tenant uses equality.
  const columns: Record<string, PgFieldType> = {
    ...(c.filterColumns ?? {}),
    tenant: 'text',
    taxonomy_slugs: 'text[]',
    folder_slugs: 'text[]'
  }
  const fields: PgFieldSchema[] = [
    { name: embeddingField, type: 'vector', dimensions },
    ...Object.entries(columns).map(([name, type]) => ({ name, type }))
  ]
  return {
    name: c.name,
    idField: c.idField ?? 'id',
    embeddingField,
    embedFrom: [],
    fields,
    hnsw: { distance: c.distance ?? 'cosine' }
  }
}

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] })

const facetError = (message: string) => ({
  content: [{ type: 'text' as const, text: JSON.stringify({ error: message }) }],
  isError: true as const
})

/**
 * Per-request trusted scope, read from the `x-tenant-slug` (hard boundary),
 * `x-taxonomy-slugs` and `x-folder-slugs` headers — injected by the Payload
 * proxy / forwarded by LiteLLM. The MCP applies them as NON-overridable filters
 * so a caller cannot read outside its scope; `requireScope` additionally denies
 * fully-unscoped requests (see scope.ts). If no request context is available the
 * default is fail-closed.
 */
const scopeStore = new AsyncLocalStorage<{ scope: RequestScope; requireScope: boolean }>()
const current = (): { scope: RequestScope; requireScope: boolean } =>
  scopeStore.getStore() ?? {
    scope: { tenant: null, taxonomySlugs: [], folderSlugs: [], emptyRestriction: true },
    requireScope: true
  }

/** Force the trusted scope (tenant + taxonomy + folder) onto a filter — it always wins over client input. */
function applyScope(filter: Record<string, unknown>): Record<string, unknown> {
  return scopeFilter(filter, current().scope)
}

/** Deny-by-default: true when this request must read nothing (empty restriction, or no scope while required). */
function denied(): boolean {
  const { scope, requireScope } = current()
  return scopeDenied(scope, requireScope)
}

/** Cause code for a read denied by {@link denied}. */
function denialCause(): DiagnosticCause {
  return current().scope.emptyRestriction ? 'empty_restriction' : 'scope_required'
}

function registerTools(server: McpServer, adapter: PgvectorAdapter, collections: PgvectorMcpCollection[]): void {
  const names = collections.map(c => c.name)
  const nameList = names.join(', ')
  // Allowlist: a client may only name a configured collection. Without this the
  // SQL ident guard alone would let any table in the pgvector schema be queried.
  const known = new Set(names)
  const readError = () => facetError('Unable to read collections')

  server.registerTool(
    'search_collections',
    {
      description:
        `Semantic vector search over pgvector chunk tables (${nameList}). Embeds the query and orders by vector distance. ` +
        'Scores are raw pgvector distances (lower = closer); do NOT threshold on them. Filters map to SQL WHERE ' +
        '(array columns like taxonomy_slugs use overlap). No hybrid/lexical mode — this is a thin pgvector probe.',
      inputSchema: {
        query: z.string().describe('Concept query (will be embedded). Keep it to the concept, no author/meta words.'),
        collection: z.string().optional().describe(`Single table to search. Defaults to all: ${nameList}`),
        filters: z
          .record(z.union([z.string(), z.array(z.string())]))
          .optional()
          .describe('SQL filters, e.g. { "taxonomy_slugs": ["bastos"] } (array=overlap) or { "parent_doc_id": "1" }.'),
        limit: z.number().int().positive().max(100).optional().describe('Max hits (default 10).')
      }
    },
    async input => {
      if (denied()) {
        logDiagnostic('search_collections', denialCause())
        return text({ hits: [], total: 0 })
      }
      if (input.collection !== undefined && !known.has(input.collection)) {
        logDiagnostic('search_collections', 'collection_not_allowed')
        return readError()
      }
      const targets = input.collection !== undefined ? [input.collection] : names
      const limit = input.limit ?? 10
      // Scope wins over client-supplied restrictions — cannot be widened.
      const filter = applyScope({ ...(input.filters ?? {}) })
      const hits: Array<{ collection: string; id: string; score: number; document: Record<string, unknown> }> = []
      try {
        await adapter.requireColumns(targets, ['folder_slugs'])
        for (const name of targets) {
          const results = await adapter.searchByText(name, input.query, { limit, filter })
          for (const r of results) hits.push({ collection: name, id: r.id, score: r.score, document: r.document })
        }
      } catch (err) {
        logDiagnostic('search_collections', classifyFailure(err))
        return readError()
      }
      hits.sort((a, b) => a.score - b.score)
      return text({ hits: hits.slice(0, limit), total: hits.length })
    }
  )

  server.registerTool(
    'get_chunks_by_parent',
    {
      description:
        'Fetch all chunks of a parent document, ordered by chunk_index. Use to read a full doc after search.',
      inputSchema: {
        collection: z.string().describe(`Chunk table: ${nameList}`),
        parent_doc_id: z.string().describe('Parent document id')
      }
    },
    async input => {
      if (denied()) {
        logDiagnostic('get_chunks_by_parent', denialCause())
        return text({ chunks: [], total: 0 })
      }
      if (!known.has(input.collection)) {
        logDiagnostic('get_chunks_by_parent', 'collection_not_allowed')
        return readError()
      }
      // Order by chunk_index in SQL + a high explicit cap, so a large document
      // returns its chunks in order and we can flag truncation instead of silently
      // dropping the middle (the default 250 with no ORDER BY did exactly that).
      const CAP = 5000
      let rows: Record<string, unknown>[]
      try {
        await adapter.requireColumns([input.collection], ['folder_slugs'])
        rows = await adapter.searchDocumentsByFilter<Record<string, unknown>>(
          input.collection,
          applyScope({ parent_doc_id: input.parent_doc_id }),
          { orderBy: 'chunk_index', limit: CAP }
        )
      } catch (err) {
        logDiagnostic('get_chunks_by_parent', classifyFailure(err))
        return readError()
      }
      return text({ chunks: rows, total: rows.length, truncated: rows.length >= CAP })
    }
  )

  server.registerTool(
    'get_chunks_by_ids',
    {
      description:
        'Fetch specific chunks by their ids. Use to read full content of chunks found via search_collections.',
      inputSchema: {
        collection: z.string().describe(`Chunk table: ${nameList}`),
        ids: z.array(z.string()).min(1).describe('Chunk ids to fetch')
      }
    },
    async input => {
      if (denied()) {
        logDiagnostic('get_chunks_by_ids', denialCause())
        return text({ chunks: [], total: 0 })
      }
      if (!known.has(input.collection)) {
        logDiagnostic('get_chunks_by_ids', 'collection_not_allowed')
        return readError()
      }
      // Cap at the number of ids requested so we never silently drop any.
      let rows: Record<string, unknown>[]
      try {
        await adapter.requireColumns([input.collection], ['folder_slugs'])
        rows = await adapter.searchDocumentsByFilter<Record<string, unknown>>(
          input.collection,
          applyScope({ id: input.ids }),
          { limit: input.ids.length }
        )
      } catch (err) {
        logDiagnostic('get_chunks_by_ids', classifyFailure(err))
        return readError()
      }
      return text({ chunks: rows, total: rows.length })
    }
  )

  server.registerTool(
    'get_filter_criteria',
    {
      description:
        'Count, per visible topic (taxonomy_slugs), how many fragments (count) and distinct works (document_count) ' +
        `back it, per collection and in total. Collections: ${nameList}. Restrictions come from trusted request headers only.`,
      inputSchema: {
        collection: z.string().optional().describe(`Single collection. Defaults to all: ${nameList}`),
        retrieval_profile: z
          .string()
          .optional()
          .describe('Retrieval profile; must match the one granted to this request.')
      }
    },
    async input => {
      const { scope } = current()
      const facetScope = resolveFacetScope(scope, input.retrieval_profile)
      if (!facetScope) {
        logDiagnostic('get_filter_criteria', scope.emptyRestriction ? 'empty_restriction' : 'facet_scope_unavailable')
        return facetError('Unavailable facet scope')
      }
      if (input.collection !== undefined && !known.has(input.collection)) {
        logDiagnostic('get_filter_criteria', 'collection_not_allowed')
        return facetError('Unavailable facet scope')
      }
      const selected =
        input.collection !== undefined ? collections.filter(c => c.name === input.collection) : collections
      let rows: Awaited<ReturnType<PgvectorAdapter['countTaxonomyFacets']>>
      try {
        rows = await adapter.countTaxonomyFacets(
          selected.map(c => c.name),
          facetScope
        )
      } catch (err) {
        logDiagnostic('get_filter_criteria', classifyFailure(err))
        return facetError('Unable to count taxonomy facets')
      }
      const toEntry = (r: { value: string; count: number; document_count: number }) => ({
        value: r.value,
        count: r.count,
        document_count: r.document_count
      })
      return text({
        collections: selected.map(c => {
          const values = rows.filter(r => r.collection === c.name).map(toEntry)
          return {
            collection: c.name,
            displayName: c.displayName ?? c.name,
            facets: values.length > 0 ? [{ field: 'taxonomy_slugs', values }] : []
          }
        }),
        totals: rows.filter(r => r.collection === null).map(toEntry)
      })
    }
  )
}

export function createPgvectorMcpServer(config: PgvectorMcpConfig): PgvectorMcpHandle {
  const adapter = createPgvectorAdapter({
    connectionString: config.connectionString,
    schema: config.schema,
    embedding: config.embedding
  })
  // Register metadata (no DDL) so filters + vectorSearch resolve correctly.
  for (const c of config.collections) {
    adapter.registerCollection(buildSchema(c, config.embedding.dimensions))
  }

  const sessions = new Map<string, StreamableHTTPServerTransport>()
  const port = config.transport?.port ?? DEFAULT_PORT
  const host = config.transport?.host ?? DEFAULT_HOST
  const requireScope = config.requireScope ?? false

  async function createSession(): Promise<StreamableHTTPServerTransport> {
    const server = new McpServer(
      { name: config.server.name, version: config.server.version },
      { instructions: config.server.instructions }
    )
    registerTools(server, adapter, config.collections)

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: id => sessions.set(id, transport),
      onsessionclosed: id => sessions.delete(id)
    })
    await server.connect(transport)
    return transport
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://localhost:${port}`)
    if (url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ status: 'ok' }))
      return
    }
    if (url.pathname !== '/mcp') {
      res.writeHead(404)
      res.end('Not Found')
      return
    }

    // Trusted scope from the headers (tenant boundary + optional taxonomy/folder
    // restrictions + retrieval profile), read on EVERY request — including ones
    // reusing a session — and applied to every tool call this request makes.
    const taxonomy = parseRestrictionHeader(req.headers['x-taxonomy-slugs'])
    const folders = parseRestrictionHeader(req.headers['x-folder-slugs'])
    const scope: RequestScope = {
      tenant: parseTenantHeader(req.headers['x-tenant-slug']),
      taxonomySlugs: taxonomy.slugs,
      folderSlugs: folders.slugs,
      emptyRestriction: taxonomy.empty || folders.empty,
      retrievalProfile: parseProfileHeader(req.headers['x-retrieval-profile'])
    }
    const ctx = { scope, requireScope }

    const sessionId = req.headers['mcp-session-id'] as string | undefined
    if (sessionId) {
      const transport = sessions.get(sessionId)
      if (!transport) {
        res
          .writeHead(404)
          .end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null }))
        return
      }
      await scopeStore.run(ctx, () => transport.handleRequest(req, res))
      return
    }
    const transport = await createSession()
    await scopeStore.run(ctx, () => transport.handleRequest(req, res))
  }

  let httpServer: HttpServer | null = null
  let resolvedPort = port

  return {
    get port() {
      return resolvedPort
    },
    async listen() {
      if (httpServer) return
      const server = createServer((req, res) => {
        handleRequest(req, res).catch(() => {
          // Fixed literal only: the thrown value may carry sensitive request data.
          console.error('[mcp-pgvector] request failed cause=unhandled_request_error')
          if (!res.headersSent) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null }))
          }
        })
      })
      httpServer = server
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          const addr = server.address()
          if (addr && typeof addr === 'object') resolvedPort = addr.port
          server.removeListener('error', reject)
          resolve()
        })
      })
    },
    async close() {
      const server = httpServer
      if (!server) return
      await new Promise<void>((resolve, reject) => {
        server.close(err => (err ? reject(err) : resolve()))
      })
      httpServer = null
      sessions.clear()
      await adapter.close()
    }
  }
}
