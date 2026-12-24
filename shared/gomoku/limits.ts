// Every limit and timing the client and the Worker agree on. The per-minute HTTP and upgrade rate
// limits are the one exception: they belong to the rate limiting bindings in cloudflare.config.ts.

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

// Game rules
export const BOARD_SIZE = 15
export const MAX_MOVES = BOARD_SIZE * BOARD_SIZE
export const WINNING_LENGTH = 5
export const RETRACT_COOLDOWN_MS = 5 * SECOND

// Capacity
export const MAX_ROOMS = 256
export const MAX_PLAYERS_PER_ROOM = 2
export const MAX_SPECTATORS_PER_ROOM = 256

// Text. Widths are display units as counted by displayWidth() in ./text, lengths are code points.
export const NICKNAME_MAX_WIDTH = 20
export const ROOM_NAME_MAX_WIDTH = 40
export const CHAT_MAX_LENGTH = 100

// Transport sizes
export const MAX_HTTP_BODY_BYTES = 4 * 1024
export const MAX_FRAME_BYTES = 4096

// Credentials and sessions
export const CREDENTIAL_BYTES = 32
export const TICKET_TTL_MS = 30 * SECOND
export const SESSION_TTL_MS = 7 * DAY
export const SESSION_REFRESH_INTERVAL_MS = HOUR
// The most a browser accepts. The server alone decides when a session expires.
export const SESSION_COOKIE_MAX_AGE_SECONDS = (400 * DAY) / SECOND

// Sockets, server side
export const AUTHENTICATION_TIMEOUT_MS = 10 * SECOND
export const SOCKET_SILENCE_TIMEOUT_MS = 150 * SECOND

// Membership and presence
export const RESERVATION_TTL_MS = MINUTE
export const DISCONNECT_GRACE_MS = MINUTE
// How long a room stays open in which nobody plays, neither between two matches nor in one
export const ROOM_IDLE_LIMIT_MS = 30 * MINUTE

// Upkeep of the Durable Objects. Every alarm costs a request and a written row of the daily free quota.
export const MIN_AUDIT_INTERVAL_MS = MINUTE
export const WAITING_AUDIT_INTERVAL_MS = 5 * MINUTE
export const ROOM_CHECK_IN_INTERVAL_MS = 6 * HOUR
export const PEER_RETRY_DELAY_MS = 30 * SECOND

// Per-player flood control
export const FRAME_BUCKET_CAPACITY = 20
export const FRAME_BUCKET_REFILL_PER_SECOND = 10
export const ROOM_ACTION_INTERVAL_MS = SECOND
export const MAX_CONSECUTIVE_REJECTIONS = 40

/** So many at once, and then one per interval */
export interface Pace {
  readonly burst: number
  readonly intervalMs: number
}
export const CHAT_PACE: Pace = { burst: 5, intervalMs: 3 * SECOND }
// Not longer, because a room hibernates after about as much silence and forgets who wrote last.
export const SLOW_CHAT_PACE: Pace = { burst: 1, intervalMs: 10 * SECOND }
// The chat announces every change of mind, even while nobody may write.
export const READY_PACE: Pace = { burst: 5, intervalMs: 2 * SECOND }

// Completed requests kept for replays: per member in a room, per player and action in the lobby
export const COMPLETED_REQUESTS_KEPT = 8

// Client connection
export const HEARTBEAT_INTERVAL_MS = 25 * SECOND
export const HEARTBEAT_TIMEOUT_MS = 10 * SECOND
export const RECONNECT_BASE_DELAY_MS = 500
export const RECONNECT_MAX_DELAY_MS = 15 * SECOND
export const RECONNECT_RESET_AFTER_MS = 5 * SECOND
// Some proxies end every WebSocket after a fixed time, for example Vercel after 300 s on its free
// plan. A hidden page may run its timers only once a minute, and even then a failed renewal has to
// leave time for another one.
export const CONNECTION_RENEWAL_MS = 170 * SECOND
// How long a page that nobody can see keeps its connection to a room, unless its player is in a match
// or the opponent could begin one
export const ROOM_BACKGROUND_LIMIT_MS = 15 * MINUTE
// The pause between two looks at the list of rooms. It grows while nothing changes there and nobody
// uses the page. Pages that nobody can see do not look at all.
export const LOBBY_POLL_MIN_MS = 5 * SECOND
export const LOBBY_POLL_MAX_MS = 30 * SECOND
export const REQUEST_RESEND_WINDOW_MS = 15 * SECOND
export const CHAT_HISTORY_LIMIT = 200
