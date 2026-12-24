import * as z from 'zod/mini'
import { BOARD_SIZE, CHAT_MAX_LENGTH, MAX_MOVES } from './limits'
import { cleanDisplayText, isValidRoomName } from './text'

export const PROTOCOL_VERSION = 2

// Answered by the runtime itself, without waking a hibernating object. These are plain text, not
// JSON frames.
export const HEARTBEAT_PING = 'ping'
export const HEARTBEAT_PONG = 'pong'

// Identifiers

export const playerIdSchema = z.string().check(z.regex(/^player_[0-9a-f]{24}$/))
export const roomIdSchema = z.string().check(z.regex(/^[0-9]{6}$/))
export const requestIdSchema = z.string().check(z.regex(/^[A-Za-z0-9_-]{8,64}$/))
// CREDENTIAL_BYTES random bytes in unpadded base64url
export const ticketSchema = z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/))
const matchIdSchema = z.uuid()
const connectionIdSchema = z.uuid()

// Values

const countSchema = z.int().check(z.nonnegative())
const axisSchema = z.int().check(z.gte(0), z.lt(BOARD_SIZE))
// Any version parses, so that the server can answer one it does not speak with PROTOCOL_MISMATCH.
const protocolVersionSchema = z.int().check(z.positive())

export const stoneColorSchema = z.enum(['black', 'white'])
export type StoneColor = z.infer<typeof stoneColorSchema>

export const gameWinnerSchema = z.enum(['black', 'white', 'draw'])
export type GameWinner = z.infer<typeof gameWinnerSchema>

export const roomRoleSchema = z.enum(['host', 'opponent', 'spectator'])
export type RoomRole = z.infer<typeof roomRoleSchema>

export const roomStatusSchema = z.enum(['waiting', 'playing'])
export type RoomStatus = z.infer<typeof roomStatusSchema>

export const coordSchema = z.object({ row: axisSchema, col: axisSchema })
export type Coord = z.infer<typeof coordSchema>

export const moveSchema = z.object({ row: axisSchema, col: axisSchema, player: stoneColorSchema })
export type Move = z.infer<typeof moveSchema>

export const roomConfigSchema = z.object({
  autoJoinSpectator: z.boolean(),
  disableChat: z.boolean(),
  // Missing in rooms and pages from before there was this setting
  slowChat: z.optional(z.boolean()),
  colorMode: z.enum(['alternating', 'random'])
})
export type RoomConfig = z.infer<typeof roomConfigSchema>

export const DEFAULT_ROOM_CONFIG: Readonly<RoomConfig> = {
  autoJoinSpectator: false,
  disableChat: false,
  slowChat: false,
  colorMode: 'alternating'
}

// Errors and close codes

export const ERROR_CODES = [
  'INVALID_SESSION',
  'INVALID_PAYLOAD',
  'ALREADY_IN_ROOM',
  'ROOM_NOT_FOUND',
  'ROOM_CAPACITY_REACHED',
  'ROOM_LIMIT_REACHED',
  'NOT_ROOM_MEMBER',
  'PERMISSION_DENIED',
  'RATE_LIMITED',
  'CHAT_DISABLED',
  'SPECTATOR_CHAT_FORBIDDEN',
  'INVALID_ROOM_CONFIG',
  'INVALID_TICKET',
  'PROTOCOL_MISMATCH',
  'STALE_STATE',
  'ROOM_UNAVAILABLE',
  'INVALID_NICKNAME',
  'FORBIDDEN_ORIGIN',
  'UPGRADE_REQUIRED',
  'NOT_FOUND',
  'METHOD_NOT_ALLOWED',
  'INTERNAL_ERROR'
] as const
export const errorCodeSchema = z.enum(ERROR_CODES)
export type ErrorCode = z.infer<typeof errorCodeSchema>

