# AGENTS.md

## Scope

These instructions apply to the entire repository. A more deeply nested `AGENTS.md`, if one is added later, may provide more specific rules for its subtree.

## Project Overview

Crystal Games is a small multiplayer game platform. It runs as one TypeScript application on Cloudflare Workers, and its first game is Gomoku.

- `src/` contains the React 19 client: React Router, Tailwind CSS 4 and shadcn/ui conventions, built by Vite and served as Workers Static Assets.
- `src/lib/realtime/` contains the connection lifecycle shared by all games. `src/games/gomoku/` contains the Gomoku client and loads on demand.
- `shared/` contains what both sides agree on: message schemas and types, limits, timings, text rules and protocol fixtures.
- `worker/` contains the Hono Worker and two SQLite-backed Durable Object classes: `GomokuLobby`, one object per environment, and `GomokuRoom`, one object per room.
- `cloudflare.config.ts` defines assets, bindings, Durable Object classes, rate limits and the development, preview and production environments. The Vite plugin and `cf`, the command line of Cloudflare, read it.
- `backend/`, `frontend/`, `deployment/` and `docker-compose.yml` are the previous application in Go, Vue and Caddy. See [Previous Application](#previous-application).

There is no database besides the storage of the Durable Objects. Chat is never stored. Accounts, rankings and match archives do not exist.

## Mandatory Language and Comment Policy

- Write all source-code comments in English.
- This rule includes TypeScript and TSX comments, CSS comments, Go documentation comments, inline comments, `TODO` and `FIXME` notes, Vue template comments, shell and batch comments, Dockerfile comments, Caddy comments, and comments in JSONC, YAML or other configuration files.
- Do not add Chinese or other non-English comments. When modifying code near an existing non-English comment, translate that comment to clear English as part of the same change.
- Use comments to explain intent, invariants, compatibility constraints, or non-obvious tradeoffs. Do not narrate code that is already self-explanatory.
- User-facing text is not a code comment. The Chinese game UI, chat messages, and localized server messages may remain Chinese unless the task explicitly changes product copy or localization.
- Keep identifiers, API documentation, log keys, commit-ready documentation, and developer-facing error text in English unless an external protocol requires otherwise.

## Repository Working Rules

- Keep changes focused. Do not reformat or rewrite unrelated files.
- Preserve unrelated local and untracked work. Inspect `git status` and the relevant diff before finishing.
- Do not commit secrets or a real `.env` file. Declare a secret that the Worker cannot do without with `bindings.secret()` in `cloudflare.config.ts`, store its value with `cf workers secrets` or in the dashboard, and keep a local value in `.dev.vars`, which Git ignores. There is none so far: `ORIGIN_SECRET` is optional. A declared secret makes every release fail where it is not set, so the type of an optional one is in `worker/index.ts` instead.
- The repository root is one pnpm package with one lockfile. `frontend/lobby/` and `frontend/gomoku/` are separate pnpm projects of the previous application. Run package commands from the package being changed.
- Change a package's lockfile only when its `package.json` or resolved dependency graph changes.
- Do not edit or commit generated artifacts such as `node_modules/`, `dist/`, `.cloudflare/`, TypeScript build metadata, generated auto-import declarations, coverage files, or compiled binaries.

## Git and Commit Workflow

- Do not leave a large, undifferentiated set of agent-owned changes in the working tree after completing a task.
- Divide substantial work into independent, coherent units. After each unit is implemented and validated, proactively create a local commit before starting the next unit.
- A commit must represent a complete logical change, not an arbitrary time checkpoint. Do not commit broken builds, knowingly incomplete migrations, debug code, or temporary instrumentation.
- Do not create a separate commit for every tiny edit. Small related edits that form one logical change should stay together.
- Before every commit, inspect `git status` and the staged diff. Stage only the exact files that belong to that unit; never absorb unrelated user changes or untracked files.
- At task completion, the agent-owned work should be committed. Any remaining changes must be pre-existing, user-owned, intentionally excluded, or clearly reported as uncommitted with a concrete reason.
- Never push commits, force-push, publish a branch, or open a pull request unless the user explicitly requests that separate action.
- Do not rewrite, amend, squash, or rebase commits created by the user or another agent. Amend the agent's own latest local commit only when it is clearly part of the same unfinished unit and has not been shared.

Use concise English commit messages. Prefer Conventional Commit syntax while retaining the repository's short, imperative style:

```text
<type>(optional-scope): <imperative summary>
```

- Use a lowercase type such as `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `build`, `ci`, `perf`, or `style`.
- Keep the summary specific, imperative, and normally no longer than 72 characters. Do not end it with a period.
- Describe the user-visible or architectural outcome, not the editing process. Avoid vague summaries such as `update files`, `misc changes`, or `fix stuff`.
- Add a body when the reason, compatibility impact, migration, or non-obvious tradeoff needs explanation. Explain why the change was made and wrap body lines at approximately 72 characters.
- Add a footer for breaking changes or tracked issue references when applicable.

Examples:

```text
feat(gomoku): add spectator auto-join controls
fix(worker): preserve seats during reconnect grace period
docs: add repository agent workflow
```

## Architecture and Compatibility Boundaries

### Lobby and Rooms

- Keep the server authoritative. Validate membership, role, turn order, coordinates, occupied cells, room permissions, and game status in the room object even when the UI already prevents an action.
- The lobby is the authority on who a player is and which single room they belong to. The room is the authority on everything inside it. Moves go straight to the room and never through the lobby.
- Keep `rules.ts` pure: no I/O, no clock and no randomness of its own.
- A change is one synchronous block: read the state, derive the next one, write it, then assign it and send. Write state that belongs together at once, because any single write can fail.
- After every `await`, read the state again and check that the visit, the socket and the room are still the ones the request was about.
- After a failure, the next event runs `checkState` again. Whatever a failure can leave undone has to be found there or by an alarm.
- Lobby and rooms call each other, so neither may wait for a call back while it answers one, and neither may hold `blockConcurrencyWhile` across a call.
- Between the lobby and a room, name a visit by its `membershipId` and never by its `playerId`: a player can leave and return within milliseconds. Tell rooms that had the same code apart by `instanceId`, and sockets of one member by `generation`.
- Keep in memory only what may get lost. Objects hibernate after a few idle seconds, and a deployment restarts those that are running. Everything else belongs in SQLite or in the socket attachment. Sockets of a hibernating object stay connected across a deployment, so new code can meet attachments that old code has written.
- An object has a single alarm, and only `AlarmClock` sets it. Handle what is due, then let it schedule the next deadline. Never set an alarm within a transaction, because a rollback takes it along.
- Reconnection keeps a place in a room for 60 seconds. Changes to disconnect handling must account for late close events, stale deadlines, and successful reconnects.
- A room in which nobody plays for 30 minutes closes and tells everybody why, and that voids a match which is running. The time starts again with every change of the match and when somebody comes to the table, and with nothing else: not when a player gets ready, writes or renews a connection.
- Every request, written row, index entry and alarm counts against a daily quota on the free plan. `worker/budget.test.ts` states what the frequent actions cost.

Stored data outlives a deployment:

- Raise `ATTACHMENT_VERSION` in `worker/socket-object.ts` together with the shape of the socket attachment. That closes the sockets a deployment has left connected, and their clients come back by themselves.
- When the shape of the stored room changes, raise `DOCUMENT_VERSION` in `worker/games/gomoku/document.ts` and let `parseDocument` convert the documents of every older version. Add a room in the new shape to `document.test.ts` and keep the older ones there as they are. A room that cannot be opened holds on to its players, who then get into no other room either. A release also cannot open what a newer one has stored, so name in the commit message how far back a rollback is still safe.
- The tables of the lobby in `worker/lobby/store.ts` are only created where they are missing. A changed column needs its own statement for the tables that exist.
- Declare every Durable Object class under `exports` in `cloudflare.config.ts`, and never just remove the entry of one that has been deployed. To rename it, replace its `storage` by `state: 'renamed'` and `renamedTo`, and declare the new name next to it. To delete it, replace its `storage` by `state: 'deleted'`. That deletes its data for good. The Worker reaches its own classes through `exports` of `cloudflare:workers`, see `worker/contract.ts`, so they need no binding.

### HTTP and WebSocket Protocol

The protocol is a compatibility boundary. `shared/gomoku/protocol.ts` defines every message for both sides, and `shared/gomoku/fixtures.ts` contains examples of them.

- REST routes are rooted at `/api/v1`. Under `/api/v1/gomoku`, `rooms` is a GET route, and `register`, `verify`, `enter`, `leave`, `ticket` and `logout` are POST routes.
- A page reaches the lobby over HTTP only: it polls `rooms`, and `enter` and `leave` take its requests. The WebSocket endpoint of the lobby, `/ws/gomoku`, serves open pages of the releases before that, until a later release removes it.
- The WebSocket endpoint of a room is `/ws/gomoku?roomId=<code>`. The first frame authenticates with a ticket that is valid once. The first ticket comes with the answer to `enter`, every other one from `ticket`.
- Every request that is to change something in the lobby or a room has a `requestId` and gets exactly one reply: `action_ack`, or `error_message` with the same `requestId`. Over HTTP, the response is the reply. A request that is sent again after a lost reply must not take effect twice.
- HTTP requests can arrive late and overtake each other. If the answer to one is missing, send it again under its old `requestId`, or ask `verify` where the player is before the next one.
- Match actions name the `matchId` and the `expectedRevision` they were decided on, so that a late one cannot affect a rematch.
- JSON field names use the existing camelCase wire format. When changing a field, action, status, route or message type, update the schema, the Worker, the client store and the affected UI in the same change.
- Raise `PROTOCOL_VERSION` when an open page could not work with the new Worker. `authenticate`, `register` and `rooms` name it, so an outdated page can neither connect nor see the rooms nor replace the session of a newer one. Raising it also closes the sockets that a deployment leaves connected. An additional optional field does not need it.
- A reverse proxy may stand in front of the Worker. Take the address of a player from `clientAddress` and compare origins with `isSameOrigin`, both in `worker/index.ts`. They believe `X-Forwarded-For` and `X-Forwarded-Host` only if `X-Origin-Secret` equals `ORIGIN_SECRET`, because anybody can send these headers. The names are those of Vercel, and the logs of Cloudflare hide the value of a header whose name contains `secret`, so keep them.
- Never put session tokens, tickets, their digests or `ORIGIN_SECRET` in a URL, a log line, an error message or a snapshot. Do not expose membership ids, instance ids or generations to clients.
- The server's `waiting` status covers the idle, ready and ended stages of the client. Review `src/games/gomoku/client/view.ts` before changing status or winner semantics, and take the players of a match from `matchPlayers`, since seats can change after it.

### Client

- Keep transport, reconnection, tab ownership and resending in `src/lib/realtime/`, and the state and actions of the game in `src/games/gomoku/client/`. Views read the state with `useGomokuState` and act through `useGomokuClient`.
- Treat server room state as the source of truth. Optimistic UI must be reversible and must not bypass server validation.
- Restoring a snapshot after a refresh or a reconnect must not replay sounds, toasts or results.
- A proxy can charge for the time that a connection is open. So the page has none in the lobby, where nobody has to know everything at once. It polls there, less and less often while nothing changes, and sooner when the player does something.
- The client replaces every connection to a room after two to three minutes, because some proxies end it after five. It moves over only once the server has accepted the next one, and nobody may notice: no message gets lost or shown twice, no notice appears, and no player looks offline.
- A page that nobody can see does not poll, and gives its connection to a room up after a while. Never do that to a player who is in a match or ready for it. Whoever is ready but alone takes that back first, so that the room decides whether a match has begun by then.
- Resolve every URL against the origin of the page.
- Keep the catalog page independent of game code. A game loads on demand.
- Take colors from the theme variables in `src/index.css`. They are muted in both themes because players look at the board for a long time. Do not add pure white, pure black, strong saturation or flashing.
- Green means go: something waits for this player, can be done next or is ready. Red marks the last move, an error or a lost connection, an irreversible confirmation and the seal on a result. Use neither as decoration.
- Keep the match apart from the chat, and the board and its buttons in the same place in every state of a room, so that a player finds them without looking. This player always sits on the left and the opponent on the right.
- Follow the committed Prettier configuration: no semicolons, single quotes, no trailing commas, and a 100-column print width.
- Maintain keyboard usability, visible focus states, disabled states, responsive layouts, and meaningful alternative text when changing the UI.

### Deployment

- `/api/*` and `/ws/*` always reach the Worker. Static assets are served directly. The Worker serves the page shell itself, and only to page navigations, so a missing script is a 404 instead of a page.
- The mode alone selects the environment: `preview`, or `prod` for production. Workers Builds then deploys to the Worker it is connected to, even if the mode has selected the other one.
- Deploy through the scripts in `package.json`, never with `cf deploy` itself. Without a mode it builds with `production`, which `cloudflare.config.ts` refuses on purpose, but with `--prebuilt` it publishes whatever was built last.
- Keep `--durable-objects-code-update-mode immediate` on every deployment, rollbacks included. By default a busy object goes on with the old code for up to five minutes, and then the pages, the Worker, the lobby and the rooms would talk to each other in different versions.
- Keep `--force` in the deploy scripts. Without it, a build stops when the Worker was last changed through the API, or when its settings in the dashboard differ from this repository. With it, a release replaces variables and bindings that were changed there, so change them in `cloudflare.config.ts` only. Secrets stay as they are.
- Keep the repository independent of any Cloudflare account. Account and zone ids, `workers.dev` addresses, domains and routes are settings in the Cloudflare dashboard, and so are the branches and commands of Workers Builds. The README lists the settings, never their account-specific values.
- Workers Builds calls the scripts `typecheck`, `test`, `deploy:preview` and `deploy:production` by name. Renaming one breaks the releases until the settings in the dashboard have changed as well.
- A push to `main`, or to `preview` where the optional preview is set up, deploys to that environment. Never push there, deploy, roll back or delete a Worker unless the user explicitly requests it.

## Common Commands

Run these from the repository root:

```sh
pnpm install --frozen-lockfile
pnpm dev
pnpm test
pnpm typecheck
pnpm format
pnpm check
```

- `pnpm test --project worker` and `pnpm test --project client` run one half of the tests.
- `pnpm typecheck` generates the types of the Worker in `.cloudflare/types` first. Run it once after cloning so that editors know the bindings.
- `pnpm deploy:check` builds for production and then checks the deployment without publishing it. `pnpm deploy:preview` and `pnpm deploy:production` publish.

## Validation Expectations

- Any change: run `pnpm check`. It covers formatting, types, all tests, the production build and the deployment dry run.
- Game-rule change: add focused table-driven tests to `rules.test.ts`.
- Lobby or room change: test it in the Workers runtime, including a lost reply, a late message from an earlier visit and a restarted object where they apply. `worker/failures.test.ts` lets every single write of a scenario fail once, so extend that scenario when a change writes something new.
- Shared protocol change: update the fixtures, then verify the affected flow end to end.
- UI or multiplayer-flow change: manually test with at least two isolated browser sessions. Cover registration, room creation and joining, readiness, legal and illegal moves, win or draw state, retract, resignation, leaving, and reconnect behavior as relevant.
- Configuration change: also build with `pnpm build:preview` and check the generated `.cloudflare/output/v1/workers/default/worker.config.json`.

## Previous Application

These packages stay runnable until the new application has proved itself in production. Then they will be removed. Do not add features to them.

- `backend/` is a Go 1.26.3 server with Gin and Melody. Players, rooms and matches exist only in its memory. `frontend/lobby/` and `frontend/gomoku/` are Vue 3 clients. `deployment/` and `docker-compose.yml` run them behind Caddy.
- Its protocol is version 1 and does not work with the new Worker. Its Go structs, `frontend/gomoku/src/types.ts` and `frontend/gomoku/src/composables/useGameState.ts` have to change together.
- `Manager.mu` protects manager maps and session bookkeeping, `Room.mu` protects mutable room state, and `PlayerRegistry` protects its own player map. Never perform slow work, sleeps, or avoidable network writes while holding a mutex.
- Production builds must use `-tags release`. Format Go code with `gofmt`, and run `go mod tidy` only when Go dependencies change.
- Caddy serves the lobby at `/` and the Gomoku SPA under `/gomoku`, and proxies `/api/*` and `/ws/*` to the backend. Keep `deployment/run.sh` and `deployment/run.bat` aligned. Add new settings to `.env.example` with safe sample values.

```sh
# From frontend/lobby/ or frontend/gomoku/
pnpm install --frozen-lockfile
pnpm dev
pnpm build

# From backend/
go run ./cmd/server -host 127.0.0.1 -port 8080 -level debug -forward localhost:5173
go test ./...
go vet ./...

# From the repository root
docker compose config
docker compose up --build
```

To develop the old Gomoku client, start `pnpm dev` in `frontend/gomoku/`, then the server with the port that Vite has printed after `-forward`, and open `http://127.0.0.1:8080/gomoku/`. On the port of Vite itself nobody can register, because the server does not enable CORS.

## Before Finishing

- Review `git diff --check`, `git status --short`, and the final scoped diff.
- Confirm that no generated files, secrets, local binaries, or unrelated formatting changes were added.
- Confirm that all new or modified code comments are written in English.
- Report which checks were run and call out any checks that could not be run.
