import type { LobbyRoom } from '@shared/gomoku/protocol'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { useGomokuClient } from '../client/react'
import { reportFailure } from '../errors'

// Any room is found at a glance in a list shorter than this.
const FILTER_FROM = 9

export function RoomList({ rooms, isBlocked }: { rooms: LobbyRoom[]; isBlocked: boolean }) {
  const [filter, setFilter] = useState('')
  const hasFilter = rooms.length >= FILTER_FROM
  const visible = joinableFirst(hasFilter ? matching(rooms, filter) : rooms)

  return (
    <>
      {hasFilter && (
        <Input
          type="search"
          aria-label="查找房间"
          placeholder="按房间名、房主或房间号查找"
          className="mb-3"
          value={filter}
          onChange={event => setFilter(event.target.value)}
        />
      )}
      {visible.length > 0 ? (
        <ul aria-label="房间列表" className="divide-y rounded-xl border bg-card">
          {visible.map(room => (
            <RoomRow key={room.id} room={room} isBlocked={isBlocked} />
          ))}
        </ul>
      ) : (
        <p className="py-10 text-center text-sm text-muted-foreground">没有符合条件的房间</p>
      )}
    </>
  )
}

function RoomRow({ room, isBlocked }: { room: LobbyRoom; isBlocked: boolean }) {
  const client = useGomokuClient()
  const isJoinable = hasOpenSeat(room)
  const isFull = !isJoinable && room.spectatorCount >= room.maxSpectators
  const action = isJoinable ? '加入' : isFull ? '已满员' : '观战'

  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 py-3 pr-3 pl-4 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
      <div>
        <p className="truncate font-medium" title={room.name}>
          {room.name}
        </p>
        <p className="flex text-xs text-muted-foreground">
          <span className="truncate">房主 {room.creatorName}</span>
          <span className="shrink-0 whitespace-pre tabular-nums"> · {room.id}</span>
        </p>
      </div>
      <div className="flex gap-2 text-xs text-muted-foreground sm:block sm:text-right">
        <p className={cn('sm:text-sm', isJoinable && 'text-primary')}>{statusLabel(room)}</p>
        <p className="tabular-nums">
          {room.playerCount}/{room.maxPlayers} 人
          {room.spectatorCount > 0 && ` · 观战 ${room.spectatorCount}`}
        </p>
      </div>
      <Button
        variant={isJoinable ? 'primary' : 'outline'}
        className="col-start-2 row-span-2 row-start-1 w-18 px-0 sm:col-start-3 sm:row-span-1"
        aria-label={`${action} ${room.name}`}
        blocked={isBlocked || isFull}
        onClick={() => void reportFailure(client.joinRoom(room.id))}
      >
        {action}
      </Button>
    </li>
  )
}

function statusLabel(room: LobbyRoom): string {
  if (room.status === 'playing') return '对局中'
  return hasOpenSeat(room) ? '等待对手' : '准备中'
}

function hasOpenSeat(room: LobbyRoom): boolean {
  return room.status === 'waiting' && room.playerCount < room.maxPlayers
}

/** Within both groups the order of the server stays. */
function joinableFirst(rooms: LobbyRoom[]): LobbyRoom[] {
  return rooms.toSorted((a, b) => Number(hasOpenSeat(b)) - Number(hasOpenSeat(a)))
}

function matching(rooms: LobbyRoom[], filter: string): LobbyRoom[] {
  const wanted = filter.trim().toLowerCase()
  return rooms.filter(({ id, name, creatorName }) =>
    [id, name, creatorName].some(text => text.toLowerCase().includes(wanted))
  )
}
