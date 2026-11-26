import { api } from './api.js';

export type McpAccess = 'metadata' | 'recordings';
/** Local server entry for the control preset reuses the recording-access name. */
export type McpAccessPreset = McpAccess | 'control';

export type McpConnectionStatus = {
  available: boolean;
  can_install: boolean;
  mcp_url: string;
  server_names: Record<McpAccess, string>;
  remote_applications?: { id: string; name: string; group_id: string; scopes: string[] }[];
  /** The group the signed-in user belongs to, when they have one. */
  own_group_id?: string | null;
  /**
   * How far this deployment reaches. `local` and `intranet` cannot serve a
   * vendor-hosted agent, which calls the server from the internet.
   */
  deployment?: { reach: 'local' | 'intranet' | 'public'; host: string; secure: boolean; base_url: string; profile: string };
};

export function readMcpConnectionStatus(signal: AbortSignal): Promise<McpConnectionStatus> {
  return api<McpConnectionStatus>('/open-platform/mcp-quick-connect', { signal });
}
