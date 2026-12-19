import { describe, expect, it, vi } from 'vitest'

import { OpenAICompatibleEmbeddingProvider } from './provider.js'

const INVALID = 'Embedding request failed (invalid embedding indices)'

type Item = unknown

function jsonResponse(data: Item[]): Response {
  return new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

function makeProvider(responses: Item[][], maxBatchSize = 256) {
  const queue = [...responses]
  const fetchImpl = vi.fn(async () => {
    const next = queue.shift()
    if (!next) throw new Error('unexpected extra request')
    return jsonResponse(next)
  })
  const provider = new OpenAICompatibleEmbeddingProvider({
    baseUrl: 'http://provider.test/v1',
    apiKey: 'secret-key-value',
    model: 'm',
    dimensions: 1,
    maxBatchSize,
    fetchImpl: fetchImpl as unknown as typeof fetch
  })
  return { provider, fetchImpl }
}

const texts = ['alpha-text', 'beta-text']

describe('OpenAICompatibleEmbeddingProvider index validation', () => {
  const malformed: Array<[string, Item[]]> = [
    [
      'duplicate index',
      [
        { index: 0, embedding: [1] },
        { index: 0, embedding: [2] }
      ]
    ],
    ['missing index', [{ index: 0, embedding: [1] }, { embedding: [2] }]],
    [
      'negative index',
      [
        { index: -1, embedding: [1] },
        { index: 0, embedding: [2] }
      ]
    ],
    [
      'fractional index',
      [
        { index: 0, embedding: [1] },
        { index: 0.5, embedding: [2] }
      ]
    ],
    [
      'out-of-range index',
      [
        { index: 0, embedding: [1] },
        { index: 2, embedding: [2] }
      ]
    ],
    [
      'one-based index',
      [
        { index: 1, embedding: [1] },
        { index: 2, embedding: [2] }
      ]
    ],
    [
      'string index',
      [
        { index: 0, embedding: [1] },
        { index: '1', embedding: [2] }
      ]
    ],
    [
      'null index',
      [
        { index: 0, embedding: [1] },
        { index: null, embedding: [2] }
      ]
    ],
    [
      'NaN-like index',
      [
        { index: 0, embedding: [1] },
        { index: Number.POSITIVE_INFINITY, embedding: [2] }
      ]
    ],
    ['null entry', [{ index: 0, embedding: [1] }, null]]
  ]

  it.each(malformed)('rejects equal-length response with %s', async (_name, data) => {
    const { provider } = makeProvider([data])
    const error = await provider.embed(texts).then(
      () => null,
      (e: unknown) => e as Error
    )
    expect(error).toBeInstanceOf(Error)
    expect(error?.message).toBe(INVALID)
    expect(error?.message.startsWith('Embedding request failed (')).toBe(true)
    expect(error?.message).not.toContain('alpha-text')
    expect(error?.message).not.toContain('secret-key-value')
  })

  it('rejects the whole call when a later batch is malformed', async () => {
    const { provider, fetchImpl } = makeProvider(
      [
        [
          { index: 0, embedding: [10] },
          { index: 1, embedding: [11] }
        ],
        [
          { index: 0, embedding: [12] },
          { index: 0, embedding: [13] }
        ]
      ],
      2
    )
    await expect(provider.embed(['a', 'b', 'c', 'd'])).rejects.toThrow(INVALID)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('reorders valid unsorted responses with indices restarting per batch', async () => {
    const { provider } = makeProvider(
      [
        [
          { index: 1, embedding: [11] },
          { index: 0, embedding: [10] }
        ],
        [
          { index: 1, embedding: [13] },
          { index: 0, embedding: [12] }
        ]
      ],
      2
    )
    await expect(provider.embed(['a', 'b', 'c', 'd'])).resolves.toEqual([[10], [11], [12], [13]])
  })

  it('reorders a valid unsorted single batch', async () => {
    const { provider } = makeProvider([
      [
        { index: 2, embedding: [2] },
        { index: 0, embedding: [0] },
        { index: 1, embedding: [1] }
      ]
    ])
    await expect(provider.embed(['a', 'b', 'c'])).resolves.toEqual([[0], [1], [2]])
  })
})
