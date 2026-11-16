import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import type { RecordingFile } from '@voicecan/contracts';
import { maxTranscriptionBytes } from './automation-audio.js';
import { analyzeAudio, ProviderFailure, sendWhatsApp, type AnalysisOutput, type AnalysisResult } from './automation-providers.js';

type Row = Record<string, unknown>;
type Preview = {
  owner: string; expires: number; result: AnalysisResult; language: string;
  state: 'ready' | 'sending' | 'sent' | 'unknown'; messageId?: string; recipient?: string;
};
const previewTtlMs = 30 * 60_000;

class RequestError extends Error {
  constructor(readonly status: number, code: string) { super(code); }
}

function text(body: Row, name: string, maximum: number, pattern = /^[^\r\n]+$/): string {
  const value = typeof body[name] === 'string' ? body[name].trim() : '';
  if (!value || value.length > maximum || !pattern.test(value)) throw new RequestError(400, 'AUTOMATION_INVALID_SETTINGS');
  return value;
}

function payload(request: IncomingMessage): { owner: string; file: RecordingFile; settings: Row } {
  try {
    const header = request.headers['x-voicecan-automation'];
    if (typeof header === 'string') return JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
  } catch { /* The request has no valid platform envelope. */ }
  throw new RequestError(400, 'AUTOMATION_INVALID_SETTINGS');
}

function reply(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(value));
}

async function receiveRecording(request: IncomingMessage, file: RecordingFile, path: string): Promise<void> {
  const expected = file.actual_size;
  if (!expected || expected > maxTranscriptionBytes || !file.sha256) throw new RequestError(422, 'AUTOMATION_RECORDING_UNAVAILABLE');
  const hash = createHash('sha256');
  let bytes = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.length;
      if (bytes > expected) return done(new RequestError(422, 'AUTOMATION_RECORDING_CHANGED'));
      hash.update(chunk);
      done(null, chunk);
    },
  });
  await pipeline(request, meter, createWriteStream(path, { mode: 0o600, flags: 'wx' }));
  if (bytes !== expected || hash.digest('hex') !== file.sha256.toLowerCase()) throw new RequestError(422, 'AUTOMATION_RECORDING_CHANGED');
}

