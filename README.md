# {BridgeIDE;} - Collaborative IDE

A unified, cloud-native workspace that synchronizes the Editor, Execution Environment, and Human Interaction into a single, low-latency stream.

## Features

- **Multiplayer Text Editor**: Real-time synchronized code editing using Yjs CRDTs
- **Instant Docker Sandboxes**: Execute code (Node.js, Python, C++) in isolated containers
- **Shared Terminal**: Collaborative terminal with synchronized output
- **File Tree System**: Real-time file management with shared sidebar

## Tech Stack

- **Frontend**: Next.js, Monaco Editor, Tailwind CSS
- **Real-time Sync**: Yjs, Hocuspocus (WebSockets)
- **Execution**: Docker, node-pty (Shared Terminal)
- **Communication**: LiveKit (Audio/Video)
- **AI/Data**: OpenAI API, PostgreSQL, Redis

## Getting Started

1. Install dependencies:
```bash
npm run install:all
```

2. Start development servers:
```bash
npm run dev
```

3. Open [http://localhost:3000](http://localhost:3000)

## Project Structure

```
BridgeIDE/
├── frontend/          # Next.js application
├── backend/           # Node.js server with WebSocket
└── docker/            # Docker configurations
```

