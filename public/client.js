(() => {
  const SESSION_KEY = "ttt.online.session";
  const els = {
    lobbyView: document.getElementById("lobby-view"),
    waitingView: document.getElementById("waiting-view"),
    gameView: document.getElementById("game-view"),
    createBtn: document.getElementById("create-game-btn"),
    joinForm: document.getElementById("join-form"),
    roomInput: document.getElementById("room-code-input"),
    lobbyError: document.getElementById("lobby-error"),
    waitingRoomCode: document.getElementById("waiting-room-code"),
    inviteLink: document.getElementById("invite-link"),
    copyBtn: document.getElementById("copy-link-btn"),
    copyFeedback: document.getElementById("copy-feedback"),
    cancelBtn: document.getElementById("cancel-game-btn"),
    board: document.getElementById("board"),
    cells: [...document.querySelectorAll(".cell")],
    gameRoomCode: document.getElementById("game-room-code"),
    roundNumber: document.getElementById("round-number"),
    liveConnection: document.getElementById("live-connection"),
    yourSymbol: document.getElementById("your-symbol"),
    playerXCard: document.getElementById("player-x-card"),
    playerOCard: document.getElementById("player-o-card"),
    playerXLabel: document.getElementById("player-x-label"),
    playerOLabel: document.getElementById("player-o-label"),
    scoreX: document.getElementById("score-x"),
    scoreO: document.getElementById("score-o"),
    scoreDraws: document.getElementById("score-draws"),
    turnBanner: document.getElementById("turn-banner"),
    resultBanner: document.getElementById("result-banner"),
    gameError: document.getElementById("game-error"),
    rematchBtn: document.getElementById("rematch-btn"),
    leaveBtn: document.getElementById("leave-game-btn"),
    connectionBanner: document.getElementById("connection-banner"),
    connectionText: document.getElementById("connection-text"),
    statusLive: document.getElementById("status-live"),
    alertLive: document.getElementById("alert-live")
  };

  const state = {
    view: "lobby",
    game: null,
    you: null,
    session: loadSession(),
    connecting: true,
    busy: false,
    lastAnnouncement: ""
  };

  const socket = window.io({
    autoConnect: true,
    reconnection: true,
    reconnectionAttempts: 12,
    reconnectionDelay: 700
  });

  function loadSession() {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) {
        return null;
      }
      const parsed = JSON.parse(raw);
      if (!parsed?.reconnectToken || !parsed?.roomId) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  function saveSession(session) {
    state.session = session;
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  }

  function clearSession() {
    state.session = null;
    sessionStorage.removeItem(SESSION_KEY);
  }

  function roomFromUrl() {
    const room = new URLSearchParams(window.location.search).get("room");
    return room ? room.trim().toUpperCase() : "";
  }

  function invitationLink(roomId) {
    const url = new URL(window.location.href);
    url.search = new URLSearchParams({ room: roomId }).toString();
    url.hash = "";
    return url.toString();
  }

  function setUrlRoom(roomId) {
    const next = new URL(window.location.href);
    if (roomId) {
      next.searchParams.set("room", roomId);
    } else {
      next.searchParams.delete("room");
    }
    window.history.replaceState({}, "", next);
  }

  function showError(target, message) {
    target.hidden = !message;
    target.textContent = message || "";
  }

  function announce(message, assertive = false) {
    if (!message || message === state.lastAnnouncement) {
      return;
    }
    state.lastAnnouncement = message;
    const live = assertive ? els.alertLive : els.statusLive;
    live.textContent = message;
  }

  function setConnection(status, text) {
    els.connectionBanner.dataset.state = status;
    els.connectionText.textContent = text;
    const inGame = Boolean(state.game);
    els.liveConnection.dataset.state = status === "connected" && inGame && state.game.status === "paused" ? "paused" : status;
    els.liveConnection.textContent =
      status !== "connected"
        ? "Disconnected"
        : state.game?.status === "paused"
          ? "Paused"
          : "Connected";
  }

  function showView(view) {
    state.view = view;
    els.lobbyView.hidden = view !== "lobby";
    els.waitingView.hidden = view !== "waiting";
    els.gameView.hidden = view !== "game";
  }

  function markHtml(symbol) {
    const span = document.createElement("span");
    span.className = `mark mark-${symbol.toLowerCase()} mark-enter`;
    span.setAttribute("aria-hidden", "true");
    return span;
  }

  function cellLabel(index, value, isWin) {
    const row = Math.floor(index / 3) + 1;
    const col = (index % 3) + 1;
    const mark = value === "X" || value === "O" ? value : "empty";
    return `Row ${row}, column ${col}, ${mark}${isWin ? ", winning cell" : ""}`;
  }

  function renderBoard(game, you) {
    const winning = new Set(game.winningCombination || []);
    const yourTurn = game.status === "playing" && you && game.currentPlayer === you.symbol;
    const canMove = yourTurn && socket.connected && !state.busy;

    els.cells.forEach((cell, index) => {
      const value = game.board[index];
      const occupied = value === "X" || value === "O";
      const isWin = winning.has(index);
      const previous = cell.dataset.mark || "";

      cell.classList.toggle("win", isWin);
      cell.disabled = !canMove || occupied;
      cell.setAttribute("aria-label", cellLabel(index, value, isWin));
      cell.dataset.mark = value || "";

      if (previous !== (value || "")) {
        cell.replaceChildren();
        if (occupied) {
          cell.append(markHtml(value));
        }
      }
    });
  }

  function playerCopy(symbol, game, you) {
    const present = game.players[symbol].present;
    const connected = game.players[symbol].connected;
    const isYou = you?.symbol === symbol;
    if (!present) {
      return "Waiting";
    }
    if (isYou) {
      return connected ? "You" : "You (reconnecting)";
    }
    return connected ? "Opponent" : "Opponent disconnected";
  }

  function turnText(game, you) {
    if (game.status === "waiting") {
      return { text: "Waiting for another player...", state: "waiting" };
    }
    if (game.status === "paused") {
      return { text: "Game paused — waiting for opponent to reconnect", state: "paused" };
    }
    if (game.status === "abandoned") {
      return { text: game.abandonReason || "This match was abandoned.", state: "disconnected" };
    }
    if (game.status === "finished") {
      if (game.winner === "draw") {
        return { text: "Draw", state: "draw" };
      }
      if (you && game.winner === you.symbol) {
        return { text: "You won", state: "win" };
      }
      if (you && game.winner) {
        return { text: "You lost", state: "loss" };
      }
      return { text: `${game.winner} wins`, state: "win" };
    }
    if (you && game.currentPlayer === you.symbol) {
      return { text: "Your turn", state: "your-turn" };
    }
    return { text: "Opponent's turn", state: "opponent-turn" };
  }

  function applyGame(game, you) {
    if (!game) {
      return;
    }

    state.game = game;
    if (you) {
      state.you = you;
    }

    const seatedYou = state.you;
    setUrlRoom(game.roomId);

    if (game.status === "waiting") {
      showView("waiting");
      els.waitingRoomCode.textContent = game.roomId;
      els.inviteLink.value = invitationLink(game.roomId);
      announce("Waiting for another player to join.");
      return;
    }

    showView("game");
    els.gameRoomCode.textContent = game.roomId;
    els.yourSymbol.textContent = seatedYou?.symbol || "—";
    els.roundNumber.textContent = String(game.round);
    els.scoreX.textContent = String(game.scores.X);
    els.scoreO.textContent = String(game.scores.O);
    els.scoreDraws.textContent = String(game.scores.draws);
    els.playerXLabel.textContent = playerCopy("X", game, seatedYou);
    els.playerOLabel.textContent = playerCopy("O", game, seatedYou);

    els.playerXCard.classList.toggle("active-x", game.status === "playing" && game.currentPlayer === "X");
    els.playerOCard.classList.toggle("active-o", game.status === "playing" && game.currentPlayer === "O");
    els.playerXCard.classList.toggle("winner", game.winner === "X");
    els.playerOCard.classList.toggle("winner", game.winner === "O");
    els.playerXCard.classList.toggle("disconnected", game.players.X.present && !game.players.X.connected);
    els.playerOCard.classList.toggle("disconnected", game.players.O.present && !game.players.O.connected);

    const turn = turnText(game, seatedYou);
    els.turnBanner.textContent = turn.text;
    els.turnBanner.dataset.state = turn.state;

    const finished = game.status === "finished";
    els.resultBanner.hidden = !finished && game.status !== "abandoned";
    if (finished || game.status === "abandoned") {
      els.resultBanner.hidden = false;
      els.resultBanner.dataset.outcome = turn.state;
      els.resultBanner.textContent =
        game.status === "abandoned"
          ? game.abandonReason || "The match ended because a player left."
          : turn.text;
    }

    const rematchPending = finished && Boolean(seatedYou) && game.rematch[seatedYou.symbol];
    els.rematchBtn.hidden = !finished || game.status === "abandoned";
    els.rematchBtn.disabled = rematchPending || game.status === "abandoned" || !socket.connected || state.busy;
    els.rematchBtn.textContent = rematchPending ? "Waiting for opponent..." : "Play Again";

    renderBoard(game, seatedYou);
    showError(els.gameError, "");
    announce(turn.text, finished || game.status === "abandoned" || game.status === "paused");
    setConnection(socket.connected ? "connected" : "disconnected", socket.connected ? "Connected" : "Disconnected");
  }

  function resetToLobby(message) {
    state.game = null;
    state.you = null;
    clearSession();
    setUrlRoom("");
    showView("lobby");
    els.roomInput.value = "";
    showError(els.lobbyError, message || "");
    els.cells.forEach((cell) => {
      cell.replaceChildren();
      cell.dataset.mark = "";
      cell.classList.remove("win");
      cell.disabled = true;
    });
  }

  function handleSessionResult(result, fallbackMessage) {
    if (!result?.ok) {
      showError(els.lobbyError, result?.error || fallbackMessage);
      announce(result?.error || fallbackMessage, true);
      if (
        result?.code === "INVALID_TOKEN" ||
        result?.code === "ROOM_NOT_FOUND" ||
        result?.code === "ROOM_EXPIRED" ||
        result?.code === "SESSION_EXPIRED"
      ) {
        clearSession();
      }
      return false;
    }

    saveSession(result.session);
    applyGame(result.game, result.you);
    showError(els.lobbyError, "");
    return true;
  }

  function emit(event, payload = {}) {
    return new Promise((resolve) => {
      if (!socket.connected) {
        resolve({
          ok: false,
          code: "TIMEOUT",
          error: "You are disconnected from the server."
        });
        return;
      }
      const timer = setTimeout(() => {
        resolve({
          ok: false,
          code: "TIMEOUT",
          error: "The server did not respond. Check your connection."
        });
      }, 8000);
      socket.emit(event, payload, (response) => {
        clearTimeout(timer);
        resolve(response || { ok: false, error: "No response from server." });
      });
    });
  }

  function shouldAbandonLocally(result) {
    return result?.code === "TIMEOUT" || result?.code === "NOT_IN_ROOM" || !socket.connected;
  }

  async function leaveCurrentGame(button) {
    if (state.busy) {
      return;
    }
    state.busy = true;
    if (button) {
      button.disabled = true;
    }
    try {
      const result = await emit("leaveGame");
      if (result?.ok || shouldAbandonLocally(result)) {
        resetToLobby(result?.ok ? "" : result?.error || "");
        return;
      }
      const message = result?.error || "Unable to leave game.";
      showError(state.view === "lobby" ? els.lobbyError : els.gameError, message);
      announce(message, true);
    } finally {
      state.busy = false;
      if (button && state.view !== "lobby") {
        button.disabled = false;
      }
    }
  }

  async function createGame() {
    if (state.busy) {
      return;
    }
    state.busy = true;
    els.createBtn.disabled = true;
    showError(els.lobbyError, "");
    try {
      const result = await emit("createGame");
      handleSessionResult(result, "Could not create a game.");
    } finally {
      state.busy = false;
      els.createBtn.disabled = false;
    }
  }

  async function joinGame(roomId) {
    if (state.busy) {
      return;
    }
    const code = (roomId || "").trim().toUpperCase();
    if (!code) {
      showError(els.lobbyError, "Enter a room code.");
      return;
    }
    state.busy = true;
    els.joinForm.querySelector("button[type='submit']").disabled = true;
    try {
      const result = await emit("joinGame", { roomId: code });
      if (!handleSessionResult(result, "Could not join that room.")) {
        showView("lobby");
      }
    } finally {
      state.busy = false;
      els.joinForm.querySelector("button[type='submit']").disabled = false;
    }
  }

  async function reconnectIfPossible() {
    if (!state.session?.reconnectToken) {
      return false;
    }
    const result = await emit("reconnectGame", { reconnectToken: state.session.reconnectToken });
    return handleSessionResult(result, "Could not restore your previous session.");
  }

  async function onConnected() {
    state.connecting = false;
    setConnection("connected", "Connected");
    const restored = await reconnectIfPossible();
    if (restored) {
      return;
    }
    const room = roomFromUrl();
    if (room && !state.game) {
      els.roomInput.value = room;
      await joinGame(room);
    }
  }

  function bindEvents() {
    els.createBtn.addEventListener("click", () => {
      createGame();
    });

    els.joinForm.addEventListener("submit", (event) => {
      event.preventDefault();
      joinGame(els.roomInput.value);
    });

    els.copyBtn.addEventListener("click", async () => {
      const value = els.inviteLink.value;
      try {
        await navigator.clipboard.writeText(value);
        els.copyFeedback.textContent = "Link copied.";
      } catch {
        els.inviteLink.select();
        document.execCommand("copy");
        els.copyFeedback.textContent = "Link copied.";
      }
      announce("Invitation link copied.");
    });

    els.cancelBtn.addEventListener("click", () => {
      leaveCurrentGame(els.cancelBtn);
    });

    els.leaveBtn.addEventListener("click", () => {
      leaveCurrentGame(els.leaveBtn);
    });

    els.rematchBtn.addEventListener("click", async () => {
      if (state.busy || !socket.connected) {
        return;
      }
      state.busy = true;
      els.rematchBtn.disabled = true;
      try {
        const result = await emit("requestRematch");
        if (!result?.ok) {
          showError(els.gameError, result?.error || "Could not request a rematch.");
          announce(result?.error || "Could not request a rematch.", true);
          return;
        }
        applyGame(result.game, result.you);
      } finally {
        state.busy = false;
        if (state.game) {
          applyGame(state.game, state.you);
        }
      }
    });

    els.cells.forEach((cell) => {
      cell.addEventListener("click", async () => {
        if (state.busy || !socket.connected) {
          return;
        }
        const cellIndex = Number.parseInt(cell.dataset.index, 10);
        state.busy = true;
        els.cells.forEach((item) => {
          item.disabled = true;
        });
        try {
          const result = await emit("makeMove", { cellIndex });
          if (!result?.ok) {
            showError(els.gameError, result?.error || "That move was rejected.");
            announce(result?.error || "That move was rejected.", true);
            return;
          }
          applyGame(result.game, result.you);
        } finally {
          state.busy = false;
          if (state.game) {
            renderBoard(state.game, state.you);
          }
        }
      });

      cell.addEventListener("keydown", (event) => {
        const current = Number.parseInt(cell.dataset.index, 10);
        const moves = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 };
        const delta = moves[event.key];
        if (delta === undefined) {
          return;
        }
        const next = current + delta;
        if (next < 0 || next > 8) {
          return;
        }
        if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && Math.floor(current / 3) !== Math.floor(next / 3)) {
          return;
        }
        event.preventDefault();
        els.cells[next].focus();
      });
    });

    socket.on("connect", onConnected);
    socket.on("disconnect", () => {
      setConnection("disconnected", "Disconnected from server");
      announce("Connection lost. Trying to reconnect.", true);
      if (state.game) {
        renderBoard(state.game, state.you);
      }
    });
    socket.on("connect_error", () => {
      setConnection("disconnected", "Unable to reach the game server");
    });

    const gameEvents = [
      "gameCreated",
      "playerJoined",
      "gameStarted",
      "gameUpdated",
      "gameOver",
      "playerDisconnected",
      "playerReconnected",
      "rematchRequested",
      "rematchStarted"
    ];

    gameEvents.forEach((eventName) => {
      socket.on(eventName, (payload = {}) => {
        if (!state.session && eventName !== "gameCreated") {
          return;
        }
        if (payload.game) {
          applyGame(payload.game, payload.you);
        }
        if (eventName === "rematchRequested" && payload.requestedBy && payload.requestedBy !== state.you?.symbol) {
          announce("Your opponent wants a rematch.");
        }
      });
    });

    socket.on("gameError", (payload = {}) => {
      const message = payload.error || "Something went wrong.";
      if (state.view === "lobby") {
        showError(els.lobbyError, message);
      } else {
        showError(els.gameError, message);
      }
      announce(message, true);
      if (payload.code === "ROOM_EXPIRED") {
        resetToLobby(message);
      }
    });

    socket.on("leftGame", () => {
      resetToLobby();
    });

    if (roomFromUrl()) {
      els.roomInput.value = roomFromUrl();
    }
  }

  bindEvents();
  showView("lobby");
  setConnection(socket.connected ? "connected" : "connecting", socket.connected ? "Connected" : "Connecting to server");
  if (socket.connected) {
    onConnected();
  }
})();
