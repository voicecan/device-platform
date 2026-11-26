import { createHash } from 'node:crypto';
import type { McpEntry } from './mcp-local-install.js';
// Personal agents first (the ones the setup page lists one per row), third-party
// clients behind "Other tools". `claude` (Claude Desktop) stays accepted for
// existing installs, but the page now offers Claude Code and Claude Duet.
export const quickMcpClients = ['codex', 'dots', 'claude_code', 'claude_duet', 'muse', 'grok', 'deepseek_harness', 'workbuddy', 'qwen_work', 'hermes', 'openclaw', 'generic', 'claude'] as const;
export type QuickMcpClient = typeof quickMcpClients[number];
const quote = (value: string): string => "'" + value.replaceAll("'", "'\\''") + "'";

/** Derive a stable client entry name from the canonical MCP endpoint and access level. */
export function mcpServerName(endpoint: URL, access: 'metadata' | 'recordings'): string {
  const hostname = endpoint.hostname.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
  const label = local && endpoint.port ? endpoint.port : hostname.slice(0, 8) || 'server';
  const addressId = createHash('sha256').update(endpoint.href).digest('hex').slice(0, 12);
  return `voicecan_${label}_${addressId}${access === 'recordings' ? '_audio' : ''}`;
}

/** The entry contains a local credential file reference, never the credential itself. */
export function clientConfiguration(client: QuickMcpClient, entry: McpEntry, name = 'voicecan_elio') {
  if (client === 'deepseek_harness') {
    const serverName = name.slice(0, 32);
    const configuration = [
      `- id: ${JSON.stringify(`mcp-${serverName}`)}`,
      '  name: "@deepseek-ai/dsh-mcp-client"',
      '  config:',
      `    serverName: ${JSON.stringify(serverName)}`,
      '    transport: stdio',
      `    command: ${JSON.stringify(entry.command)}`,
      `    args: ${JSON.stringify(entry.args)}`,
    ].join('\n') + '\n';
    return { configuration, install_command: null, verify_command: null, server_name: serverName };
  }
  // Hermes keeps MCP servers in ~/.hermes/config.yaml under `mcp_servers`, as
  // YAML; `hermes mcp add` writes the same entry and `hermes mcp test` probes it
  // (exit 0 connected, 1 failed, 3 not configured).
  if (client === 'hermes') {
    const yamlList = (values: readonly string[]) => '[' + values.map((value) => JSON.stringify(value)).join(', ') + ']';
    const configuration = [
      'mcp_servers:',
      `  ${name}:`,
      `    command: ${JSON.stringify(entry.command)}`,
      `    args: ${yamlList(entry.args)}`,
    ].join('\n') + '\n';
    return {
      configuration,
      install_command: ['hermes', 'mcp', 'add', name, '--command', entry.command, '--args', ...entry.args].map(quote).join(' '),
      verify_command: ['hermes', 'mcp', 'test', name].map(quote).join(' '),
      server_name: name,
    };
  }
  // OpenClaw stdio servers are command plus args. `openclaw mcp add` does not
  // write transport, and some released validators reject transport: "stdio".
  const openclawServer = { command: entry.command, args: entry.args, enabled: true };
  const configuration = client === 'codex'
    ? `[mcp_servers.${name}]\ncommand = ${JSON.stringify(entry.command)}\nargs = ${JSON.stringify(entry.args)}\n`
    : JSON.stringify(client === 'openclaw' ? { mcp: { servers: { [name]: openclawServer } } } : { mcpServers: { [name]: entry } }, null, 2);
  const command = client === 'codex' ? ['codex', 'mcp', 'add', name, '--', entry.command, ...entry.args]
    : client === 'claude_code' ? ['claude', 'mcp', 'add', '--scope', 'user', '--transport', 'stdio', name, '--', entry.command, ...entry.args]
    : client === 'openclaw' ? ['openclaw', 'mcp', 'add', name, '--command', entry.command, ...entry.args.map((arg) => `--arg=${arg}`)] : null;
  return { configuration, install_command: command?.map(quote).join(' ') ?? null,
    verify_command: client === 'openclaw' ? ['openclaw', 'mcp', 'doctor', name, '--probe'].map(quote).join(' ') : null,
    server_name: name };
}

/** Remote HTTP instructions. Scopes are explicit so clients do not request every advertised permission. */
export function remoteClientConfiguration(client: Exclude<QuickMcpClient, 'deepseek_harness'>, url: string, scopes: readonly string[], name = 'voicecan') {
  const scopeList = scopes.join(' ');
  if (client === 'codex') {
    return {
      configuration: `[mcp_servers.${name}]\nurl = ${JSON.stringify(url)}\nscopes = ${JSON.stringify([...scopes])}\n`,
      install_command: null,
      login_command: ['codex', 'mcp', 'login', name, '--scopes', scopes.join(',')].map(quote).join(' '),
      verify_command: null,
      server_name: name,
    };
  }
  if (client === 'openclaw') {
    const install = ['openclaw', 'mcp', 'add', name, '--url', url, '--transport', 'streamable-http', '--auth', 'oauth', '--oauth-scope', scopeList];
    return {
      configuration: JSON.stringify({ mcp: { servers: { [name]: { url, transport: 'streamable-http', auth: 'oauth', enabled: true, oauth: { scope: scopeList } } } } }, null, 2),
      install_command: install.map(quote).join(' '),
      login_command: ['openclaw', 'mcp', 'login', name].map(quote).join(' '),
      verify_command: ['openclaw', 'mcp', 'doctor', name, '--probe'].map(quote).join(' '),
      server_name: name,
    };
  }
  if (client === 'claude_duet' || client === 'dots') {
    // Both are configured in the product UI by pasting the server address
    // (Claude: Customize → Connectors; ChatGPT: Settings → Connectors → custom
    // MCP app). There is no configuration file to generate.
    return { configuration: url, install_command: null, login_command: null, verify_command: null, server_name: name };
  }
  if (client === 'hermes') {
    // Remote HTTP servers use `url`; Hermes runs the OAuth flow itself when the
    // server asks for it, so no headers are written here.
    return {
      configuration: `mcp_servers:\n  ${name}:\n    url: ${JSON.stringify(url)}\n`,
      install_command: null,
      login_command: null,
      verify_command: ['hermes', 'mcp', 'test', name].map(quote).join(' '),
      server_name: name,
    };
  }
  if (client === 'claude_code') {
    const entry = { type: 'http', url, oauth: { scopes: scopeList } };
    return {
      configuration: JSON.stringify({ mcpServers: { [name]: entry } }, null, 2),
      install_command: ['claude', 'mcp', 'add-json', '--scope', 'user', name, JSON.stringify(entry)].map(quote).join(' '),
      login_command: null,
      verify_command: null,
      server_name: name,
    };
  }
  return {
    configuration: JSON.stringify({ mcpServers: { [name]: { type: 'http', url } } }, null, 2),
    install_command: null,
    login_command: null,
    verify_command: null,
    server_name: name,
  };
}
