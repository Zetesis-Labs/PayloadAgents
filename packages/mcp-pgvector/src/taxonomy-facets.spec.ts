import { randomUUID } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { createPgvectorAdapterFromPool } from '@zetesis/payload-pgvector'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createPgvectorMcpServer, type PgvectorMcpHandle } from './server'

interface FacetValue {
  value: string
  count: number
  document_count: number
}

interface FacetResponse {
  collections: Array<{
    collection: string
    displayName: string
    facets: Array<{ field: 'taxonomy_slugs'; values: FacetValue[] }>
  }>
  totals: FacetValue[]
}

const connectionString = process.env.PGVECTOR_FACET_TEST_URL

describe.skipIf(!connectionString)('get_filter_criteria over HTTP', () => {
  const schema = `mcp_${randomUUID().replaceAll('-', '')}`
  const pool = new pg.Pool({ connectionString })
  const filterColumns = {
    tenant: 'text',
    parent_doc_id: 'text',
    taxonomy_slugs: 'text[]',
    folder_slugs: 'text[]'
  } as const
  const collections = [
    { name: 'books_chunk', displayName: 'Books', filterColumns },
    { name: 'posts_chunk', displayName: 'Articles', filterColumns }
  ]
  let server: PgvectorMcpHandle

  beforeAll(async () => {
    const adapter = createPgvectorAdapterFromPool(pool, { schema })
    for (const { name } of collections) {
      await adapter.ensureCollection({
        name,
        fields: Object.entries(filterColumns).map(([field, type]) => ({ name: field, type }))
      })
    }
    const chunks = (tenant: string, parent: string, n: number, folder: string) =>
      Array.from({ length: n }, (_, i) => ({
        id: `${tenant}-${parent}-${i}`,
        tenant,
        parent_doc_id: parent,
        taxonomy_slugs: ['history'],
        folder_slugs: [folder]
      }))
    await adapter.upsertDocuments('books_chunk', [...chunks('a', '7', 20, 'open'), ...chunks('b', '7', 4, 'open')])
    await adapter.upsertDocuments('posts_chunk', [...chunks('a', '7', 1, 'open'), ...chunks('a', '8', 3, 'restricted')])
    server = createPgvectorMcpServer({
      server: { name: 'facets-test', version: '1' },
      transport: { host: '127.0.0.1', port: 0 },
      connectionString: connectionString ?? '',
      schema,
      collections,
      requireScope: true,
      embedding: { baseUrl: 'http://127.0.0.1:1', apiKey: '', model: 'unused', dimensions: 3 }
    })
    await server.listen()
  })

  afterAll(async () => {
    try {
      await server?.close()
      await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
    } finally {
      await pool.end()
    }
  })

  async function openSession() {
    let scope: Record<string, string> = {}
    const client = new Client({ name: 'facets-test', version: '1' })
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`), {
      fetch: (url, init) => {
        const headers = new Headers(init?.headers)
        for (const [key, value] of Object.entries(scope)) headers.set(key, value)
        return fetch(url, { ...init, headers })
      }
    })
    await client.connect(transport)
    return {
      close: () => client.close(),
      async request(headers: Record<string, string>, args: Record<string, string> = {}) {
        scope = headers
        const result = CallToolResultSchema.parse(
          await client.callTool({ name: 'get_filter_criteria', arguments: args })
        )
        const item = result.content[0]
        if (item?.type !== 'text') throw new Error('Expected tool text')
        if (result.isError) throw new Error(item.text)
        return JSON.parse(item.text) as FacetResponse
      }
    }
  }

  async function facets(headers: Record<string, string>, args: Record<string, string> = {}) {
    const session = await openSession()
    try {
      return await session.request(headers, args)
    } finally {
      await session.close()
    }
  }

  it('distinguishes works across collections and counts only fragments in the allowed folder', async () => {
    const response = await facets({ 'x-tenant-slug': 'a', 'x-folder-slugs': 'open' })
    expect(response).toEqual({
      collections: [
        {
          collection: 'books_chunk',
          displayName: 'Books',
          facets: [{ field: 'taxonomy_slugs', values: [{ value: 'history', count: 20, document_count: 1 }] }]
        },
        {
          collection: 'posts_chunk',
          displayName: 'Articles',
          facets: [{ field: 'taxonomy_slugs', values: [{ value: 'history', count: 1, document_count: 1 }] }]
        }
      ],
      totals: [{ value: 'history', count: 21, document_count: 2 }]
    })
  })

  it('refuses an unresolved or mismatched profile instead of counting with broader access', async () => {
    const headers = { 'x-tenant-slug': 'a', 'x-retrieval-profile': 'public', 'x-folder-slugs': 'open' }
    await expect(facets(headers, { retrieval_profile: 'staff' })).rejects.toThrow('Unavailable facet scope')
    await expect(facets({ 'x-tenant-slug': 'a' }, { retrieval_profile: 'public' })).rejects.toThrow(
      'Unavailable facet scope'
    )
    const response = await facets(headers, { retrieval_profile: 'public' })
    expect(response.totals).toEqual([{ value: 'history', count: 21, document_count: 2 }])
  })

  it('never promotes a bare profile name to tenant-wide access', async () => {
    const headers = { 'x-tenant-slug': 'a', 'x-retrieval-profile': 'public' }
    await expect(facets(headers)).rejects.toThrow('Unavailable facet scope')
    await expect(facets(headers, { retrieval_profile: 'public' })).rejects.toThrow('Unavailable facet scope')
  })

  it('distinguishes a missing restriction from a malformed restriction', async () => {
    const headers = { 'x-tenant-slug': 'a' }
    await expect(facets({ ...headers, 'x-folder-slugs': ' , ' })).rejects.toThrow('Unavailable facet scope')
    await expect(facets({ ...headers, 'x-taxonomy-slugs': ' , ' })).rejects.toThrow('Unavailable facet scope')
    await expect(facets({ 'x-taxonomy-slugs': 'history' })).rejects.toThrow('Unavailable facet scope')
    expect((await facets(headers)).totals).toEqual([{ value: 'history', count: 24, document_count: 3 }])
  })

  it('distinguishes empty results from a collection that cannot enforce the folder restriction', async () => {
    const headers = { 'x-tenant-slug': 'b' }
    const args = { collection: 'posts_chunk' }
    expect(await facets(headers, args)).toEqual({
      collections: [{ collection: 'posts_chunk', displayName: 'Articles', facets: [] }],
      totals: []
    })
    await pool.query(`ALTER TABLE "${schema}".posts_chunk RENAME COLUMN folder_slugs TO offline`)
    try {
      await expect(facets({ 'x-tenant-slug': 'a', 'x-folder-slugs': 'open' })).rejects.toThrow(
        'Unable to count taxonomy facets'
      )
    } finally {
      await pool.query(`ALTER TABLE "${schema}".posts_chunk RENAME COLUMN offline TO folder_slugs`)
    }
  })

  it('uses the trusted tenant and taxonomy for each request in a shared session', async () => {
    const session = await openSession()
    const books = { collection: 'books_chunk', tenant: 'a' }
    try {
      const first = await session.request({ 'x-tenant-slug': 'a' }, books)
      const second = await session.request({ 'x-tenant-slug': 'b', 'x-taxonomy-slugs': 'history' }, books)
      const empty = await session.request({ 'x-tenant-slug': 'a', 'x-taxonomy-slugs': 'unrelated' }, books)
      expect(first.totals).toEqual([{ value: 'history', count: 20, document_count: 1 }])
      expect(second.totals).toEqual([{ value: 'history', count: 4, document_count: 1 }])
      expect(empty.totals).toEqual([])
    } finally {
      await session.close()
    }
  })

  it('refuses collections outside the configured list', async () => {
    await expect(facets({ 'x-tenant-slug': 'a' }, { collection: 'other' })).rejects.toThrow('Unavailable facet scope')
  })
})