export const CLOSE = {
  UNSUPPORTED_DATA: { code: 1003, reason: 'unsupported_data' },
  MESSAGE_TOO_BIG: { code: 1009, reason: 'message_too_big' },
  UNAUTHORIZED: { code: 4001, reason: 'unauthorized' },
  SESSION_REPLACED: { code: 4002, reason: 'session_replaced' },
  LEFT_ROOM: { code: 4003, reason: 'left_room' },
  ROOM_UNAVAILABLE: { code: 4004, reason: 'room_unavailable' },
  PROTOCOL_MISMATCH: { code: 4005, reason: 'protocol_mismatch' },
  SESSION_REVOKED: { code: 4006, reason: 'session_revoked' },
  ROOM_IDLE: { code: 4007, reason: 'room_idle' },
  POLICY_VIOLATION: { code: 4008, reason: 'policy_violation' }
} as const
export type CloseCode = (typeof CLOSE)[keyof typeof CLOSE]['code']

// Client frames
//
// Unknown keys are dropped rather than rejected, so an additive field does not need a new protocol
// version.

export const authenticateFrameSchema = z.object({
  action: z.literal('authenticate'),
  data: z.object({ protocolVersion: protocolVersionSchema, ticket: ticketSchema })
})
export type AuthenticateFrame = z.infer<typeof authenticateFrameSchema>

const createRoomFrameSchema = z.object({
  action: z.literal('create_room'),
  requestId: requestIdSchema,
  data: z.object({
    name: z.string().check(z.overwrite(cleanDisplayText), z.refine(isValidRoomName)),
    config: roomConfigSchema
  })
})

const joinRoomFrameSchema = z.object({
  action: z.literal('join_room'),
  requestId: requestIdSchema,
  data: z.object({ roomId: roomIdSchema })
})

const listRoomsFrameSchema = z.object({
  action: z.literal('list_rooms'),
  requestId: requestIdSchema
})

const leaveRoomFrameSchema = z.object({
  action: z.literal('leave_room'),
  requestId: requestIdSchema
})

const toggleReadyFrameSchema = z.object({
  action: z.literal('toggle_ready'),
  requestId: requestIdSchema,
  data: z.object({ ready: z.boolean() })
})

const placeStoneFrameSchema = z.object({
  action: z.literal('place_stone'),
  requestId: requestIdSchema,
  data: z.object({
    matchId: matchIdSchema,
    expectedRevision: countSchema,
    row: axisSchema,
    col: axisSchema
  })
})

const requestRetractFrameSchema = z.object({
  action: z.literal('request_retract'),
  requestId: requestIdSchema,
  data: z.object({ matchId: matchIdSchema, expectedRevision: countSchema })
})

const retractRespondFrameSchema = z.object({
  action: z.literal('retract_respond'),
  requestId: requestIdSchema,
  data: z.object({ matchId: matchIdSchema, expectedRevision: countSchema, agree: z.boolean() })
})

const resignFrameSchema = z.object({
  action: z.literal('resign'),
  requestId: requestIdSchema,
  data: z.object({ matchId: matchIdSchema, expectedRevision: countSchema })
})

const configureRoomFrameSchema = z.object({
  action: z.literal('configure_room'),
  requestId: requestIdSchema,
  data: z.object({
    config: z
      .partial(roomConfigSchema)
      .check(z.refine(config => Object.values(config).some(value => value !== undefined)))
  })
})

const claimSeatFrameSchema = z.object({
  action: z.literal('claim_seat'),
  requestId: requestIdSchema
})

const sendChatFrameSchema = z.object({
  action: z.literal('send_chat'),
  requestId: requestIdSchema,
  data: z.object({
    text: z.string().check(
      z.trim(),
      z.minLength(1),
      z.refine(text => Array.from(text).length <= CHAT_MAX_LENGTH)
    )
  })
})

/**
 * Everything an authenticated lobby socket may send. Only pages of earlier releases open one. The
 * others look at the list of rooms now and then, see the HTTP bodies below.
 */
export const lobbyClientFrameSchema = z.discriminatedUnion('action', [
  createRoomFrameSchema,
  joinRoomFrameSchema,
  listRoomsFrameSchema,
  leaveRoomFrameSchema
])
export type LobbyClientFrame = z.infer<typeof lobbyClientFrameSchema>

/** Everything an authenticated room socket may send. */
export const roomClientFrameSchema = z.discriminatedUnion('action', [
  leaveRoomFrameSchema,
  toggleReadyFrameSchema,
  placeStoneFrameSchema,
  requestRetractFrameSchema,
  retractRespondFrameSchema,
  resignFrameSchema,
  configureRoomFrameSchema,
  claimSeatFrameSchema,
  sendChatFrameSchema
])
export type RoomClientFrame = z.infer<typeof roomClientFrameSchema>

