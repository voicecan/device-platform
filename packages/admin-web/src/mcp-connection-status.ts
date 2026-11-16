import { api } from './api.js';

export type McpAccess = 'metadata' | 'recordings';

export type McpConnectionStatus = {
  available: boolean;
  can_install: boolean;
  mcp_url: string;
  server_names: Record<McpAccess, string>;
};

export function readMcpConnectionStatus(signal: AbortSignal): Promise<McpConnectionStatus> {
  return api<McpConnectionStatus>('/open-platform/mcp-quick-connect', { signal });
}
