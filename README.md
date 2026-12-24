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
Durable Objects together. Their data is in `.cloudflare/state`; delete that folder to start afresh.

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
| `src/lib/realtime/`             | Connection lifecycle: sockets, polling, heartbeat, retries and resending requests |
| `shared/gomoku/`                | Message types with their validation, limits and timings, used by both sides       |
| `worker/index.ts`               | HTTP routes, origin checks, request limits, socket dispatch and the page shell    |
| `worker/lobby/`                 | One lobby object: guest sessions, tickets, the room list and who is in which room |
| `worker/games/gomoku/`          | One object per room. `rules.ts` contains the game rules as pure functions         |
| `cloudflare.config.ts`          | Bindings, Durable Object classes and the three environments                       |

1. Registering a nickname starts a guest session, kept in an HTTP-only cookie.
2. In the lobby, the page asks for the list of rooms every 5 seconds, and less and less often while
   nothing changes there, down to every 30 seconds. It asks sooner when the player does something.
3. The lobby decides who may enter a room, and the room decides everything that happens in it. Moves
   go straight to the room, through a WebSocket.
4. For every WebSocket, the client gets a ticket that is valid once and for 30 seconds, and sends it
   as its first message. No URL or log contains a credential.
5. A room writes every change to its SQLite storage before it tells anyone. While nobody moves, it
   hibernates and its sockets stay open.
6. After a refresh, a lost connection or a deployment, the client reconnects and receives the whole
   state again. A player who disappears keeps the seat for 60 seconds.
7. Some proxies end every WebSocket after five minutes. So the client opens its next connection after
   two to three, and moves over once the server has accepted it. Neither player notices.
8. A room in which nobody plays for 30 minutes closes, during a match as well as before one, even if
   somebody is ready. The time starts again with every move, when a match ends and when somebody takes
   a seat.
9. A page that nobody can see does not ask for the list of rooms, and gives its connection to a room
   up after 15 minutes. It catches up when it is shown. Players stay connected while they are in a
   match or their opponent could begin one.

## Configuration

`cloudflare.config.ts` defines three environments. Each has its own Worker and its own data.

| Environment | Worker                  | Used by                                  |
| ----------- | ----------------------- | ---------------------------------------- |
| Development | `crystal-games-dev`     | `pnpm dev` and the tests. Never deployed |
| Preview     | `crystal-games-preview` | Pushes to the branch `preview`           |
| Production  | `crystal-games`         | Pushes to the branch `main`              |

