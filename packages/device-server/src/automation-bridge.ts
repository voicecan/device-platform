import { request } from 'node:http';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import type { RecordingFile } from '@voicecan/contracts';

export type AutomationBridgeResult = { status: number; data: Record<string, unknown> };

/** Relay only authenticated platform requests over the owner's local socket. */
export function relayAutomation(
  dataDir: string, action: 'preview' | 'send',
  payload: { owner: string; file: RecordingFile; settings: Record<string, unknown> },
  audio?: Readable,
): Promise<AutomationBridgeResult> {
  return new Promise((resolve, reject) => {
    const upstream = request({
      socketPath: join(dataDir, 'automation-web', 'runner.sock'),
      path: '/' + action, method: 'POST', agent: false,
      headers: {
        'x-voicecan-automation': Buffer.from(JSON.stringify(payload)).toString('base64url'),
        'content-type': 'application/octet-stream',
      },
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        body += chunk;
        if (body.length > 16_384) response.destroy(new Error('Automation response too large'));
      });
      response.once('error', reject);
      response.once('end', () => {
        try {
          const data: unknown = JSON.parse(body);
          if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid automation response');
          resolve({ status: response.statusCode ?? 502, data: data as Record<string, unknown> });
        } catch (error) { reject(error); }
      });
    });
    upstream.setTimeout(15 * 60_000, () => upstream.destroy(new Error('Automation request timed out')));
    upstream.once('error', (error) => { audio?.destroy(); reject(error); });
    if (audio) {
      audio.once('error', (error) => upstream.destroy(error));
      audio.pipe(upstream);
    } else upstream.end();
  });
}