export type ClientFrame = AuthenticateFrame | LobbyClientFrame | RoomClientFrame
export type LobbyAction = LobbyClientFrame['action']
export type RoomAction = RoomClientFrame['action']
/** The actions that carry a requestId and get exactly one reply. */
export type RequestAction = LobbyAction | RoomAction
export type ClientAction = ClientFrame['action']

const REQUEST_ACTIONS = [
  'create_room',
  'join_room',
  'list_rooms',
  'leave_room',
  'toggle_ready',
  'place_stone',
  'request_retract',
  'retract_respond',
  'resign',
  'configure_room',
  'claim_seat',
  'send_chat'
] as const satisfies RequestAction[]
const requestActionSchema = z.enum(REQUEST_ACTIONS)

/**
 * The part of a request that an error reply echoes. A frame can be refused before or because of its
 * full validation, and the client still needs the requestId to settle the call. An unknown action
 * is left out rather than failing the parse.
 */
export const requestEnvelopeSchema = z.object({
  requestId: requestIdSchema,
  action: z.catch(z.optional(requestActionSchema), undefined)
})
export type RequestEnvelope = z.infer<typeof requestEnvelopeSchema>

// Views

export const playerViewSchema = z.object({
  id: playerIdSchema,
  name: z.string(),
  avatar: z.string(),
  isReady: z.boolean(),
  isOffline: z.boolean()
})
export type PlayerView = z.infer<typeof playerViewSchema>

export const selfViewSchema = z.object({
  playerId: playerIdSchema,
  role: roomRoleSchema,
  color: z.optional(stoneColorSchema)
})
export type SelfView = z.infer<typeof selfViewSchema>

const matchPlayerSchema = z.object({ id: playerIdSchema, name: z.string() })

export const matchPlayersSchema = z.object({ black: matchPlayerSchema, white: matchPlayerSchema })
export type MatchPlayers = z.infer<typeof matchPlayersSchema>

export const roomStateViewSchema = z
  .object({
    id: roomIdSchema,
    name: z.string(),
    status: roomStatusSchema,
    host: z.nullable(playerViewSchema),
    opponent: z.nullable(playerViewSchema),
    spectators: z.array(playerViewSchema),
    config: roomConfigSchema,
    history: z.array(moveSchema).check(z.maxLength(MAX_MOVES)),
    turn: stoneColorSchema,
    winner: z.enum(['', 'black', 'white', 'draw']),
    winningLine: z.array(coordSchema),
    hostColor: stoneColorSchema,
    opponentColor: stoneColorSchema,
    consecutiveGames: countSchema,
    retractPending: z.boolean(),
    retractRequesterName: z.string(),
    retractRequestedBySelf: z.boolean(),
    self: selfViewSchema,
    revision: countSchema,
    // The match on the board: the running one, or the last finished one until the next starts.
    matchId: z.nullable(matchIdSchema),
    // Who played that match. Seats, and with them hostColor, can change after a game, so a result
    // names people from here.
    matchPlayers: z.nullable(matchPlayersSchema)
  })
  .check(
    z.refine(room => (room.matchId === null) === (room.matchPlayers === null)),
    // A running or decided game always has a match on the board.
    z.refine(room => room.matchId !== null || (room.status !== 'playing' && room.winner === ''))
  )
export type RoomStateView = z.infer<typeof roomStateViewSchema>

export const lobbyRoomSchema = z.object({
  id: roomIdSchema,
  name: z.string(),
  status: roomStatusSchema,
  playerCount: countSchema,
  maxPlayers: countSchema,
  spectatorCount: countSchema,
  maxSpectators: countSchema,
  creatorName: z.string()
})
export type LobbyRoom = z.infer<typeof lobbyRoomSchema>

export const chatMessageSchema = z.object({
  id: z.string(),
  senderId: z.optional(playerIdSchema),
  senderName: z.string(),
  text: z.string(),
  timestamp: z.iso.datetime(),
  isSystem: z.optional(z.boolean())
})
export type ChatMessage = z.infer<typeof chatMessageSchema>

// Server frames

