import { GROUP_VIEWER_SCOPES, isGroupViewer } from '@voicecan/access-control';
import { bodyOf, parseJsonArray, requiredString, stringArray } from './request-fields.js';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { API_VERSION, OPEN_PLATFORM_PERMISSIONS, OPEN_PLATFORM_PERMISSION_TEMPLATES } from '@voicecan/contracts';
import { AccessDeniedError, type AccessContext } from '@voicecan/access-control';
import type { ServerConfig } from './config.js';
import type { Database } from './database.js';
import { consentCopy, consentLocale, permissionCopy } from './oauth-consent-copy.js';
import { opaqueToken, tokenHash } from './security.js';
import { OpenPlatformError, resolveOAuthPrincipalPermissions, type OpenPlatformService } from './open-platform.js';

type Row = Record<string, unknown>;
type ResolveAccess = (request: FastifyRequest, mutation?: boolean) => Promise<AccessContext>;
type Audit = (request: FastifyRequest, context: AccessContext, action: string, resourceType: string, resourceId?: string, groupId?: string, reason?: string) => Promise<void>;

type Dependencies = { app: FastifyInstance; db: Database; config: ServerConfig; service: OpenPlatformService; resolveAccess: ResolveAccess; audit: Audit };

function id(prefix: string): string { return `${prefix}_${randomUUID()}`; }
function now(): string { return new Date().toISOString(); }
function plus(milliseconds: number): string { return new Date(Date.now() + milliseconds).toISOString(); }
function success<T>(reply: FastifyReply, data: T, status = 200): FastifyReply { return reply.code(status).send({ success: true, code: '', message: 'success', data, request_id: reply.request.id }); }
function validRedirectUri(value: string, allowIntranetHttp = false): string {
  let url: URL; try { url = new URL(value); } catch { throw new OpenPlatformError(400, 'INVALID_REDIRECT_URI', 'redirect_uri must be absolute'); }
  const loopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname);
  if (url.hash || url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && (loopback || allowIntranetHttp)))) throw new OpenPlatformError(400, 'INVALID_REDIRECT_URI', 'redirect_uri must use HTTPS, loopback HTTP, or the intranet deployment profile and cannot contain credentials or a fragment');
  return url.href;
}
function scopeList(value: string): string[] { return [...new Set(value.split(/\s+/).filter(Boolean))]; }
/** The part of `requested` this application actually grants; empty when none. */
function grantedScopeSubset(requested: readonly string[], allowed: readonly string[]): string[] {
  const catalog = new Set<string>(OPEN_PLATFORM_PERMISSIONS.map((item) => item.code)); const maximum = new Set(allowed);
  return [...new Set(requested.filter((scope) => catalog.has(scope) && maximum.has(scope)))];
}

function validScopeSubset(requested: readonly string[], allowed: readonly string[]): string[] {
  const catalog = new Set<string>(OPEN_PLATFORM_PERMISSIONS.map((item) => item.code)); const maximum = new Set(allowed);
  if (requested.length === 0 || requested.some((scope) => !catalog.has(scope) || !maximum.has(scope))) throw new OpenPlatformError(400, 'INVALID_SCOPE', 'Requested scope is not allowed');
  return [...new Set(requested)];
}
function sha256Base64Url(value: string): string { return createHash('sha256').update(value).digest('base64url'); }
function constantEqual(left: string, right: string): boolean { const a = Buffer.from(left); const b = Buffer.from(right); return a.length === b.length && timingSafeEqual(a, b); }
function escapeHtml(value: string): string { return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;'); }

class DynamicClientRegistrationError extends Error {
  constructor(readonly status: number, readonly code: 'invalid_redirect_uri' | 'invalid_client_metadata', message: string) { super(message); }
}

function dcrString(body: Row, key: string, maximum: number): string | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) throw new DynamicClientRegistrationError(400, 'invalid_client_metadata', `${key} is invalid`);
  return value.trim();
}

function dcrStringArray(body: Row, key: string, fallback: readonly string[]): string[] {
  const value = body[key];
  if (value === undefined) return [...fallback];
  if (!Array.isArray(value) || value.length === 0 || value.length > 10 || value.some((item) => typeof item !== 'string' || !item.trim())) throw new DynamicClientRegistrationError(400, 'invalid_client_metadata', `${key} must be a non-empty string array`);
  return [...new Set((value as string[]).map((item) => item.trim()))];
}

function dcrRedirectUri(value: string, allowIntranetHttp = false): string {
  try { return validRedirectUri(value, allowIntranetHttp); }
  catch (error) { throw new DynamicClientRegistrationError(400, 'invalid_redirect_uri', error instanceof Error ? error.message : 'redirect_uri is invalid'); }
}

const MCP_TOOLS = [
  { name: 'voicecan.devices.list', scope: 'devices:read', description: 'List authorized Voicecan device metadata.', readOnlyHint: true, destructiveHint: false, inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'voicecan.devices.get', scope: 'devices:read', description: 'Get one authorized Voicecan device.', readOnlyHint: true, destructiveHint: false, inputSchema: { type: 'object', properties: { device_id: { type: 'string' } }, required: ['device_id'], additionalProperties: false } },
  { name: 'voicecan.devices.get_capabilities', scope: 'devices:read', description: 'Get the reviewed public capability manifest for one device.', readOnlyHint: true, destructiveHint: false, inputSchema: { type: 'object', properties: { device_id: { type: 'string' } }, required: ['device_id'], additionalProperties: false } },
  { name: 'voicecan.devices.sync', scope: 'devices:sync', description: 'Request an idempotent reviewed synchronization.', readOnlyHint: false, destructiveHint: false, inputSchema: { type: 'object', properties: { device_id: { type: 'string' }, idempotency_key: { type: 'string' }, reason: { type: 'string' } }, required: ['device_id', 'idempotency_key', 'reason'], additionalProperties: false } },
  { name: 'voicecan.commands.get', scope: 'commands:read', description: 'Get synchronization command state.', readOnlyHint: true, destructiveHint: false, inputSchema: { type: 'object', properties: { command_id: { type: 'string' } }, required: ['command_id'], additionalProperties: false } },
  { name: 'voicecan.recordings.search', scope: 'recordings:read', description: 'Search recording metadata. Recording bytes and URLs are never included.', readOnlyHint: true, destructiveHint: false, inputSchema: { type: 'object', properties: { device_id: { type: 'string' }, status: { type: 'string' }, attribute: { type: 'integer' }, from: { type: 'string' }, to: { type: 'string' }, search: { type: 'string' }, cursor: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 50 } }, additionalProperties: false } },
  { name: 'voicecan.recordings.get', scope: 'recordings:read', description: 'Get recording metadata without recording bytes or a download URL.', readOnlyHint: true, destructiveHint: false, inputSchema: { type: 'object', properties: { recording_id: { type: 'string' } }, required: ['recording_id'], additionalProperties: false } },
  { name: 'voicecan.recordings.create_download_link', scope: 'recordings:download_link:create', description: 'Create a sensitive, short-lived external download URL after user confirmation.', readOnlyHint: false, destructiveHint: false, inputSchema: { type: 'object', properties: { recording_id: { type: 'string' }, ttl_seconds: { type: 'integer', minimum: 60, maximum: 900 }, idempotency_key: { type: 'string' }, reason: { type: 'string' } }, required: ['recording_id', 'idempotency_key', 'reason'], additionalProperties: false } },
  { name: 'voicecan.recordings.revoke_download_link', scope: 'recordings:download_link:revoke', description: 'Revoke a download grant created by this Application.', readOnlyHint: false, destructiveHint: true, inputSchema: { type: 'object', properties: { grant_id: { type: 'string' }, reason: { type: 'string' } }, required: ['grant_id', 'reason'], additionalProperties: false } },
  { name: 'voicecan.events.list', scope: 'events:read', description: 'List authorized event metadata.', readOnlyHint: true, destructiveHint: false, inputSchema: { type: 'object', properties: { cursor: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 50 }, event_type: { type: 'string' }, device_id: { type: 'string' }, from: { type: 'string', format: 'date-time' }, to: { type: 'string', format: 'date-time' } }, additionalProperties: false } },
] as const;

