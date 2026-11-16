import { createHash, randomUUID } from 'node:crypto';
import { chmod, link, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { RecordingFile } from '@voicecan/contracts';
import { ConnectorRuntime, FileDeliveryLedger, startConnectorWebhookServer } from '@voicecan/connector-runtime';
import { VoicecanDeviceServer } from '@voicecan/server-client';
import { maxTranscriptionBytes } from './automation-audio.js';
import { analyzeAudio, ProviderFailure, sendWhatsApp, type AnalysisOutput, type AnalysisResult, type WhatsAppSettings } from './automation-providers.js';

type Draft = {
  version: 1; name: string; group_id: string; device_id: string | null;
  provider: 'openai'; output: AnalysisOutput; language: 'zh-CN' | 'en';
  channel: 'whatsapp'; recipient: string; mode: 'review' | 'automatic';
};
type Run = {
  fileId: string;
  phase: 'queued' | 'analyzing' | 'preview' | 'no_speech' | 'failed' | 'sending' | 'accepted' | 'rejected' | 'send_unknown';
  automatic: boolean;
  since?: string;
  fingerprint?: string;
  result?: AnalysisResult;
  error?: string;
  messageId?: string;
  attempts?: number;
  analysisAttempts?: number;
};
type Processor = {
  source(fileId: string): Promise<RecordingFile>;
  analyze(file: RecordingFile): Promise<AnalysisResult | null>;
  send(summary: string): Promise<string>;
};

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const fingerprint = (file: RecordingFile) => JSON.stringify([file.device_id, file.revision, file.actual_size, file.sha256]);
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
function failureCode(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return /^[A-Z_0-9]{1,96}$/.test(message) ? message : 'WORKFLOW_REQUEST_FAILED';
}

export function parseAutomationDraft(value: unknown): Draft {
  const draft = value as Partial<Draft> | null;
  const id = (item: unknown) => typeof item === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(item);
  if (!draft || draft.version !== 1 || typeof draft.name !== 'string' || !draft.name.trim() || draft.name.length > 100 ||
    !id(draft.group_id) || (draft.device_id !== null && !id(draft.device_id)) || draft.provider !== 'openai' ||
    !['meeting', 'summary', 'study'].includes(draft.output ?? '') || !['zh-CN', 'en'].includes(draft.language ?? '') ||
    draft.channel !== 'whatsapp' || typeof draft.recipient !== 'string' || !/^\+[1-9]\d{7,14}$/.test(draft.recipient) ||
    !['review', 'automatic'].includes(draft.mode ?? '')) throw new Error('INVALID_WORKFLOW_DRAFT');
  const { version, name, group_id, device_id, provider, output, language, channel, recipient, mode } = draft as Draft;
  return { version, name, group_id, device_id, provider, output, language, channel, recipient, mode };
}

export class AutomationRuns {
  constructor(private readonly directory: string, private readonly processor: Processor) {}

  private path(fileId: string): string { return join(this.directory, digest(fileId) + '.json'); }

  async read(fileId: string): Promise<Run | undefined> {
    try { return JSON.parse(await readFile(this.path(fileId), 'utf8')) as Run; }
    catch (error) { if (missing(error)) return undefined; throw error; }
  }

  private async write(run: Run, initial = false): Promise<void> {
    const path = this.path(run.fileId);
    const temporary = path + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temporary, JSON.stringify(run), { mode: 0o600, flag: 'wx' });
      if (initial) await link(temporary, path);
      else await rename(temporary, path);
    } catch (error) {
      if (!initial || (error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    } finally { await rm(temporary, { force: true }); }
  }

  private async claim(fileId: string, operation: string): Promise<boolean> {
    try { await writeFile(this.path(fileId) + '.' + operation, '', { flag: 'wx', mode: 0o600 }); return true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false; throw error; }
  }

  async enqueue(fileId: string, automatic = false, since?: string): Promise<void> {
    await this.write({ fileId, automatic, phase: 'queued', ...(since ? { since } : {}) }, true);
  }

  async analyze(fileId: string, retryFailed = false): Promise<void> {
    const run = await this.read(fileId);
    if (!run || (run.phase !== 'queued' && !(retryFailed && run.phase === 'failed'))) return;
    const analysisAttempts = (run.analysisAttempts ?? 0) + 1;
    if (!await this.claim(fileId, 'analysis-' + analysisAttempts)) return;
    const { error: _previousError, ...started } = { ...run, analysisAttempts };
    await this.write({ ...started, phase: 'analyzing' });
    try {
      const file = await this.processor.source(fileId);
      if (run.since && (!file.synced_at || file.synced_at < run.since)) throw new Error('BEFORE_WORKFLOW_START');
      const result = await this.processor.analyze(file);
      await this.revalidate(fileId, fingerprint(file));
      await this.write({ ...started, phase: result ? 'preview' : 'no_speech', fingerprint: fingerprint(file), ...(result ? { result } : {}) });
    } catch (error) {
      await this.write({ ...started, phase: 'failed', error: failureCode(error) });
    }
  }

  async revalidate(fileId: string, expected?: string): Promise<void> {
    const file = await this.processor.source(fileId);
    if (expected && fingerprint(file) !== expected) throw new Error('RECORDING_CHANGED');
  }

  async send(fileId: string, retryRejected = false): Promise<void> {
    const run = await this.read(fileId);
    if (!run?.result || (run.phase !== 'preview' && !(retryRejected && run.phase === 'rejected'))) return;
    const attempts = (run.attempts ?? 0) + 1;
    if (!await this.claim(fileId, 'send-' + attempts)) return;
    const { error: _previousError, ...started } = { ...run, attempts };
    try { await this.revalidate(fileId, run.fingerprint); }
    catch {
      await this.write({ ...started, phase: 'rejected', error: 'RECORDING_UNAVAILABLE' });
      return;
    }
    await this.write({ ...started, phase: 'sending' });
    try {
      const messageId = await this.processor.send(run.result.summary);
      await this.write({ ...started, phase: 'accepted', messageId });
    } catch (error) {
      const status = error instanceof ProviderFailure ? error.status : undefined;
      const rejected = status !== undefined && status >= 400 && status < 500 && status !== 408;
      await this.write({ ...started, phase: rejected ? 'rejected' : 'send_unknown', error: failureCode(error) });
    }
  }

  async list(): Promise<Run[]> {
    const files = await readdir(this.directory);
    return Promise.all(files.filter((file) => /^[a-f0-9]{64}\.json$/.test(file)).sort().map(async (file) =>
      JSON.parse(await readFile(join(this.directory, file), 'utf8')) as Run));
  }
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error('MISSING_' + name);
  return value;
}

function whatsAppSettings(): WhatsAppSettings {
  const settings = {
    token: required('WHATSAPP_ACCESS_TOKEN'), version: required('WHATSAPP_GRAPH_VERSION'),
    phoneId: required('WHATSAPP_PHONE_NUMBER_ID'), template: required('WHATSAPP_TEMPLATE_NAME'),
    language: required('WHATSAPP_TEMPLATE_LANGUAGE'),
  };
  if (!/^v\d+\.\d+$/.test(settings.version) || !/^\d+$/.test(settings.phoneId) ||
      !/^[a-z0-9_]+$/.test(settings.template) || !/^[a-z]{2,3}(_[A-Z]{2})?$/.test(settings.language)) {
    throw new Error('INVALID_WHATSAPP_SETTINGS');
  }
  return settings;
}

function platformClient(): { client: VoicecanDeviceServer; url: string } {
  const url = new URL(required('VOICECAN_DEVICE_SERVER_URL'));
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Error('INVALID_DEVICE_SERVER_URL');
  }
  const applicationToken = required('VOICECAN_APPLICATION_TOKEN');
  if (!applicationToken.startsWith('vcd_app_')) throw new Error('APPLICATION_TOKEN_REQUIRED');
  return { client: new VoicecanDeviceServer({ baseUrl: url.href, applicationToken }), url: url.href };
}

