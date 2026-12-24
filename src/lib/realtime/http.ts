export interface HttpAnswer {
  status: number
  body: unknown // undefined when it is not JSON
}

export interface HttpOptions {
  fetch: typeof fetch
  signal: AbortSignal
  timeoutMs: number
}

export function getJson(url: string, options: HttpOptions): Promise<HttpAnswer | null> {
  return requestJson(url, { method: 'GET' }, options)
}

export function postJson(
  url: string,
  body: unknown,
  options: HttpOptions
): Promise<HttpAnswer | null> {
  const init = body !== undefined && {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }
  return requestJson(url, { method: 'POST', ...init }, options)
}

/**
 * Reads the whole answer. Returns null when no complete one arrived: no network, too slow, or
 * aborted.
 */
async function requestJson(
  url: string,
  init: RequestInit,
  options: HttpOptions
): Promise<HttpAnswer | null> {
  if (options.signal.aborted) return null
  const request = new AbortController()
  const abort = () => request.abort()
  const timer = setTimeout(abort, options.timeoutMs)
  options.signal.addEventListener('abort', abort)
  try {
    const response = await options.fetch(url, {
      ...init,
      cache: 'no-store',
      signal: request.signal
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
