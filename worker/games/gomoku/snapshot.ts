import type { PlayerView, RoomStateView, SelfView, ServerFrameType } from '@shared/gomoku/protocol'
import type { RoomDocument } from './document'
import { colorOf, findMember, isPlaying, type Member } from './rules'

type PersonalPart = Pick<RoomStateView, 'self' | 'retractRequestedBySelf'>
type SharedPart = Omit<RoomStateView, keyof PersonalPart>

/**
 * Returns a function that writes the `room_state` frame for one viewer. The part that all viewers
 * share is serialised only once, since a full room has 258 of them.
 */
export function createSnapshots(room: RoomDocument): (viewerId: string) => string {
  const type: ServerFrameType = 'room_state'
  const opening = `{"type":"${type}","data":${JSON.stringify(sharedPart(room)).slice(0, -1)},`
  return viewerId => `${opening}${JSON.stringify(personalPart(room, viewerId)).slice(1)}}`
}

function sharedPart({ roomId, name, revision, game }: RoomDocument): SharedPart {
  const { match } = game
  return {
    id: roomId,
    name,
    status: isPlaying(game) ? 'playing' : 'waiting',
    host: game.host && viewMember(game.host),
    opponent: game.opponent && viewMember(game.opponent),
    spectators: game.spectators.map(viewMember),
    config: game.config,
    history: [...(match?.history ?? [])],
    turn: match?.turn ?? 'black',
    winner: match?.winner ?? '',
    winningLine: [...(match?.winningLine ?? [])],
    hostColor: colorOf(game, 'host'),
    opponentColor: colorOf(game, 'opponent'),
    consecutiveGames: game.consecutiveGames,
    retractPending: !!match?.retractRequest,
    retractRequesterName: match?.retractRequest?.name ?? '',
    revision,
    matchId: match?.id ?? null,
    matchPlayers: match?.players ?? null
  }
}

function personalPart({ game }: RoomDocument, viewerId: string): PersonalPart {
  return {
    self: viewSelf(game, viewerId),
    retractRequestedBySelf: game.match?.retractRequest?.playerId === viewerId
  }
}

function viewSelf(game: RoomDocument['game'], viewerId: string): SelfView {
  const role = findMember(game, viewerId)?.role ?? 'spectator'
  if (role === 'spectator') return { playerId: viewerId, role }
  return { playerId: viewerId, role, color: colorOf(game, role) }
}

function viewMember({ playerId, name, isReady, offlineUntil }: Member): PlayerView {
  return { id: playerId, name, avatar: '', isReady, isOffline: offlineUntil !== null }
}
