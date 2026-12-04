import { spawn, type ChildProcessByStdio, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import type { Readable } from 'node:stream';
import type { Request, Response } from 'express';
import { config } from './config';

/** How long the capture survives with no listeners, so a reconnect reuses it. */
const IDLE_GRACE_MS = 15_000;
/** Per-listener socket backlog above which live chunks are dropped, not buffered. */
const MAX_BACKLOG_BYTES = 1.5 * 1024 * 1024;
/** How long ffmpeg gets to produce the first frame before the device is blamed. */
const FIRST_CHUNK_TIMEOUT_MS = 8_000;
/** PowerShell + the WASAPI client need a moment before the first PCM arrives. */
const LOOPBACK_START_TIMEOUT_MS = 15_000;
/** Compiling the C# helper plus the first ffmpeg frame is slow on a busy laptop. */
const LOOPBACK_FIRST_CHUNK_TIMEOUT_MS = 20_000;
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
 * Everything after the input: stereo 44.1 kHz MP3, which `react-native-track-player`
 * can play with no extra codec work on the phone.
 */
function ffmpegArgs(inputArgs: string[], bitrate: string): string[] {
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    // Live audio: do not let the demuxer or muxer sit on data. Without these,
    // ffmpeg happily buffers a second or more before the first phone sees a byte.
    '-fflags',
    'nobuffer',
    '-flags',
    'low_delay',
    '-max_delay',
    '0',
    ...inputArgs,
    '-ac',
    '2',
    '-ar',
    '44100',
    '-c:a',
    'libmp3lame',
    '-b:a',
    bitrate,
    // Hand every encoded frame to the pipe immediately.
    '-flush_packets',
    '1',
    '-f',
    'mp3',
    'pipe:1',
  ];
}

interface LoopbackCapture {
  helper: ChildProcessByStdio<null, Readable, Readable>;
  sampleRate: number;
}

/**
 * Starts the WASAPI loopback helper and waits for the line describing the
 * device's mix format, which decides ffmpeg's raw-input sample rate.
 */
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

/** Last useful lines of ffmpeg's stderr, collapsed onto one line for JSON. */
function stderrTail(text: string, lines = 4): string {
  const cleaned = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return cleaned.slice(-lines).join(' | ') || 'no message';
}

/**
 * Owns a single capture pipeline and broadcasts its MP3 output to every attached
 * HTTP response.
 *
 * One shared pipeline matters on Windows: DirectShow lets only one process open
 * a device at a time, so a per-request capture would make the second listener
 * fail. Sharing also means a phone that reconnects keeps the same encoder, so
 * the audio picks up where it left off instead of re-negotiating the device.
 */
export class AudioRelay {
  private ffmpeg: ChildProcessWithoutNullStreams | null = null;
  private helper: ChildProcessByStdio<null, Readable, Readable> | null = null;
  private starting: Promise<void> | null = null;
  private readonly listeners = new Set<Response>();
  private idleTimer: NodeJS.Timeout | null = null;
  /** Set while we are tearing the capture down on purpose, so the exit is not an error. */
  private stopping = false;
  private stderr = '';
  /** First bytes of this capture, replayed to late joiners so they start on a frame boundary. */
  private preamble: Buffer | null = null;
  private bytesSent = 0;
  private startedAt: number | null = null;
  private lastError: string | null = null;

  status(): StreamStatus {
    return {
      running: Boolean(this.ffmpeg),
      listeners: this.listeners.size,
      source: config.audio.capture,
      // Only meaningful for the DirectShow path; stale names confuse debugging.
      device: config.audio.capture === 'device' ? config.audio.device : '',
      bitrate: config.audio.bitrate,
      bytesSent: this.bytesSent,
      startedAt: this.startedAt,
      lastError: this.lastError,
    };
  }

