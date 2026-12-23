# Crystal Games

来盘昆特牌吧，不是昆特牌也行

A small multiplayer game platform that runs as one TypeScript application on Cloudflare Workers. The
first game is Gomoku for two players, with spectators, room settings, chat and automatic
reconnection. Players choose a nickname and need no account.

## Run it locally

You need Node.js 22.22.2, 24.15 or 26 and newer, and [pnpm](https://pnpm.io/installation). A
Cloudflare account is not required.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open <http://localhost:5173>. The development server runs the React client, the Worker and its
Durable Objects together. Their data is in `.wrangler/state`; delete that folder to start afresh.

A browser has one session per host name. To play against yourself, open
`http://a.localhost:5173/gomoku` and `http://b.localhost:5173/gomoku` side by side in Chrome, Edge
or Firefox, or use a second browser profile.

| Command                      | Purpose                                                                |
| ---------------------------- | ---------------------------------------------------------------------- |
| `pnpm dev`                   | Development server with hot reload                                     |
| `pnpm test`                  | All tests: the Worker in the real Workers runtime, the client in jsdom |
| `pnpm test:watch`            | The same, repeated on every change                                     |
| `pnpm typecheck`             | Generate the binding types and check all TypeScript projects           |
| `pnpm format`                | Format everything with Prettier                                        |
| `pnpm build`, `pnpm preview` | Build for production, then serve that build locally                    |
| `pnpm check`                 | Formatting, types, tests, production build and a deployment dry run    |

## How it works

| Location                        | Responsibility                                                                    |
| ------------------------------- | --------------------------------------------------------------------------------- |
| `src/pages/`, `src/components/` | Game catalog and shared interface parts                                           |
| `src/games/gomoku/`             | Board, lobby, room, chat and sound. `client/` holds the state of the game         |
| `src/lib/realtime/`             | Connection lifecycle: tickets, heartbeat, retries and resending requests          |
| `shared/gomoku/`                | Message types with their validation, limits and timings, used by both sides       |
| `worker/index.ts`               | HTTP routes, origin checks, request limits, socket dispatch and the page shell    |
| `worker/lobby/`                 | One lobby object: guest sessions, tickets, the room list and who is in which room |
| `worker/games/gomoku/`          | One object per room. `rules.ts` contains the game rules as pure functions         |
| `wrangler.jsonc`                | Bindings, Durable Object classes and the three environments                       |

1. Registering a nickname starts a guest session, kept in an HTTP-only cookie.
2. For every connection, the client requests a ticket that is valid once and for 30 seconds, opens
   `/ws/gomoku` and sends the ticket as its first message. No URL or log contains a credential.
3. The lobby decides who may enter a room, and the room decides everything that happens in it. Moves
   go straight to the room.
4. A room writes every change to its SQLite storage before it tells anyone. While nobody moves, it
   hibernates and its sockets stay open.
5. After a refresh, a lost connection or a deployment, the client reconnects and receives the whole
   state again. A player who disappears keeps the seat for 60 seconds.

## Configuration

`wrangler.jsonc` defines three environments. Each has its own Worker and its own data.

| Environment | Worker                  | Used by                                  |
| ----------- | ----------------------- | ---------------------------------------- |
| Development | `crystal-games-dev`     | `pnpm dev` and the tests. Never deployed |
| Preview     | `crystal-games-preview` | `pnpm deploy:preview`                    |
| Production  | `crystal-games`         | `pnpm deploy:production`                 |

There are no secrets to set. Room sizes, timeouts and text lengths are in `shared/gomoku/limits.ts`.
Preview and production allow each IP address 60 API calls and 30 socket connections a minute. Raise
these `ratelimits` in `wrangler.jsonc` if many players share one address, for example at a school.
Their `namespace_id` must not be used by another Worker in the same Cloudflare account.

## Deploy

Sign in to Cloudflare once:

```sh
pnpm exec wrangler login
```

Every release goes to the preview first:

```sh
pnpm check
```

```sh
pnpm deploy:preview
```

Wrangler prints the address of the preview. Check there that `/api/v1/ping` answers, that two
browsers can open a room, join it and finish a match, that a refresh returns to the match, and that
it goes on after ten minutes without a move. Then release the same commit. Before the very first
time, work through [First release](#first-release).

```sh
pnpm deploy:production
```

Repeat the checks there, except for the ten minutes. Once the release has proved itself, write down
its version id, which Wrangler prints as well. You need it to [roll back](#roll-back).

To use your own domain, which has to be active in the same Cloudflare account, add it to the
production environment in `wrangler.jsonc`:

```jsonc
"routes": [{ "pattern": "games.example.com", "custom_domain": true }]
```

The `workers.dev` address then stops working. Add `"workers_dev": true` next to it to keep both.

The client and the Worker are always released together, and rooms with a running match switch to the
new code at once. That drops connections for a moment. The clients come back by themselves and the
matches continue. After an incompatible change of the socket messages, raise `PROTOCOL_VERSION` in
`shared/gomoku/protocol.ts`, so that pages which are still open ask to be reloaded.

### First release

There is no earlier version to roll back to yet, so the previous application is the way back. Keep it
until the new one has proved itself.

1. Rehearse on the preview what can go wrong:
   - A player who closes the page and opens it again within a minute is back in the match. When the
     opponent has seen them offline for a minute, the seat is free. If only their network fails,
     the room can take a few minutes to notice, and the minute starts then.
   - The game in a second tab takes over, and the first tab pauses.
   - Losing the connection while a room opens ends in the room or in the lobby.
   - A page whose connection is refused tries again. In the lobby, run
     `for (let i = 0; i < 40; i++) new WebSocket('/ws/gomoku')` in the browser console until it
     reports refused connections, because Cloudflare counts only roughly, and reload. The page says
     that it has lost the connection, and shows the rooms by itself within a minute or two. In a
     room, this could last longer than a seat is kept.
   - A match goes on after another `pnpm deploy:preview`, and after [rolling back](#roll-back)
     `crystal-games-preview` to the version before.
   - `pnpm exec wrangler tail crystal-games-preview` shows no cookie and no ticket.
   - The usage of both Durable Object classes in the Cloudflare dashboard, once after a match and
     once after an hour in an open room, fits the numbers under [Free plan](#free-plan).
2. Release without your domain, and check the `workers.dev` address of the production Worker.
3. Announce the switch for a quiet hour. The previous server cannot refuse new matches, and none of
   its rooms and guests can be moved.
4. Write down the DNS record of your domain. If it is a `CNAME`, delete it, because Cloudflare does
   not accept a custom domain next to one. Then release with the domain in `wrangler.jsonc`, and
   check again.
5. Connections that are open stay with the previous server. Its pages cannot talk to the new
   application: players reload them and choose a nickname again. Stop the server when no match is
   running there any more. You still reach its room list at the address of that server, but the
   list does not change by itself when a match starts. Right before you stop the server, press
   **刷新列表** and wait for the short message **刷新成功**. No room may then say **对局中**. If the
   message does not appear, the list is an old one: reload the page and try again.

If something is wrong, go back in this order:

1. Start the previous application again, if you have stopped it, and check it at the address of its
   server.
2. Announce the switch, and let running matches end if they still work. They cannot be moved back
   either.
3. Remove the domain from the Worker in the Cloudflare dashboard, under **Settings > Domains &
   Routes**, and restore the DNS record. Take the domain out of `wrangler.jsonc` as well, or the next
   release brings it back. Players reload the page and choose a nickname again.

Do not delete the Worker. Its rooms and sessions stay stored with it.

### Roll back

```sh
pnpm exec wrangler deployments list --name crystal-games
```

```sh
pnpm exec wrangler rollback <version-id> --name crystal-games
```

Name a version that has proved itself. Without an id, Wrangler takes the one before the current,
which may have the same fault. A rollback replaces the code and the client but not the stored rooms
and sessions, and that limits how far back you can go:

- Cloudflare refuses to go back past a release that has added, renamed or deleted a Durable Object
  class, see `exports` in `wrangler.jsonc`.
- A release cannot open rooms that were stored with a newer `DOCUMENT_VERSION` than its own, see
  `worker/games/gomoku/document.ts`. They stay stored until a release that knows them is back. Until
  then, their players get into no other room, unless they sign out and register again.

### Free plan

The [free plan](https://developers.cloudflare.com/durable-objects/platform/pricing/) includes 100,000
requests to Durable Objects, 100,000 written rows and 5,000,000 read rows a day. Written rows run out
first, and from then on actions fail until 00:00 UTC.

- A move writes one row. Two new guests who open a room and play one match of 60 moves write about
  115 rows in total, and every further match in that room about 70. If nothing else happened, that
  would be enough for 870 such visits a day.
- An occupied room checks whether everybody is still there: every five minutes while it waits, and
  about every two minutes during a match. Each check costs one row and one request, so a room that
  waits all day uses about 300 of both, and a hundred such rooms almost a third of the free plan.
- A room is gone a minute after the last player has disappeared, and then costs nothing. Heartbeats
  do not wake a room and are not charged.

`worker/budget.test.ts` keeps these numbers from growing unnoticed.

## The previous application

The Go server in `backend/`, the two Vue clients in `frontend/` and the Docker and Caddy files in
`deployment/` are unchanged. They stay until the new application has proved itself in production.
[AGENTS.md](AGENTS.md) lists their commands, and [First release](#first-release) explains the switch.

## License

[Apache License 2.0](LICENSE)
