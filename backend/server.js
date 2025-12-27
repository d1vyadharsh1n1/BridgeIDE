import express from "express";
import cors from "cors";
import { createServer } from "http";
import { WebSocketServer } from "ws";
import * as Y from "yjs";
import fs from "fs";
import path from "path";

// Ensure persistence directory exists
const YJS_DATA_DIR = path.resolve(process.cwd(), "data", "yjs");
try {
  fs.mkdirSync(YJS_DATA_DIR, { recursive: true });
} catch (err) {
  console.error("Failed to create Yjs data dir:", err);
}
import { Server } from "socket.io";
import Docker from "dockerode";
import pty from "node-pty";
import { v4 as uuidv4 } from "uuid";
import dotenv from "dotenv";

dotenv.config();

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin: "http://localhost:3000",
    methods: ["GET", "POST"],
  },
});

app.use(cors());
app.use(express.json());

// Initialize Docker
const docker = new Docker();

// Store active containers and terminals
const activeContainers = new Map();
const activeTerminals = new Map();

// WebSocket server for Yjs collaboration
const yjsWSS = new WebSocketServer({ port: 1234 });

// Store rooms and their updates
const rooms = new Map();

yjsWSS.on("connection", (ws, req) => {
  // Extract room name from URL path (e.g., /document-main.js)
  // req.url is just the pathname for WebSocket connections
  const roomName = req.url?.slice(1) || "shared-room";

  console.log(`✅ Client connected to room: ${roomName}`);

  // Get or create room (with server-side Y.Doc + persistence)
  if (!rooms.has(roomName)) {
    // Path to persisted state for this room
    const persistedPath = path.join(YJS_DATA_DIR, `${roomName}.bin`);

    const roomObj = {
      clients: new Set(),
      updates: [],
      ydoc: new Y.Doc(),
      persistedPath,
    };

    // Load persisted state if available
    try {
      if (fs.existsSync(persistedPath)) {
        const data = fs.readFileSync(persistedPath);
        if (data && data.length > 0) {
          Y.applyUpdate(roomObj.ydoc, new Uint8Array(data));
          // Add the entire encoded state as the historical single update (prefixed with message type 0)
          const encoded = Y.encodeStateAsUpdate(roomObj.ydoc);
          const prefixed = Buffer.concat([
            Buffer.from([0]),
            Buffer.from(encoded),
          ]);
          roomObj.updates.push(prefixed);
          console.log(
            `[YJS][${roomName}] loaded persisted state, size=${data.length}`
          );
        }
      }
    } catch (err) {
      console.error(`[YJS][${roomName}] failed to load persisted state`, err);
    }

    rooms.set(roomName, roomObj);
  }

  const room = rooms.get(roomName);
  room.clients.add(ws);

  // Send all previous updates (or single persisted state) to new client
  if (room.updates && room.updates.length > 0) {
    room.updates.forEach((update) => {
      if (ws.readyState === 1) {
        try {
          ws.send(update);
        } catch (err) {
          console.error(
            `[YJS][${roomName}] failed to send historical update to new client`,
            err
          );
        }
      }
    });
  } else {
    // Fallback: if no updates array, but we have a ydoc, send encoded state
    try {
      const encoded = Y.encodeStateAsUpdate(room.ydoc);
      if (encoded && encoded.length > 0 && ws.readyState === 1) {
        // prefix with message type 0 so clients treat this as a sync/update message
        ws.send(Buffer.concat([Buffer.from([0]), Buffer.from(encoded)]));
      }
    } catch (err) {
      // ignore
    }
  }

  // Handle incoming messages
  ws.on("message", (message) => {
    // Normalize message to Buffer
    let buf;
    try {
      if (Buffer.isBuffer(message)) buf = message;
      else if (message instanceof ArrayBuffer)
        buf = Buffer.from(new Uint8Array(message));
      else if (message instanceof Uint8Array) buf = Buffer.from(message);
      else buf = Buffer.from(String(message));
    } catch (err) {
      buf = Buffer.from(String(message));
    }

    try {
      const len = buf.length;
      const msgType = len > 0 ? buf[0] : -1;
      console.log(
        `[YJS][${roomName}] received message size=${len} type=${msgType}`
      );

      // Broadcast to all OTHER clients in the same room (forward as-is)
      room.clients.forEach((client) => {
        if (client !== ws && client.readyState === 1) {
          try {
            client.send(buf);
          } catch (err) {
            console.error(
              `[YJS][${roomName}] failed to forward message to a client`,
              err
            );
          }
        }
      });

      // Store the raw wire message for replay. We **do not** attempt to parse or apply arbitrary websocket frames
      // as they may contain structured sync messages that are not raw updates. Clients should explicitly send
      // a full encoded state for persistence via Socket.IO (see 'yjs:save' below).
      try {
        room.updates.push(buf);
      } catch (e) {}

      // Note: we intentionally do not apply buf.slice(1) as a raw Yjs update here to avoid decoding errors
      // caused by y-websocket protocol framing. This prevents the server from throwing when it receives
      // complex sync frames and avoids persisting invalid updates.

      console.log(
        `[YJS][${roomName}] broadcasted update to ${Math.max(
          0,
          room.clients.size - 1
        )} other clients`
      );
    } catch (err) {
      console.error(`[YJS][${roomName}] error handling incoming message`, err);
    }
  });

  // Handle disconnect
  ws.on("close", () => {
    console.log(`❌ Client disconnected from room: ${roomName}`);
    room.clients.delete(ws);

    // Clean up empty rooms
    if (room.clients.size === 0) {
      rooms.delete(roomName);
    }
  });
});

