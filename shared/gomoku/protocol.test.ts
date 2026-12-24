import { describe, expect, it } from 'vitest'
import { clientFrames, roomState, serverFrames } from './fixtures'
import {
  authenticateFrameSchema,
  DEFAULT_ROOM_CONFIG,
  enterRequestSchema,
  enterResponseSchema,
  leaveRequestSchema,
  lobbyClientFrameSchema,
  PROTOCOL_VERSION,
  registerRequestSchema,
  requestEnvelopeSchema,
  roomClientFrameSchema,
  roomConfigSchema,
  roomsResponseSchema,
  roomStateViewSchema,
  serverFrameSchema,
  ticketRequestSchema,
  verifyResponseSchema
} from './protocol'

const { authenticate, ...requests } = clientFrames
const { create_room, join_room, list_rooms, leave_room, ...roomOnly } = requests

describe('client frames', () => {
  it('accepts a valid authentication', () => {
    expect(authenticateFrameSchema.parse(authenticate)).toEqual(authenticate)
  })

  it.each([create_room, join_room, list_rooms, leave_room])('lobby accepts $action', frame => {
    expect(lobbyClientFrameSchema.parse(frame)).toEqual(frame)
  })

  it.each([leave_room, ...Object.values(roomOnly)])('room accepts $action', frame => {
    expect(roomClientFrameSchema.parse(frame)).toEqual(frame)
  })

  it('keeps each scope to its own actions', () => {
    for (const frame of [create_room, join_room, list_rooms]) {
      expect(roomClientFrameSchema.safeParse(frame).success).toBe(false)
    }
    for (const frame of Object.values(roomOnly)) {
      expect(lobbyClientFrameSchema.safeParse(frame).success).toBe(false)
    }
  })

  it('lets any protocol version through, so that a mismatch can be reported as one', () => {
    const frame = { ...authenticate, data: { ...authenticate.data, protocolVersion: 3 } }
    expect(authenticateFrameSchema.safeParse(frame).success).toBe(true)
  })

  it('cleans room names and chat text, and drops unknown keys', () => {
    const { name: _, ...rest } = create_room.data
    expect(
      lobbyClientFrameSchema.parse({
        ...create_room,
        data: { ...rest, name: ' 我的\u202E  房间 ', extra: 1 }
      })
    ).toEqual({ ...create_room, data: { ...rest, name: '我的 房间' } })
    expect(
      roomClientFrameSchema.parse({ ...clientFrames.send_chat, data: { text: '  你好 ' } })
    ).toEqual(clientFrames.send_chat)
  })

  const stone = clientFrames.place_stone
  it.each([
    ['an unknown action', { action: 'undo', requestId: stone.requestId }],
    ['a missing action', { requestId: stone.requestId }],
    ['a missing requestId', { action: 'claim_seat' }],
    ['a short requestId', { action: 'claim_seat', requestId: 'short' }],
    ['a long requestId', { action: 'claim_seat', requestId: 'a'.repeat(65) }],
    ['a requestId with other characters', { action: 'claim_seat', requestId: 'request 0001' }],
    ['missing data', { action: 'place_stone', requestId: stone.requestId }],
    ['a row off the board', { ...stone, data: { ...stone.data, row: 15 } }],
    ['a negative column', { ...stone, data: { ...stone.data, col: -1 } }],
    ['a fractional row', { ...stone, data: { ...stone.data, row: 1.5 } }],
    ['a row of the wrong type', { ...stone, data: { ...stone.data, row: '7' } }],
    ['a malformed matchId', { ...stone, data: { ...stone.data, matchId: 'match-1' } }],
    ['a negative revision', { ...stone, data: { ...stone.data, expectedRevision: -1 } }],
    [
      'a resignation without a revision',
      { ...clientFrames.resign, data: { matchId: clientFrames.resign.data.matchId } }
    ],
    ['a readiness that is not boolean', { ...clientFrames.toggle_ready, data: { ready: 1 } }],
    ['an empty settings change', { ...clientFrames.configure_room, data: { config: {} } }],
    ['only unknown settings', { ...clientFrames.configure_room, data: { config: { size: 19 } } }],
    [
      'an unknown colour mode',
      { ...clientFrames.configure_room, data: { config: { colorMode: 'x' } } }
    ],
    ['blank chat text', { ...clientFrames.send_chat, data: { text: '   ' } }],
    ['chat text over the limit', { ...clientFrames.send_chat, data: { text: '五'.repeat(101) } }],
    ['an array', []],
    ['null', null]
  ])('room rejects %s', (_, frame) => {
    expect(roomClientFrameSchema.safeParse(frame).success).toBe(false)
  })

  it.each([
    ['a room id that is not six digits', { ...join_room, data: { roomId: '12345' } }],
    ['a numeric room id', { ...join_room, data: { roomId: 123456 } }],
    ['a blank room name', { ...create_room, data: { ...create_room.data, name: ' ' } }],
    [
      'a room name over the limit',
      { ...create_room, data: { ...create_room.data, name: '五'.repeat(21) } }
    ],
    ['an incomplete configuration', { ...create_room, data: { ...create_room.data, config: {} } }]
  ])('lobby rejects %s', (_, frame) => {
    expect(lobbyClientFrameSchema.safeParse(frame).success).toBe(false)
  })

  it('counts chat text in code points', () => {
    const frame = { ...clientFrames.send_chat, data: { text: '😀'.repeat(100) } }
    expect(roomClientFrameSchema.safeParse(frame).success).toBe(true)
  })

  it('rejects a malformed ticket', () => {
    const frame = { ...authenticate, data: { ...authenticate.data, ticket: 'too-short' } }
    expect(authenticateFrameSchema.safeParse(frame).success).toBe(false)
  })
})