function createProcessor(client: VoicecanDeviceServer, draft: Draft, directory: string, delivery: WhatsAppSettings | undefined): Processor {
  async function source(fileId: string): Promise<RecordingFile> {
    const file = await client.recordings.get(fileId);
    if (file.id !== fileId || file.status !== 'synced' || file.deletion_status !== 'active' ||
        (draft.device_id && file.device_id !== draft.device_id)) throw new Error('RECORDING_UNAVAILABLE');
    const device = await client.devices.get(file.device_id);
    if (device.group_id !== draft.group_id) throw new Error('RECORDING_UNAVAILABLE');
    return file;
  }
  return {
    source,
    analyze: async (file) => {
      const key = required('OPENAI_API_KEY');
      const model = required('VOICECAN_SUMMARY_MODEL');
      const transcriptionModel = process.env.VOICECAN_TRANSCRIPTION_MODEL?.trim() || 'gpt-transcribe';
      const maxSeconds = Number(process.env.VOICECAN_MAX_AUDIO_SECONDS ?? 1800);
      if (!Number.isSafeInteger(maxSeconds) || maxSeconds < 1 || maxSeconds > 3600) throw new Error('INVALID_AUDIO_DURATION_LIMIT');
      if (!file.actual_size || file.actual_size > maxTranscriptionBytes || !file.sha256) throw new Error('RECORDING_SIZE_OR_CHECKSUM_UNAVAILABLE');
      const temporary = await mkdtemp(join(directory, 'audio-'));
      try {
        const audio = join(temporary, 'source');
        await client.recordings.downloadToFile(file.id, audio, { ttlSeconds: 60, signal: AbortSignal.timeout(120000), reason: 'Selected recording workflow' });
        return await analyzeAudio(file, audio, temporary, {
          key, transcriptionModel, summaryModel: model, output: draft.output, language: draft.language, maxSeconds,
        }, async () => {
          if (fingerprint(await source(file.id)) !== fingerprint(file)) throw new Error('RECORDING_CHANGED');
        });
      } finally { await rm(temporary, { recursive: true, force: true }); }
    },
    send: (summary) => {
      if (!delivery) throw new Error('WHATSAPP_NOT_CONFIGURED');
      return sendWhatsApp(delivery, draft.recipient, (draft.language === 'zh-CN' ? 'AI 整理 · ' : 'AI notes · ') + summary);
    },
  };
}

