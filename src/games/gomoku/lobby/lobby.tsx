import { LogOut, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { AppHeader } from '@/components/app-header'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { useGomokuClient, useGomokuState } from '../client/react'
import { ConnectionNotice } from '../connection-notice'
import { reportFailure } from '../errors'
import { CreateRoomForm } from './create-room-form'
import { RoomList } from './room-list'

export function Lobby() {
  const client = useGomokuClient()
  const nickname = useGomokuState(state => state.player?.nickname ?? '')
  const isSynced = useGomokuState(state => state.connection.status === 'synced')
  // From the click until the first snapshot of the room
  const isEntering = useGomokuState(
    ({ enteringRoomId, pendingActions }) =>
      enteringRoomId !== null ||
      pendingActions.has('create_room') ||
      pendingActions.has('join_room')
  )
  const isBlocked = !isSynced || isEntering

  return (
    <div className="flex min-h-svh flex-col">
      <AppHeader title="五子棋">
        <span className="truncate text-sm" title={nickname}>
          {nickname}
        </span>
        <IconButton
          label="退出登录"
          blocked={isEntering}
          onClick={() => void reportFailure(client.signOut())}
        >
          <LogOut />
        </IconButton>
      </AppHeader>
      <div className="flex h-14 items-center justify-center">
        {isEntering ? <EnteringNotice /> : <ConnectionNotice />}
      </div>
      <main className="mx-auto w-full max-w-2xl px-4 pb-16">
        <CreateRoomForm nickname={nickname} isBlocked={isBlocked} />
        <Rooms isBlocked={isBlocked} />
      </main>
    </div>
  )
}

function EnteringNotice() {
  const client = useGomokuClient()
  return (
    <p role="status" className="flex items-center gap-2 text-sm">
      正在进入房间…
      <Button variant="ghost" onClick={() => void reportFailure(client.leaveRoom())}>
        取消
      </Button>
    </p>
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
      <div className="mb-2 flex items-center justify-between">
        <h2 id="rooms-title" className="text-lg font-semibold">
          游戏大厅
        </h2>
        <Button variant="ghost" blocked={isRefreshBlocked} onClick={() => void refresh()}>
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