export const serverFrameSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('authenticated'),
    data: z.object({
      protocolVersion: z.literal(PROTOCOL_VERSION),
      connectionId: connectionIdSchema,
      playerId: playerIdSchema,
      nickname: z.string(),
      // Null on a lobby socket
      room: z.nullable(
        z.object({ roomId: roomIdSchema, role: roomRoleSchema, resumed: z.boolean() })
      )
    })
  }),
  z.object({ type: z.literal('room_list'), data: z.array(lobbyRoomSchema) }),
  z.object({ type: z.literal('room_state'), data: roomStateViewSchema }),
  z.object({ type: z.literal('chat_message'), data: chatMessageSchema }),
  z.object({
    type: z.literal('action_ack'),
    data: z
      .object({
        requestId: requestIdSchema,
        action: requestActionSchema,
        // Always present for create_room and join_room: it names the room the client enters next
        roomId: z.optional(roomIdSchema)
      })
      .check(
        z.refine(
          ({ action, roomId }) =>
            roomId !== undefined || (action !== 'create_room' && action !== 'join_room')
        )
      )
  }),
  z.object({
    type: z.literal('error_message'),
    data: z.object({
      code: errorCodeSchema,
      message: z.string(),
      requestId: z.optional(requestIdSchema),
      action: z.optional(z.enum(['authenticate', ...REQUEST_ACTIONS]))
    })
  })
])
export type ServerFrame = z.infer<typeof serverFrameSchema>
export type ServerFrameType = ServerFrame['type']

// HTTP bodies

export const pingResponseSchema = z.object({
  status: z.literal('healthy'),
  message: z.literal('pong')
})
export type PingResponse = z.infer<typeof pingResponseSchema>

export const errorResponseSchema = z.object({
  error: z.object({ code: errorCodeSchema, message: z.string() })
})
export type ErrorResponse = z.infer<typeof errorResponseSchema>

// Any string parses: normalizeNickname() decides, and its failure has a code of its own,
// INVALID_NICKNAME.
export const registerRequestSchema = z.object({
  protocolVersion: protocolVersionSchema,
  nickname: z.string()
})
export type RegisterRequest = z.infer<typeof registerRequestSchema>

export const registerResponseSchema = z.object({ playerId: playerIdSchema, nickname: z.string() })
export type RegisterResponse = z.infer<typeof registerResponseSchema>

export const verifyResponseSchema = z.discriminatedUnion('valid', [
  z.object({ valid: z.literal(false) }),
  z.object({
    valid: z.literal(true),
    playerId: playerIdSchema,
    nickname: z.string(),
    roomId: z.nullable(roomIdSchema)
  })
])
export type VerifyResponse = z.infer<typeof verifyResponseSchema>

export const ticketRequestSchema = z.discriminatedUnion('target', [
  z.object({ target: z.literal('lobby') }),
  z.object({ target: z.literal('room'), roomId: roomIdSchema })
])
export type TicketRequest = z.infer<typeof ticketRequestSchema>

export const ticketResponseSchema = z.object({ ticket: ticketSchema, expiresInMs: countSchema })
export type TicketResponse = z.infer<typeof ticketResponseSchema>

// The tabs of a browser share one session, and another tab can have replaced it. So the list says whom
// it is for, and a request says who makes it. In the name of anybody else it has no effect.
export const roomsResponseSchema = z.object({
  playerId: playerIdSchema,
  rooms: z.array(lobbyRoomSchema)
})
export type RoomsResponse = z.infer<typeof roomsResponseSchema>

export const enterRequestSchema = z.discriminatedUnion('action', [
  z.extend(createRoomFrameSchema, { playerId: playerIdSchema }),
  z.extend(joinRoomFrameSchema, { playerId: playerIdSchema })
])
export type EnterRequest = z.infer<typeof enterRequestSchema>

/** The ticket leads into the room, so nobody has to ask for one first. */
export const enterResponseSchema = z.extend(ticketResponseSchema, { roomId: roomIdSchema })
export type EnterResponse = z.infer<typeof enterResponseSchema>

export const leaveRequestSchema = z.extend(leaveRoomFrameSchema, { playerId: playerIdSchema })
export type LeaveRequest = z.infer<typeof leaveRequestSchema>
