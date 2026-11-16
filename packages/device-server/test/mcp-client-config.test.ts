import assert from 'node:assert/strict';
import test from 'node:test';
import { clientConfiguration, mcpServerName, remoteClientConfiguration } from '../src/mcp-client-config.js';

test('MCP connection names distinguish addresses and access levels in one client', () => {
  const first = new URL('https://recorder-east.example/mcp');
  const second = new URL('https://recorder-west.example/mcp');
  const firstName = mcpServerName(first, 'recordings');
  const secondName = mcpServerName(second, 'recordings');
  assert.equal(firstName, mcpServerName(new URL('https://RECORDER-EAST.example:443/mcp'), 'recordings'));
  const names = [
    firstName, secondName, mcpServerName(first, 'metadata'),
    mcpServerName(new URL('http://127.0.0.1:8790/mcp'), 'recordings'),
    mcpServerName(new URL('http://127.0.0.1:8791/mcp'), 'recordings'),
    mcpServerName(new URL('https://recorder-east.example/other/mcp'), 'recordings'),
  ];
  assert.equal(new Set(names).size, names.length);
  for (const name of names) assert.match(name, /^[a-z0-9_]+$/);

  const scopes = ['recordings:read', 'recordings:download_link:create'];
  const firstConfig = remoteClientConfiguration('workbuddy', first.href, scopes, firstName);
  const secondConfig = remoteClientConfiguration('workbuddy', second.href, scopes, secondName);
  const entries = { ...JSON.parse(firstConfig.configuration).mcpServers, ...JSON.parse(secondConfig.configuration).mcpServers };
  assert.deepEqual(entries, { [firstName]: { type: 'http', url: first.href }, [secondName]: { type: 'http', url: second.href } });
});
test('OpenClaw uses its native mcp.servers schema and preserves dash-prefixed arguments', () => {
 const entry={command:'/node path/node',args:['/path/runner.js','stdio','--credential-ref',"/private/user's credential.token"]};
 const value=clientConfiguration('openclaw',entry);
 assert.deepEqual(JSON.parse(value.configuration).mcp.servers.voicecan_elio,{command:entry.command,args:entry.args,enabled:true});
 assert.equal(JSON.parse(value.configuration).mcp.servers.voicecan_elio.transport, undefined);
 assert.ok(value.install_command?.includes("'--arg=--credential-ref'"));
 assert.ok(value.install_command?.includes("'--command' '/node path/node'"));
 assert.equal(value.verify_command,"'openclaw' 'mcp' 'doctor' 'voicecan_elio' '--probe'");
 assert.equal(clientConfiguration('claude',entry).install_command,null);
 assert.ok(clientConfiguration('codex',entry,'voicecan_elio_recordings').configuration.startsWith('[mcp_servers.voicecan_elio_recordings]'));
});
test('remote Codex and OpenClaw use HTTP OAuth with explicit scopes', () => {
 const scopes=['devices:read','recordings:read','events:read'];
 const openclaw=remoteClientConfiguration('openclaw','https://device.example.com/mcp',scopes);
 const saved=JSON.parse(openclaw.configuration).mcp.servers.voicecan;
 assert.equal(saved.transport,'streamable-http');
 assert.equal(saved.auth,'oauth');
 assert.equal(saved.oauth.scope,scopes.join(' '));
 assert.match(openclaw.install_command??'',/--transport' 'streamable-http'/);
 assert.doesNotMatch(openclaw.install_command??'',/--command/);
 const codex=remoteClientConfiguration('codex','https://device.example.com/mcp',scopes,'voicecan_recordings');
 assert.match(codex.configuration,/^\[mcp_servers\.voicecan_recordings\]/);
 assert.match(codex.configuration,/scopes = \["devices:read","recordings:read","events:read"\]/);
 assert.doesNotMatch(codex.configuration,/oauth_resource/);
 assert.match(codex.login_command??'',/'codex' 'mcp' 'login' 'voicecan_recordings' '--scopes' 'devices:read,recordings:read,events:read'/);
 assert.equal(codex.install_command,null);
});

test('Claude Code generates a CLI setup distinct from Claude Desktop and pins remote scopes', () => {
  const entry = { command: '/path with space/node', args: ['runner.js', '--credential-ref', '/path/ref.token'] };
  const local = clientConfiguration('claude_code', entry);
  assert.match(local.install_command ?? '', /'claude' 'mcp' 'add'.*'stdio'.*'--' '\/path with space\/node'/);
  const scopes = ['recordings:read', 'recordings:download_link:create'];
  const remote = remoteClientConfiguration('claude_code', 'https://device.example.com/mcp', scopes);
  assert.deepEqual(JSON.parse(remote.configuration).mcpServers.voicecan.oauth, { scopes: scopes.join(' ') });
});
