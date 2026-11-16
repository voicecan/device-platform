import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Icon, type Translate } from './ui.js';
import { errorCopy } from './i18n.js';
import { Lc3RecordingPlayer, type Lc3PlayerSnapshot } from './lc3-player.js';
import { recordingContentPath } from './lc3-stream.js';
import { formatPlaybackTime } from './playback-time.js';

const EMPTY: Lc3PlayerSnapshot = { playing: false, loading: false, position: 0, duration: 0, error: '' };

export type PlayableRecording = { id: string; format: 'lc3' | 'wav'; label: string };
type Playback = { play(): void; pause(): void; seek(seconds: number): void; close(): void };

export function useRecordingPlayer() {
  const handle = useRef<{ recording: PlayableRecording; playback: Playback }>(null);
  const [recording, setRecording] = useState<PlayableRecording>();
  const [state, setState] = useState(EMPTY);

  const dispose = () => {
    const old = handle.current;
    handle.current = null;
    old?.playback.close();
  };
  useEffect(() => () => dispose(), []);

  const close = (id?: string) => {
    if (id && handle.current?.recording.id !== id) return;
    dispose();
    setRecording(undefined);
    setState(EMPTY);
  };
  const toggle = () => {
    const player = handle.current?.playback;
    if (state.playing || state.loading) player?.pause();
    else player?.play();
  };

  const play = (next: PlayableRecording) => {
    if (handle.current?.recording.id === next.id) {
      toggle();
      return;
    }
    dispose();
    setRecording(next);
    setState(EMPTY);
    const update = (snapshot: Lc3PlayerSnapshot) => {
      if (handle.current?.recording === next) setState(snapshot);
    };
    if (next.format === 'lc3') {
      const player = new Lc3RecordingPlayer(next.id);
      const unsubscribe = player.subscribe(update);
      handle.current = {
        recording: next,
        playback: {
          play: () => void player.play(),
          pause: () => player.pause(),
          seek: (seconds) => player.seek(seconds),
          close: () => { unsubscribe(); void player.close(); },
        },
      };
    } else {
      const audio = new Audio();
      const events = ['playing', 'pause', 'ended', 'timeupdate', 'durationchange', 'error'] as const;
      let pending = false;
      let request = 0;
      const sync = () => {
        update({
          position: audio.currentTime,
          duration: Number.isFinite(audio.duration) ? audio.duration : 0,
          playing: !audio.paused && !audio.ended && !pending,
          loading: pending,
          error: audio.error ? 'Audio playback failed.' : '',
        });
      };
      for (const event of events) audio.addEventListener(event, sync);
      audio.src = recordingContentPath(next.id);
      handle.current = {
        recording: next,
        playback: {
          play: () => {
            const attempt = ++request;
            pending = true;
            sync();
            if (audio.error) audio.load();
            void audio.play().then(() => {
              if (attempt === request) { pending = false; sync(); }
            }, () => {
              if (attempt !== request) return;
              pending = false;
              update({ ...EMPTY, position: audio.currentTime, error: 'Audio playback failed.' });
            });
          },
          pause: () => { request += 1; pending = false; audio.pause(); sync(); },
          seek: (seconds) => { if (Number.isFinite(audio.duration)) audio.currentTime = seconds; },
          close: () => {
            request += 1;
            for (const event of events) audio.removeEventListener(event, sync);
            audio.pause();
            audio.removeAttribute('src');
            audio.load();
          },
        },
      };
    }
    handle.current.playback.play();
  };
  return { recording, state, play, toggle, close, seek: (seconds: number) => handle.current?.playback.seek(seconds) };
}