function toolsFor(context: AccessContext) {
  return MCP_TOOLS.filter((tool) => context.scopes.has(tool.scope)).map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema, annotations: { title: tool.name, readOnlyHint: tool.readOnlyHint, destructiveHint: tool.destructiveHint, idempotentHint: !tool.readOnlyHint, openWorldHint: tool.name.includes('download_link') } }));
}

async function callTool(service: OpenPlatformService, context: AccessContext, name: string, args: Row): Promise<unknown> {
  const tool = MCP_TOOLS.find((candidate) => candidate.name === name); if (!tool || !context.scopes.has(tool.scope)) throw new AccessDeniedError();
  if (name === 'voicecan.devices.list') return service.listDevices(context);
  if (name === 'voicecan.devices.get') return service.getDevice(context, requiredString(args, 'device_id', 100));
  if (name === 'voicecan.devices.get_capabilities') return service.getDeviceCapabilities(context, requiredString(args, 'device_id', 100));
  if (name === 'voicecan.devices.sync') { requiredString(args, 'reason', 256); return service.syncDevice(context, requiredString(args, 'device_id', 100), requiredString(args, 'idempotency_key', 200)); }
  if (name === 'voicecan.commands.get') return service.getCommand(context, requiredString(args, 'command_id', 100));
  if (name === 'voicecan.recordings.search') return service.listRecordings(context, { ...args, limit: Math.min(Number(args.limit ?? 20), 50) });
  if (name === 'voicecan.recordings.get') return service.getRecording(context, requiredString(args, 'recording_id', 100));
  if (name === 'voicecan.recordings.create_download_link') { requiredString(args, 'reason', 256); return service.createDownloadLink(context, requiredString(args, 'recording_id', 100), { ...(args.ttl_seconds === undefined ? {} : { ttlSeconds: Number(args.ttl_seconds) }), purpose: 'download', idempotencyKey: requiredString(args, 'idempotency_key', 200) }); }
  if (name === 'voicecan.recordings.revoke_download_link') { requiredString(args, 'reason', 256); return service.revokeDownloadLink(context, requiredString(args, 'grant_id', 120)); }
  if (name === 'voicecan.events.list') return service.listEvents(context, { ...args, limit: Math.min(Number(args.limit ?? 20), 50) });
  throw new OpenPlatformError(404, 'MCP_TOOL_NOT_FOUND', 'Tool not found');
}

function jsonRpcResult(idValue: unknown, result: unknown): Row { return { jsonrpc: '2.0', id: idValue, result }; }
function jsonRpcError(idValue: unknown, code: number, message: string, data?: unknown): Row { return { jsonrpc: '2.0', id: idValue ?? null, error: { code, message, ...(data === undefined ? {} : { data }) } }; }

const MODERN_MCP_VERSION = '2026-07-28';
const LEGACY_MCP_VERSION = '2025-11-25';
const SUPPORTED_MCP_VERSIONS = [MODERN_MCP_VERSION, LEGACY_MCP_VERSION] as const;

