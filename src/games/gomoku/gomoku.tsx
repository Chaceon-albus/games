import { AppHeader } from '@/components/app-header'
import { useDocumentTitle } from '@/hooks/use-document-title'
import { useGomokuState } from './client/react'
import { ConnectionNotice } from './connection-notice'
import { Lobby } from './lobby/lobby'
import { Notices } from './notices'
import { Room } from './room/room'
import { SignIn } from './sign-in'
import { useGameNotices } from './use-game-notices'

export function Gomoku() {
  useGameNotices()
  return (
    <>
      <Screen />
      <Notices />
    </>
  )
}

function Screen() {
  const phase = useGomokuState(state => state.phase)
  const room = useGomokuState(state => state.room)

  if (phase === 'room' && room) return <Room room={room} />
  if (phase === 'lobby') return <LobbyScreen />
  return <Welcome isSignedOut={phase === 'signed-out'} />
}

function LobbyScreen() {
  useDocumentTitle('五子棋')
  return <Lobby />
}

/** Finding out who is here, then asking for a name if nobody is. */
function Welcome({ isSignedOut }: { isSignedOut: boolean }) {
  useDocumentTitle('五子棋')
  return (
    <div className="flex min-h-svh flex-col">
      <AppHeader title={isSignedOut ? undefined : '五子棋'} />
      <ConnectionNotice className="h-14" />
      {isSignedOut && <SignIn />}
    </div>
  )
}
