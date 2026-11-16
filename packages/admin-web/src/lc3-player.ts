import type { LC3Decoder } from '@caitun/lc3';
import type { Lc3Header } from './lc3-format.js';
import { createLc3Decoders, fetchLc3Header, readLc3Frames } from './lc3-stream.js';

const BATCH_FRAMES = 10;
const MAX_LEAD_SECONDS = 0.75;

export type Lc3PlayerSnapshot = {
  playing: boolean;
  loading: boolean;
  position: number;
  duration: number;
  error: string;
};

type Listener = (snapshot: Lc3PlayerSnapshot) => void;

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const timer = globalThis.setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = (): void => { globalThis.clearTimeout(timer); reject(signal.reason); };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : 'Audio playback failed.';
}

export class Lc3RecordingPlayer {
  readonly #fileId: string;
  readonly #listeners = new Set<Listener>();
  #snapshot: Lc3PlayerSnapshot = { playing: false, loading: false, position: 0, duration: 0, error: '' };
  #header: Lc3Header | null = null;
  #context: AudioContext | null = null;
  #decoders: LC3Decoder[] | null = null;
  #decoderPromise: Promise<LC3Decoder[]> | null = null;
  #preparation: AbortController | null = null;
  #scheduledSeconds = 0;
  #abort: AbortController | null = null;
  #sources = new Set<AudioBufferSourceNode>();
  #ticker: ReturnType<typeof globalThis.setInterval> | null = null;
  #generation = 0;
  #position = 0;
  #positionAtStart = 0;
  #playbackStartContextTime = 0;
  #nextStartTime = 0;
  #streamEnded = false;
  #closed = false;

  constructor(fileId: string) {
    this.#fileId = fileId;
  }

  get snapshot(): Lc3PlayerSnapshot {
    return this.#snapshot;
  }

