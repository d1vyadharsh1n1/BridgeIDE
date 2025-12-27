// Configuration constants for BridgeIDE
// Update these URLs when deploying to production

export const config = {
  // Backend API URL (for code execution and file operations)
  apiUrl: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002',
  
  // Hocuspocus WebSocket URL (for collaborative editing)
  hocuspocusWsUrl: process.env.NEXT_PUBLIC_HOCUSPOCUS_WS_URL || 'ws://localhost:1234',
  
  // Terminal WebSocket URL (for shared terminal)
  terminalWsUrl: process.env.NEXT_PUBLIC_TERMINAL_WS_URL || 'ws://localhost:3001',
  
  // Socket.IO URL (for user presence and file sync)
  socketUrl: process.env.NEXT_PUBLIC_SOCKET_URL || 'http://localhost:3002',
}

// Helper to convert HTTP URL to WebSocket URL
export function getWsUrl(httpUrl: string): string {
  if (httpUrl.startsWith('https://')) {
    return httpUrl.replace('https://', 'wss://')
  }
  if (httpUrl.startsWith('http://')) {
    return httpUrl.replace('http://', 'ws://')
  }
  return httpUrl
}