There are no secrets to set, except [behind a reverse proxy](#behind-a-reverse-proxy). Room sizes,
timeouts, text lengths and the pace of the chat are in `shared/gomoku/limits.ts`. Preview and
production allow each IP address about 300 looks at the list of rooms, 60 other API calls and 30
socket connections a minute. Raise these limits in `cloudflare.config.ts` if many players share one
address, for example at a school. Their `namespace` must not be used by another Worker in the same
Cloudflare account.

## Deploy

A push releases. [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/) follows
two branches, runs the tests and deploys what passes them: `preview` to the preview, and `main` to
production. This repository names no Cloudflare account, address or domain. Those are settings in
the Cloudflare dashboard, and [Set up an account](#set-up-an-account) lists them.

The preview is a second Worker, where you can try a release before the players get it. It is
optional: without it, leave out its steps below, and a push to `main` is a release that they get at
once. With it, every release goes there first:

```sh
pnpm check
```

```sh
git push origin HEAD:preview
```

The build takes a few minutes. Until it has succeeded, the release before stays online, so wait
until this commit has passed the check **Workers Builds: crystal-games-preview** on GitHub. Then try
the preview: `/api/v1/ping` answers, two browsers can open a room, join it and finish a match, a
refresh returns to the match, and the match goes on after ten minutes without a move. If all of that
works, release the same commit:

```sh
git push origin HEAD:main
```

Wait for **Workers Builds: crystal-games** and try the same there, except for the ten minutes. Once
the release has proved itself, write down its `version_id`, which is the first in this list. You
need it to [roll back](#roll-back).

```sh
pnpm exec cf workers deployments list --worker crystal-games
```

The client and the Worker are always released together, and rooms with a running match switch to the
new code at once. That drops connections for a moment. The clients come back by themselves and the
matches continue. After an incompatible change of the messages between them, raise `PROTOCOL_VERSION`
in `shared/gomoku/protocol.ts`, so that pages which are still open ask to be reloaded.

### Set up an account

A Worker has to exist before it can follow a branch, so each of the two is deployed by hand once. To
replace the previous application, start with [First release](#first-release) instead. It says when
to take which of these steps.

1. Sign in to Cloudflare:

   ```sh
   pnpm exec cf auth login
   ```

2. Deploy the preview, then production. Each command prints the address of its Worker. Both also
   work later, when a release cannot go through GitHub.

   ```sh
   pnpm deploy:preview
   ```

   ```sh
   pnpm deploy:production
   ```

3. Create the branch `preview` on GitHub, from `main`. Only a branch that exists can be selected in
   the next step, and only a push that brings a new commit starts a build.
4. In the Cloudflare dashboard, connect each Worker to the repository under **Settings > Builds**.
   The app that this installs on GitHub needs access to no other repository. Replace the suggested
   commands, which do not know the environments:

   | Setting           | `crystal-games-preview`       | `crystal-games`               |
   | ----------------- | ----------------------------- | ----------------------------- |
   | Git branch        | `preview`                     | `main`                        |
   | Build command     | `pnpm typecheck && pnpm test` | `pnpm typecheck && pnpm test` |
   | Deploy command    | `pnpm deploy:preview`         | `pnpm deploy:production`      |
   | Preview builds    | Off                           | Off                           |
   | Build watch paths | Exclude `*.md`                | Exclude `*.md`                |

   Do not mix up the columns. Cloudflare deploys whatever the commands build to the connected
   Worker, even the preview to production. It may then open a pull request that renames the Worker
   in this repository: close it, and correct the commands instead.

   With preview builds, both Workers would build every other branch as well. The excluded paths keep
   changes of the documentation from interrupting matches, unless a push brings 20 commits or more.

To use your own domain, which has to be active in the same Cloudflare account, add it to
`crystal-games` in the dashboard, under **Settings > Domains & Routes**. If its DNS record is a
`CNAME`, delete that first, because Cloudflare does not accept a custom domain next to one. Releases
leave the domain alone as long as `cloudflare.config.ts` names no `domains` and no `triggers`. The
`workers.dev` address keeps working next to it, unless `cloudflare.config.ts` says
`workersDev: false` for production. If you switch it off in the dashboard instead, the next release
brings it back.

### Behind a reverse proxy

Your domain can also stay with a server of your own, whose reverse proxy passes everything on to the
`workers.dev` address. The Worker then sees the proxy instead of the players: one address for all of
them, and pages of a host that is not its own. So the proxy has to name the real address and host,
and to prove with a shared secret that it may.

1. Create the secret:

   ```sh
   openssl rand -hex 32
   ```

2. In the Cloudflare dashboard, open `crystal-games` and add it for production under **Settings >
   Variables and Secrets**. **Key** is `ORIGIN_SECRET`, and **Value** is the secret. Tick **Secret**,
   because the next release removes variables without it.
3. Pass on the whole site, not only `/api` and `/ws`, and add the secret as `X-Origin-Secret`. In
   Caddy, the site then looks like this:

   ```caddyfile
   play.example.com {
       reverse_proxy https://<address of the Worker> {
           header_up Host {upstream_hostport}
           header_up X-Origin-Secret <secret>
       }
   }
   ```

   Caddy names the player in `X-Forwarded-For` and the host in `X-Forwarded-Host` by itself. Other
   proxies may have to be told. Never commit this file, now that it contains the secret.

If the game never asks for a nickname and only says **连接已断开，正在自动重试**, the two secrets
differ, or `X-Forwarded-Host` is missing. To replace the secret, change it in both places. Pages
that are open come back by themselves, but whoever is away for a minute can lose the seat.

The proxy has to pass on WebSockets, because the game cannot do without them. It may end each of them
after five minutes, see [How it works](#how-it-works). Vercel names the player and the host in the
same headers, but its rewrites do not carry WebSockets: there, `/ws/gomoku` needs a function that
relays them.

If Cloudflare already proxies your domain, add it to the Worker as described above instead.
Cloudflare refuses requests that pass through it twice.

### First release

The previous application keeps running until the new one has proved itself, and it is the way back.
The switch happens in the reverse proxy that your domain points to, in front of `docker-compose.yml`
and not in it. A preview is not needed for this, because production has no players before.

1. Sign in and deploy production, as in steps 1 and 2 under [Set up an account](#set-up-an-account).
   Leave out the preview, and do not touch your domain. Then rehearse at the `workers.dev` address
   what can go wrong:
   - A player who closes the page and opens it again within a minute is back in the match. When the
     opponent has seen them offline for a minute, the seat is free. If only their network fails,
     the room can take a few minutes to notice, and the minute starts then.
   - The game in a second tab takes over, and the first tab pauses.
   - Losing the connection while a room opens ends in the room or in the lobby.
   - A page whose requests are refused tries again. In the lobby, run
     `for (let i = 0; i < 400; i++) fetch('/api/v1/gomoku/rooms?protocolVersion=2')` in the browser
     console until it reports the status 429, because Cloudflare counts only roughly, and reload.
     The page says that it has lost the connection, and shows the rooms by itself within a minute or
     two. If connections to a room were refused, this could last longer than a seat is kept.
   - A match goes on after another `pnpm deploy:production`, and after [rolling back](#roll-back) to
     the version before.
   - `pnpm exec cf observability tail --worker crystal-games` shows no cookie and no ticket.
   - The usage of both Durable Object classes in the Cloudflare dashboard, once after a match and
     once after an hour in an open room, fits the numbers under [Free plan](#free-plan).
2. Connect the Worker to the repository as in step 4 there, push a new commit to `main` and see the
   build succeed. An empty one will do: `git commit --allow-empty`. This can also wait until after
   the switch.
3. Set `ORIGIN_SECRET` and prepare the new configuration of the proxy, see
   [Behind a reverse proxy](#behind-a-reverse-proxy). Keep the old one. Try the new one under a
   second host name first, such as `new.example.com`, because the Worker accepts every host that
   the proxy names.
4. Announce the switch for a quiet hour. The previous server cannot refuse new matches, and none of
   its rooms and guests can be moved. Ask the players to finish their match, because the switch ends
   those that are still running.
5. Load the new configuration, and try the game at your domain. Pages that are still open cannot
   talk to the new application: players reload them and choose a nickname again. If all is well,
   write down the `version_id`, as after every release.

If something is wrong, load the old configuration again, and ask the players to reload the page.
Matches cannot be moved back either. Keep the previous server running until you no longer need this
way, and do not delete the Worker: its rooms and sessions stay stored with it.

### Roll back

A rollback replaces the code and the client but not the stored rooms and sessions, and that limits
how far back you can go:

- Cloudflare refuses to go back past a release that has added, renamed or deleted a Durable Object
  class, see `exports` in `cloudflare.config.ts`.
- It also refuses to go back past a change of `ORIGIN_SECRET`. The option
  `--bypass-deployment-checks` overrides that, but the older version may not accept the secret that
  the proxy sends now.
- A release cannot open rooms that were stored with a newer `DOCUMENT_VERSION` than its own, see
  `worker/games/gomoku/document.ts`. They stay stored until a release that knows them is back. Until
  then, their players get into no other room, unless they sign out and register again.
- A release may not be able to use tables of the lobby that a newer one has changed, see
  `worker/lobby/store.ts`.

Choose a version that has proved itself. If you have not written it down, look for it here. To roll
back the preview, write `crystal-games-preview` in both commands.

```sh
pnpm exec cf workers deployments list --worker crystal-games
```

Make sure that no build of `crystal-games` is running, because it would end the rollback. Then put
the id into this command:

```sh
pnpm exec cf workers deployments create --worker crystal-games --strategy percentage \
  --versions '[{"version_id":"<version-id>","percentage":100}]' \
  --durable-objects-code-update-mode immediate
```

The next release ends the rollback as well, so take the fault out of `main` before you push there
again.

### Free plan

The [free plan](https://developers.cloudflare.com/durable-objects/platform/pricing/) includes 100,000
requests to the Worker, as many to Durable Objects, 100,000 written rows and 5,000,000 read rows a
day. Written rows run out first while people play, and requests while they wait in the lobby. From
then on, actions fail until 00:00 UTC.

- A move writes one row. Two new guests who open a room and play one match of 60 moves in ten minutes
  write about 140 rows in total, and every further match in that room about 95. If nothing else
  happened, that would be enough for 710 such visits a day.
- An open page in the lobby asks for the list of rooms about 120 times an hour, and up to 720 times
  while rooms keep changing. Each time costs one request of either kind. It writes something only
  about once an hour, to keep the session alive.
- An open page in a room renews its connection about 24 times an hour. Each time costs three rows, so
  about 70 an hour.
- An occupied room checks whether everybody is still there: every five minutes while it waits, and
  about every two minutes during a match. Each check costs one row and one request.
- So a match costs about 170 rows an hour on top of its moves. One that both players have forgotten
  ends after 30 minutes, when the room closes.
- A room is gone a minute after the last player has disappeared, and then costs nothing. Heartbeats
  do not wake a room and are not charged.

`worker/budget.test.ts` keeps these numbers from growing unnoticed.

## The previous application

The Go server in `backend/`, the two Vue clients in `frontend/` and the Docker and Caddy files in
`deployment/` are unchanged. They stay until the new application has proved itself in production.
[AGENTS.md](AGENTS.md) lists their commands, and [First release](#first-release) explains the switch.

## License

[Apache License 2.0](LICENSE)