export function RecordingPlayer({ player, t }: { player: ReturnType<typeof useRecordingPlayer>; t: Translate }) {
  const { recording, state } = player;
  const [scrub, setScrub] = useState<number | null>(null);
  useEffect(() => setScrub(null), [recording?.id]);
  if (!recording) return null;
  const commit = (seconds: number) => { setScrub(null); player.seek(seconds); };
  const active = state.playing || state.loading;
  const position = Math.min(scrub ?? state.position, state.duration);
  const elapsed = formatPlaybackTime(position);
  const total = state.duration > 0 ? formatPlaybackTime(state.duration) : '—';
  const progress = state.duration > 0 ? position / state.duration * 100 : 0;
  const playbackLabel = t(active ? 'Pause' : 'Play');
  const status = state.loading ? 'Preparing audio…' : state.error ? undefined :
    state.playing ? 'Playing audio' : state.duration > 0 && position >= state.duration ? 'Playback ended' : 'Paused';
  return <section className="recording-player-dock" aria-label={t('Recording player')}>
    <div className="recording-player-layout">
      <div className="recording-player-title">
        <strong title={recording.label}>{recording.label}</strong>
        {/* A playback failure replaces the status line instead of adding a row:
            the dock must not grow while the message is shown. */}
        {state.error
          ? <small className="recording-player-error" role="alert" title={t(errorCopy(state.error, 'Audio playback failed.'))}>{t(errorCopy(state.error, 'Audio playback failed.'))}</small>
          : status ? <small>{t(status)}</small> : null}
      </div>
      <div className="recording-player-timeline">
        <span className="recording-player-elapsed">{elapsed}</span>
        <input className="recording-player-scrubber" type="range" min={0} max={state.duration} step={0.1} value={position}
          style={{ '--recording-progress': `${progress}%` } as CSSProperties}
          aria-label={t('Seek audio')} aria-valuetext={`${elapsed} / ${total}`} disabled={state.duration <= 0}
          onChange={(event) => setScrub(Number(event.currentTarget.value))}
          onPointerUp={(event) => commit(Number(event.currentTarget.value))}
          onPointerCancel={() => setScrub(null)}
          onKeyUp={(event) => commit(Number(event.currentTarget.value))}
          onBlur={() => setScrub(null)}/>
        <span className="recording-player-total">{total}</span>
      </div>
      <div className="recording-player-actions">
        <button type="button" className="recording-player-playback" aria-label={playbackLabel} title={playbackLabel} onClick={player.toggle}>
          <Icon name={active ? 'pause' : 'play'} size={23}/>
        </button>
        <button type="button" className="recording-icon-button recording-player-close" aria-label={t('Close player')} title={t('Close player')}
          onClick={() => player.close()}><Icon name="close" size={20}/></button>
      </div>
    </div>
  </section>;
}

let activePlayer: Lc3RecordingPlayer | undefined;

export function InlineLc3Player({ fileId, t }: { fileId: string; t: Translate }) {
  const playerRef = useRef<Lc3RecordingPlayer | undefined>(undefined);
  const [state, setState] = useState<Lc3PlayerSnapshot>(EMPTY);
  const [scrub, setScrub] = useState<number | null>(null);

  useEffect(() => {
    const player = new Lc3RecordingPlayer(fileId);
    playerRef.current = player;
    const unsubscribe = player.subscribe(setState);
    void player.prepare();
    return () => {
      unsubscribe();
      playerRef.current = undefined;
      void player.close();
    };
  }, [fileId]);

  const toggle = (): void => {
    const player = playerRef.current;
    if (!player) return;
    if (state.playing) player.pause();
    else {
      if (activePlayer && activePlayer !== player) activePlayer.pause();
      activePlayer = player;
      void player.play();
    }
  };

  const seek = (value: string): void => {
    playerRef.current?.seek(Number(value));
  };

  return <div className="recording-player-inline" aria-label={t('Play recording')} aria-busy={state.loading}>
    <button type="button" className="recording-player-toggle" aria-label={t(state.playing ? 'Pause' : 'Play')} disabled={state.loading} onClick={toggle}>
      <Icon name={state.playing ? 'pause' : 'play'} size={15}/>
    </button>
    <input
      className="recording-player-seek"
      type="range"
      min="0"
      max={Math.max(0, state.duration)}
      step="0.1"
      value={Math.min(scrub ?? state.position, state.duration || 0)}
      aria-label={t('Seek audio')}
      disabled={state.loading || state.duration <= 0}
      onChange={(event) => setScrub(Number(event.target.value))}
      onPointerUp={(event) => { const value = Number(event.currentTarget.value); setScrub(null); seek(String(value)); }}
      onPointerCancel={() => setScrub(null)}
      onKeyUp={(event) => { const value = Number(event.currentTarget.value); setScrub(null); seek(String(value)); }}
      onBlur={() => setScrub(null)}
    />
    {state.error
      ? <small className="recording-player-time recording-player-error" role="alert" title={t(errorCopy(state.error, 'Audio playback failed.'))}>{t(errorCopy(state.error, 'Audio playback failed.'))}</small>
      : <span className="recording-player-time">{formatPlaybackTime(scrub ?? state.position)} / {formatPlaybackTime(state.duration)}</span>}
  </div>;
}
