export interface HttpAnswer {
  status: number
  body: unknown // undefined when it is not JSON
}

/**
 * Posts JSON and reads the whole answer. Returns null when no complete answer arrived: no network,
 * too slow, or aborted.
 */
export async function postJson(
  url: string,
  body: unknown,
  options: { fetch: typeof fetch; signal: AbortSignal; timeoutMs: number }
): Promise<HttpAnswer | null> {
  if (options.signal.aborted) return null
  const request = new AbortController()
  const abort = () => request.abort()
  const timer = setTimeout(abort, options.timeoutMs)
  options.signal.addEventListener('abort', abort)
  try {
    const response = await options.fetch(url, {
      method: 'POST',
      cache: 'no-store',
      signal: request.signal,
      ...(body !== undefined && {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      })
    })
    return { status: response.status, body: parseJson(await response.text()) }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    options.signal.removeEventListener('abort', abort)
  }
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