async function report(runs: AutomationRuns, fileId: string, showContent: boolean) {
  const run = await runs.read(fileId);
  if (!run) throw new Error('RUN_NOT_FOUND');
  await runs.revalidate(fileId, run.fingerprint);
  const { result, ...status } = run;
  console.log(JSON.stringify(showContent ? { ...status, result } : status, null, 2));
  return status.phase;
}

async function main() {
  const [command, draftPath, fileId, option] = process.argv.slice(2);
  if (!draftPath || !['preview', 'show', 'send', 'serve', 'list'].includes(command ?? '')) {
    console.log('Usage: node examples/meeting-assistant/dist/automation.js <preview|show|send|serve|list> <draft.json> [recording-id] [--retry-analysis|--retry-rejected]');
    return;
  }
  if ((await stat(draftPath)).size > 16384) throw new Error('WORKFLOW_DRAFT_TOO_LARGE');
  const draft = parseAutomationDraft(JSON.parse(await readFile(draftPath, 'utf8')));
  const { client, url } = platformClient();
  const delivery = command === 'send' || (command === 'serve' && draft.mode === 'automatic') ? whatsAppSettings() : undefined;
  const directory = resolve(process.env.VOICECAN_AUTOMATION_DATA_DIR ?? './data/recording-automation', digest(JSON.stringify([url, draft])));
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  const runs = new AutomationRuns(directory, createProcessor(client, draft, directory, delivery));
  if (command === 'serve') {
    required('OPENAI_API_KEY');
    required('VOICECAN_SUMMARY_MODEL');
    const since = new Date().toISOString();
    const port = Number(process.env.VOICECAN_AUTOMATION_PORT ?? 8793);
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('INVALID_AUTOMATION_PORT');
    const runtime = new ConnectorRuntime({
      ledger: new FileDeliveryLedger(join(directory, 'events')),
      targets: [{ id: 'recording-automation', deliver: async (event) => {
        if (event.type !== 'file.synced' || event.created_at < since || typeof event.data.file_id !== 'string' ||
            (draft.device_id && event.data.device_id !== draft.device_id)) return;
        await runs.enqueue(event.data.file_id, draft.mode === 'automatic', since);
      } }],
    });
    const server = startConnectorWebhookServer({ runtime, secret: required('VOICECAN_DEVICE_EVENT_SECRET'), port });
    let busy = false;
    const timer = setInterval(() => {
      if (busy) return;
      busy = true;
      void runs.list().then(async (jobs) => {
        for (const job of jobs) {
          if (job.phase === 'queued') await runs.analyze(job.fileId);
          if (delivery && job.automatic) await runs.send(job.fileId).catch(() => {});
        }
      }).catch((error) => console.error(failureCode(error))).finally(() => { busy = false; });
    }, 3000);
    server.once('close', () => clearInterval(timer));
    server.on('error', () => { clearInterval(timer); console.error('AUTOMATION_LISTENER_FAILED'); process.exitCode = 1; });
    console.log('Recording workflow listening on 127.0.0.1:' + port + '/events. Mode: ' + draft.mode);
    return;
  }
  if (command === 'list') {
    const authorized: Omit<Run, 'result'>[] = [];
    for (const run of await runs.list()) {
      try { await runs.revalidate(run.fileId, run.fingerprint); }
      catch { continue; }
      const { result: _result, ...status } = run;
      authorized.push(status);
    }
    console.log(JSON.stringify(authorized, null, 2));
    return;
  }
  if (!fileId) throw new Error('RECORDING_ID_REQUIRED');
  if (command === 'preview') {
    required('OPENAI_API_KEY');
    required('VOICECAN_SUMMARY_MODEL');
    await runs.revalidate(fileId);
    await runs.enqueue(fileId);
    await runs.analyze(fileId, option === '--retry-analysis');
  }
  if (command === 'send') await runs.send(fileId, option === '--retry-rejected');
  const phase = await report(runs, fileId, command !== 'send');
  if ((command === 'preview' && phase !== 'preview' && phase !== 'no_speech' && phase !== 'accepted') ||
      (command === 'send' && phase !== 'accepted')) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => { console.error(failureCode(error)); process.exitCode = 1; });
}
