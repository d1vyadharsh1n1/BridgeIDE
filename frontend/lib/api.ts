import { config } from '@/config/constants'

const API_BASE_URL = config.apiUrl;

export async function executeCode(code: string, language: string, fileName: string) {
  const response = await fetch(`${API_BASE_URL}/api/execute`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ code, language, fileName }),
  });

  if (!response.ok) {
    throw new Error(`Execution failed: ${response.statusText}`);
  }

  return response.json();
}

export async function getActiveContainers() {
  const response = await fetch(`${API_BASE_URL}/api/containers`);
  return response.json();
}

export async function cleanupContainers() {
  const response = await fetch(`${API_BASE_URL}/api/cleanup`, {
    method: 'POST',
  });
  return response.json();
}

