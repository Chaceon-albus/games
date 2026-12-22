import { act, render } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { GomokuClientProvider } from '@/games/gomoku/client/react'
import type { GomokuEvent, GomokuState } from '@/games/gomoku/client/types'
import type { RoomStateView } from '@shared/gomoku/protocol'
import { Gomoku } from '@/games/gomoku/gomoku'
import { FakeGomokuClient } from './fake-gomoku-client'

/** The whole game in a given state, with ways to let the server change it. */
export function renderGomoku(state: Partial<GomokuState>) {
  const client = new FakeGomokuClient(state)
  const user = userEvent.setup()
  render(
    <MemoryRouter>
      <GomokuClientProvider client={client}>
        <Gomoku />
      </GomokuClientProvider>
    </MemoryRouter>
  )
  return {
    client,
    user,
    update: (changes: Partial<GomokuState>) => act(() => client.set(changes)),
    updateRoom: (changes: Partial<RoomStateView>) => act(() => client.setRoom(changes)),
    emit: (event: GomokuEvent) => act(() => client.emit(event))
  }
}
