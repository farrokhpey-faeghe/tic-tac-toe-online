import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { Server } from "socket.io";
import { config as defaultConfig } from "./config.js";
import { GameManager } from "./gameManager.js";
import { registerSocketHandlers } from "./socketHandlers.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.join(__dirname, "..", "public");

/**
 * Builds the HTTP + Socket.IO application. Tests call this without
 * listening so they can bind an ephemeral port themselves.
 */
export function createApp(options = {}) {
  const config = { ...defaultConfig, ...options };
  const app = express();

  app.disable("x-powered-by");
  if (config.trustProxy) {
    app.set("trust proxy", config.trustProxy);
  }
  app.use(express.json({ limit: "4kb" }));
  app.use(
    express.static(publicDir, {
      extensions: ["html"],
      setHeaders(res, filePath) {
        if (filePath.endsWith(".html")) {
          res.setHeader("Cache-Control", "no-cache");
        }
      }
    })
  );

  app.get("/health", (_req, res) => {
    res.json({
      ok: true,
      status: "up",
      persistence: "in-memory",
      note: "Rooms are lost if this process restarts."
    });
  });

  app.get("*", (_req, res) => {
    res.sendFile(path.join(publicDir, "index.html"));
  });

  const httpServer = http.createServer(app);
  const io = new Server(httpServer, {
    cors: {
      origin: config.corsOrigin,
      methods: ["GET", "POST"]
    },
    maxHttpBufferSize: config.maxHttpBufferSize,
    pingInterval: 20_000,
    pingTimeout: 25_000
  });

  const gameManager = options.gameManager ?? new GameManager(config);
  const sockets = registerSocketHandlers(io, gameManager, config);

  return {
    app,
    httpServer,
    io,
    gameManager,
    config,
    close() {
      sockets.stop();
      io.close();
    }
  };
}

function shutdown(runtime, signal) {
  console.log(`Received ${signal}. Closing server...`);
  runtime.close();
  runtime.httpServer.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 8_000).unref();
}

export function startServer(options = {}) {
  const runtime = createApp(options);
  const port = runtime.config.port;

  return new Promise((resolve) => {
    runtime.httpServer.listen(port, "0.0.0.0", () => {
      console.log(`Tic Tac Toe Online listening on http://localhost:${port}`);
      console.log("In-memory rooms: a process restart ends every active match.");
      resolve(runtime);
    });
  }).then((runtime) => {
    process.once("SIGTERM", () => shutdown(runtime, "SIGTERM"));
    process.once("SIGINT", () => shutdown(runtime, "SIGINT"));
    return runtime;
  });
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === __filename;

if (isDirectRun) {
  startServer().catch((error) => {
    console.error("Failed to start server:", error);
    process.exit(1);
  });
}
