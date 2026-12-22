import { Toaster } from 'sonner'
import { AppHeader } from '@/components/app-header'
import { useDocumentTitle } from '@/hooks/use-document-title'
import { useGomokuState } from './client/react'
import { ConnectionNotice } from './connection-notice'
import { Lobby } from './lobby/lobby'
import { Room } from './room/room'
import { SignIn } from './sign-in'
import { useGameNotices } from './use-game-notices'

export function Gomoku() {
  useGameNotices()
  return (
    <>
      <Screen />
      <Toaster
        containerAriaLabel="通知"
        // Above the board on every screen size, never on it
        position="top-center"
        offset={8}
        mobileOffset={4}
        visibleToasts={1}
        duration={3_000}
        toastOptions={{
          unstyled: true,
          classNames: {
            toast:
              'mx-auto flex w-fit max-w-full rounded-lg border bg-popover px-4 py-2 text-sm text-popover-foreground shadow-md shadow-black/5',
            error: 'text-destructive'
          }
        }}
        icons={{ error: null }}
      />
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
