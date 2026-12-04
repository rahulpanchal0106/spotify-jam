import { spawn, type ChildProcessByStdio, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import type { Request, Response } from 'express';
import { config } from './config';

/**
 * How long the capture survives with no listeners, so a reconnect reuses it.
 * A phone that pauses (or sleeps) for half a minute used to kill ffmpeg, and the
 * next play then waited for PowerShell, the C# helper and four fresh segments
 * before any audio came back — several silent seconds. Pausing is cheap; keep
 * the relay warm for minutes instead.
 */
const IDLE_GRACE_MS = 5 * 60_000;
/** How long ffmpeg gets to produce the first segment before the device is blamed. */
const FIRST_SEGMENT_TIMEOUT_MS = 20_000;
/** PowerShell + the WASAPI client need a moment before the first PCM arrives. */
const LOOPBACK_START_TIMEOUT_MS = 15_000;
/** Compiling the C# helper plus the first ffmpeg frame is slow on a busy laptop. */

/** `src/stream.ts` and `dist/stream.js` both resolve this to `server/tools/`. */
const LOOPBACK_SCRIPT = path.resolve(__dirname, '..', 'tools', 'wasapi-loopback.ps1');

export interface StreamStatus {
  running: boolean;
  listeners: number;
  source: 'loopback' | 'device';
  device: string;
  bitrate: string;
  bytesSent: number;
  startedAt: number | null;
  lastError: string | null;
}

/**
 * Everything after the input: stereo AAC in an HLS (MPEG-TS) container.
 * AAC is the native codec for HLS; phones play it with no container handling.
 * Segments are ~2 s so the live edge stays close while ExoPlayer/AVPlayer
 * buffer a few of them and stop chasing the edge (no speed-up / stutter).
 */
function ffmpegArgs(inputArgs: string[], bitrate: string, playlistPath: string, segmentPath: string): string[] {
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    // Let ffmpeg buffer the captured PCM instead of demanding zero latency:
    // under load the WASAPI pipe delivers jittery bursts, and forcing
    // nobuffer/low_delay made ffmpeg drop frames and emit short segments.
    ...inputArgs,
    '-ac',
    '2',
    // Keep the encoder's timeline continuous across the captured stream so
    // segments stitch seamlessly instead of clicking at every boundary.
    '-af',
    'aresample=async=1:first_pts=0',
    '-c:a',
    'aac',
    '-b:a',
    bitrate,
    '-muxdelay',
    '0',
    '-muxpreload',
    '0',
    '-f',
    'hls',
    '-hls_time',
    '2',
    '-hls_list_size',
    '15',
    '-hls_flags',
    'delete_segments+omit_endlist+independent_segments+program_date_time',
    '-hls_segment_filename',
    segmentPath,
    playlistPath,
  ];
}

interface LoopbackCapture {
  helper: ChildProcessByStdio<null, Readable, Readable>;
  sampleRate: number;
}

function startLoopbackCapture(onStderr: (chunk: string) => void): Promise<LoopbackCapture> {
  return new Promise((resolve, reject) => {
    const helper = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', LOOPBACK_SCRIPT],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );

    let stderr = '';
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      helper.kill();
      reject(err);
    };

    const timer = setTimeout(() => {
      fail(new Error(`Loopback capture did not start within 15 s: ${stderrTail(stderr)}`));
    }, LOOPBACK_START_TIMEOUT_MS);

    helper.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      stderr += text;
      onStderr(text);

      const match = /FORMAT sr=(\d+)/.exec(stderr);
      if (match && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ helper, sampleRate: Number(match[1]) });
      }
    });

    helper.once('error', (err) => {
      fail(new Error(`Could not start the loopback helper (${err.message}).`));
    });
    helper.once('exit', (code, signal) => {
      fail(new Error(`Loopback capture stopped (${signal ?? `code ${code}`}): ${stderrTail(stderr)}`));
    });
  });
}

function stderrTail(text: string, lines = 4): string {
  const cleaned = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return cleaned.slice(-lines).join(' | ') || 'no message';
}

export class AudioRelay {
  private ffmpeg: ChildProcessWithoutNullStreams | null = null;
  private helper: ChildProcessByStdio<null, Readable, Readable> | null = null;
  private starting: Promise<void> | null = null;
  private readonly dir: string;
  private readonly playlistPath: string;
  private readonly segmentPath: string;
  private idleTimer: NodeJS.Timeout | null = null;
  private stopping = false;
  private stderr = '';
  private bytesSent = 0;
  private startedAt: number | null = null;
  private lastError: string | null = null;
  private lastAccess = Date.now();
  /** Rough counter of playlist/segment fetches, used for status. */
  private listeners = 0;

