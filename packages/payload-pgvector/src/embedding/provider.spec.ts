import { describe, expect, it, vi } from 'vitest'
import { OpenAICompatibleEmbeddingProvider } from './provider'

function fakeFetch() {
  return vi.fn(
    async () =>
      new Response(JSON.stringify({ data: [{ embedding: [0.1, 0.2], index: 0 }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
  )
}

const base = {
  baseUrl: 'http://litellm:4000/v1/',
  apiKey: 'sk-test',
  model: 'embeddings-dev',
  dimensions: 1536
}

describe('OpenAICompatibleEmbeddingProvider', () => {
  it('omits dimensions by default (TEI/Ollama/ada-002 reject the param)', async () => {
    const fetchImpl = fakeFetch()
    const provider = new OpenAICompatibleEmbeddingProvider({ ...base, fetchImpl })

    await provider.embed(['hello'])

    const body = JSON.parse((fetchImpl.mock.calls[0]?.[1] as { body: string }).body)
    expect(body).not.toHaveProperty('dimensions')
    expect(body).toMatchObject({ model: 'embeddings-dev', input: ['hello'] })
    // trailing slash on baseUrl is trimmed
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('http://litellm:4000/v1/embeddings')
  })

  it('sends dimensions only when sendDimensions is enabled', async () => {
    const fetchImpl = fakeFetch()
    const provider = new OpenAICompatibleEmbeddingProvider({ ...base, sendDimensions: true, fetchImpl })

    await provider.embed(['hello'])

    const body = JSON.parse((fetchImpl.mock.calls[0]?.[1] as { body: string }).body)
    expect(body.dimensions).toBe(1536)
  })

  it('returns [] without calling fetch for an empty batch', async () => {
    const fetchImpl = fakeFetch()
    const provider = new OpenAICompatibleEmbeddingProvider({ ...base, fetchImpl })

    await expect(provider.embed([])).resolves.toEqual([])
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('reorders vectors by the response index', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            data: [
              { embedding: [2], index: 1 },
              { embedding: [1], index: 0 }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    )
    const provider = new OpenAICompatibleEmbeddingProvider({ ...base, fetchImpl })

    await expect(provider.embed(['a', 'b'])).resolves.toEqual([[1], [2]])
  })

  it('throws on a misaligned batch (fewer embeddings than inputs)', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ data: [{ embedding: [0.1], index: 0 }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    )
    const provider = new OpenAICompatibleEmbeddingProvider({ ...base, fetchImpl })

    // Two inputs, one vector back → must fail loudly, not mispair text↔vector.
    await expect(provider.embed(['a', 'b'])).rejects.toThrow(/count mismatch/)
  })

  describe('provider failures', () => {
    it('reports an unreachable provider as a failed embedding request and keeps the cause', async () => {
      const cause = new TypeError('fetch failed')
      const fetchImpl = vi.fn(async () => {
        throw cause
      })
      const provider = new OpenAICompatibleEmbeddingProvider({ ...base, fetchImpl })

      const error = await provider.embed(['a']).catch((err: unknown) => err)
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toBe('Embedding request failed (network): fetch failed')
      expect((error as Error).cause).toBe(cause)
    })

    it('reports a request that times out as a failed embedding request', async () => {
      const cause = new DOMException('The operation was aborted due to timeout', 'TimeoutError')
      const fetchImpl = vi.fn(async () => {
        throw cause
      })
      const provider = new OpenAICompatibleEmbeddingProvider({ ...base, fetchImpl })

      const error = await provider.embed(['a']).catch((err: unknown) => err)
      expect((error as Error).message).toBe('Embedding request failed (timeout after 30000 ms)')
      expect((error as Error).cause).toBe(cause)
    })

    it('reports a response that is not JSON as a failed embedding request', async () => {
      const fetchImpl = vi.fn(async () => new Response('<html>Bad gateway</html>', { status: 200 }))
      const provider = new OpenAICompatibleEmbeddingProvider({ ...base, fetchImpl })

      const error = await provider.embed(['a']).catch((err: unknown) => err)
      expect((error as Error).message).toBe('Embedding request failed (invalid JSON response)')
      expect((error as Error).cause).toBeInstanceOf(SyntaxError)
    })

    it('treats a JSON body without an object as a count mismatch', async () => {
      const fetchImpl = vi.fn(async () => new Response('null', { status: 200 }))
      const provider = new OpenAICompatibleEmbeddingProvider({ ...base, fetchImpl })

      await expect(provider.embed(['a'])).rejects.toThrow('Embedding response count mismatch: requested 1, got 0')
    })
  })

  describe('batching', () => {
    function echoFetch() {
      return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        const { input } = JSON.parse(String(init?.body)) as { input: string[] }
        return new Response(
          JSON.stringify({ data: input.map((text, index) => ({ embedding: [text.length, index], index })) }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' }
          }
        )
      })
    }

    function sentInputs(fetchImpl: ReturnType<typeof echoFetch>): string[][] {
      return fetchImpl.mock.calls.map(call => (JSON.parse(String(call[1]?.body)) as { input: string[] }).input)
    }

    it('splits the input into requests of at most maxBatchSize texts and keeps the order', async () => {
      const fetchImpl = echoFetch()
      const provider = new OpenAICompatibleEmbeddingProvider({ ...base, maxBatchSize: 2, fetchImpl })

      const vectors = await provider.embed(['a', 'bb', 'ccc', 'dddd', 'eeeee'])

      expect(sentInputs(fetchImpl)).toEqual([['a', 'bb'], ['ccc', 'dddd'], ['eeeee']])
      expect(vectors.map(v => v[0])).toEqual([1, 2, 3, 4, 5])
    })

    it('caps each request by the characters it carries', async () => {
      const fetchImpl = echoFetch()
      const provider = new OpenAICompatibleEmbeddingProvider({ ...base, maxBatchChars: 10, fetchImpl })

      await provider.embed(['aaaa', 'bbbb', 'cccc'])

      expect(sentInputs(fetchImpl)).toEqual([['aaaa', 'bbbb'], ['cccc']])
    })

    it('sends a text longer than maxBatchChars on its own instead of dropping it', async () => {
      const fetchImpl = echoFetch()
      const provider = new OpenAICompatibleEmbeddingProvider({ ...base, maxBatchChars: 3, fetchImpl })

      await expect(provider.embed(['abcdef', 'g'])).resolves.toHaveLength(2)
      expect(sentInputs(fetchImpl)).toEqual([['abcdef'], ['g']])
    })

    it('keeps a whole chunked book under the per-request limits by default', async () => {
      const fetchImpl = echoFetch()
      const provider = new OpenAICompatibleEmbeddingProvider({ ...base, fetchImpl })
      const chunks = Array.from({ length: 600 }, () => 'x'.repeat(2300))

      await expect(provider.embed(chunks)).resolves.toHaveLength(600)

      const requests = sentInputs(fetchImpl)
      expect(requests.length).toBeGreaterThan(1)
      for (const input of requests) {
        expect(input.length).toBeLessThanOrEqual(2048)
        expect(input.join('').length).toBeLessThanOrEqual(300_000)
      }
    })

    it('rejects limits below one', () => {
      expect(() => new OpenAICompatibleEmbeddingProvider({ ...base, maxBatchSize: 0 })).toThrow(/maxBatchSize/)
      expect(() => new OpenAICompatibleEmbeddingProvider({ ...base, maxBatchChars: 0 })).toThrow(/maxBatchChars/)
    })
  })
})
