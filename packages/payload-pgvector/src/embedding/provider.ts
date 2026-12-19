/**
 * Embedding generation seam.
 *
 * pgvector — unlike Typesense — does NOT auto-embed: vectors must be produced
 * app-side before they hit the database. `EmbeddingProvider` is the abstraction
 * that does it. The default implementation talks to any OpenAI-compatible
 * `/v1/embeddings` endpoint, so it works against OpenAI directly, a LiteLLM
 * gateway, a local TEI/Ollama server, etc. — the package stays generic and the
 * consumer points `baseUrl` wherever it routes embeddings.
 */
export interface EmbeddingProvider {
  /**
   * Stable identifier of the model the vectors are produced with. Index-time and
   * query-time MUST use the same model + dimensions, or similarity is garbage.
   */
  readonly model: string

  /** Dimensionality of the produced vectors (must match the `vector(N)` column). */
  readonly dimensions: number

  /** Embed any number of texts. Order of the returned vectors matches the input. */
  embed(texts: string[]): Promise<number[][]>
}

export interface OpenAICompatibleEmbeddingConfig {
  /** Base URL of an OpenAI-compatible API, e.g. `http://litellm:4000/v1`. */
  baseUrl: string
  /** API key / virtual key sent as `Authorization: Bearer`. */
  apiKey: string
  /** Model name / alias to request, e.g. `embeddings-dev`. */
  model: string
  /** Vector dimensionality. Must match the target `vector(N)` column. */
  dimensions: number
  /**
   * Send `dimensions` in the request body so a reduced-dim config produces
   * vectors that fit the `vector(N)` column. Only the OpenAI `text-embedding-3-*`
   * family (and gateways proxying them) honour it — ada-002, TEI, Ollama and
   * most local servers reject the param, so this is OFF by default. Enable it
   * only when the target model supports dimensionality reduction.
   */
  sendDimensions?: boolean
  /**
   * Most texts sent in one request. OpenAI accepts up to 2048 inputs per request.
   * Defaults to 256.
   */
  maxBatchSize?: number
  /**
   * Most characters sent in one request. OpenAI also caps the tokens summed over
   * every input of a request (300k), and a whole book chunked for indexing goes
   * past it in one call. 300k characters stays under that cap even at two
   * characters per token, and keeps each request inside its 30 s timeout.
   * A single text longer than this is still sent, alone. Defaults to 300_000.
   */
  maxBatchChars?: number
  /** Optional fetch implementation override (testing). Defaults to global fetch. */
  fetchImpl?: typeof fetch
}

/** How long one embeddings request may take before it is abandoned. */
const REQUEST_TIMEOUT_MS = 30_000

interface OpenAIEmbeddingResponse {
  data: Array<{ embedding: number[]; index: number }>
}

/**
 * EmbeddingProvider backed by an OpenAI-compatible `/embeddings` endpoint.
 */
export class OpenAICompatibleEmbeddingProvider implements EmbeddingProvider {
  readonly model: string
  readonly dimensions: number
  private readonly baseUrl: string
  private readonly apiKey: string
  private readonly sendDimensions: boolean
  private readonly maxBatchSize: number
  private readonly maxBatchChars: number
  private readonly fetchImpl: typeof fetch

  constructor(config: OpenAICompatibleEmbeddingConfig) {
    this.model = config.model
    this.dimensions = config.dimensions
    this.baseUrl = config.baseUrl.replace(/\/$/, '')
    this.apiKey = config.apiKey
    this.sendDimensions = config.sendDimensions ?? false
    this.maxBatchSize = positiveInteger('maxBatchSize', config.maxBatchSize ?? 256)
    this.maxBatchChars = positiveInteger('maxBatchChars', config.maxBatchChars ?? 300_000)
    this.fetchImpl = config.fetchImpl ?? fetch
  }

  async embed(texts: string[]): Promise<number[][]> {
    const vectors: number[][] = []
    for (const batch of this.batches(texts)) {
      vectors.push(...(await this.embedBatch(batch)))
    }
    return vectors
  }

  private batches(texts: string[]): string[][] {
    const batches: string[][] = []
    let current: string[] = []
    let chars = 0
    for (const text of texts) {
      if (current.length > 0 && (current.length >= this.maxBatchSize || chars + text.length > this.maxBatchChars)) {
        batches.push(current)
        current = []
        chars = 0
      }
      current.push(text)
      chars += text.length
    }
    if (current.length > 0) batches.push(current)
    return batches
  }

  private async embedBatch(texts: string[]): Promise<number[][]> {
    const response = await this.request(texts)

    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new Error(`Embedding request failed (${response.status} ${response.statusText}): ${detail}`)
    }

    let json: OpenAIEmbeddingResponse | null
    try {
      json = (await response.json()) as OpenAIEmbeddingResponse | null
    } catch (err) {
      if (isTimeout(err)) throw timeoutFailure(err)
      throw new Error('Embedding request failed (invalid JSON response)', { cause: err })
    }
    // Fail loudly on a misaligned batch: callers pair vectors to inputs by
    // position, so a short/over-long response would mispair text↔vector (or push
    // an `undefined` vector downstream). Require one embedding per input.
    const data = json?.data
    if (!Array.isArray(data) || data.length !== texts.length) {
      throw new Error(
        `Embedding response count mismatch: requested ${texts.length}, got ${Array.isArray(data) ? data.length : 0}`
      )
    }
    // Preserve request order — some gateways return out-of-order by `index`.
    // Every local position 0..N-1 must be claimed exactly once, otherwise a
    // matching count could still pair vectors with the wrong texts.
    const ordered: number[][] = new Array<number[]>(texts.length)
    const seen = new Set<number>()
    for (const item of data as unknown[]) {
      const index = (item as { index?: unknown } | null | undefined)?.index
      if (
        typeof index !== 'number' ||
        !Number.isInteger(index) ||
        index < 0 ||
        index >= texts.length ||
        seen.has(index)
      ) {
        throw new Error(INVALID_INDICES_MESSAGE)
      }
      seen.add(index)
      ordered[index] = (item as { embedding: number[] }).embedding
    }
    return ordered
  }

  /**
   * POST one batch. A provider that cannot be reached or does not answer in time
   * rejects with the same `Embedding request failed (…)` prefix as an HTTP error,
   * so callers can tell a provider failure from a database one.
   */
  private async request(texts: string[]): Promise<Response> {
    try {
      return await this.fetchImpl(`${this.baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`
        },
        // Request the configured dimensionality only when the target model honours
        // it (text-embedding-3-*); other backends reject the param. See sendDimensions.
        body: JSON.stringify({
          model: this.model,
          input: texts,
          ...(this.sendDimensions ? { dimensions: this.dimensions } : {})
        }),
        // Bound the request: a hung gateway must not block CMS saves or boot.
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
    } catch (err) {
      if (isTimeout(err)) throw timeoutFailure(err)
      const reason = err instanceof Error ? err.message : String(err)
      throw new Error(`Embedding request failed (network): ${reason}`, { cause: err })
    }
  }
}

/** Fixed diagnostic: never includes input text, response bodies, credentials or provider values. */
const INVALID_INDICES_MESSAGE = 'Embedding request failed (invalid embedding indices)'

/** `AbortSignal.timeout` rejects with a `TimeoutError`; some fetch implementations report an `AbortError`. */
function isTimeout(err: unknown): boolean {
  return err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
}

function timeoutFailure(err: unknown): Error {
  return new Error(`Embedding request failed (timeout after ${REQUEST_TIMEOUT_MS} ms)`, { cause: err })
}

function positiveInteger(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer, got ${value}`)
  }
  return value
}