console.log("✅ Yjs WebSocket server running on ws://localhost:1234");

// WebSocket server for shared terminal
const terminalWSS = new WebSocketServer({ port: 3001 });

// Single shared pty process for all clients
let sharedPtyProcess = null;

function createSharedTerminal() {
  if (sharedPtyProcess) {
    return sharedPtyProcess;
  }

  const shell = process.platform === "win32" ? "powershell.exe" : "bash";
  sharedPtyProcess = pty.spawn(shell, [], {
    name: "xterm-color",
    cols: 80,
    rows: 24,
    cwd: process.cwd(),
    env: process.env,
  });

  // Broadcast output to all connected clients
  sharedPtyProcess.onData((data) => {
    terminalWSS.clients.forEach((client) => {
      if (client.readyState === client.OPEN) {
        client.send(data);
      }
    });
  });

  sharedPtyProcess.onExit(() => {
    console.log("Shared terminal exited");
    sharedPtyProcess = null;
  });

  return sharedPtyProcess;
}

terminalWSS.on("connection", (ws) => {
  console.log("Terminal client connected");

  // Get or create shared terminal
  const ptyProcess = createSharedTerminal();

  // Send any buffered output to new client
  // (In a real implementation, you might want to send recent history)

  // Receive input from client and write to shared terminal
  ws.on("message", (message) => {
    if (sharedPtyProcess) {
      sharedPtyProcess.write(message.toString());
    }
  });

  ws.on("close", () => {
    console.log("Terminal client disconnected");
    // Don't kill the shared terminal, just remove this client
    // The terminal will be cleaned up when the last client disconnects
  });

  ws.on("error", (error) => {
    console.error("Terminal WebSocket error:", error);
  });
});

// API Routes

