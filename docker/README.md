# Docker Setup

This directory contains Docker configurations for the BridgeIDE execution environment.

## Prerequisites

- Docker Desktop installed and running
- Docker Compose (usually included with Docker Desktop)

## Setup

1. Build the Docker images (optional - using official images by default):
```bash
docker build -t bridgeide-node -f Dockerfile.node .
docker build -t bridgeide-python -f Dockerfile.python .
docker build -t bridgeide-cpp -f Dockerfile.cpp .
```

2. Start supporting services (Redis, PostgreSQL):
```bash
docker-compose up -d
```

## Usage

The backend server will automatically pull and use the required Docker images when executing code:
- `node:20-alpine` for JavaScript/TypeScript
- `python:3.11-alpine` for Python
- `gcc:latest` for C/C++

## Notes

- Containers are created on-demand and cleaned up after execution
- Each execution runs in an isolated container for security
- Containers are automatically stopped and removed after code execution completes