  subscribe(listener: Listener): () => void {
    this.#listeners.add(listener);
    listener(this.#snapshot);
    return () => this.#listeners.delete(listener);
  }

  #emit(patch: Partial<Lc3PlayerSnapshot>): void {
    this.#snapshot = { ...this.#snapshot, ...patch };
    for (const listener of this.#listeners) listener(this.#snapshot);
  }

  #currentPosition(): number {
    if (!this.#context || !this.#snapshot.playing || this.#playbackStartContextTime <= 0) return this.#position;
    const elapsed = Math.max(0, this.#context.currentTime - this.#playbackStartContextTime);
    return Math.min(this.#snapshot.duration, this.#positionAtStart + this.#scheduledSeconds, this.#positionAtStart + elapsed);
  }

  async #ensureContext(): Promise<AudioContext> {
    if (!this.#context) {
      const Context = globalThis.AudioContext;
      if (!Context) throw new Error('Web Audio is unavailable in this browser.');
      this.#context = new Context();
    }
    if (this.#context.state === 'suspended') await this.#context.resume();
    if (this.#context.state !== 'running') throw new Error('Audio playback requires a user gesture.');
    return this.#context;
  }

  #ensureDecoders(header: Lc3Header): Promise<LC3Decoder[]> {
    if (this.#decoders) return Promise.resolve(this.#decoders);
    this.#decoderPromise ??= createLc3Decoders(header).then((decoders) => {
      if (this.#closed) for (const decoder of decoders) decoder.close();
      else this.#decoders = decoders;
      return decoders;
    }).finally(() => { this.#decoderPromise = null; });
    return this.#decoderPromise;
  }

  async prepare(): Promise<void> {
    if (this.#closed || this.#header || this.#preparation) return;
    const preparation = new AbortController();
    this.#preparation = preparation;
    try {
      const header = await fetchLc3Header(this.#fileId, preparation.signal);
      if (!preparation.signal.aborted && !this.#header) {
        this.#header = header;
        this.#emit({ duration: header.durationSeconds });
      }
    } catch { /* The Play action displays the error. */ }
    finally { this.#preparation = null; }
  }

  async play(): Promise<void> {
    if (this.#closed || this.#snapshot.playing || this.#snapshot.loading) return;
    const abort = new AbortController();
    const generation = ++this.#generation;
    this.#abort = abort;
    this.#preparation?.abort();
    this.#emit({ loading: true, error: '' });
    try {
      const context = await this.#ensureContext();
      abort.signal.throwIfAborted();
      const header = this.#header ?? await fetchLc3Header(this.#fileId, abort.signal);
      abort.signal.throwIfAborted();
      this.#header = header;
      const decoders = await this.#ensureDecoders(header);
      abort.signal.throwIfAborted();
      const duration = header.durationSeconds;
      if (this.#position >= duration - 1e-3) this.#position = 0;
      const frameSeconds = header.frameDurationUs / 1_000_000;
      const startFrame = Math.floor(this.#position / frameSeconds);
      this.#position = startFrame * frameSeconds;
      this.#positionAtStart = this.#position;
      this.#scheduledSeconds = 0;
      this.#emit({ playing: true, loading: false, duration, position: this.#position });
      this.#startTicker();
      await this.#stream(generation, startFrame, header, decoders, context, abort.signal);
    } catch (cause) {
      if (!abort.signal.aborted && !this.#closed) this.#fail(errorMessage(cause));
    }
  }

  pause(): void {
    if (!this.#snapshot.playing && !this.#snapshot.loading) return;
    this.#position = this.#currentPosition();
    this.#stopPlayback();
    this.#emit({ playing: false, loading: false, position: this.#position });
  }

  seek(seconds: number): void {
    const duration = this.#snapshot.duration;
    if (!Number.isFinite(seconds) || duration <= 0) return;
    const next = Math.max(0, Math.min(duration, seconds));
    if (this.#snapshot.playing || this.#snapshot.loading) {
      this.#stopPlayback();
      this.#position = next;
      this.#emit({ playing: false, loading: false, position: next });
      void this.play();
      return;
    }
    this.#position = next;
    this.#emit({ position: next });
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#preparation?.abort();
    this.#stopPlayback();
    for (const decoder of this.#decoders ?? []) decoder.close();
    this.#decoders = null;
    if (this.#context) {
      try { await this.#context.close(); } catch { /* already closed */ }
      this.#context = null;
    }
    this.#listeners.clear();
  }

  #startTicker(): void {
    if (this.#ticker) globalThis.clearInterval(this.#ticker);
    this.#ticker = globalThis.setInterval(() => {
      if (!this.#snapshot.playing) return;
      const position = this.#currentPosition();
      if (Math.abs(position - this.#snapshot.position) >= 0.2) this.#emit({ position });
      if (this.#streamEnded && this.#playbackStartContextTime > 0 && this.#context && this.#context.currentTime >= this.#nextStartTime - 0.02) {
        this.#position = this.#snapshot.duration;
        this.#stopPlayback();
        this.#emit({ playing: false, loading: false, position: this.#position });
      }
    }, 250);
  }

  #stopPlayback(): void {
    ++this.#generation;
    this.#abort?.abort();
    this.#abort = null;
    if (this.#ticker) { globalThis.clearInterval(this.#ticker); this.#ticker = null; }
    for (const source of this.#sources) {
      try { source.stop(); } catch { /* source may have ended */ }
    }
    this.#sources.clear();
    this.#playbackStartContextTime = 0;
    this.#nextStartTime = 0;
    this.#streamEnded = false;
  }

  #fail(message: string): void {
    this.#position = this.#currentPosition();
    this.#stopPlayback();
    this.#emit({ playing: false, loading: false, position: this.#position, error: message });
  }

  async #stream(generation: number, startFrame: number, header: Lc3Header, decoders: LC3Decoder[], context: AudioContext, signal: AbortSignal): Promise<void> {
    let batch: Float32Array[][] = [];
    for await (const frame of readLc3Frames(this.#fileId, header, decoders, signal, startFrame)) {
      if (generation !== this.#generation) return;
      batch.push(frame);
      if (batch.length < BATCH_FRAMES) continue;
      this.#scheduleBatch(batch, header, context);
      batch = [];
      while (this.#nextStartTime - context.currentTime > MAX_LEAD_SECONDS) await abortableDelay(100, signal);
    }
    if (generation !== this.#generation) return;
    if (batch.length > 0) this.#scheduleBatch(batch, header, context);
    this.#streamEnded = true;
  }

  #scheduleBatch(batch: Float32Array[][], header: Lc3Header, context: AudioContext): void {
    const length = batch.length * header.frameSamples;
    const buffer = context.createBuffer(header.channels, length, header.sampleRate);
    for (let channel = 0; channel < header.channels; channel += 1) {
      const samples = new Float32Array(length);
      let offset = 0;
      for (const frame of batch) {
        samples.set(frame[channel]!, offset);
        offset += frame[channel]!.length;
      }
      buffer.copyToChannel(samples, channel);
    }
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    const startAt = this.#nextStartTime > context.currentTime
      ? this.#nextStartTime
      : context.currentTime + 0.05;
    if (this.#nextStartTime <= context.currentTime) {
      this.#positionAtStart += this.#scheduledSeconds;
      this.#scheduledSeconds = 0;
      this.#playbackStartContextTime = startAt;
    }
    this.#scheduledSeconds += buffer.duration;
    source.onended = () => this.#sources.delete(source);
    this.#sources.add(source);
    source.start(startAt);
    this.#nextStartTime = startAt + buffer.duration;
  }
}