function decodedMcpHeader(value: string): string | null {
  if (!value.startsWith('=?base64?') || !value.endsWith('?=')) return /^[\x20-\x7e]+$/.test(value) && value.trim() === value ? value : null;
  const encoded = value.slice(9, -2); if (!encoded || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
  try { return Buffer.from(encoded, 'base64').toString('utf8'); } catch { return null; }
}

function validateModernHttpRequest(request: FastifyRequest, body: Row, params: Row): Row | null {
  const rpcId = body.id; const meta = params._meta;
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return jsonRpcError(rpcId, -32600, 'Modern MCP request metadata is required');
  const metadata = meta as Row; const requestedVersion = metadata['io.modelcontextprotocol/protocolVersion'];
  if (requestedVersion !== MODERN_MCP_VERSION) return jsonRpcError(rpcId, -32022, 'Unsupported protocol version', { supported: [...SUPPORTED_MCP_VERSIONS], requested: requestedVersion ?? null });
  if (request.headers['mcp-protocol-version'] !== requestedVersion) return jsonRpcError(rpcId, -32020, 'Header mismatch: MCP-Protocol-Version does not match request metadata');
  if (request.headers['mcp-method'] !== body.method) return jsonRpcError(rpcId, -32020, 'Header mismatch: Mcp-Method does not match the request method');
  const capabilities = metadata['io.modelcontextprotocol/clientCapabilities']; const clientInfo = metadata['io.modelcontextprotocol/clientInfo'];
  if (!capabilities || typeof capabilities !== 'object' || Array.isArray(capabilities) || !clientInfo || typeof clientInfo !== 'object' || Array.isArray(clientInfo)) return jsonRpcError(rpcId, -32600, 'Client capabilities and identity are required');
  const namedValue = body.method === 'tools/call' ? params.name : body.method === 'resources/read' ? params.uri : undefined;
  if (namedValue !== undefined) {
    const header = request.headers['mcp-name']; const decoded = typeof header === 'string' ? decodedMcpHeader(header) : null;
    if (typeof namedValue !== 'string' || decoded !== namedValue) return jsonRpcError(rpcId, -32020, 'Header mismatch: Mcp-Name does not match the request body');
  }
  return null;
}

function completed(modern: boolean, value: Row): Row { return modern ? { resultType: 'complete', ...value } : value; }

export function registerOAuthMcpRoutes(dependencies: Dependencies): void {
  const { app, db, config, service, resolveAccess, audit } = dependencies; const resource = new URL('/mcp', config.publicBaseUrl).href;
  // A rejected authorization is the hardest part of a client setup to diagnose:
  // the browser only shows a page, so record what the client actually sent.
  const describeAuthorizationRequest = (input: Row): Record<string, unknown> => {
    const scopes = typeof input.scope === 'string' ? input.scope.split(/\s+/).filter(Boolean) : [];
    return {
      client_id: typeof input.client_id === 'string' ? input.client_id : null,
      redirect_uri: typeof input.redirect_uri === 'string' ? input.redirect_uri : null,
      response_type: typeof input.response_type === 'string' ? input.response_type : null,
      code_challenge_method: typeof input.code_challenge_method === 'string' ? input.code_challenge_method : null,
      has_code_challenge: typeof input.code_challenge === 'string' && input.code_challenge.length > 0,
      resource: typeof input.resource === 'string' ? input.resource : null,
      resource_expected: resource,
      scopes,
      missing: ['client_id', 'redirect_uri', 'response_type', 'code_challenge_method', 'code_challenge']
        .filter((field) => typeof input[field] !== 'string' || !String(input[field]).trim()),
      state_present: typeof input.state === 'string' && input.state.length > 0,
    };
  }; const issuer = new URL('/', config.publicBaseUrl).href.replace(/\/$/, '');
  const allowIntranetHttp = config.deploymentProfile === 'intranet';
  if (!app.hasContentTypeParser('application/x-www-form-urlencoded')) app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_request, body, done) => done(null, body));

  const protectedMetadata = { resource, authorization_servers: [issuer], scopes_supported: OPEN_PLATFORM_PERMISSIONS.map((permission) => permission.code), bearer_methods_supported: ['header'], resource_documentation: new URL('/docs/mcp-server', config.publicBaseUrl).href };
  app.get('/.well-known/oauth-protected-resource', async (_request, reply) => reply.send(protectedMetadata));
  app.get('/.well-known/oauth-protected-resource/mcp', async (_request, reply) => reply.send(protectedMetadata));
  app.get('/.well-known/oauth-authorization-server', async (_request, reply) => reply.send({ issuer, authorization_endpoint: `${issuer}/oauth/authorize`, token_endpoint: `${issuer}/oauth/token`, registration_endpoint: `${issuer}/oauth/register`, revocation_endpoint: `${issuer}/oauth/revoke`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], scopes_supported: protectedMetadata.scopes_supported, token_endpoint_auth_methods_supported: ['none'], authorization_response_iss_parameter_supported: true }));

  app.post('/oauth/register', async (request, reply) => {
    const noStore = () => reply.header('cache-control', 'no-store').header('pragma', 'no-cache');
    try {
      if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body)) throw new DynamicClientRegistrationError(400, 'invalid_client_metadata', 'A JSON client metadata document is required');
      const body = request.body as Row;
      const redirects = dcrStringArray(body, 'redirect_uris', []).map((value) => dcrRedirectUri(value, allowIntranetHttp));
      if (redirects.length === 0) throw new DynamicClientRegistrationError(400, 'invalid_redirect_uri', 'redirect_uris is required');
      const tokenMethod = body.token_endpoint_auth_method === undefined ? 'none' : dcrString(body, 'token_endpoint_auth_method', 64);
      if (tokenMethod !== 'none') throw new DynamicClientRegistrationError(400, 'invalid_client_metadata', 'Only public clients using token_endpoint_auth_method none are supported');
      const grantTypes = dcrStringArray(body, 'grant_types', ['authorization_code', 'refresh_token']);
      if (!grantTypes.includes('authorization_code') || grantTypes.some((item) => !['authorization_code', 'refresh_token'].includes(item))) throw new DynamicClientRegistrationError(400, 'invalid_client_metadata', 'grant_types must contain authorization_code and may contain refresh_token');
      const responseTypes = dcrStringArray(body, 'response_types', ['code']);
      if (responseTypes.length !== 1 || responseTypes[0] !== 'code') throw new DynamicClientRegistrationError(400, 'invalid_client_metadata', 'Only the code response type is supported');
      const applicationType = body.application_type === undefined ? undefined : dcrString(body, 'application_type', 32);
      if (applicationType !== undefined && !['native', 'web'].includes(applicationType)) throw new DynamicClientRegistrationError(400, 'invalid_client_metadata', 'application_type must be native or web');
      const clientName = dcrString(body, 'client_name', 120) ?? 'Dynamic MCP client';
      const requestedScope = body.scope === undefined ? [...OPEN_PLATFORM_PERMISSION_TEMPLATES.metadata_reader] : scopeList(dcrString(body, 'scope', 1000)!);
      const scopes = validScopeSubset(requestedScope, protectedMetadata.scopes_supported);
      const metadata = { redirect_uris: redirects, token_endpoint_auth_method: 'none', grant_types: grantTypes, response_types: responseTypes, client_name: clientName, scope: scopes.join(' '), ...(applicationType ? { application_type: applicationType } : {}) };
      const timestamp = now(); const source = tokenHash(request.ip, config.groupTokenPepper).slice(0, 32); const requestHash = createHash('sha256').update(JSON.stringify(metadata)).digest('hex');
      await db.run('DELETE FROM oauth_dynamic_clients WHERE expires_at<=?', [timestamp]);
      const existing = await db.get<Row>('SELECT * FROM oauth_dynamic_clients WHERE source_hash=? AND request_hash=? AND expires_at>? ORDER BY created_at DESC LIMIT 1', [source, requestHash, timestamp]);
      if (existing) return noStore().code(201).send({ ...JSON.parse(String(existing.client_metadata_json)) as Row, client_id: existing.id, client_id_issued_at: Math.floor(new Date(String(existing.created_at)).getTime() / 1000) });
      const recent = await db.get<{ total: number | string }>('SELECT COUNT(*) AS total FROM oauth_dynamic_clients WHERE source_hash=? AND created_at>=?', [source, new Date(Date.now() - 60 * 60_000).toISOString()]);
      if (Number(recent?.total ?? 0) >= 10) throw new DynamicClientRegistrationError(429, 'invalid_client_metadata', 'Dynamic client registration rate limit exceeded');
      const clientId = id('mcp_dynamic');
      await db.run('INSERT INTO oauth_dynamic_clients(id,name,redirect_uris_json,scopes_json,client_metadata_json,source_hash,request_hash,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?)', [clientId, clientName, JSON.stringify(redirects), JSON.stringify(scopes), JSON.stringify(metadata), source, requestHash, timestamp, plus(60 * 60_000)]);
      return noStore().code(201).send({ ...metadata, client_id: clientId, client_id_issued_at: Math.floor(new Date(timestamp).getTime() / 1000) });
    } catch (error) {
      if (error instanceof DynamicClientRegistrationError) { if (error.status === 429) reply.header('retry-after', '3600'); return noStore().code(error.status).send({ error: error.code, error_description: error.message }); }
      if (error instanceof OpenPlatformError) return noStore().code(400).send({ error: 'invalid_client_metadata', error_description: error.message });
      throw error;
    }
  });

  app.get('/api/v1/open-platform/applications/:id/oauth-clients', async (request, reply) => { const context = await resolveAccess(request); const applicationId = String((request.params as Row).id); await service.requireApplicationAccess(context, applicationId, 'viewer'); const rows = await db.all<Row>('SELECT id,application_id,group_id,name,redirect_uris_json,scopes_json,registration_type,status,created_by,created_at,updated_at FROM oauth_clients WHERE application_id=? ORDER BY created_at DESC', [applicationId]); return success(reply, rows.map((row) => ({ ...row, redirect_uris: parseJsonArray(row.redirect_uris_json), scopes: parseJsonArray(row.scopes_json), redirect_uris_json: undefined, scopes_json: undefined }))); });
  app.get('/api/v1/open-platform/oauth-clients', async (request, reply) => { const context = await resolveAccess(request); if (context.actorType !== 'user' || (!context.isSystemAdmin && !context.isGroupAdmin && !isGroupViewer(context))) throw new AccessDeniedError(); const rows = context.isSystemAdmin ? await db.all<Row>('SELECT * FROM oauth_clients ORDER BY created_at DESC') : await db.all<Row>('SELECT * FROM oauth_clients WHERE group_id=? ORDER BY created_at DESC', [context.groupId]); return success(reply, rows.map((row) => ({ ...row, redirect_uris: parseJsonArray(row.redirect_uris_json), scopes: parseJsonArray(row.scopes_json), redirect_uris_json: undefined, scopes_json: undefined }))); });
  app.post('/api/v1/open-platform/applications/:id/oauth-clients', async (request, reply) => {
    const context = await resolveAccess(request, true); const applicationId = String((request.params as Row).id); const viewer = isGroupViewer(context); const application = await service.requireApplicationAccess(context, applicationId, viewer ? 'viewer' : 'owner'); if (!parseJsonArray(application.channels_json).includes('mcp_remote')) throw new OpenPlatformError(409, 'MCP_REMOTE_DISABLED', 'Enable the mcp_remote Application channel first'); const body = bodyOf(request); const redirects = stringArray(body, 'redirect_uris').map((value) => validRedirectUri(value, allowIntranetHttp)); const applicationScopes = (await db.all<{ permission: string }>('SELECT permission FROM application_permission_grants WHERE application_id=?', [applicationId])).map((item) => item.permission); const allowedScopes = viewer ? applicationScopes.filter((scope) => GROUP_VIEWER_SCOPES.has(scope)) : applicationScopes; const scopes = validScopeSubset(stringArray(body, 'scopes'), allowedScopes); const clientId = id('mcp_client'); const timestamp = now();
    await db.run('INSERT INTO oauth_clients(id,application_id,group_id,name,redirect_uris_json,scopes_json,status,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)', [clientId, applicationId, application.group_id, requiredString(body, 'name', 120), JSON.stringify(redirects), JSON.stringify(scopes), 'active', context.actorId, timestamp, timestamp]); await audit(request, context, 'open_platform.oauth_client_created', 'oauth_client', clientId, String(application.group_id), requiredString(body, 'reason', 256)); return success(reply, { id: clientId, application_id: applicationId, redirect_uris: redirects, scopes, status: 'active', token_endpoint_auth_method: 'none', pkce_required: true }, 201);
  });
  app.patch('/api/v1/open-platform/applications/:id/oauth-clients/:clientId', async (request, reply) => {
    const context = await resolveAccess(request, true); const params = request.params as Row; const applicationId = String(params.id); const application = await service.requireApplicationAccess(context, applicationId, 'owner'); const current = await db.get<Row>('SELECT * FROM oauth_clients WHERE id=? AND application_id=?', [params.clientId, applicationId]); if (!current) throw new AccessDeniedError(); const body = bodyOf(request); const redirects = body.redirect_uris === undefined ? parseJsonArray(current.redirect_uris_json) : stringArray(body, 'redirect_uris').map((value) => validRedirectUri(value, allowIntranetHttp)); const appScopes = (await db.all<{ permission: string }>('SELECT permission FROM application_permission_grants WHERE application_id=?', [applicationId])).map((item) => item.permission); const scopes = body.scopes === undefined ? parseJsonArray(current.scopes_json) : validScopeSubset(stringArray(body, 'scopes'), appScopes); const status = body.status === undefined ? String(current.status) : requiredString(body, 'status', 32); if (!['active', 'suspended', 'revoked'].includes(status)) throw new OpenPlatformError(400, 'INVALID_STATUS', 'status is invalid'); await db.run('UPDATE oauth_clients SET name=?,redirect_uris_json=?,scopes_json=?,status=?,updated_at=? WHERE id=?', [body.name === undefined ? current.name : requiredString(body, 'name', 120), JSON.stringify(redirects), JSON.stringify(scopes), status, now(), params.clientId]); if (status !== 'active') await db.run('UPDATE oauth_access_tokens SET revoked_at=COALESCE(revoked_at,?) WHERE client_id=?', [now(), params.clientId]); await audit(request, context, 'open_platform.oauth_client_updated', 'oauth_client', String(params.clientId), String(application.group_id), requiredString(body, 'reason', 256)); return success(reply, { id: params.clientId, redirect_uris: redirects, scopes, status });
  });
  app.delete('/api/v1/open-platform/applications/:id/oauth-clients/:clientId', async (request, reply) => { const context = await resolveAccess(request, true); const params = request.params as Row; const application = await service.requireApplicationAccess(context, String(params.id), 'owner'); const timestamp = now(); const changed = await db.run("UPDATE oauth_clients SET status='revoked',updated_at=? WHERE id=? AND application_id=?", [timestamp, params.clientId, params.id]); if (changed.changes !== 1) throw new AccessDeniedError(); await db.run('UPDATE oauth_access_tokens SET revoked_at=COALESCE(revoked_at,?) WHERE client_id=?', [timestamp, params.clientId]); await audit(request, context, 'open_platform.oauth_client_revoked', 'oauth_client', String(params.clientId), String(application.group_id), requiredString(bodyOf(request), 'reason', 256)); return success(reply, { id: params.clientId, status: 'revoked' }); });

  async function validateAuthorization(input: Row, context: AccessContext) {
    const clientId = requiredString(input, 'client_id', 120);
    const bound = await db.get<Row>("SELECT c.*,a.name AS application_name,a.status AS application_status,a.channels_json AS application_channels_json FROM oauth_clients c JOIN open_platform_applications a ON a.id=c.application_id WHERE c.id=? AND c.status='active'", [clientId]);
    const dynamic = bound ? null : await db.get<Row>('SELECT * FROM oauth_dynamic_clients WHERE id=? AND expires_at>?', [clientId, now()]);
    const client = bound ?? dynamic;
    if (!client) throw new OpenPlatformError(400, 'INVALID_CLIENT', 'OAuth client is invalid or its registration expired');
    const redirectUri = validRedirectUri(requiredString(input, 'redirect_uri', 2000), allowIntranetHttp);
    if (!parseJsonArray(client.redirect_uris_json).includes(redirectUri)) throw new OpenPlatformError(400, 'INVALID_REDIRECT_URI', 'redirect_uri is not registered');
    if (requiredString(input, 'response_type', 20) !== 'code') throw new OpenPlatformError(400, 'UNSUPPORTED_RESPONSE_TYPE', 'Only authorization code is supported');
    if (requiredString(input, 'code_challenge_method', 20) !== 'S256') throw new OpenPlatformError(400, 'INVALID_CODE_CHALLENGE', 'S256 PKCE is required');
    const challenge = requiredString(input, 'code_challenge', 128);
    if (!/^[A-Za-z0-9_-]{43}$/.test(challenge)) throw new OpenPlatformError(400, 'INVALID_CODE_CHALLENGE', 'code_challenge is invalid');
    // RFC 8707 keeps `resource` optional; when a client omits it the audience is
    // this server's MCP endpoint. `scope` is optional too: fall back to the
    // scopes the client registered with.
    const audience = input.resource === undefined ? resource : requiredString(input, 'resource', 2000);
    if (audience !== resource) throw new OpenPlatformError(400, 'INVALID_TARGET', 'OAuth resource audience is invalid');
    const requestedScopes = scopeList(input.scope === undefined ? parseJsonArray(client.scopes_json).join(' ') : requiredString(input, 'scope', 1000));
    // A client may ask for more than it registered (and more than one application
    // grants); the code carries the intersection instead of failing outright.
    const registeredScopes = grantedScopeSubset(requestedScopes, parseJsonArray(client.scopes_json));
    if (!registeredScopes.length) throw new OpenPlatformError(400, 'INVALID_SCOPE', 'The client is not registered for any requested scope');
    if (bound) {
      if (bound.application_status !== 'active' || !parseJsonArray(bound.application_channels_json).includes('mcp_remote')) throw new OpenPlatformError(400, 'INVALID_CLIENT', 'OAuth client is invalid');
      await service.requireApplicationPrincipal(context, String(bound.application_id), 'viewer');
      const principal = await resolveOAuthPrincipalPermissions(db, context.actorId, String(bound.application_id));
      if (!principal) throw new AccessDeniedError();
      // A restricted viewer asking for writes is refused (no silent downgrade);
      // an administrator gets the part that the application actually grants.
      const scopes = principal.role === 'viewer'
        ? validScopeSubset(registeredScopes, [...principal.scopes])
        : grantedScopeSubset(registeredScopes, [...principal.scopes]);
      if (!scopes.length) throw new OpenPlatformError(400, 'INVALID_SCOPE', 'This application grants none of the requested scopes');
      return { client: bound, clientId, redirectUri, challenge, scopes, requested: requestedScopes, dynamic: false, applications: [{ id: String(bound.application_id), name: String(bound.application_name), group_id: String(bound.group_id), scopes }], state: typeof input.state === 'string' ? input.state : '' };
    }
    const applications = (await service.listRemoteMcpApplications(context))
      .map((application) => ({ ...application, scopes: grantedScopeSubset(registeredScopes, application.scopes) }))
      .filter((application) => application.scopes.length > 0);
    if (applications.length === 0) throw new OpenPlatformError(400, 'INVALID_SCOPE', 'No accessible MCP-enabled Application allows all requested scopes');
    // The client may ask for more than one application grants; approve the part
    // that is actually available and show exactly that on the consent page.
    return { client: dynamic!, clientId, redirectUri, challenge, scopes: applications[0]!.scopes, requested: requestedScopes, dynamic: true, applications, state: typeof input.state === 'string' ? input.state : '' };
  }

  /**
   * A client that already holds a live grant for the same application and scopes
   * does not need the consent screen again: re-running the flow should complete
   * silently so an agent is not asked to approve every step.
   */
  async function rememberedGrant(clientId: string, applicationId: string, scopes: readonly string[]): Promise<boolean> {
    const rows = await db.all<Row>('SELECT scopes_json FROM oauth_access_tokens WHERE client_id=? AND application_id=? AND revoked_at IS NULL AND refresh_expires_at>?', [clientId, applicationId, now()]);
    return rows.some((row) => scopes.every((scope) => parseJsonArray(row.scopes_json).includes(scope)));
  }

  // A browser navigation gets a readable page; an API caller keeps the JSON
  // envelope. Rendering it here (instead of in an onSend hook) keeps Fastify from
  // trying to send the response twice.
  const authorizationFailurePage = (request: FastifyRequest, reply: FastifyReply, error: unknown): FastifyReply => {
    const locale = consentLocale(request.cookies.voicecan_locale, request.headers['accept-language']);
    const copy = consentCopy[locale];
    const code = String((error as { code?: unknown })?.code ?? 'INTERNAL_ERROR');
    const missingApplication = code === 'INVALID_SCOPE';
    const requested = String((request.query as Row | undefined)?.scope ?? '').split(/\s+/).filter(Boolean);
    const scopes = requested.length
      ? `<ul class="permission-list">${requested.map((scope) => `<li><code>${escapeHtml(scope)}</code></li>`).join('')}</ul>`
      : '';
    const detail = missingApplication ? `<p class="lead">${escapeHtml(copy.requestedPermissions)}</p>${scopes}` : '';
    const reason = escapeHtml(missingApplication ? copy.noApplication : copy.failed);
    const label = escapeHtml(missingApplication ? copy.createApplication : copy.back);
    const html = `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${copy.remote} · Voicecan</title><link rel="stylesheet" href="/oauth/consent.css?v=20261111-1"></head><body><main class="shell"><section class="consent-card"><h1>${copy.remote}</h1>${detail}<p class="lead">${reason}</p><p class="hint"><code>${escapeHtml(code)}</code></p><p><a href="/admin?view=open-platform">${label}</a></p></section></main></body></html>`;
    const status = Number((error as { statusCode?: unknown })?.statusCode ?? 400);
    return reply.code(Number.isInteger(status) && status >= 400 && status < 600 ? status : 400).header('cache-control', 'no-store').header('content-language', locale).type('text/html; charset=utf-8').send(html);
  };

  app.get('/oauth/authorize', async (request, reply) => {
    let context: AccessContext;
    try { context = await resolveAccess(request); }
    catch (error) {
      if ((error as { code?: unknown }).code !== 'UNAUTHENTICATED') throw error;
      const returnRequest = Buffer.from(request.raw.url ?? request.url).toString('base64url');
      return reply.header('cache-control', 'no-store').redirect(`/admin?oauth_return=${encodeURIComponent(returnRequest)}`);
    }
    let validated: Awaited<ReturnType<typeof validateAuthorization>>;
    try { validated = await validateAuthorization(request.query as Row, context); }
    catch (error) {
      const code = (error as { code?: unknown }).code ?? 'INTERNAL_ERROR';
      const message = error instanceof Error ? error.message : String(error);
      request.log.warn({ event: 'oauth.authorize_rejected', code, message, request: describeAuthorizationRequest(request.query as Row) }, 'oauth authorization rejected');
      if (!request.headers.accept?.includes('text/html')) throw error;
      return authorizationFailurePage(request, reply, error);
    }
    // Re-running the same flow for a client that already holds a grant covering
    // these scopes completes silently: an agent must not be asked to approve every
    // step. `prompt=consent` forces the screen; `prompt=none` never shows it.
    const prompt = String((request.query as Row).prompt ?? '');
    const candidate = validated.dynamic ? validated.applications[0] : validated.applications[0];
    if (candidate && prompt !== 'consent' && await rememberedGrant(validated.clientId, candidate.id, validated.scopes)) {
      request.log.info({ event: 'oauth.authorize_remembered', client_id: validated.clientId, application_id: candidate.id, scopes: validated.scopes }, 'oauth consent remembered');
      return issueAuthorizationCode(request, reply, context, validated, { id: candidate.id, group_id: candidate.group_id, scopes: candidate.scopes }, validated.scopes, 'redirect');
    }
    if (prompt === 'none') {
      const deny = new URL(validated.redirectUri); deny.searchParams.set('iss', issuer); deny.searchParams.set('error', 'consent_required'); if (validated.state) deny.searchParams.set('state', validated.state);
      reply.header('cache-control', 'no-store'); return reply.redirect(deny.href);
    }
    const locale = consentLocale(request.cookies.voicecan_locale, request.headers['accept-language']);
    const copy = consentCopy[locale];
    const packed = Buffer.from(JSON.stringify(request.query)).toString('base64url');
    const clientName = escapeHtml(String(validated.client.name));
    const applicationName = (application: { id: string; name: string }): string => {
      const name = locale === 'zh-CN' && application.id === 'app_demo_showcase' && application.name === 'Demo integrations (sample configuration)'
        ? '演示集成（示例配置）'
        : application.name;
      return escapeHtml(name);
    };
    const partialGrant = validated.requested.length > validated.scopes.length
      ? `<div class="notice notice-warning"><span aria-hidden="true">!</span><div><p>${escapeHtml(copy.partial)}</p></div></div>`
      : '';
    const permissionItems = validated.scopes.map((scope) =>
      `<li class="permission-item"><span class="permission-icon" aria-hidden="true">✓</span><span><code>${escapeHtml(scope)}</code><small>${escapeHtml(permissionCopy(locale, scope))}</small></span></li>`
    ).join('');
    const redirectUrl = new URL(validated.redirectUri);
    const applicationField = validated.dynamic
      ? `<div class="notice notice-warning"><span aria-hidden="true">!</span><div><strong>${copy.dynamic}</strong><p>${copy.dynamicHint}</p></div></div>
        <label class="field" for="oauth-application"><span>${copy.application}</span><select id="oauth-application">${validated.applications.map((application) => `<option value="${escapeHtml(application.id)}">${applicationName(application)}</option>`).join('')}</select><small>${copy.applicationHint}</small></label>`
      : `<div class="application-card"><span class="application-mark" aria-hidden="true">A</span><div><small>${copy.application}</small><strong>${applicationName(validated.applications[0]!)}</strong></div></div>`;
    reply.header('cache-control', 'no-store').header('content-language', locale).type('text/html; charset=utf-8');
    return reply.send(`<!doctype html>
      <html lang="${locale}">
      <head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light">
        <title>${copy.titlePrefix}${clientName} · Voicecan</title><link rel="stylesheet" href="/oauth/consent.css?v=20261111-1">
      </head>
      <body><main class="shell">
        <header class="brand"><span class="brand-mark" aria-hidden="true"><span></span><span></span><span></span></span><span>Voicecan</span><small>${copy.product}</small>
          <select id="oauth-language" class="consent-locale" aria-label="${copy.language}">
            <option value="en" lang="en"${locale === 'en' ? ' selected' : ''}>English</option>
            <option value="zh-CN" lang="zh-CN"${locale === 'zh-CN' ? ' selected' : ''}>中文</option>
          </select>
        </header>
        <section class="consent-card">
          <div class="client-icon" aria-hidden="true">MCP</div><p class="eyebrow">${copy.remote}</p>
          <h1>${copy.headingPrefix}<span>${clientName}</span>${copy.headingSuffix}</h1><p class="lead">${copy.lead}</p>
          ${applicationField}
          <section class="permission-section"><div class="section-title"><h2>${copy.permissions}</h2><span>${validated.scopes.length}</span></div><ul>${permissionItems}</ul></section>
          <div class="redirect-note"><span aria-hidden="true">↗</span><p>${copy.redirect} <strong>${escapeHtml(redirectUrl.host)}</strong><small>${redirectUrl.protocol === 'https:' ? copy.https : copy.local}</small></p></div>
          ${partialGrant}
          <div id="oauth-consent" class="actions" data-request="${packed}" data-expired="${escapeHtml(copy.expired)}" data-failed="${escapeHtml(copy.failed)}" data-scope-denied="${escapeHtml(copy.scopeDenied)}" data-invalid-redirect="${escapeHtml(copy.invalidRedirect)}">
            <button class="button button-secondary" data-action="deny" type="button">${copy.cancel}</button>
            <button class="button button-primary" data-action="approve" type="button"><span>${copy.approve}</span><span aria-hidden="true">→</span></button>
          </div>
          <p id="oauth-status" class="status" role="status" aria-live="polite"></p>
        </section>
        <footer>${copy.footer}</footer>
      </main><script src="/oauth/consent.js?v=20261111-1" defer></script></body></html>`);
  });
  app.get('/oauth/consent.css', async (_request, reply) => reply.type('text/css; charset=utf-8').header('cache-control', 'public, max-age=3600').send(`:root{font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#162033;background:#f4f7fb;font-synthesis:none}*{box-sizing:border-box}body{min-height:100vh;margin:0;background:radial-gradient(circle at 50% -20%,#dff4f2 0,transparent 42%),linear-gradient(180deg,#f8fafc,#eef3f8);display:grid;place-items:center;padding:32px 18px}.shell{width:min(100%,600px)}.brand{display:flex;align-items:center;justify-content:center;gap:10px;margin-bottom:22px;color:#10233a;font-size:18px;font-weight:750;letter-spacing:-.02em}.brand .consent-locale{font:inherit;font-size:13px;color:inherit;background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:5px 8px}.brand small{padding-left:10px;border-left:1px solid #cbd5e1;color:#64748b;font-size:12px;font-weight:600;letter-spacing:.04em;text-transform:uppercase}.brand-mark{width:29px;height:29px;border-radius:9px;background:#0f766e;display:flex;align-items:flex-end;justify-content:center;gap:2px;padding:7px;box-shadow:0 5px 14px #0f766e38}.brand-mark span{display:block;width:3px;border-radius:3px;background:#fff}.brand-mark span:nth-child(1){height:8px}.brand-mark span:nth-child(2){height:15px}.brand-mark span:nth-child(3){height:11px}.consent-card{position:relative;overflow:hidden;background:#fff;border:1px solid #dbe4ed;border-radius:22px;padding:36px;box-shadow:0 24px 70px #27445c1a,0 2px 8px #27445c0d}.consent-card:before{content:"";position:absolute;inset:0 0 auto;height:4px;background:linear-gradient(90deg,#0f766e,#38bdf8)}.client-icon{width:54px;height:54px;margin:0 auto 18px;border-radius:16px;background:#e8f7f4;border:1px solid #b9e2dc;color:#0f766e;display:grid;place-items:center;font-size:12px;font-weight:800;letter-spacing:.08em}.eyebrow{text-align:center;margin:0 0 8px;color:#0f766e;font-size:12px;font-weight:750;letter-spacing:.12em;text-transform:uppercase}h1{max-width:470px;margin:0 auto;color:#10233a;text-align:center;font-size:28px;line-height:1.22;letter-spacing:-.035em}h1 span{color:#0f766e}.lead{margin:10px 0 28px;text-align:center;color:#64748b;font-size:14px}.notice{display:flex;gap:12px;margin-bottom:18px;padding:14px 16px;border-radius:12px}.notice>span{flex:0 0 22px;width:22px;height:22px;border-radius:50%;display:grid;place-items:center;font-weight:800}.notice strong{display:block;font-size:13px}.notice p{margin:3px 0 0;font-size:12px;line-height:1.5}.notice-warning{color:#854d0e;background:#fffbeb;border:1px solid #fde68a}.notice-warning>span{color:#fff;background:#d97706}.field{display:block;margin-bottom:24px}.field>span{display:block;margin-bottom:7px;font-size:13px;font-weight:700}.field select{width:100%;height:46px;padding:0 40px 0 13px;border:1px solid #cbd5e1;border-radius:10px;color:#172033;background:#fff;font:inherit;font-size:14px;outline:none}.field select:focus{border-color:#0f766e;box-shadow:0 0 0 3px #0f766e1c}.field small{display:block;margin-top:7px;color:#64748b;font-size:11px;line-height:1.45}.application-card{display:flex;align-items:center;gap:12px;margin-bottom:24px;padding:13px 15px;border:1px solid #dbe4ed;border-radius:12px;background:#f8fafc}.application-mark{width:34px;height:34px;flex:0 0 34px;border-radius:9px;background:#dff4f2;color:#0f766e;display:grid;place-items:center;font-weight:800}.application-card small,.application-card strong{display:block}.application-card small{margin-bottom:2px;color:#64748b;font-size:11px}.application-card strong{font-size:14px}.permission-section{border:1px solid #dbe4ed;border-radius:14px;overflow:hidden}.section-title{display:flex;align-items:center;justify-content:space-between;padding:13px 16px;background:#f8fafc;border-bottom:1px solid #e5ebf1}.section-title h2{margin:0;font-size:13px}.section-title span{min-width:24px;height:24px;padding:0 7px;border-radius:12px;background:#e2e8f0;color:#475569;display:grid;place-items:center;font-size:11px;font-weight:700}.permission-section ul{list-style:none;margin:0;padding:0}.permission-item{display:flex;align-items:flex-start;gap:11px;padding:13px 16px}.permission-item+.permission-item{border-top:1px solid #edf1f5}.permission-icon{width:20px;height:20px;flex:0 0 20px;margin-top:1px;border-radius:50%;background:#dcfce7;color:#15803d;display:grid;place-items:center;font-size:11px;font-weight:900}.permission-item code{display:block;color:#1e293b;background:none;font:600 12px ui-monospace,SFMono-Regular,Menlo,monospace}.permission-item small{display:block;margin-top:3px;color:#64748b;font-size:11px}.redirect-note{display:flex;gap:11px;align-items:flex-start;margin:18px 0 24px;padding:13px 15px;border-radius:12px;background:#f1f5f9;color:#475569}.redirect-note>span{font-weight:800;color:#0f766e}.redirect-note p{margin:0;font-size:12px;line-height:1.4}.redirect-note strong,.redirect-note small{display:block}.redirect-note strong{color:#1e293b;font-size:13px}.redirect-note small{margin-top:2px}.actions{display:grid;grid-template-columns:1fr 1.55fr;gap:11px}.button{height:46px;border-radius:11px;font-family:inherit;font-size:13px;font-weight:700;cursor:pointer;transition:transform .15s,box-shadow .15s,background .15s}.button:hover:not(:disabled){transform:translateY(-1px)}.button:disabled{opacity:.55;cursor:wait}.button-secondary{border:1px solid #cbd5e1;background:#fff;color:#475569}.button-secondary:hover:not(:disabled){background:#f8fafc}.button-primary{border:1px solid #0f766e;background:#0f766e;color:#fff;display:flex;align-items:center;justify-content:center;gap:10px;box-shadow:0 7px 18px #0f766e30}.button-primary:hover:not(:disabled){background:#0b655e;box-shadow:0 9px 22px #0f766e3d}.status{display:none;margin:14px 0 0;padding:10px 12px;border-radius:9px;background:#fef2f2;color:#b91c1c;font-size:12px;text-align:center}.status:not(:empty){display:block}footer{margin-top:16px;color:#7c8a9b;text-align:center;font-size:11px}@media(max-width:520px){body{padding:16px 12px}.consent-card{padding:28px 20px;border-radius:18px}h1{font-size:23px}.actions{grid-template-columns:1fr}.button-primary{grid-row:1}.button-secondary{grid-row:2}.brand small{display:none}}`));
  app.get('/oauth/consent.js', async (_request, reply) => reply.type('text/javascript; charset=utf-8').header('cache-control', 'no-store').send(`(() => {
    const root = document.getElementById('oauth-consent');
    const status = document.getElementById('oauth-status');
    const application = document.getElementById('oauth-application');
    const language = document.getElementById('oauth-language');
    if (!root || !status) return;
    language?.addEventListener('change', () => {
      const locale = language.value === 'zh-CN' ? 'zh-CN' : 'en';
      try { localStorage.setItem('voicecan.locale', locale); } catch { /* Storage may be blocked. */ }
      document.cookie = 'voicecan_locale=' + locale + '; Path=/; SameSite=Lax; Max-Age=31536000' + (location.protocol === 'https:' ? '; Secure' : '');
      location.reload();
    });
    const buttons = [...root.querySelectorAll('button')];
    for (const button of buttons) button.addEventListener('click', async () => {
      for (const item of buttons) item.disabled = true;
      if (language) language.disabled = true;
      status.textContent = '';
      let errorCopy = root.dataset.failed;
      try {
        const csrfResponse = await fetch('/api/v1/auth/csrf', { headers: { accept: 'application/json' } });
        const csrf = await csrfResponse.json();
        if (csrfResponse.status === 401) errorCopy = root.dataset.expired;
        if (!csrfResponse.ok || !csrf.data?.csrf_token) throw new Error('CSRF_FAILED');
        const response = await fetch('/oauth/authorize', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-csrf-token': csrf.data.csrf_token },
          body: JSON.stringify({ request: root.dataset.request, approved: button.dataset.action === 'approve', ...(application ? { application_id: application.value } : {}) })
        });
        const payload = await response.json();
        if (response.status === 401 || payload.code === 'CSRF_FAILED') errorCopy = root.dataset.expired;
        else if (payload.code === 'INVALID_SCOPE') errorCopy = root.dataset.scopeDenied;
        if (!response.ok) throw new Error('AUTHORIZATION_FAILED');
        const redirectUri = payload.data?.redirect_uri ?? payload.redirect_uri;
        if (typeof redirectUri !== 'string' || !redirectUri) {
          errorCopy = root.dataset.invalidRedirect;
          throw new Error('REDIRECT_URI_MISSING');
        }
        location.assign(redirectUri);
      } catch {
        status.textContent = errorCopy || '';
        for (const item of buttons) item.disabled = false;
        if (language) language.disabled = false;
      }
    });
  })();`));
  app.post('/oauth/authorize', async (request, reply) => {
    const context = await resolveAccess(request, true); const outer = bodyOf(request); let input: Row; try { input = JSON.parse(Buffer.from(requiredString(outer, 'request', 20_000), 'base64url').toString()) as Row; } catch { throw new OpenPlatformError(400, 'INVALID_AUTHORIZATION_REQUEST', 'Authorization request is invalid'); }
    let validated: Awaited<ReturnType<typeof validateAuthorization>>;
    try { validated = await validateAuthorization(input, context); }
    catch (error) {
      const code = (error as { code?: unknown }).code ?? 'INTERNAL_ERROR';
      request.log.warn({ event: 'oauth.authorize_rejected', stage: 'consent', code, message: error instanceof Error ? error.message : String(error), request: describeAuthorizationRequest(input) }, 'oauth consent rejected');
      throw error;
    } const redirect = new URL(validated.redirectUri); redirect.searchParams.set('iss', issuer); if (outer.approved !== true) { redirect.searchParams.set('error', 'access_denied'); if (validated.state) redirect.searchParams.set('state', validated.state); return success(reply, { redirect_uri: redirect.href }); }
    const application = validated.dynamic ? validated.applications.find((item) => item.id === requiredString(outer, 'application_id', 120)) : validated.applications[0];
    if (!application) throw new OpenPlatformError(400, 'INVALID_APPLICATION', 'Selected Application is not eligible for this authorization');
    // A dynamic client may ask for more than the chosen application grants; the
    // code carries the intersection. A bound client was already checked strictly
    // against the operator's own permissions, so its scopes stay as validated.
    const grantedScopes = validated.dynamic ? grantedScopeSubset(validated.requested, application.scopes) : validated.scopes;
    if (grantedScopes.length === 0) throw new OpenPlatformError(400, 'INVALID_SCOPE', 'The selected application grants none of the requested scopes');
    return issueAuthorizationCode(request, reply, context, validated, application, grantedScopes);
  });

  async function issueAuthorizationCode(request: FastifyRequest, reply: FastifyReply, context: AccessContext, validated: Awaited<ReturnType<typeof validateAuthorization>>, application: { id: string; group_id: string; scopes: readonly string[] }, grantedScopes: string[], mode: 'json' | 'redirect' = 'json') {
    const redirect = new URL(validated.redirectUri); redirect.searchParams.set('iss', issuer);
    const rawCode = `vcd_code_${opaqueToken()}`; const codeId = id('oauth_code'); const timestamp = now();
    const statements = [] as Array<{ sql: string; params?: unknown[]; expectChanges?: number }>;
    if (validated.dynamic) statements.push(
      { sql: 'INSERT INTO oauth_clients(id,application_id,group_id,name,redirect_uris_json,scopes_json,registration_type,client_metadata_json,status,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', params: [validated.clientId, application.id, application.group_id, validated.client.name, validated.client.redirect_uris_json, JSON.stringify(grantedScopes), 'dynamic', validated.client.client_metadata_json, 'active', context.actorId, timestamp, timestamp] },
      { sql: 'DELETE FROM oauth_dynamic_clients WHERE id=? AND expires_at>?', params: [validated.clientId, timestamp], expectChanges: 1 },
    );
    statements.push({ sql: 'INSERT INTO oauth_authorization_codes(id,code_hash,client_id,application_id,user_id,redirect_uri,scopes_json,code_challenge,resource,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)', params: [codeId, tokenHash(rawCode, config.groupTokenPepper), validated.clientId, application.id, context.actorId, validated.redirectUri, JSON.stringify(grantedScopes), validated.challenge, resource, plus(5 * 60_000), timestamp] });
    await db.batch(statements); await audit(request, context, 'open_platform.oauth_consent_granted', 'oauth_authorization_code', codeId, application.group_id); redirect.searchParams.set('code', rawCode); if (validated.state) redirect.searchParams.set('state', validated.state); reply.header('cache-control', 'no-store'); return mode === 'redirect' ? reply.redirect(redirect.href) : success(reply, { redirect_uri: redirect.href });
  }

  async function issueTokens(input: { clientId: string; applicationId: string; groupId: string; userId: string; scopes: string[]; familyId?: string }) {
    const access = `vcd_oauth_${opaqueToken()}`; const refresh = `vcd_refresh_${opaqueToken()}`; const tokenId = id('oauth_token'); const familyId = input.familyId ?? id('oauth_family'); const timestamp = now(); const expiresAt = plus(config.oauthAccessTokenTtlSeconds * 1_000); const refreshExpiresAt = plus(config.oauthRefreshTokenTtlSeconds * 1_000); await db.run('INSERT INTO oauth_access_tokens(id,access_token_hash,refresh_token_hash,refresh_family_id,client_id,application_id,group_id,user_id,scopes_json,resource,expires_at,refresh_expires_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)', [tokenId, tokenHash(access, config.groupTokenPepper), tokenHash(refresh, config.groupTokenPepper), familyId, input.clientId, input.applicationId, input.groupId, input.userId, JSON.stringify(input.scopes), resource, expiresAt, refreshExpiresAt, timestamp]); return { tokenId, access, refresh, expiresAt, refreshExpiresAt, familyId };
  }
  app.post('/oauth/token', async (request, reply) => {
    const body = bodyOf(request, { form: true }); const grantType = requiredString(body, 'grant_type', 64); const clientId = requiredString(body, 'client_id', 120); if ((body.resource === undefined ? resource : requiredString(body, 'resource', 2000)) !== resource) throw new OpenPlatformError(400, 'INVALID_TARGET', 'OAuth resource audience is invalid');
    if (grantType === 'authorization_code') {
      const rawCode = requiredString(body, 'code', 500); const redirectUri = validRedirectUri(requiredString(body, 'redirect_uri', 2000), allowIntranetHttp); const verifier = requiredString(body, 'code_verifier', 256); if (verifier.length < 43 || verifier.length > 128) throw new OpenPlatformError(400, 'INVALID_GRANT', 'code_verifier is invalid'); const code = await db.get<Row>("SELECT c.*,o.group_id,o.status AS client_status,a.status AS application_status FROM oauth_authorization_codes c JOIN oauth_clients o ON o.id=c.client_id JOIN open_platform_applications a ON a.id=c.application_id WHERE c.code_hash=?", [tokenHash(rawCode, config.groupTokenPepper)]); if (!code || code.client_id !== clientId || code.redirect_uri !== redirectUri || code.consumed_at || String(code.expires_at) <= now() || code.resource !== resource || code.client_status !== 'active' || code.application_status !== 'active' || !constantEqual(String(code.code_challenge), sha256Base64Url(verifier))) throw new OpenPlatformError(400, 'INVALID_GRANT', 'Authorization code is invalid'); const codeScopes = parseJsonArray(code.scopes_json); const principal = await resolveOAuthPrincipalPermissions(db, String(code.user_id), String(code.application_id)); if (!principal || codeScopes.some((scope) => !principal.scopes.has(scope))) throw new OpenPlatformError(400, 'INVALID_GRANT', 'Authorization code is invalid'); const consumedAt = now(); const consumed = await db.run('UPDATE oauth_authorization_codes SET consumed_at=? WHERE id=? AND consumed_at IS NULL AND expires_at>?', [consumedAt, code.id, consumedAt]); if (consumed.changes !== 1) throw new OpenPlatformError(400, 'INVALID_GRANT', 'Authorization code is invalid'); const issued = await issueTokens({ clientId, applicationId: String(code.application_id), groupId: String(code.group_id), userId: String(code.user_id), scopes: codeScopes }); reply.header('cache-control', 'no-store'); return reply.send({ access_token: issued.access, token_type: 'Bearer', expires_in: config.oauthAccessTokenTtlSeconds, refresh_token: issued.refresh, scope: codeScopes.join(' '), resource });
    }
    if (grantType === 'refresh_token') {
      const rawRefresh = requiredString(body, 'refresh_token', 500); const old = await db.get<Row>("SELECT o.*,c.status AS client_status,a.status AS application_status FROM oauth_access_tokens o JOIN oauth_clients c ON c.id=o.client_id JOIN open_platform_applications a ON a.id=o.application_id WHERE o.refresh_token_hash=?", [tokenHash(rawRefresh, config.groupTokenPepper)]); if (!old || old.client_id !== clientId || String(old.refresh_expires_at) <= now() || old.client_status !== 'active' || old.application_status !== 'active') throw new OpenPlatformError(400, 'INVALID_GRANT', 'Refresh token is invalid'); if (old.revoked_at || old.rotated_to_id) { await db.run('UPDATE oauth_access_tokens SET revoked_at=COALESCE(revoked_at,?) WHERE refresh_family_id=?', [now(), old.refresh_family_id]); await db.run('INSERT INTO open_platform_security_alerts(id,application_id,severity,code,details_json,created_at) VALUES(?,?,?,?,?,?)', [id('alert'), old.application_id, 'critical', 'OAUTH_REFRESH_REUSE', JSON.stringify({ client_id: clientId, family_id: old.refresh_family_id }), now()]); throw new OpenPlatformError(400, 'INVALID_GRANT', 'Refresh token is invalid'); } const principal = await resolveOAuthPrincipalPermissions(db, String(old.user_id), String(old.application_id)); if (!principal) throw new OpenPlatformError(400, 'INVALID_GRANT', 'Refresh token is invalid'); const originalScopes = parseJsonArray(old.scopes_json).filter((scope) => principal.scopes.has(scope)); if (originalScopes.length === 0) throw new OpenPlatformError(400, 'INVALID_GRANT', 'Refresh token is invalid'); const scopes = body.scope === undefined ? originalScopes : validScopeSubset(scopeList(String(body.scope)), originalScopes); const issued = await issueTokens({ clientId, applicationId: String(old.application_id), groupId: String(old.group_id), userId: String(old.user_id), scopes, familyId: String(old.refresh_family_id) }); const rotated = await db.run('UPDATE oauth_access_tokens SET revoked_at=?,rotated_to_id=? WHERE id=? AND revoked_at IS NULL AND rotated_to_id IS NULL', [now(), issued.tokenId, old.id]); if (rotated.changes !== 1) { await db.run('UPDATE oauth_access_tokens SET revoked_at=? WHERE id=?', [now(), issued.tokenId]); throw new OpenPlatformError(400, 'INVALID_GRANT', 'Refresh token was used concurrently'); } reply.header('cache-control', 'no-store'); return reply.send({ access_token: issued.access, token_type: 'Bearer', expires_in: config.oauthAccessTokenTtlSeconds, refresh_token: issued.refresh, scope: scopes.join(' '), resource });
    }
    throw new OpenPlatformError(400, 'UNSUPPORTED_GRANT_TYPE', 'grant_type is unsupported');
  });
  app.post('/oauth/revoke', async (request, reply) => { const body = bodyOf(request, { form: true }); const raw = requiredString(body, 'token', 500); const hash = tokenHash(raw, config.groupTokenPepper); const token = await db.get<{ id: string; refresh_family_id: string }>('SELECT id,refresh_family_id FROM oauth_access_tokens WHERE access_token_hash=? OR refresh_token_hash=?', [hash, hash]); if (token) await db.run('UPDATE oauth_access_tokens SET revoked_at=COALESCE(revoked_at,?) WHERE refresh_family_id=?', [now(), token.refresh_family_id]); return reply.code(200).send(); });

  app.post('/mcp', async (request, reply) => {
    const origin = request.headers.origin; if (origin && origin !== new URL(config.publicBaseUrl).origin) throw new OpenPlatformError(403, 'MCP_ORIGIN_REJECTED', 'Origin is not allowed'); let context: AccessContext; try { context = await resolveAccess(request); } catch (error) { reply.header('www-authenticate', `Bearer resource_metadata="${new URL('/.well-known/oauth-protected-resource/mcp', config.publicBaseUrl).href}"`); throw error; } if (context.actorType !== 'oauth') { reply.header('www-authenticate', `Bearer resource_metadata="${new URL('/.well-known/oauth-protected-resource/mcp', config.publicBaseUrl).href}"`); throw new OpenPlatformError(401, 'OAUTH_REQUIRED', 'Remote MCP requires an audience-bound OAuth token'); } const body = bodyOf(request); const rpcId = body.id; if (body.jsonrpc !== '2.0' || typeof body.method !== 'string') return reply.code(400).send(jsonRpcError(rpcId, -32600, 'Invalid Request'));
    const method = body.method; const params = body.params && typeof body.params === 'object' && !Array.isArray(body.params) ? body.params as Row : {};
    try {
      if (method === 'initialize') return reply.type('application/json').send(jsonRpcResult(rpcId, { protocolVersion: LEGACY_MCP_VERSION, capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } }, serverInfo: { name: 'voicecan-device-platform', version: API_VERSION } }));
      if (method === 'notifications/initialized') return reply.code(202).send();
      const requestedVersion = String(request.headers['mcp-protocol-version'] ?? ''); const modern = requestedVersion === MODERN_MCP_VERSION;
      if (modern) { const validationError = validateModernHttpRequest(request, body, params); if (validationError) return reply.code(400).send(validationError); }
      else if (requestedVersion !== LEGACY_MCP_VERSION) return reply.code(400).send(jsonRpcError(rpcId, -32022, 'Unsupported protocol version', { supported: [...SUPPORTED_MCP_VERSIONS], requested: requestedVersion || null }));
      if (method === 'server/discover') { if (!modern) return reply.code(404).send(jsonRpcError(rpcId, -32601, 'Method not found')); return reply.send(jsonRpcResult(rpcId, completed(true, { supportedVersions: [...SUPPORTED_MCP_VERSIONS], capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } }, _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'voicecan-device-platform', version: API_VERSION } }, instructions: 'Voicecan exposes authorized device and recording metadata. Recording bytes are available only through explicit short-lived external links.', ttlMs: 300_000, cacheScope: 'private' }))); }
      if (method === 'tools/list') return reply.send(jsonRpcResult(rpcId, completed(modern, { tools: toolsFor(context), ...(modern ? { ttlMs: 60_000, cacheScope: 'private' } : {}) })));
      if (method === 'tools/call') {
        const name = requiredString(params, 'name', 200); const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments as Row : {}; const result = await callTool(service, context, name, args); if (!MCP_TOOLS.find((tool) => tool.name === name)?.readOnlyHint) await audit(request, context, `mcp.${name}`, 'mcp_tool', name, context.groupId ?? undefined, typeof args.reason === 'string' ? args.reason : undefined); const structuredContent = result && typeof result === 'object' && !Array.isArray(result) ? result as Record<string, unknown> : undefined; return reply.send(jsonRpcResult(rpcId, completed(modern, { content: [{ type: 'text', text: JSON.stringify(result) }], ...(structuredContent ? { structuredContent } : {}), isError: false })));
      }
      if (method === 'resources/list') { const resources = [{ uri: 'voicecan://platform/capabilities', name: 'Voicecan platform capabilities', mimeType: 'application/json' }, ...(context.scopes.has('devices:read') ? [{ uri: 'voicecan://devices', name: 'Authorized devices', mimeType: 'application/json' }] : []), ...(context.scopes.has('recordings:read') ? [{ uri: 'voicecan://recordings', name: 'Authorized recording metadata', mimeType: 'application/json' }] : [])]; return reply.send(jsonRpcResult(rpcId, completed(modern, { resources, ...(modern ? { ttlMs: 60_000, cacheScope: 'private' } : {}) }))); }
      if (method === 'resources/read') { const uri = requiredString(params, 'uri', 500); let result: unknown; if (uri === 'voicecan://platform/capabilities') result = await service.capabilities(context); else if (uri === 'voicecan://devices') result = await service.listDevices(context); else if (uri === 'voicecan://recordings') result = await service.listRecordings(context, { limit: 50 }); else if (uri.startsWith('voicecan://devices/')) result = await service.getDevice(context, decodeURIComponent(uri.slice('voicecan://devices/'.length))); else if (uri.startsWith('voicecan://recordings/')) result = await service.getRecording(context, decodeURIComponent(uri.slice('voicecan://recordings/'.length))); else throw new OpenPlatformError(404, 'MCP_RESOURCE_NOT_FOUND', 'Resource not found'); return reply.send(jsonRpcResult(rpcId, completed(modern, { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(result) }] }))); }
      return reply.code(404).send(jsonRpcError(rpcId, -32601, 'Method not found'));
    } catch (error) { const message = error instanceof AccessDeniedError ? 'Resource not found' : error instanceof Error ? error.message : 'Tool execution failed'; const code = error instanceof AccessDeniedError ? -32004 : -32000; return reply.send(jsonRpcError(rpcId, code, message)); }
  });
  app.get('/mcp', async (_request, reply) => reply.code(405).header('allow', 'POST').send());
  app.delete('/mcp', async (_request, reply) => reply.code(405).header('allow', 'POST').send());
}