  constructor() {
    this.dir = path.join(config.dataDir, 'hls');
    this.playlistPath = path.join(this.dir, 'playlist.m3u8');
    this.segmentPath = path.join(this.dir, 'seg_%05d.ts');
  }

  get hlsDir(): string {
    return this.dir;
  }

  status(): StreamStatus {
    return {
      running: Boolean(this.ffmpeg),
      listeners: this.listeners,
      source: config.audio.capture,
      device: config.audio.capture === 'device' ? config.audio.device : '',
      bitrate: config.audio.bitrate,
      bytesSent: this.bytesSent,
      startedAt: this.startedAt,
      lastError: this.lastError,
    };
  }

  touch(): void {
    this.lastAccess = Date.now();
    this.listeners = Math.max(this.listeners, 1);
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (Date.now() - this.lastAccess >= IDLE_GRACE_MS) {
        this.killCapture();
      } else {
        this.touch();
      }
    }, IDLE_GRACE_MS);
    this.idleTimer.unref?.();
  }

  /** Attach an Express response to a single HLS file (playlist or segment). */
  handleFile(_req: Request, res: Response, filePath: string): void {
    this.touch();
    if (!fs.existsSync(filePath)) {
      if (!res.headersSent) res.status(404).json({ error: 'Not ready', code: 'STREAM_UNAVAILABLE' });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const type =
      ext === '.m3u8'
        ? 'application/vnd.apple.mpegurl'
        : ext === '.ts'
          ? 'video/mp2t'
          : 'application/octet-stream';
    // Read the whole file into memory first so a phone never receives a
    // half-written playlist/segment while ffmpeg is updating it.
    let data: Buffer;
    try {
      data = fs.readFileSync(filePath);
    } catch {
      if (!res.headersSent) res.status(404).json({ error: 'Not ready', code: 'STREAM_UNAVAILABLE' });
      return;
    }
    res.setHeader('Content-Type', type);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Length', String(data.length));
    res.status(200).send(data);
  }

  async handle(_req: Request, res: Response): Promise<void> {
    // Back-compat: /stream serves the playlist.
    await this.ensureCapture();
    this.handleFile(_req, res, this.playlistPath);
  }

  /** Kill the capture and clean up segments (used on server shutdown). */
  stop(): void {
    this.clearIdleTimer();
    this.killCapture();
  }

  async ensureCapture(): Promise<void> {
    if (this.ffmpeg) return;
    if (this.starting) return this.starting;

    if (process.platform !== 'win32') {
      throw new Error('Phase 2 audio capture is implemented for Windows only.');
    }

    this.starting = this.startCapture().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async startCapture(): Promise<void> {
    const bitrate = config.audio.bitrate;
    let inputArgs: string[];
    let helper: ChildProcessByStdio<null, Readable, Readable> | null = null;
    let description: string;

    // Prepare (clean) the HLS directory.
    fs.mkdirSync(this.dir, { recursive: true });
    for (const f of fs.readdirSync(this.dir)) {
      try {
        fs.unlinkSync(path.join(this.dir, f));
      } catch {
        /* ignore */
      }
    }

    if (config.audio.capture === 'loopback') {
      const loopback = await startLoopbackCapture((text) => {
        this.stderr = `${this.stderr}${text}`.slice(-4000);
      });
      helper = loopback.helper;
      inputArgs = ['-thread_queue_size', '1024', '-f', 's16le', '-ar', String(loopback.sampleRate), '-ac', '2', '-i', 'pipe:0'];
      description = 'default playback device (WASAPI loopback)';
    } else {
      const device = config.audio.device;
      if (!device) {
        throw new Error('AUDIO_DEVICE_NAME is empty — set it in server/.env, or use AUDIO_SOURCE=loopback.');
      }
      inputArgs = ['-thread_queue_size', '1024', '-f', 'dshow', '-audio_buffer_size', '200', '-i', `audio=${device}`];
      description = `"${device}"`;
    }

    this.stderr = '';
    const proc = spawn(config.audio.ffmpegPath, ffmpegArgs(inputArgs, bitrate, this.playlistPath, this.segmentPath), {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.helper = helper;

    proc.stderr.on('data', (chunk: Buffer) => {
      this.stderr = `${this.stderr}${chunk.toString()}`.slice(-4000);
    });

    if (helper) {
      helper.stdout.on('error', () => {
        /* the exit handler below reports the real reason */
      });
      proc.stdin?.on('error', () => {
        /* encoder closing while the capture is being torn down */
      });
      helper.stdout.pipe(proc.stdin!);

      helper.once('exit', (code, signal) => {
        if (!this.ffmpeg) return;
        this.lastError = `Loopback capture stopped (${signal ?? `code ${code}`}): ${stderrTail(this.stderr)}`;
        console.warn(`[stream] ${this.lastError}`);
        try {
          proc.stdin?.end();
        } catch {
          /* already closed */
        }
      });
    }

    await new Promise<void>((resolve, reject) => {
      let live = false;
      const timer = setTimeout(() => {
        if (live) return;
        proc.kill();
        reject(
          new Error(
            config.audio.capture === 'loopback'
              ? `No audio from the default playback device after ${FIRST_SEGMENT_TIMEOUT_MS / 1000} s: ${stderrTail(this.stderr)}`
              : `No audio from "${config.audio.device}" after ${FIRST_SEGMENT_TIMEOUT_MS / 1000} s. Check the exact name with GET /api/audio-devices.`,
          ),
        );
      }, FIRST_SEGMENT_TIMEOUT_MS);

      const poll = setInterval(() => {
        if (live) return;
        // Wait until the playlist holds a few segments so the phone starts
        // with a hold-back margin instead of at the live edge (which makes
        // ExoPlayer chase the edge and stutter).
        if (fs.existsSync(this.playlistPath)) {
          try {
            const text = fs.readFileSync(this.playlistPath, 'utf8');
            const segments = (text.match(/#EXTINF/g) ?? []).length;
            if (segments < 4) return;
          } catch {
            return;
          }
          live = true;
          clearInterval(poll);
          clearTimeout(timer);
          this.ffmpeg = proc;
          this.startedAt = Date.now();
          this.lastError = null;
          console.log(`[stream] capturing ${description} (HLS)`);
          resolve();
        }
      }, 250);

      proc.once('error', (err) => {
        clearInterval(poll);
        clearTimeout(timer);
        helper?.kill();
        this.helper = null;
        reject(new Error(`Could not start ffmpeg (${err.message}). Install it or set FFMPEG_PATH.`));
      });

      proc.once('exit', (code, signal) => {
        clearInterval(poll);
        clearTimeout(timer);
        const mine = this.helper;
        this.ffmpeg = null;
        this.helper = null;
        this.startedAt = null;
        mine?.kill();

        const message = `ffmpeg stopped (${signal ?? `code ${code}`}): ${stderrTail(this.stderr)}`;
        if (!live) {
          reject(new Error(message));
          return;
        }
        if (this.stopping) {
          this.stopping = false;
          return;
        }
        console.warn(`[stream] ${message}`);
        this.lastError = message;
      });
    });
  }

  private killCapture(): void {
    const proc = this.ffmpeg;
    const helper = this.helper;
    if (proc) this.stopping = true;
    this.ffmpeg = null;
    this.helper = null;
    this.startedAt = null;
    if (proc) proc.kill();
    if (helper) helper.kill();
    // Clean segments so a stale playlist is never served.
    try {
      for (const f of fs.readdirSync(this.dir)) fs.unlinkSync(path.join(this.dir, f));
    } catch {
      /* ignore */
    }
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }
}

export function listAudioDevices(): Promise<{ name: string; alternative: string | null }[]> {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') {
      reject(new Error('Device listing is Windows-only.'));
      return;
    }

    let output = '';
    const proc = spawn(config.audio.ffmpegPath, ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });

    proc.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    proc.once('error', (err) => reject(new Error(`Could not run ffmpeg (${err.message}).`)));

    const done = () => {
      const devices: { name: string; alternative: string | null }[] = [];
      let current: { name: string; alternative: string | null } | null = null;

      for (const line of output.split(/\r?\n/)) {
        const primary = /"([^"]+)"\s+\(audio\)/.exec(line);
        if (primary) {
          current = { name: primary[1], alternative: null };
          devices.push(current);
          continue;
        }
        const alternative = /Alternative name "([^"]+)"/.exec(line);
        if (alternative && current && !current.alternative) current.alternative = alternative[1];
      }

      resolve(devices);
    };

    proc.once('exit', done);
    setTimeout(() => {
      proc.kill();
      done();
    }, 10_000).unref();
  });
}