  /** Attach an Express response to the live stream, starting capture if needed. */
  async handle(_req: Request, res: Response): Promise<void> {
    this.clearIdleTimer();

    try {
      await this.ensureCapture();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Audio capture failed';
      this.lastError = message;
      if (!res.headersSent) {
        res.status(503).json({
          error: message,
          code: 'STREAM_UNAVAILABLE',
          source: config.audio.capture,
          device: config.audio.capture === 'device' ? config.audio.device || null : null,
          hint:
            config.audio.capture === 'device'
              ? 'List capture devices with GET /api/audio-devices and copy the name into AUDIO_DEVICE_NAME.'
              : 'Loopback capture needs a Windows default playback device. Play something and retry.',
        });
      }
      return;
    }

    if (res.writableEnded || res.destroyed) return;

    res.writeHead(200, {
      'Content-Type': 'audio/mpeg',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'Accept-Ranges': 'none',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    // Nagle would coalesce tiny MP3 frames into 40 ms clumps on every hop.
    res.socket?.setNoDelay(true);

    if (this.preamble) res.write(this.preamble);
    this.listeners.add(res);

    const detach = () => {
      this.listeners.delete(res);
      if (this.listeners.size === 0) this.scheduleIdleStop();
    };
    res.on('close', detach);
    res.on('error', detach);
  }

  /** Kill the capture and end every listener (used on server shutdown). */
  stop(): void {
    this.clearIdleTimer();
    this.dropAllListeners();
    this.killCapture();
  }

  private onData(chunk: Buffer): void {
    this.bytesSent += chunk.length;
    if (!this.preamble) this.preamble = chunk;

    for (const res of this.listeners) {
      if (res.writableEnded || res.destroyed) {
        this.listeners.delete(res);
        continue;
      }
      // Live audio: skipping a chunk costs a click, buffering costs drift.
      if (res.writableLength > MAX_BACKLOG_BYTES) continue;
      res.write(chunk);
    }
  }

  private ensureCapture(): Promise<void> {
    if (this.ffmpeg) return Promise.resolve();
    if (this.starting) return this.starting;

    if (process.platform !== 'win32') {
      return Promise.reject(new Error('Phase 2 audio capture is implemented for Windows only.'));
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

    if (config.audio.capture === 'loopback') {
      const loopback = await startLoopbackCapture((text) => {
        this.stderr = `${this.stderr}${text}`.slice(-4000);
      });
      helper = loopback.helper;
      inputArgs = ['-f', 's16le', '-ar', String(loopback.sampleRate), '-ac', '2', '-i', 'pipe:0'];
      description = 'default playback device (WASAPI loopback)';
    } else {
      const device = config.audio.device;
      if (!device) {
        throw new Error('AUDIO_DEVICE_NAME is empty — set it in server/.env, or use AUDIO_SOURCE=loopback.');
      }
      // Keep the device buffer small (100 ms): every millisecond here is lip-sync drift.
      inputArgs = ['-f', 'dshow', '-audio_buffer_size', '100', '-i', `audio=${device}`];
      description = `"${device}"`;
    }

    this.stderr = '';
    const proc = spawn(config.audio.ffmpegPath, ffmpegArgs(inputArgs, bitrate), {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.helper = helper;

    proc.stderr.on('data', (chunk: Buffer) => {
      this.stderr = `${this.stderr}${chunk.toString()}`.slice(-4000);
    });
    proc.stdout.on('data', (chunk: Buffer) => this.onData(chunk));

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
        // Ending the encoder makes every listener's body finish, so the phone
        // reconnects and a fresh capture starts.
        this.lastError = `Loopback capture stopped (${signal ?? `code ${code}`}): ${stderrTail(this.stderr)}`;
        console.warn(`[stream] ${this.lastError}`);
        try {
          proc.stdin?.end();
        } catch {
          /* already closed */
        }
      });
    }

    const firstChunkTimeout =
      config.audio.capture === 'loopback' ? LOOPBACK_FIRST_CHUNK_TIMEOUT_MS : FIRST_CHUNK_TIMEOUT_MS;

    await new Promise<void>((resolve, reject) => {
      let live = false;
      const timer = setTimeout(() => {
        if (live) return;
        proc.kill();
        reject(
          new Error(
            config.audio.capture === 'loopback'
              ? `No audio from the default playback device after ${firstChunkTimeout / 1000} s: ${stderrTail(this.stderr)}`
              : `No audio from "${config.audio.device}" after ${firstChunkTimeout / 1000} s. Check the exact name with GET /api/audio-devices.`,
          ),
        );
      }, firstChunkTimeout);

      proc.stdout.once('data', () => {
        if (live) return;
        live = true;
        clearTimeout(timer);
        this.ffmpeg = proc;
        this.startedAt = Date.now();
        this.lastError = null;
        console.log(`[stream] capturing ${description}`);
        resolve();
      });

      proc.once('error', (err) => {
        clearTimeout(timer);
        helper?.kill();
        this.helper = null;
        reject(new Error(`Could not start ffmpeg (${err.message}). Install it or set FFMPEG_PATH.`));
      });

      proc.once('exit', (code, signal) => {
        clearTimeout(timer);
        const mine = this.helper;
        this.ffmpeg = null;
        this.helper = null;
        this.startedAt = null;
        this.preamble = null;
        mine?.kill();

        const message = `ffmpeg stopped (${signal ?? `code ${code}`}): ${stderrTail(this.stderr)}`;
        if (!live) {
          reject(new Error(message));
          return;
        }
        if (this.stopping) {
          // Idle stop or shutdown: an expected exit, not something to report.
          this.stopping = false;
          this.dropAllListeners();
          return;
        }
        // Mid-stream failure cannot be reported inside an MP3 body; ending the
        // responses makes the phone reconnect and spin up a fresh capture.
        console.warn(`[stream] ${message}`);
        this.lastError = message;
        this.dropAllListeners();
      });
    });
  }

  private dropAllListeners(): void {
    for (const res of this.listeners) {
      if (!res.writableEnded) res.end();
    }
    this.listeners.clear();
  }

  private killCapture(): void {
    const proc = this.ffmpeg;
    const helper = this.helper;
    if (proc) this.stopping = true;
    this.ffmpeg = null;
    this.helper = null;
    this.startedAt = null;
    this.preamble = null;
    if (proc) proc.kill();
    if (helper) helper.kill();
  }

  private scheduleIdleStop(): void {
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.listeners.size === 0) this.killCapture();
    }, IDLE_GRACE_MS);
    this.idleTimer.unref?.();
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }
}

/** Lists DirectShow audio capture devices (used to discover AUDIO_DEVICE_NAME). */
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