it('knows the settings of rooms and pages from before there was a slow chat', () => {
  const { slowChat: _, ...settings } = DEFAULT_ROOM_CONFIG
  expect(roomConfigSchema.parse(settings)).toEqual(settings)
})

describe('request envelope', () => {
  it.each(Object.values(requests))('recognises $action', ({ action, requestId }) => {
    expect(requestEnvelopeSchema.parse({ action, requestId, data: 'broken' })).toEqual({
      action,
      requestId
    })
  })

  it('keeps the requestId of an unknown action', () => {
    const envelope = requestEnvelopeSchema.parse({ action: 'undo', requestId: 'request-0001' })
    expect(envelope.requestId).toBe('request-0001')
    expect(envelope.action).toBeUndefined()
  })
})

describe('server frames', () => {
  it.each(Object.values(serverFrames))('accepts $type', frame => {
    expect(serverFrameSchema.parse(frame)).toEqual(frame)
  })

  it.each([
    ['an unknown type', { type: 'room_closed', data: {} }],
    ['an unknown error code', { type: 'error_message', data: { code: 'OOPS', message: '' } }],
    [
      'a local time',
      {
        ...serverFrames.chat_message,
        data: { ...serverFrames.chat_message.data, timestamp: '08:30' }
      }
    ]
  ])('rejects %s', (_, frame) => {
    expect(serverFrameSchema.safeParse(frame).success).toBe(false)
  })

  const noMatch = { matchId: null, matchPlayers: null }
  it.each([
    ['a running match', true, {}],
    ['a finished match', true, { status: 'waiting', winner: 'black' }],
    ['no match', true, { status: 'waiting', ...noMatch }],
    ['a running match that is not identified', false, noMatch],
    ['a winner but no match', false, { status: 'waiting', winner: 'draw', ...noMatch }],
    ['players but no matchId', false, { status: 'waiting', matchId: null }],
    ['a matchId but no players', false, { status: 'waiting', matchPlayers: null }]
  ])('room state with %s: valid is %s', (_, valid, changes) => {
    expect(roomStateViewSchema.safeParse({ ...roomState, ...changes }).success).toBe(valid)
  })

  it.each([
    ['create_room', false],
    ['join_room', false],
    ['leave_room', true]
  ])('ack of %s without a roomId: valid is %s', (action, valid) => {
    const frame = { type: 'action_ack', data: { requestId: 'request-0001', action } }
    expect(serverFrameSchema.safeParse(frame).success).toBe(valid)
  })
})

describe('HTTP bodies', () => {
  it.each([
    ['without a version', false, { nickname: '小明' }],
    ['with this version', true, { protocolVersion: PROTOCOL_VERSION, nickname: '小明' }],
    // It has to parse, so that the mismatch can be reported as one.
    ['with another version', true, { protocolVersion: 1, nickname: '小明' }]
  ])('registration %s: valid is %s', (_, valid, body) => {
    expect(registerRequestSchema.safeParse(body).success).toBe(valid)
  })

  it('needs a room id for a room ticket only', () => {
    expect(ticketRequestSchema.safeParse({ target: 'lobby' }).success).toBe(true)
    expect(ticketRequestSchema.safeParse({ target: 'room', roomId: '012345' }).success).toBe(true)
    expect(ticketRequestSchema.safeParse({ target: 'room' }).success).toBe(false)
  })

  it('for entering and leaving a room are the frames of the lobby, and name the player', () => {
    const { playerId } = roomState.self
    for (const frame of [create_room, join_room]) {
      expect(enterRequestSchema.parse({ ...frame, playerId })).toEqual({ ...frame, playerId })
      expect(enterRequestSchema.safeParse(frame).success).toBe(false)
    }
    expect(leaveRequestSchema.parse({ ...leave_room, playerId })).toEqual({
      ...leave_room,
      playerId
    })
    expect(leaveRequestSchema.safeParse(leave_room).success).toBe(false)
    expect(enterRequestSchema.safeParse({ ...leave_room, playerId }).success).toBe(false)
  })

  it('from the lobby say whose list it is, and where a ticket leads', () => {
    const { playerId } = roomState.self
    const rooms = serverFrames.room_list.data
    expect(roomsResponseSchema.parse({ playerId, rooms })).toEqual({ playerId, rooms })
    expect(roomsResponseSchema.safeParse({ rooms }).success).toBe(false)
    const entry = { ticket: authenticate.data.ticket, expiresInMs: 30_000 }
    expect(enterResponseSchema.safeParse({ ...entry, roomId: '012345' }).success).toBe(true)
    expect(enterResponseSchema.safeParse(entry).success).toBe(false)
  })

  it('tells a live session from a dead one', () => {
    expect(verifyResponseSchema.safeParse({ valid: false }).success).toBe(true)
    expect(verifyResponseSchema.safeParse({ valid: true }).success).toBe(false)
  })
})
