import { describe, expect, it, vi } from 'vitest'
import { passthroughAguiStream } from './agui-passthrough'

const usage = { limit: 100_000, used: 0, remaining: 100_000, reset_at: '2026-12-07T00:00:00.000Z' }

const started = { type: 'RUN_STARTED', threadId: 'agent:1:t', runId: 'r1' }
const text = { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Hola' }
const finished = { type: 'RUN_FINISHED', threadId: 'agent:1:t', runId: 'r1' }
const agnoRequestStarted = {
  type: 'RAW',
  source: 'agno',
  event: { event: 'ModelRequestStarted', model: 'chat-estandar' }
}
const agnoRunError = {
  type: 'RAW',
  source: 'agno',
  event: { event: 'RunError', content: 'litellm.AuthenticationError: Incorrect API key provided: sk-proj-****' }
}

type Frame = Record<string, unknown>

function runtimeStream(events: Frame[], breakWith?: Error): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const event of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
      if (breakWith) controller.error(breakWith)
      else controller.close()
    }
  })
}

function framesOf(body: string): Frame[] {
  return body
    .split('\n\n')
    .filter(frame => frame.trim())
    .map(frame => JSON.parse(frame.replace(/^data: /, '')) as Frame)
}

async function browserReceives(stream: ReadableStream<Uint8Array>): Promise<Frame[]> {
  return framesOf(await new Response(stream).text())
}

function pass(events: Frame[], breakWith?: Error) {
  const onRunFailed = vi.fn(async () => {})
  const onRunCompleted = vi.fn()
  const stream = passthroughAguiStream(runtimeStream(events, breakWith), usage, onRunCompleted, null, onRunFailed)
  return { stream, onRunFailed, onRunCompleted }
}

describe('a run the agent finishes', () => {
  it('reaches the browser whole, with the usage just before RUN_FINISHED, and is not given back', async () => {
    const { stream, onRunFailed, onRunCompleted } = pass([started, agnoRequestStarted, text, finished])

    const frames = await browserReceives(stream)

    expect(frames.map(f => f.type)).toEqual(['RUN_STARTED', 'RAW', 'TEXT_MESSAGE_CONTENT', 'CUSTOM', 'RUN_FINISHED'])
    expect(frames[3]).toMatchObject({ name: 'usage' })
    expect(onRunFailed).not.toHaveBeenCalled()
    expect(onRunCompleted).toHaveBeenCalledOnce()
  })
})

describe('a run the person stops', () => {
  it('is not given back: the answer was on its way', async () => {
    const encoder = new TextEncoder()
    let runtimeCancelled = false
    const runtime = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(started)}\n\n`))
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(text)}\n\n`))
      },
      cancel() {
        runtimeCancelled = true
      }
    })
    const onRunFailed = vi.fn(async () => {})
    const reader = passthroughAguiStream(runtime, usage, undefined, null, onRunFailed).getReader()

    await reader.read()
    await reader.cancel('the person closed the chat')
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(runtimeCancelled).toBe(true)
    expect(onRunFailed).not.toHaveBeenCalled()
  })
})

describe('a run the agent cannot finish', () => {
  it('ends in an error and is given back when Agno reports the failure as a raw event before RUN_FINISHED', async () => {
    const { stream, onRunFailed } = pass([started, agnoRequestStarted, agnoRunError, finished])

    const frames = await browserReceives(stream)

    expect(frames.map(f => f.type)).toEqual(['RUN_STARTED', 'RAW', 'RUN_ERROR'])
    expect(frames.at(-1)).toMatchObject({ type: 'RUN_ERROR', code: 'run_failed' })
    expect(onRunFailed).toHaveBeenCalledOnce()
  })

  it('does not show the browser what went wrong inside', async () => {
    const { stream } = pass([started, agnoRunError, finished])

    const body = await new Response(stream).text()

    expect(body).not.toContain('sk-proj')
    expect(body).not.toContain('AuthenticationError')
  })

  it('still reports the tokens the failed run spent', async () => {
    const { stream, onRunCompleted } = pass([started, text, agnoRunError, finished])

    await browserReceives(stream)

    expect(onRunCompleted).toHaveBeenCalledOnce()
  })

  it('ends in an error of its own and is given back when the runtime sends RUN_ERROR', async () => {
    const { stream, onRunFailed } = pass([
      started,
      { type: 'RUN_ERROR', message: 'Traceback: connection to litellm:4000' }
    ])

    const frames = await browserReceives(stream)

    expect(frames.at(-1)).toMatchObject({ type: 'RUN_ERROR', code: 'run_failed' })
    expect(JSON.stringify(frames)).not.toContain('litellm:4000')
    expect(onRunFailed).toHaveBeenCalledOnce()
  })

  it('ends in an error and is given back when the runtime stops without finishing the run', async () => {
    const { stream, onRunFailed } = pass([started, text])

    const frames = await browserReceives(stream)

    expect(frames.at(-1)).toMatchObject({ type: 'RUN_ERROR', code: 'run_failed' })
    expect(onRunFailed).toHaveBeenCalledOnce()
  })

  it('ends in an error and is given back when the stream from the runtime breaks', async () => {
    const { stream, onRunFailed } = pass([started, text], new Error('socket hang up at 10.0.0.7'))

    const frames = await browserReceives(stream)

    expect(frames.at(-1)).toMatchObject({ type: 'RUN_ERROR', code: 'run_failed' })
    expect(JSON.stringify(frames)).not.toContain('10.0.0.7')
    expect(onRunFailed).toHaveBeenCalledOnce()
  })

  it('is given back before the browser hears of the error, so its next usage read already counts it', async () => {
    let givenBack = false
    const onRunFailed = vi.fn(async () => {
      await Promise.resolve()
      givenBack = true
    })
    const stream = passthroughAguiStream(
      runtimeStream([started, agnoRunError, finished]),
      usage,
      undefined,
      null,
      onRunFailed
    )
    const reader = stream.getReader()
    const decoder = new TextDecoder()
    let body = ''
    let givenBackWhenErrorArrived: boolean | undefined
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      body += decoder.decode(value, { stream: true })
      if (givenBackWhenErrorArrived === undefined && body.includes('"RUN_ERROR"')) givenBackWhenErrorArrived = givenBack
    }

    expect(givenBackWhenErrorArrived).toBe(true)
  })

  it('still ends in an error when giving the run back fails', async () => {
    const onRunFailed = vi.fn(async () => {
      throw new Error('quota store down')
    })
    const stream = passthroughAguiStream(
      runtimeStream([started, agnoRunError, finished]),
      usage,
      undefined,
      null,
      onRunFailed
    )

    const frames = await browserReceives(stream)

    expect(frames.at(-1)).toMatchObject({ type: 'RUN_ERROR', code: 'run_failed' })
  })
})
