import { LogOut, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { AppHeader } from '@/components/app-header'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { useGomokuClient, useGomokuState } from '../client/react'
import { ConnectionNotice } from '../connection-notice'
import { reportFailure } from '../errors'
import { CreateRoomForm } from './create-room-form'
import { JoiningNotice, ReturningNotice } from './entry-notice'
import { RoomList } from './room-list'

export function Lobby() {
  const client = useGomokuClient()
  const nickname = useGomokuState(state => state.player?.nickname ?? '')
  const status = useGomokuState(state => state.connection.status)
  // Both last until the first snapshot of the room.
  const isJoining = useGomokuState(
    ({ pendingActions }) => pendingActions.has('create_room') || pendingActions.has('join_room')
  )
  const enteringRoomId = useGomokuState(state => state.enteringRoomId)
  const isEntering = isJoining || enteringRoomId !== null
  const isBlocked = status !== 'synced' || isEntering

  return (
    <div className="flex min-h-svh flex-col">
      <AppHeader title="五子棋">
        <span className="truncate text-sm" title={nickname}>
          {nickname}
        </span>
        <IconButton
          label="退出登录"
          // Another page may be using the session, even for somebody else.
          blocked={isEntering || status === 'replaced' || status === 'outdated'}
          onClick={() => void reportFailure(client.signOut())}
        >
          <LogOut />
        </IconButton>
      </AppHeader>
      <div className="@container">
        {/* Room for the longest notice on the way into a room, so that the page below stays put */}
        <div className="flex min-h-14 items-center justify-center @max-lg:min-h-16 @max-xs:min-h-20">
          {isJoining ? (
            <JoiningNotice />
          ) : enteringRoomId !== null ? (
            <ReturningNotice key={enteringRoomId} />
          ) : (
            <ConnectionNotice />
          )}
        </div>
      </div>
      <main className="@container mx-auto w-full max-w-2xl px-4 pb-16">
        <CreateRoomForm nickname={nickname} isBlocked={isBlocked} />
        <Rooms isBlocked={isBlocked} />
      </main>
    </div>
  )
}

function Rooms({ isBlocked }: { isBlocked: boolean }) {
  const client = useGomokuClient()
  const rooms = useGomokuState(state => state.rooms)
  const isRefreshBlocked = useGomokuState(
    state => state.connection.status !== 'synced' || state.pendingActions.has('list_rooms')
  )

  const refresh = async () => {
    // The list is live, so a refresh rarely changes anything. Say that it worked.
    if (await reportFailure(client.refreshRooms())) {
      toast(`已刷新，共 ${client.getState().rooms?.length ?? 0} 个房间`, { id: 'refresh' })
    }
  }

  return (
    <section aria-labelledby="rooms-title" className="mt-8">
      <div className="mb-2 flex flex-wrap items-center justify-between">
        <h2 id="rooms-title" className="text-lg font-semibold">
          游戏大厅
        </h2>
        <Button
          variant="ghost"
          className="-mr-3 px-3 text-muted-foreground"
          blocked={isRefreshBlocked}
          onClick={() => void refresh()}
        >
          <RefreshCw /> 刷新列表
        </Button>
      </div>
      {rooms && rooms.length > 0 ? (
        <RoomList rooms={rooms} isBlocked={isBlocked} />
      ) : (
        <p className="rounded-xl border border-dashed border-input/60 px-4 py-14 text-center text-sm text-muted-foreground">
          {rooms ? '大厅里还没有房间，创建一个，等对手加入吧' : '正在获取房间列表…'}
        </p>
      )}
    </section>
  )
}
