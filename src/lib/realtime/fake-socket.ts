/** Stands in for the browser's WebSocket in tests, which play the server through it. */
export class FakeSocket {
  readyState: number = WebSocket.CONNECTING
  readonly url: string
  readonly sent: string[] = []
  /** Whether pings are answered, as they are by a server that can be reached. */
  isAlive = true

  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: ((event: { code: number }) => void) | null = null

  constructor(url: string) {
    this.url = url
  }

  send(data: string): void {
    if (this.readyState === WebSocket.CONNECTING) throw new Error('The socket is not open yet')
    if (this.readyState !== WebSocket.OPEN) return
    this.sent.push(data)
    if (data === 'ping' && this.isAlive) queueMicrotask(() => this.receive('pong'))
  }

  close(): void {
    this.readyState = WebSocket.CLOSED
  }

  open(): void {
    this.readyState = WebSocket.OPEN
    this.onopen?.()
  }

  receive(data: unknown): void {
    this.onmessage?.({ data })
  }

  /** The server closes the connection, or 1006: it just breaks. */
  drop(code = 1006): void {
    this.readyState = WebSocket.CLOSED
    this.onclose?.({ code })
  }

  get isOpen(): boolean {
    return this.readyState === WebSocket.OPEN
  }

  get pings(): number {
    return this.sent.filter(data => data === 'ping').length
  }
}
