import { useState } from 'react'
import { createGomokuClient } from './client/client'
import { GomokuClientProvider } from './client/react'
import { Gomoku } from './gomoku'

export function GomokuPage() {
  const [client] = useState(() => createGomokuClient())
  return (
    <GomokuClientProvider client={client}>
      <Gomoku />
    </GomokuClientProvider>
  )
}
