import { act, render, screen } from '@testing-library/react'
import { StrictMode, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { GomokuClientProvider, useGomokuClient, useGomokuEvents, useGomokuState } from './react'
import type { GomokuClient, GomokuEvent, GomokuState } from './types'

/** Only what the bindings touch. The methods need their receiver, as those of a real class would. */
class FakeClient {
  state = { phase: 'lobby', enteringRoomId: null } as GomokuState
  listeners = new Set<() => void>()
  handlers = new Set<(event: GomokuEvent) => void>()
  subscriptions = 0
  calls: string[] = []

  getState() {
    return this.state
  }
  subscribe(listener: () => void) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  onEvent(handler: (event: GomokuEvent) => void) {
    this.subscriptions++
    this.handlers.add(handler)
    return () => this.handlers.delete(handler)
  }
  start() {
    this.calls.push(`start with ${this.handlers.size}`)
  }
  dispose() {
    this.calls.push('dispose')
  }

  update(changes: Partial<GomokuState>) {
    this.state = { ...this.state, ...changes }
    this.listeners.forEach(listener => listener())
  }
  emit(event: GomokuEvent) {
    this.handlers.forEach(handler => handler(event))
  }
}

function setup(children: ReactNode, { strict = false } = {}) {
  const client = new FakeClient()
  const provide = (content: ReactNode) => {
    const tree = (
      <GomokuClientProvider client={client as unknown as GomokuClient}>
        {content}
      </GomokuClientProvider>
    )
    return strict ? <StrictMode>{tree}</StrictMode> : tree
  }
  const { rerender, unmount } = render(provide(children))
  return { client, unmount, rerender: (content: ReactNode) => rerender(provide(content)) }
}

describe('GomokuClientProvider', () => {
  it('runs the client while it is mounted', () => {
    const { client, rerender, unmount } = setup('a')
    rerender('b')
    expect(client.calls).toEqual(['start with 0'])
    unmount()
    expect(client.calls).toEqual(['start with 0', 'dispose'])
  })

  it('leaves the client running after the double mount of StrictMode', () => {
    const { client } = setup('a', { strict: true })
    expect(client.calls).toEqual(['start with 0', 'dispose', 'start with 0'])
  })

  it('is required', () => {
    const Orphan = () => useGomokuClient().getState().phase
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => render(<Orphan />)).toThrow('GomokuClientProvider')
    vi.restoreAllMocks()
  })
})

describe('useGomokuState', () => {
  it('renders only when the selected part changes', () => {
    const rendered = vi.fn()
    function Phase() {
      const phase = useGomokuState(state => state.phase)
      rendered(phase)
      return <p>{phase}</p>
    }
    const { client } = setup(<Phase />)

    act(() => client.update({ enteringRoomId: '012345' }))
    expect(rendered).toHaveBeenCalledTimes(1)
    act(() => client.update({ phase: 'room' }))
    expect(rendered).toHaveBeenCalledTimes(2)
    expect(screen.getByText('room')).toBeInTheDocument()
  })

  it.each([false, true])('does not loop on a selector that builds objects, strict %s', strict => {
    const error = vi.spyOn(console, 'error')
    function Entering() {
      const { roomId } = useGomokuState(state => ({ roomId: state.enteringRoomId }))
      return <p>{roomId ?? 'none'}</p>
    }
    const { client } = setup(<Entering />, { strict })
    expect(screen.getByText('none')).toBeInTheDocument()
    act(() => client.update({ enteringRoomId: '012345' }))
    expect(screen.getByText('012345')).toBeInTheDocument()
    expect(error).not.toHaveBeenCalled()
    error.mockRestore()
  })

  it('follows a selector that changes with the props', () => {
    function Value({ name }: { name: 'phase' | 'enteringRoomId' }) {
      return <p>{useGomokuState(state => state[name]) ?? 'none'}</p>
    }
    const { rerender } = setup(<Value name="phase" />)
    rerender(<Value name="enteringRoomId" />)
    expect(screen.getByText('none')).toBeInTheDocument()
  })
})

describe('useGomokuEvents', () => {
  function Listener({ handler }: { handler: (event: GomokuEvent) => void }) {
    useGomokuEvents(handler)
    return null
  }

  it('subscribes once, before the start, and calls the latest handler', () => {
    const [first, second] = [vi.fn(), vi.fn()]
    const { client, rerender, unmount } = setup(<Listener handler={first} />)
    rerender(<Listener handler={second} />)
    client.emit({ type: 'became_host' })

    expect(client.calls).toEqual(['start with 1'])
    expect(client.subscriptions).toBe(1)
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledExactlyOnceWith({ type: 'became_host' })
    unmount()
    expect(client.handlers.size).toBe(0)
  })

  it('delivers an event once under StrictMode', () => {
    const handler = vi.fn()
    const { client } = setup(<Listener handler={handler} />, { strict: true })
    client.emit({ type: 'became_host' })
    expect(handler).toHaveBeenCalledOnce()
  })
})