// Health check
app.get("/health", (req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

// Execute code in Docker container
app.post("/api/execute", async (req, res) => {
  const { code, language, fileName } = req.body;

  console.log(
    `[execute] request file=${fileName} lang=${language} codeLen=${
      (code || "").length
    }`
  );

  if (!code || !language) {
    return res.status(400).json({ error: "Code and language are required" });
  }

  try {
    const containerId = uuidv4();

    // Determine Docker image based on language
    const imageMap = {
      javascript: "node:20-alpine",
      typescript: "node:20-alpine",
      python: "python:3.11-alpine",
      cpp: "gcc:latest",
      c: "gcc:latest",
    };

    const image = imageMap[language] || "node:20-alpine";

    // Create and start container
    // Build the command to run in the container based on the language.
    // For security/robustness we escape double quotes in the code string before embedding
    // into a shell command (this is a minimal fix; consider using file mounts or
    // stdin to avoid shell quoting issues for production).
    let cmd;
    try {
      if (language === "python") {
        cmd = ["python", "-c", code];
      } else if (language === "javascript" || language === "typescript") {
        cmd = ["node", "-e", code];
      } else if (language === "cpp") {
        const safeCode = ("" + code).replace(/"/g, '\\"');
        cmd = [
          "sh",
          "-c",
          `echo "${safeCode}" > /tmp/code.cpp && g++ /tmp/code.cpp -std=c++17 -O2 -o /tmp/code && /tmp/code`,
        ];
      } else {
        // default: treat as C source
        const safeCode = ("" + code).replace(/"/g, '\\"');
        cmd = [
          "sh",
          "-c",
          `echo "${safeCode}" > /tmp/code.c && gcc /tmp/code.c -o /tmp/code && /tmp/code`,
        ];
      }
    } catch (err) {
      cmd = ["sh", "-c", 'echo "failed to prepare command"; exit 1'];
    }

    const container = await docker.createContainer({
      Image: image,
      Cmd: cmd,
      AttachStdout: true,
      AttachStderr: true,
      Tty: false,
      OpenStdin: false,
    });

    await container.start();
    activeContainers.set(containerId, container);
    console.log(`[execute] started container ${containerId} image=${image}`);

    // Get container output
    const stream = await container.logs({
      follow: false,
      stdout: true,
      stderr: true,
    });

    const output = stream.toString("utf8");
    console.log(
      `[execute] container ${containerId} finished outputLen=${output.length}`
    );

    // Stop and remove container
    await container.stop();
    await container.remove();

    activeContainers.delete(containerId);

    res.json({
      success: true,
      output,
      containerId,
    });
  } catch (error) {
    console.error("Execution error:", error);
    res.status(500).json({
      success: false,
      error: error.message,
      output: error.stderr || error.message,
    });
  }
});

// Simple Ghost Mentor endpoint (heuristic-based suggestion)
app.post("/api/ghost-mentor", (req, res) => {
  try {
    const { code, filePath, errorMessage } = req.body || {};
    const lines = (code || "").split("\n");
    const lineIndex = lines.findIndex((l) => l.includes("print(result)"));
    const lineNumber =
      lineIndex === -1 ? Math.min(3, Math.max(1, lines.length)) : lineIndex + 1;

    const suggestion = {
      range: {
        startLineNumber: lineNumber,
        startColumn: 1,
        endLineNumber: lineNumber,
        endColumn: 200,
      },
      text: "print(add(2, 3))  # ghost mentor: define and use result",
    };

    return res.json(suggestion);
  } catch (err) {
    console.error("ghost mentor failed", err);
    return res.status(500).json({ error: String(err) });
  }
});

// Get list of active containers
app.get("/api/containers", (req, res) => {
  res.json({
    active: Array.from(activeContainers.keys()),
    count: activeContainers.size,
  });
});

// Cleanup endpoint
app.post("/api/cleanup", async (req, res) => {
  try {
    for (const [id, container] of activeContainers.entries()) {
      try {
        await container.stop();
        await container.remove();
      } catch (error) {
        console.error(`Error cleaning up container ${id}:`, error);
      }
    }
    activeContainers.clear();
    res.json({ success: true, message: "All containers cleaned up" });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Ensure snapshot directory exists
const SNAPSHOT_DIR = path.join(YJS_DATA_DIR, "snapshots");
try {
  fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
} catch (err) {
  console.error("Failed to create snapshots dir:", err);
}

// In-memory (ephemeral) snapshots that are cleared on server restart
const ephemeralSnapshots = new Map(); // roomName -> Array<snapshotMeta>

// Store active users
const activeUsers = new Map();

// REST API: Snapshot management
app.post("/api/snapshots", async (req, res) => {
  try {
    const { roomName, label, updateBase64, textContent, timestamp, persist } =
      req.body || {};
    if (!roomName || !updateBase64) {
      return res
        .status(400)
        .json({ error: "roomName and updateBase64 are required" });
    }
    const id = uuidv4();
    const meta = {
      id,
      roomName,
      label: label || `Snapshot ${new Date().toISOString()}`,
      timestamp: timestamp || Date.now(),
      updateBase64,
      textContent: textContent || null,
      persist: !!persist,
    };

    if (persist) {
      // Persist to disk
      const roomDir = path.join(SNAPSHOT_DIR, roomName);
      await fs.promises.mkdir(roomDir, { recursive: true });
      const filePath = path.join(roomDir, `${id}.json`);
      await fs.promises.writeFile(filePath, JSON.stringify(meta, null, 2));
      return res.json({ success: true, snapshot: meta });
    } else {
      // Store in-memory (ephemeral)
      const list = ephemeralSnapshots.get(roomName) || [];
      list.push(meta);
      ephemeralSnapshots.set(roomName, list);
      return res.json({ success: true, snapshot: meta, ephemeral: true });
    }
  } catch (err) {
    console.error("Failed to save snapshot", err);
    return res.status(500).json({ error: String(err) });
  }
});

app.get("/api/snapshots", async (req, res) => {
  try {
    const roomName = String(req.query.roomName || "");
    if (!roomName)
      return res.status(400).json({ error: "roomName query required" });
    const roomDir = path.join(SNAPSHOT_DIR, roomName);
    let diskSnaps = [];
    if (fs.existsSync(roomDir)) {
      const files = await fs.promises.readdir(roomDir);
      const snaps = await Promise.all(
        files.map(async (f) => {
          try {
            const d = JSON.parse(
              await fs.promises.readFile(path.join(roomDir, f), "utf8")
            );
            return d;
          } catch (e) {
            return null;
          }
        })
      );
      diskSnaps = snaps.filter(Boolean);
    }

    const ephemeral = ephemeralSnapshots.get(roomName) || [];

    // Merge ephemeral + disk (ephemeral first by timestamp ordering)
    const merged = [...ephemeral, ...diskSnaps]
      .filter(Boolean)
      .sort((a, b) => a.timestamp - b.timestamp);

    return res.json({ snapshots: merged });
  } catch (err) {
    console.error("Failed to list snapshots", err);
    return res.status(500).json({ error: String(err) });
  }
});

app.get("/api/snapshots/:id", async (req, res) => {
  try {
    const id = req.params.id;
    // naive scan: find file by id across room dirs
    const rooms = await fs.promises.readdir(SNAPSHOT_DIR);
    for (const room of rooms) {
      const candidate = path.join(SNAPSHOT_DIR, room, `${id}.json`);
      if (fs.existsSync(candidate)) {
        const d = JSON.parse(await fs.promises.readFile(candidate, "utf8"));
        return res.json({ snapshot: d });
      }
    }
    return res.status(404).json({ error: "snapshot not found" });
  } catch (err) {
    console.error("Failed to read snapshot", err);
    return res.status(500).json({ error: String(err) });
  }
});

// Color palette for users
const USER_COLORS = [
  "#ff6b6b",
  "#4ecdc4",
  "#45b7d1",
  "#f9ca24",
  "#f0932b",
  "#eb4d4b",
  "#6c5ce7",
  "#a29bfe",
  "#fd79a8",
  "#fdcb6e",
  "#00b894",
  "#00cec9",
  "#0984e3",
  "#6c5ce7",
  "#a29bfe",
];

function getUserColor(userId) {
  const index =
    Array.from(activeUsers.keys()).indexOf(userId) % USER_COLORS.length;
  return USER_COLORS[index];
}

function broadcastUsers() {
  const usersList = Array.from(activeUsers.values());
  console.log(
    `[users] broadcasting ${usersList.length} users: ${usersList
      .map((u) => u.name)
      .join(", ")}`
  );
  io.emit("users:update", usersList);
}

// Socket.IO for real-time file operations
io.on("connection", (socket) => {
  console.log("Client connected:", socket.id);

  // Send current users list immediately to the newly connected client so they see existing users
  try {
    socket.emit("users:update", Array.from(activeUsers.values()));
  } catch (err) {
    console.warn("Failed to send initial users list to new client", err);
  }

  // Handle user join
  socket.on("user:join", (data) => {
    const userColor = getUserColor(socket.id);
    const user = {
      id: socket.id,
      name: data.name || `User-${socket.id.substr(0, 5)}`,
      color: userColor,
      isTeacher: data.isTeacher || false,
      canEdit: data.canEdit !== undefined ? !!data.canEdit : true,
    };
    activeUsers.set(socket.id, user);
    broadcastUsers();
    console.log(`User joined: ${user.name} (${socket.id})`);
  });

  // Handle user update (e.g., teacher status, name)
  socket.on("user:update", (data) => {
    const user = activeUsers.get(socket.id);
    if (user) {
      if (data.name !== undefined && data.name.trim()) {
        user.name = data.name.trim();
      }
      if (data.isTeacher !== undefined) {
        user.isTeacher = data.isTeacher || false;
      }
      if (data.canEdit !== undefined) {
        user.canEdit = !!data.canEdit;
      }
      activeUsers.set(socket.id, user);
      broadcastUsers();
    }
  });

  // Handle scroll updates from teacher
  socket.on("scroll:update", (data) => {
    const user = activeUsers.get(socket.id);
    if (user && user.isTeacher) {
      // Broadcast scroll position to all followers
      socket.broadcast.emit("scroll:sync", {
        scrollTop: data.scrollTop,
        scrollLeft: data.scrollLeft,
        teacherId: socket.id,
      });
    }
  });

  // When teacher opens a file, broadcast to others so their editors navigate
  socket.on("file:open", (data) => {
    const user = activeUsers.get(socket.id);
    if (user && user.isTeacher) {
      socket.broadcast.emit("file:open", {
        name: data.name,
        teacherId: socket.id,
      });
    }
  });

  // Teacher can toggle edit permission for other users
  socket.on("user:toggle-permission", (data) => {
    const requester = activeUsers.get(socket.id);
    if (!requester || !requester.isTeacher) return; // only teacher can toggle

    const targetUser = activeUsers.get(data.userId);
    if (targetUser) {
      targetUser.canEdit = !!data.canEdit;
      activeUsers.set(targetUser.id, targetUser);
      broadcastUsers();
    }
  });

  // Handle follow request
  socket.on("follow:start", (data) => {
    console.log(`User ${socket.id} started following ${data.targetId}`);
    // The scroll syncing is handled via scroll:update events
  });

  socket.on("file:create", (data) => {
    socket.broadcast.emit("file:created", data);
  });

  // Allow a client to request the current users list (in case they missed broadcasts)
  socket.on("users:get", () => {
    try {
      socket.emit("users:update", Array.from(activeUsers.values()));
    } catch (err) {
      console.warn("users:get handler failed", err);
    }
  });

  // Save Yjs encoded state for a room (clients call this to persist) - payload is base64 encoded
  socket.on("yjs:save", async (data) => {
    try {
      const { roomName, updateBase64 } = data || {};
      if (!roomName || !updateBase64) return;
      const room = rooms.get(roomName);
      if (!room) return;
      const decoded = Buffer.from(updateBase64, "base64");
      try {
        Y.applyUpdate(room.ydoc, new Uint8Array(decoded));
      } catch (err) {
        console.error(
          `[YJS][${roomName}] error applying saved update from client`,
          err
        );
        socket.emit("yjs:save:failed", { roomName, error: String(err) });
        return;
      }
      // Persist whole encoded state
      try {
        const encoded = Y.encodeStateAsUpdate(room.ydoc);
        await fs.promises.writeFile(room.persistedPath, Buffer.from(encoded));
        // replace history with a single prefixed snapshot for efficient replay
        room.updates = [
          Buffer.concat([Buffer.from([0]), Buffer.from(encoded)]),
        ];
        console.log(
          `[YJS][${roomName}] client-saved persisted state size=${encoded.length}`
        );
        socket.emit("yjs:save:ok", { roomName });
      } catch (err) {
        console.error(`[YJS][${roomName}] failed to persist saved state`, err);
        socket.emit("yjs:save:failed", { roomName, error: String(err) });
      }
    } catch (err) {
      console.error("yjs:save handler error", err);
    }
  });

  // Client requests the persisted Yjs state (base64)
  socket.on("yjs:get", async (data) => {
    try {
      const { roomName } = data || {};
      if (!roomName) return;
      const room = rooms.get(roomName);
      if (!room) return;
      try {
        if (fs.existsSync(room.persistedPath)) {
          const buf = await fs.promises.readFile(room.persistedPath);
          const base64 = Buffer.from(buf).toString("base64");
          socket.emit("yjs:state", { roomName, updateBase64: base64 });
        } else {
          socket.emit("yjs:state", { roomName, updateBase64: null });
        }
      } catch (err) {
        console.error(`[YJS][${roomName}] failed to read persisted state`, err);
        socket.emit("yjs:state", {
          roomName,
          updateBase64: null,
          error: String(err),
        });
      }
    } catch (err) {
      console.error("yjs:get handler error", err);
    }
  });

  socket.on("file:delete", (data) => {
    socket.broadcast.emit("file:deleted", data);
  });

  socket.on("file:rename", (data) => {
    socket.broadcast.emit("file:renamed", data);
  });

  socket.on("disconnect", () => {
    console.log("Client disconnected:", socket.id);
    activeUsers.delete(socket.id);
    broadcastUsers();
  });
});

const PORT = process.env.PORT || 3002;

httpServer.listen(PORT, () => {
  console.log(`Backend server running on http://localhost:${PORT}`);
  console.log(`Yjs WebSocket server running on ws://localhost:1234`);
  console.log(`Terminal WebSocket server running on ws://localhost:3001`);
});

// Graceful shutdown
process.on("SIGTERM", async () => {
  console.log("SIGTERM received, shutting down gracefully...");

  // Cleanup containers
  for (const [id, container] of activeContainers.entries()) {
    try {
      await container.stop();
      await container.remove();
    } catch (error) {
      console.error(`Error cleaning up container ${id}:`, error);
    }
  }

  // Cleanup terminals
  for (const [id, ptyProcess] of activeTerminals.entries()) {
    ptyProcess.kill();
  }

  process.exit(0);
});
