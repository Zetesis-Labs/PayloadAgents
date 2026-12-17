import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PgvectorAdapter } from './pgvector-adapter'

const connectionString = process.env.PGVECTOR_FACET_TEST_URL

describe.skipIf(!connectionString)('taxonomy facets on PostgreSQL', () => {
  const schema = `facet_${randomUUID().replaceAll('-', '')}`
  const pool = new pg.Pool({ connectionString })
  const adapter = new PgvectorAdapter(pool, { schema })

  beforeAll(async () => {
    await adapter.ensureCollection({
      name: 'books',
      fields: [
        { name: 'parent_doc_id', type: 'text' },
        { name: 'tenant', type: 'text' },
        { name: 'taxonomy_slugs', type: 'text[]' },
        { name: 'folder_slugs', type: 'text[]' }
      ]
    })
  })

  afterAll(async () => {
    try {
      await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
    } finally {
      await pool.end()
    }
  })

  it('counts each fragment once per topic and one work across all its fragments', async () => {
    await adapter.upsertDocuments(
      'books',
      Array.from({ length: 251 }, (_, i) => ({
        id: String(i),
        parent_doc_id: '7',
        tenant: 'a',
        taxonomy_slugs: ['history', 'history']
      }))
    )
    const rows = await adapter.countTaxonomyFacets(['books'], { tenant: 'a' })
    expect(rows).toEqual([
      { collection: 'books', value: 'history', count: 251, document_count: 1 },
      { collection: null, value: 'history', count: 251, document_count: 1 }
    ])
  })

  it('limits both the matching fragments and the counted labels to the permitted scope', async () => {
    await adapter.upsertDocuments('books', [
      { id: 'm1', parent_doc_id: 'p', tenant: 'm', taxonomy_slugs: ['one', 'other'], folder_slugs: ['open'] },
      { id: 'm2', parent_doc_id: 'p', tenant: 'm', taxonomy_slugs: ['one'], folder_slugs: ['closed'] },
      { id: 'm3', parent_doc_id: 'q', tenant: 'n', taxonomy_slugs: ['one'], folder_slugs: ['open'] }
    ])
    const rows = await adapter.countTaxonomyFacets(['books'], {
      tenant: 'm',
      taxonomy_slugs: ['one'],
      folder_slugs: ['open']
    })
    expect(rows).toEqual([
      { collection: 'books', value: 'one', count: 1, document_count: 1 },
      { collection: null, value: 'one', count: 1, document_count: 1 }
    ])
  })

  it('returns every visible topic even beyond 100 in one collection or across collections', async () => {
    await adapter.ensureCollection({
      name: 'posts',
      fields: [
        { name: 'parent_doc_id', type: 'text' },
        { name: 'tenant', type: 'text' },
        { name: 'taxonomy_slugs', type: 'text[]' },
        { name: 'folder_slugs', type: 'text[]' }
      ]
    })
    for (const name of ['books', 'posts']) {
      const topics = Array.from({ length: 100 }, (_, i) => `${name}-${i}`)
      await adapter.upsertDocument(name, {
        id: 'top',
        tenant: 't',
        parent_doc_id: '7',
        taxonomy_slugs: [...topics, 'shared']
      })
    }
    const rows = await adapter.countTaxonomyFacets(['books', 'posts'], { tenant: 't' })
    const totals = rows.filter(r => r.collection === null)
    expect(totals[0]).toEqual({ collection: null, value: 'shared', count: 2, document_count: 2 })
    expect(totals).toHaveLength(201)
    for (const name of ['books', 'posts']) {
      const values = rows.filter(r => r.collection === name)
      expect(values).toHaveLength(101)
      expect(values.at(-1)).toEqual({ collection: name, value: 'shared', count: 1, document_count: 1 })
    }
  })

  it('refuses a collection without a folder column even without a header and without matching rows', async () => {
    await adapter.ensureCollection({
      name: 'legacy',
      fields: [
        { name: 'parent_doc_id', type: 'text' },
        { name: 'tenant', type: 'text' },
        { name: 'taxonomy_slugs', type: 'text[]' }
      ]
    })
    await adapter.upsertDocument('legacy', {
      id: 'legacy-one',
      parent_doc_id: '13',
      tenant: 'a',
      taxonomy_slugs: ['history']
    })
    await expect(adapter.countTaxonomyFacets(['books', 'legacy'], { tenant: 'a' })).rejects.toThrow()
    await expect(adapter.countTaxonomyFacets(['legacy'], { tenant: 'no-rows' })).rejects.toThrow()
  })

  it('counts fragments with missing parent IDs without inventing works', async () => {
    await adapter.upsertDocuments('books', [
      { id: 'orphan', tenant: 'missing', taxonomy_slugs: ['history'] },
      { id: 'blank', parent_doc_id: ' ', tenant: 'missing', taxonomy_slugs: ['history'] }
    ])
    const rows = await adapter.countTaxonomyFacets(['books'], { tenant: 'missing' })
    expect(rows[0]).toEqual({ collection: 'books', value: 'history', count: 2, document_count: 0 })
  })
})
