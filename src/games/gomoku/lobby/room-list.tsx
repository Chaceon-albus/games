import type { LobbyRoom } from '@shared/gomoku/protocol'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { StoneDisc } from '../board/stone'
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
        <ul role="list" aria-label="房间列表" className="divide-y rounded-xl border bg-card">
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

  // With enlarged text on a phone the button stands below the words, and the stones are left out.
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3.5 py-3 pr-3 pl-4 @max-2xs:grid-cols-1 @xl:grid-cols-[auto_minmax(0,1fr)_auto_auto] @xl:gap-x-4">
      {/* How many seats are taken. The status says the same in words. */}
      <span className="row-span-2 flex gap-1 *:size-5 @max-2xs:hidden @xl:row-span-1">
        <StoneDisc color="black" />
        <StoneDisc color={room.playerCount > 1 ? 'white' : null} />
      </span>
      <div>
        <p className="truncate font-medium" title={room.name}>
          {room.name}
        </p>
        <p className="flex text-xs text-muted-foreground">
          <span className="truncate">
            {/* The name itself matters more where the line is short. */}
            <span className="@max-xs:sr-only">房主 </span>
            {room.creatorName}
          </span>
          <span className="shrink-0 whitespace-pre tabular-nums"> · {room.id}</span>
        </p>
      </div>
      <div className="col-start-2 flex flex-wrap text-xs text-muted-foreground @max-2xs:col-start-1 @xl:col-start-3 @xl:block @xl:text-right">
        <p className={cn('@xl:text-sm', isJoinable && 'text-primary')}>{statusLabel(room)}</p>
        {room.spectatorCount > 0 && (
          <p className="tabular-nums">
            <span className="whitespace-pre @xl:hidden"> · </span>
            {room.spectatorCount} 人观战
          </p>
        )}
      </div>
      <Button
        variant={isJoinable ? 'soft' : 'outline'}
        className="col-start-3 row-span-2 row-start-1 w-18 px-0 @max-2xs:col-start-1 @max-2xs:row-span-1 @max-2xs:row-start-3 @max-2xs:mt-2 @max-2xs:w-full @xl:col-start-4 @xl:row-span-1"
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
