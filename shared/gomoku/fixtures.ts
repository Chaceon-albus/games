// One valid example of every frame, for tests on both sides. The mapped types make a missing
// example a type error.
import type {
  ClientAction,
  ClientFrame,
  RoomStateView,
  ServerFrame,
  ServerFrameType
} from './protocol'

const REQUEST_ID = 'request-0001'
const MATCH_ID = '1b4e28ba-2fa1-4d3b-a3f5-ef19b5a7633b'
const HOST_ID = 'player_0123456789abcdef01234567'
const OPPONENT_ID = 'player_89abcdef0123456789abcdef'
const SPECTATOR_ID = 'player_fedcba9876543210fedcba98'

export const clientFrames: { [A in ClientAction]: Extract<ClientFrame, { action: A }> } = {
  authenticate: {
    action: 'authenticate',
    data: { protocolVersion: 2, ticket: 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE' }
  },
  create_room: {
    action: 'create_room',
    requestId: REQUEST_ID,
    data: {
      name: '小明的房间',
      config: {
        autoJoinSpectator: false,
        disableChat: false,
        slowChat: false,
        colorMode: 'alternating'
      }
    }
  },
  join_room: { action: 'join_room', requestId: REQUEST_ID, data: { roomId: '012345' } },
  list_rooms: { action: 'list_rooms', requestId: REQUEST_ID },
  leave_room: { action: 'leave_room', requestId: REQUEST_ID },
  toggle_ready: { action: 'toggle_ready', requestId: REQUEST_ID, data: { ready: true } },
  place_stone: {
    action: 'place_stone',
    requestId: REQUEST_ID,
    data: { matchId: MATCH_ID, expectedRevision: 12, row: 7, col: 7 }
  },
  request_retract: {
    action: 'request_retract',
    requestId: REQUEST_ID,
    data: { matchId: MATCH_ID, expectedRevision: 12 }
  },
  retract_respond: {
    action: 'retract_respond',
    requestId: REQUEST_ID,
    data: { matchId: MATCH_ID, expectedRevision: 12, agree: true }
  },
  resign: {
    action: 'resign',
    requestId: REQUEST_ID,
    data: { matchId: MATCH_ID, expectedRevision: 12 }
  },
  configure_room: {
    action: 'configure_room',
    requestId: REQUEST_ID,
    data: { config: { colorMode: 'random' } }
  },
  claim_seat: { action: 'claim_seat', requestId: REQUEST_ID },
  send_chat: { action: 'send_chat', requestId: REQUEST_ID, data: { text: '你好' } }
}

/**
 * A running match seen by the host, whose opponent has the same nickname and has asked to retract a
 * stone.
 */
export const roomState: RoomStateView = {
  id: '012345',
  name: '小明的房间',
  status: 'playing',
  host: { id: HOST_ID, name: '小明', avatar: '', isReady: true, isOffline: false },
  opponent: { id: OPPONENT_ID, name: '小明', avatar: '', isReady: true, isOffline: true },
  spectators: [{ id: SPECTATOR_ID, name: '小红', avatar: '', isReady: false, isOffline: false }],
  config: {
    autoJoinSpectator: true,
    disableChat: false,
    slowChat: false,
    colorMode: 'alternating'
  },
  history: [
    { row: 7, col: 7, player: 'black' },
    { row: 7, col: 8, player: 'white' }
  ],
  turn: 'black',
  winner: '',
  winningLine: [],
  hostColor: 'black',
  opponentColor: 'white',
  consecutiveGames: 1,
  retractPending: true,
  retractRequesterName: '小明',
  retractRequestedBySelf: false,
  self: { playerId: HOST_ID, role: 'host', color: 'black' },
  revision: 12,
  matchId: MATCH_ID,
  matchPlayers: {
    black: { id: HOST_ID, name: '小明' },
    white: { id: OPPONENT_ID, name: '小明' }
  }
}

export const serverFrames: { [T in ServerFrameType]: Extract<ServerFrame, { type: T }> } = {
  authenticated: {
    type: 'authenticated',
    data: {
      protocolVersion: 2,
      connectionId: '6fa459ea-ee8a-4ca4-894e-db77e160355e',
      playerId: HOST_ID,
      nickname: '小明',
      room: { roomId: '012345', role: 'host', resumed: true }
    }
  },
  room_list: {
    type: 'room_list',
    data: [
      {
        id: '012345',
        name: '小明的房间',
        status: 'playing',
        playerCount: 2,
        maxPlayers: 2,
        spectatorCount: 1,
        maxSpectators: 256,
        creatorName: '小明'
      }
    ]
  },
  room_state: { type: 'room_state', data: roomState },
  chat_message: {
    type: 'chat_message',
    data: {
      id: `${HOST_ID}:${REQUEST_ID}`,
      senderId: HOST_ID,
      senderName: '小明',
      text: '你好',
      timestamp: '2026-12-22T08:30:00.000Z'
    }
  },
  action_ack: {
    type: 'action_ack',
    data: { requestId: REQUEST_ID, action: 'join_room', roomId: '012345' }
  },
  error_message: {
    type: 'error_message',
    data: {
      code: 'STALE_STATE',
      message: 'The match has moved on',
      requestId: REQUEST_ID,
      action: 'place_stone'
    }
  }
}
