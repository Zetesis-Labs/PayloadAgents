/**
 * Always-on permission and diagnostics regression tests. No database, secret,
 * external network or model account: the real MCP SDK client talks to the real loopback
 * server, and only the @zetesis/payload-pgvector adapter boundary is faked.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPgvectorMcpServer, type PgvectorMcpHandle } from './server'

type AdapterMethod = 'requireColumns' | 'searchByText' | 'searchDocumentsByFilter' | 'countTaxonomyFacets'

interface FacetRow {
  collection: string | null
  value: string
  count: number
  document_count: number
}

interface FakeHit {
  id: string
  score: number
  document: Record<string, unknown>
}

interface FakeState {
  calls: Array<{ method: AdapterMethod; args: unknown[] }>
  failures: Partial<Record<AdapterMethod, { error: unknown; collection?: string }>>
  hits: FakeHit[]
  chunks: Array<Record<string, unknown>>
  facetRows: FacetRow[]
}

const fake = vi.hoisted(() => {
  const state: FakeState = { calls: [], failures: {}, hits: [], chunks: [], facetRows: [] }
  const run = <T>(method: AdapterMethod, args: unknown[], result: T): T => {
    state.calls.push({ method, args })
    const failure = state.failures[method]
    if (failure && (failure.collection === undefined || failure.collection === args[0])) throw failure.error
    return result
  }
  const adapter = {
    registerCollection: () => undefined,
    requireColumns: async (...args: unknown[]) => run('requireColumns', args, undefined),
    searchByText: async (...args: unknown[]) => run('searchByText', args, [...state.hits]),
    searchDocumentsByFilter: async (...args: unknown[]) => run('searchDocumentsByFilter', args, [...state.chunks]),
    countTaxonomyFacets: async (...args: unknown[]) => run('countTaxonomyFacets', args, [...state.facetRows]),
    close: async () => undefined
  }
  return { state, adapter }
})

vi.mock('@zetesis/payload-pgvector', () => ({ createPgvectorAdapter: () => fake.adapter }))

const SENTINEL = 'SENTINEL_SECRET_VALUE'
const collections = [{ name: 'books_chunk', displayName: 'Books' }, { name: 'posts_chunk' }]
const TENANT = { 'x-tenant-slug': 'a' }

const READ_ERROR = 'Unable to read collections'
const FACET_ERROR = 'Unable to count taxonomy facets'
const SCOPE_ERROR = 'Unavailable facet scope'

const TOOLS = [
  {
    tool: 'search_collections',
    args: { query: 'q' },
    error: READ_ERROR,
    method: 'searchByText',
    denied: { hits: [], total: 0 }
  },
  {
    tool: 'get_chunks_by_parent',
    args: { collection: 'books_chunk', parent_doc_id: '7' },
    error: READ_ERROR,
    method: 'searchDocumentsByFilter',
    denied: { chunks: [], total: 0 }
  },
  {
    tool: 'get_chunks_by_ids',
    args: { collection: 'books_chunk', ids: ['c1'] },
    error: READ_ERROR,
    method: 'searchDocumentsByFilter',
    denied: { chunks: [], total: 0 }
  },
  { tool: 'get_filter_criteria', args: {}, error: FACET_ERROR, method: 'countTaxonomyFacets', denied: null }
] as const

const UNKNOWN_COLLECTION_TOOLS = TOOLS.filter(t => t.tool !== 'get_filter_criteria')

interface Session {
  client: Client
  headers: Record<string, string>
}

interface ToolReply {
  isError: boolean
  raw: string
  body: Record<string, unknown>
}

describe('permissions and safe diagnostics (no database)', () => {
  let open: PgvectorMcpHandle
  let strict: PgvectorMcpHandle
  let errorSpy: ReturnType<typeof vi.spyOn>
  const sessions: Session[] = []

  const makeServer = (requireScope: boolean) =>
    createPgvectorMcpServer({
      server: { name: 'permissions-test', version: '1' },
      transport: { host: '127.0.0.1', port: 0 },
      connectionString: 'postgres://unused.invalid/none',
      schema: 'unused',
      collections,
      requireScope,
      embedding: { baseUrl: 'http://127.0.0.1:1', apiKey: '', model: 'unused', dimensions: 3 }
    })

  beforeAll(async () => {
    open = makeServer(false)
    strict = makeServer(true)
    await open.listen()
    await strict.listen()
  })

  afterAll(async () => {
    await open?.close()
    await strict?.close()
  })

  beforeEach(() => {
    fake.state.calls = []
    fake.state.failures = {}
    fake.state.hits = []
    fake.state.chunks = []
    fake.state.facetRows = []
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  afterEach(async () => {
    errorSpy.mockRestore()
    for (const session of sessions.splice(0)) await session.client.close()
  })

  async function openSession(handle: PgvectorMcpHandle = open): Promise<Session> {
    const session: Session = { client: new Client({ name: 'permissions-test', version: '1' }), headers: {} }
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${handle.port}/mcp`), {
      fetch: (url, init) => {
        const headers = new Headers(init?.headers)
        for (const [key, value] of Object.entries(session.headers)) headers.set(key, value)
        return fetch(url, { ...init, headers })
      }
    })
    await session.client.connect(transport)
    sessions.push(session)
    return session
  }

  async function call(
    session: Session,
    name: string,
    args: Record<string, unknown>,
    headers: Record<string, string>
  ): Promise<ToolReply> {
    session.headers = headers
    const result = CallToolResultSchema.parse(await session.client.callTool({ name, arguments: args }))
    const item = result.content[0]
    if (item?.type !== 'text') throw new Error('Expected tool text')
    return { isError: result.isError === true, raw: item.text, body: JSON.parse(item.text) as Record<string, unknown> }
  }

  async function once(
    name: string,
    args: Record<string, unknown>,
    headers: Record<string, string>,
    handle: PgvectorMcpHandle = open
  ): Promise<ToolReply> {
    return call(await openSession(handle), name, args, headers)
  }

  const logged = (): string[] => errorSpy.mock.calls.map(c => c.map(String).join(' '))

  function expectGeneric(reply: ToolReply, message: string): void {
    expect(reply.isError).toBe(true)
    expect(Object.keys(reply.body)).toEqual(['error'])
    expect(reply.body.error).toBe(message)
    expect(reply.raw).not.toContain(SENTINEL)
  }

  function expectOneLog(tool: string, cause: string): void {
    expect(logged()).toEqual([`[mcp-pgvector] tool=${tool} cause=${cause}`])
  }

  describe.each(TOOLS)('$tool failures', ({ tool, args, error, method }) => {
    it.each([
      [
        'missing required column',
        new Error(`table ${SENTINEL} is missing required column(s): folder_slugs`),
        'missing_column'
      ],
      ['query failure', new Error(`relation ${SENTINEL} does not exist`), 'query_failed'],
      ['non-Error string throw', SENTINEL, 'non_error_throw'],
      ['non-Error object throw', { code: SENTINEL, detail: SENTINEL }, 'non_error_throw']
    ])('logs a safe cause and returns a generic error: %s', async (_label, thrown, cause) => {
      const failurePoint = cause === 'missing_column' && tool !== 'get_filter_criteria' ? 'requireColumns' : method
      fake.state.failures[failurePoint] = { error: thrown }
      const reply = await once(tool, args, { ...TENANT, 'x-folder-slugs': SENTINEL, 'x-taxonomy-slugs': SENTINEL })
      expectGeneric(reply, error)
      expectOneLog(tool, cause)
    })

    it('does not leak tenant, headers or error contents in the diagnostic', async () => {
      fake.state.failures[method] = { error: new Error(`SELECT ${SENTINEL} FROM secrets`) }
      const reply = await once(tool, args, { 'x-tenant-slug': `${SENTINEL}_TENANT`, 'x-folder-slugs': `${SENTINEL}_F` })
      expectGeneric(reply, error)
      expectOneLog(tool, 'query_failed')
      expect(logged().join('\n')).not.toContain(SENTINEL)
    })
  })

  it('logs an embedding provider failure for search without exposing the message', async () => {
    for (const message of [
      `Embedding request failed (401): ${SENTINEL}`,
      `Embedding request failed (network): ${SENTINEL}`,
      'Embedding request failed (timeout after 30000 ms)',
      'Embedding request failed (invalid JSON response)',
      `Embedding response count mismatch: ${SENTINEL}`
    ]) {
      errorSpy.mockClear()
      fake.state.failures.searchByText = { error: new Error(message) }
      const reply = await once('search_collections', { query: 'q' }, TENANT)
      expectGeneric(reply, READ_ERROR)
      expectOneLog('search_collections', 'embedding_failed')
    }
  })

  it('returns no partial hits when one selected collection fails', async () => {
    fake.state.hits = [{ id: 'h1', score: 0.1, document: {} }]
    fake.state.failures.searchByText = { error: new Error(SENTINEL), collection: 'posts_chunk' }
    const reply = await once('search_collections', { query: 'q' }, TENANT)
    expectGeneric(reply, READ_ERROR)
    expectOneLog('search_collections', 'query_failed')
  })

  describe.each(TOOLS)('$tool denials', ({ tool, args, denied }) => {
    it.each([
      ['blank folders', { 'x-folder-slugs': ' ' }],
      ['comma-only folders', { 'x-folder-slugs': ' , ,' }],
      ['blank topics', { 'x-taxonomy-slugs': ' , ' }],
      ['blank folders next to valid topics', { 'x-folder-slugs': ',', 'x-taxonomy-slugs': 'history' }],
      ['blank topics next to valid folders', { 'x-taxonomy-slugs': ' ', 'x-folder-slugs': 'open' }]
    ])('denies an explicit empty restriction: %s', async (_label, extra) => {
      const reply = await once(tool, args, { ...TENANT, ...extra })
      if (denied) {
        expect(reply.isError).toBe(false)
        expect(reply.body).toEqual(denied)
      } else {
        expectGeneric(reply, SCOPE_ERROR)
      }
      expect(fake.state.calls).toEqual([])
      expectOneLog(tool, 'empty_restriction')
    })

    it('denies a request without any scope when scope is required', async () => {
      const reply = await once(tool, args, {}, strict)
      if (denied) {
        expect(reply.body).toEqual(denied)
        expect(fake.state.calls).toEqual([])
        expectOneLog(tool, 'scope_required')
      } else {
        expectGeneric(reply, SCOPE_ERROR)
        expect(fake.state.calls).toEqual([])
        expectOneLog(tool, 'facet_scope_unavailable')
      }
    })
  })

  it('denies facets without a tenant even when other restrictions are valid', async () => {
    const reply = await once('get_filter_criteria', {}, { 'x-taxonomy-slugs': 'history', 'x-folder-slugs': 'open' })
    expectGeneric(reply, SCOPE_ERROR)
    expect(fake.state.calls).toEqual([])
    expectOneLog('get_filter_criteria', 'facet_scope_unavailable')
  })

  it('denies facet profile mismatch and a bare named profile', async () => {
    const mismatch = await once(
      'get_filter_criteria',
      { retrieval_profile: 'staff' },
      { ...TENANT, 'x-retrieval-profile': 'public', 'x-folder-slugs': 'open' }
    )
    expectGeneric(mismatch, SCOPE_ERROR)
    const bare = await once('get_filter_criteria', {}, { ...TENANT, 'x-retrieval-profile': 'public' })
    expectGeneric(bare, SCOPE_ERROR)
    expect(fake.state.calls).toEqual([])
    expect(logged()).toEqual([
      '[mcp-pgvector] tool=get_filter_criteria cause=facet_scope_unavailable',
      '[mcp-pgvector] tool=get_filter_criteria cause=facet_scope_unavailable'
    ])
  })

  describe.each(UNKNOWN_COLLECTION_TOOLS)('$tool collection allowlist', ({ tool, args }) => {
    it('rejects an unlisted collection generically without echoing it or querying', async () => {
      const reply = await once(tool, { ...args, collection: `${SENTINEL}_other` }, TENANT)
      expectGeneric(reply, READ_ERROR)
      expect(fake.state.calls).toEqual([])
      expectOneLog(tool, 'collection_not_allowed')
      expect(logged().join('\n')).not.toContain('other')
    })
  })

  it('rejects an unlisted collection for facets generically', async () => {
    const reply = await once('get_filter_criteria', { collection: `${SENTINEL}_other` }, TENANT)
    expectGeneric(reply, SCOPE_ERROR)
    expect(fake.state.calls).toEqual([])
    expectOneLog('get_filter_criteria', 'collection_not_allowed')
  })

  it('forces trusted scope onto every read and ignores client attempts to widen it', async () => {
    const headers = { ...TENANT, 'x-folder-slugs': 'f1, f2,f1', 'x-taxonomy-slugs': 't1' }
    const widen = { tenant: 'other', taxonomy_slugs: ['x'], folder_slugs: ['y'] }
    const session = await openSession()
    await call(session, 'search_collections', { query: 'q', collection: 'books_chunk', filters: widen }, headers)
    await call(session, 'get_chunks_by_parent', { collection: 'books_chunk', parent_doc_id: '7' }, headers)
    await call(session, 'get_chunks_by_ids', { collection: 'books_chunk', ids: ['c1', 'c2'] }, headers)
    await call(session, 'get_filter_criteria', { collection: 'books_chunk' }, headers)

    const scoped = { tenant: 'a', taxonomy_slugs: ['t1'], folder_slugs: ['f1', 'f2'] }
    const byMethod = (m: AdapterMethod) => fake.state.calls.filter(c => c.method === m)
    expect((byMethod('searchByText')[0]?.args[2] as { filter: unknown }).filter).toEqual(scoped)
    const filters = byMethod('searchDocumentsByFilter').map(c => c.args[1])
    expect(filters).toEqual([
      { ...scoped, parent_doc_id: '7' },
      { ...scoped, id: ['c1', 'c2'] }
    ])
    expect(byMethod('countTaxonomyFacets')[0]?.args).toEqual([['books_chunk'], scoped])
    const checks = byMethod('requireColumns')
    expect(checks).toHaveLength(3)
    for (const check of checks) expect(check.args[1]).toContain('folder_slugs')
    expect(logged()).toEqual([])
  })

  it('applies the trusted headers of each request on a reused session', async () => {
    const session = await openSession()
    const args = { query: 'q', collection: 'books_chunk' }
    await call(session, 'search_collections', args, { 'x-tenant-slug': 'a', 'x-taxonomy-slugs': 'one' })
    await call(session, 'search_collections', args, { 'x-tenant-slug': 'b', 'x-folder-slugs': 'open' })
    await call(session, 'search_collections', args, {})
    const filters = fake.state.calls
      .filter(c => c.method === 'searchByText')
      .map(c => (c.args[2] as { filter: Record<string, unknown> }).filter)
    expect(filters).toEqual([{ tenant: 'a', taxonomy_slugs: ['one'] }, { tenant: 'b', folder_slugs: ['open'] }, {}])
    // A later empty restriction on the same session still denies.
    const blocked = await call(session, 'search_collections', args, { ...TENANT, 'x-folder-slugs': ',' })
    expect(blocked.body).toEqual({ hits: [], total: 0 })
    expect(fake.state.calls.filter(c => c.method === 'searchByText')).toHaveLength(3)
  })

  it('treats a valid empty result as success: no error and no diagnostic', async () => {
    const search = await once('search_collections', { query: 'q' }, TENANT)
    expect(search).toMatchObject({ isError: false, body: { hits: [], total: 0 } })
    const parent = await once('get_chunks_by_parent', TOOLS[1].args, TENANT)
    expect(parent).toMatchObject({ isError: false, body: { chunks: [], total: 0, truncated: false } })
    const ids = await once('get_chunks_by_ids', TOOLS[2].args, TENANT)
    expect(ids).toMatchObject({ isError: false, body: { chunks: [], total: 0 } })
    const facets = await once('get_filter_criteria', {}, TENANT)
    expect(facets.isError).toBe(false)
    expect(facets.body).toEqual({
      collections: [
        { collection: 'books_chunk', displayName: 'Books', facets: [] },
        { collection: 'posts_chunk', displayName: 'posts_chunk', facets: [] }
      ],
      totals: []
    })
    expect(logged()).toEqual([])
    expect(fake.state.calls.filter(c => c.method === 'searchByText').map(c => c.args[0])).toEqual([
      'books_chunk',
      'posts_chunk'
    ])
    expect(fake.state.calls.filter(c => c.method === 'searchDocumentsByFilter')).toHaveLength(2)
    expect(fake.state.calls.filter(c => c.method === 'countTaxonomyFacets')).toHaveLength(1)
  })

  it('preserves valid reads and facet counts for an authorized request', async () => {
    fake.state.hits = [{ id: 'h1', score: 0.2, document: { text: 'x' } }]
    fake.state.chunks = [{ id: 'c1', chunk_index: 0 }]
    fake.state.facetRows = [
      { collection: 'books_chunk', value: 'history', count: 20, document_count: 1 },
      { collection: 'posts_chunk', value: 'history', count: 1, document_count: 1 },
      { collection: null, value: 'history', count: 21, document_count: 2 }
    ]
    const search = await once('search_collections', { query: 'q', collection: 'books_chunk' }, TENANT)
    expect(search.body).toEqual({
      hits: [{ collection: 'books_chunk', id: 'h1', score: 0.2, document: { text: 'x' } }],
      total: 1
    })
    const parent = await once('get_chunks_by_parent', TOOLS[1].args, TENANT)
    expect(parent.body).toEqual({ chunks: [{ id: 'c1', chunk_index: 0 }], total: 1, truncated: false })
    const facets = await once('get_filter_criteria', {}, TENANT)
    expect(facets.body).toEqual({
      collections: [
        {
          collection: 'books_chunk',
          displayName: 'Books',
          facets: [{ field: 'taxonomy_slugs', values: [{ value: 'history', count: 20, document_count: 1 }] }]
        },
        {
          collection: 'posts_chunk',
          displayName: 'posts_chunk',
          facets: [{ field: 'taxonomy_slugs', values: [{ value: 'history', count: 1, document_count: 1 }] }]
        }
      ],
      totals: [{ value: 'history', count: 21, document_count: 2 }]
    })
    expect(logged()).toEqual([])
  })
})