export async function startAutomationWebRunner(dataDir: string, providers = { analyzeAudio, sendWhatsApp }) {
  const directory = join(resolve(dataDir), 'automation-web');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  const previews = new Map<string, Preview>();
  let analyzing = 0;

  function removeExpiredPreviews(now = Date.now()): void {
    for (const [id, saved] of previews) if (saved.expires <= now && saved.state !== 'sending') previews.delete(id);
  }

  async function preview(request: IncomingMessage, owner: string, file: RecordingFile, settings: Row) {
    const key = text(settings, 'api_key', 512);
    const modelName = /^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/;
    const transcriptionModel = text(settings, 'transcription_model', 128, modelName);
    const summaryModel = text(settings, 'summary_model', 128, modelName);
    const output = text(settings, 'output', 10, /^(meeting|summary|study)$/) as AnalysisOutput;
    const language = text(settings, 'language', 5, /^(zh-CN|en)$/);
    if (analyzing >= 2) throw new RequestError(429, 'AUTOMATION_BUSY');
    analyzing += 1;
    let temporary: string | undefined;
    try {
      temporary = await mkdtemp(join(directory, 'audio-'));
      const audio = join(temporary, 'source');
      await receiveRecording(request, file, audio);
      const result = await providers.analyzeAudio(file, audio, temporary, {
        key, transcriptionModel, summaryModel, output, language, maxSeconds: 3600,
      });
      if (!result) return { preview_id: null, result: null };
      const previewId = randomUUID();
      const now = Date.now();
      removeExpiredPreviews(now);
      if (previews.size >= 128) throw new RequestError(429, 'AUTOMATION_BUSY');
      previews.set(previewId, { owner, expires: now + previewTtlMs, result, language, state: 'ready' });
      return { preview_id: previewId, result };
    } finally {
      analyzing -= 1;
      if (temporary) await rm(temporary, { recursive: true, force: true });
    }
  }

  async function send(owner: string, settings: Row) {
    const id = text(settings, 'preview_id', 36, /^[a-f0-9-]{36}$/);
    const saved = previews.get(id);
    if (!saved || saved.owner !== owner || saved.expires <= Date.now()) throw new RequestError(404, 'AUTOMATION_PREVIEW_EXPIRED');
    const recipient = text(settings, 'recipient', 16, /^\+[1-9]\d{7,14}$/);
    if (saved.state === 'sent') {
      if (saved.recipient !== recipient) throw new RequestError(409, 'AUTOMATION_ALREADY_SENT');
      return { message_id: saved.messageId };
    }
    if (saved.state === 'sending') throw new RequestError(409, 'AUTOMATION_BUSY');
    if (saved.state === 'unknown') throw new RequestError(409, 'AUTOMATION_DELIVERY_UNKNOWN');
    const delivery = {
      token: text(settings, 'token', 4096),
      version: text(settings, 'version', 12, /^v\d+\.\d+$/),
      phoneId: text(settings, 'phone_id', 32, /^\d+$/),
      template: text(settings, 'template', 128, /^[a-z0-9_]+$/),
      language: text(settings, 'template_language', 10, /^[a-z]{2,3}(_[A-Z]{2})?$/),
    };
    saved.state = 'sending';
    try {
      const label = saved.language === 'zh-CN' ? 'AI 整理 · ' : 'AI notes · ';
      saved.messageId = await providers.sendWhatsApp(delivery, recipient, label + saved.result.summary);
      saved.recipient = recipient;
      saved.state = 'sent';
      return { message_id: saved.messageId };
    } catch (error) {
      const status = error instanceof ProviderFailure ? error.status : undefined;
      saved.state = status && status >= 400 && status < 500 && status !== 408 ? 'ready' : 'unknown';
      if (saved.state === 'unknown') throw new RequestError(502, 'AUTOMATION_DELIVERY_UNKNOWN');
      throw new RequestError(422, 'AUTOMATION_WHATSAPP_REJECTED');
    }
  }

  const server = createServer(async (request, response) => {
    try {
      if (request.method !== 'POST' || (request.url !== '/preview' && request.url !== '/send')) throw new RequestError(404, 'AUTOMATION_NOT_FOUND');
      const { owner, file, settings } = payload(request);
      if (!owner || !file?.id || !settings || typeof settings !== 'object') throw new RequestError(400, 'AUTOMATION_INVALID_SETTINGS');
      const data = request.url === '/preview' ? await preview(request, owner, file, settings) : await send(owner, settings);
      reply(response, 200, data);
    } catch (error) {
      request.resume();
      if (error instanceof RequestError) return reply(response, error.status, { code: error.message });
      if (error instanceof ProviderFailure) {
        const code = error.status === 401 || error.status === 403 ? 'AUTOMATION_OPENAI_KEY_REJECTED'
          : error.stage === 'transcription' ? 'AUTOMATION_TRANSCRIPTION_FAILED' : 'AUTOMATION_SUMMARY_FAILED';
        return reply(response, 422, { code });
      }
      const code = error instanceof Error && /^RECORDING_TOO_LONG/.test(error.message)
        ? 'AUTOMATION_RECORDING_TOO_LONG' : 'AUTOMATION_PREVIEW_FAILED';
      reply(response, 422, { code });
    }
  });
  await new Promise<void>((ready, reject) => {
    server.once('error', reject);
    server.listen(join(directory, 'runner.sock'), () => {
      server.off('error', reject);
      ready();
    });
  });
  const cleanup = setInterval(removeExpiredPreviews, 60_000);
  cleanup.unref();
  server.once('close', () => clearInterval(cleanup));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const server = await startAutomationWebRunner(process.argv[2] ?? './data');
  process.stdout.write('Recording automation web runner is ready.\n');
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => server.close());
}
