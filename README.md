# Tic Tac Toe Online

A real-time, two-player Tic-Tac-Toe game. Two people can play each other over the internet from different browsers, phones, or networks using a shared invitation link.

**Play now:** [https://tic-tac-toe-online-cg9r.onrender.com/](https://tic-tac-toe-online-cg9r.onrender.com/)

![Tic Tac Toe Online](screenshot.png)

![Match in progress](board.png)

This is **not** a local hot-seat game and **not** a game against AI. The Node.js server is the authority for every room, turn, winner, and player identity.

## Architecture

```text
Browser A  ─┐
            ├─ HTTPS / WSS ─► Express static files + Socket.IO ─► GameManager (in-memory Map)
Browser B  ─┘
```

- **Frontend:** HTML, CSS, and vanilla JavaScript. The page is served by the same Node process.
- **Backend:** Express serves `public/`. Socket.IO keeps two players in a named room and broadcasts authoritative state.
- **State:** Each match lives in a `Map` keyed by room ID. A move in one room cannot touch another room.
- **Identity:** The server assigns player IDs, symbols, and reconnect tokens. Clients cannot choose a seat or declare a winner.
- **Persistence:** Memory only. A server restart ends every match. There is no database.

```text
tic-tac-toe-online/
├── package.json
├── .env.example
├── docs/                   README screenshots
├── public/                 Frontend
│   ├── index.html
│   ├── style.css
│   └── client.js
├── server/
│   ├── index.js            HTTP + Socket.IO bootstrap
│   ├── config.js
│   ├── gameLogic.js        Pure board rules
│   ├── gameManager.js      Rooms, identity, rematch, cleanup
│   ├── socketHandlers.js   Event wiring and rate limits
│   └── rateLimiter.js
└── tests/
```

## Features

- Real-time two-player matches over Socket.IO
- Shareable invitation links and room codes
- Server-authoritative turns, wins, draws, and scores
- Rematch after both players agree (X always starts the next round)
- Secure reconnect after refresh or a short network drop
- Room isolation, two-player capacity, and stale-room cleanup
- Accessible, mobile-first UI

## Requirements

- **Node.js 18.13 or newer** (20 LTS recommended for production)
- npm 9 or newer

The test runner is `node --test` invoked through `scripts/run-tests.js`, which discovers every `tests/*.test.js` file on Windows, macOS, and Linux.

## Local development

```bash
cd tic-tac-toe-online
npm install
npm test
npm start
```

Open [http://localhost:3000](http://localhost:3000).

### Play on one computer

1. In browser window A, click **Create Game**.
2. Copy the invitation link or room code.
3. In a second window or a private/incognito window, open the link or paste the code and click **Join Game**.
4. X moves first. Both boards update without refreshing.

### Play on two devices

1. Start the server.
2. Find this computer’s LAN address, for example `http://192.168.1.12:3000`.
3. Create a game on device A using that address (not `localhost`).
4. Open the invitation link on device B (same Wi-Fi, or a deployed public URL).

`localhost` links are not reachable from another phone or laptop. Use the LAN IP locally, or deploy for play over the internet.

## Scripts

| Command       | Purpose                                      |
| ------------- | -------------------------------------------- |
| `npm install` | Install dependencies                         |
| `npm start`   | Serve the app on `PORT` (default 3000)       |
| `npm run dev` | Same as start, with Node `--watch` restarts  |
| `npm test`    | Run unit and Socket.IO integration tests     |

## Game rules enforced by the server

- 3×3 board, X always starts a round, players alternate.
- A mark can only be placed in an empty cell.
- Three in a row (horizontal, vertical, or diagonal) wins.
- A full board with no winner is a draw.
- Moves after the round ends are rejected.
- Either player may request **Play Again**. The next round starts only when both agree. Session scores are kept.

## Socket.IO events

Payloads are JSON. Private reconnect tokens are sent only in acknowledgements to the seated player.

### Client → server

| Event            | Payload                         | Result                                      |
| ---------------- | ------------------------------- | ------------------------------------------- |
| `createGame`     | `{}`                            | Seats the socket as X and creates a room    |
| `joinGame`       | `{ roomId }`                    | Seats the socket as O if a slot is free     |
| `reconnectGame`  | `{ reconnectToken }`            | Restores a previous seat                    |
| `makeMove`       | `{ cellIndex }` (0–8)           | Applies a mark if it is that player’s turn  |
| `requestRematch` | `{}`                            | Votes for a new round                       |
| `leaveGame`      | `{}`                            | Leaves or cancels the room                  |

The server identifies the player from the socket session. A client-supplied symbol or player ID is ignored.

### Server → client

| Event                | When                                              |
| -------------------- | ------------------------------------------------- |
| `gameCreated`        | Room created, still waiting for player O          |
| `playerJoined`       | Second player seated                              |
| `gameStarted`        | Both players present, X to move                   |
| `gameUpdated`        | Board, turn, or connection status changed         |
| `gameOver`           | Win or draw                                       |
| `playerDisconnected` | Opponent dropped or grace period expired          |
| `playerReconnected`  | A seated player returned                          |
| `rematchRequested`   | One player wants another round                    |
| `rematchStarted`     | Both agreed; board cleared                        |
| `gameError`          | Validation, capacity, or expiry error             |

Public `game` objects include the board, scores, status, and whether each seat is connected. They never include reconnect tokens.

## Player identity and reconnection

1. On create or join, the server issues a `playerId` and a 32-byte cryptographically random reconnect token.
2. The browser stores that token in `sessionStorage` (this tab only). The opponent never receives it.
3. On refresh or a dropped connection, the client sends `reconnectGame` with the token. Symbols and player IDs supplied by the client are ignored.
4. A successful reconnect **rotates** the token. The previous secret is invalid.
5. **One controller per seat:** if a second browser presents a still-valid token, it takes over the seat and the previous socket is disconnected. Two sockets cannot move as the same symbol at once.
6. If a player disconnects during an active round, the match **pauses**. The remaining player cannot move for both sides.
7. If the disconnected player does not return within `RECONNECT_GRACE_MS` (60 seconds by default), **reconnect is rejected immediately** — even if periodic cleanup has not run yet. The match is abandoned and the token is revoked.

Leave Game and Cancel wait for the server acknowledgement. On success, or if the socket is already disconnected / the request times out, the client clears local reconnect credentials and returns to the lobby so a stale session cannot restore the match. Explicit rejections such as rate limiting keep you in the game and show an error.
8. Leaving or creating a new room revokes the previous session. An old token cannot restore that seat.
9. A server restart wipes in-memory rooms. Reconnect fails with a clear error; players must create a new game.

### Rematch starter

X always starts every round, including rematches. Starting-player alternation is not enabled.

## Server restarts

Rooms live in process memory. If the Node process restarts (deploy, crash, Render free-tier sleep/wake), **all rooms, scores, and reconnect tokens disappear**. Players must create a new game. This is an intentional limit of the first version.

## Configuration

Copy `.env.example` to `.env` for local overrides.

| Variable               | Default   | Meaning                                              |
| ---------------------- | --------- | ---------------------------------------------------- |
| `PORT`                 | `3000`    | HTTP port. Hosts such as Render inject this.         |
| `CORS_ORIGIN`          | reflected | Optional comma-separated browser origins             |
| `TRUST_PROXY`          | unset     | Set to `1` on Render so rate limits use the proxy IP. Leave unset locally so `X-Forwarded-For` cannot be spoofed. |
| `RECONNECT_GRACE_MS`   | `60000`   | Time allowed to reconnect after a drop               |
| `WAITING_ROOM_TTL_MS`  | `600000`  | Unused waiting rooms are deleted                     |
| `ROOM_IDLE_TTL_MS`     | `1800000` | Finished/idle rooms are deleted                      |
| `MAX_ROOMS`            | `500`     | Capacity of this single process                      |

The app binds to `0.0.0.0` and `process.env.PORT`, which is what Render expects.

## GitHub

```bash
cd tic-tac-toe-online
git init
git add .
git commit -m "Add real-time two-player Tic-Tac-Toe."
git branch -M main
git remote add origin https://github.com/YOUR_USER/tic-tac-toe-online.git
git push -u origin main
```

Do not commit `.env` or `node_modules`. Both are gitignored.

## Deploy on Render

Live demo: [https://tic-tac-toe-online-cg9r.onrender.com/](https://tic-tac-toe-online-cg9r.onrender.com/)

Free instances can sleep when idle. The first load after sleep may take about 30–60 seconds.

1. Push the project to GitHub.
2. In [Render](https://render.com), create a **New Web Service** and connect the repository.
3. Settings:
   - **Runtime:** Node
   - **Build command:** `npm install`
   - **Start command:** `npm start`
   - **Instance:** one (this version is not multi-instance; rooms are in memory)
4. Set `NODE_VERSION` to `20` if prompted.
5. Set `TRUST_PROXY=1`. Optional: `CORS_ORIGIN=https://your-service.onrender.com`
6. Deploy. Render provides HTTPS, so Socket.IO upgrades to `wss://` automatically when the page is loaded over HTTPS.
7. The process listens on `0.0.0.0` and `process.env.PORT`, and shuts down on `SIGTERM` / `SIGINT`.
7. Open the public URL, create a game, and send the invitation link to a friend on another network.

### Render notes

- Free instances sleep after idle time. The first request can take ~30–60 seconds. In-memory rooms do not survive sleep.
- Scale to a **single** instance only. Two instances would not share rooms.
- Health check path: `/health`

## Manual test checklist

- **A.** Create a room, share the link, join from a second device.
- **B.** Place a mark; it appears on both screens without refresh.
- **C.** X cannot move twice in a row.
- **D.** Three in a row highlights the winning cells on both screens.
- **E.** Fill the board with no winner; both screens show a draw.
- **F.** Both click Play Again; the board clears and scores remain.
- **G.** Disconnect one tab; the other sees a paused/disconnected state and cannot play both sides.
- **H.** Two different rooms do not share a board.
- **I.** A third browser cannot join or move.

## Testing

```bash
npm test
```

That command runs unit tests (`gameLogic`, `gameManager`, client-address handling) and real Socket.IO integration tests against an ephemeral local server. A failing test exits nonzero. Node.js 18.13+ is required.

Use two browsers (or one normal window and one private window) against `npm start` for the full invitation-link journey.


