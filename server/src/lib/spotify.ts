import { config, SPOTIFY_SCOPES, spotifyConfigured } from '../config';
import type { StoredTokens, TokenStore } from './tokens';

const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const API_BASE = 'https://api.spotify.com/v1';
/** Refresh a little early so a request never races the expiry. */
const EXPIRY_SKEW_MS = 60_000;

export class SpotifyApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = 'SpotifyApiError';
  }
}

export class NotAuthenticatedError extends Error {
  constructor(message = 'Host is not logged in to Spotify. Open /auth/login on the laptop.') {
    super(message);
    this.name = 'NotAuthenticatedError';
  }
}

interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
}

/**
 * Thin Spotify Web API client for the *Host's* Premium account.
 * Handles Authorization Code exchange, refresh-token rotation and single-flight
 * refreshes so a burst of mobile requests triggers at most one token call.
 */
export class SpotifyClient {
  private tokens: StoredTokens | null = null;
  private refreshing: Promise<StoredTokens> | null = null;

  constructor(private readonly store: TokenStore) {}

  async init(): Promise<this> {
    this.tokens = await this.store.load();
    return this;
  }

  get isAuthenticated(): boolean {
    return Boolean(this.tokens?.refreshToken);
  }

  get redirectUri(): string {
    return config.spotify.redirectUri;
  }

  private assertConfigured(): void {
    if (!spotifyConfigured()) {
      throw new SpotifyApiError(
        'Spotify credentials missing: set SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in server/.env',
        500,
      );
    }
  }

  buildAuthorizeUrl(state: string): string {
    this.assertConfigured();
    const params = new URLSearchParams({
      client_id: config.spotify.clientId,
      response_type: 'code',
      redirect_uri: config.spotify.redirectUri,
      scope: SPOTIFY_SCOPES.join(' '),
      state,
      show_dialog: 'true',
    });
    return `https://accounts.spotify.com/authorize?${params.toString()}`;
  }

  private basicAuth(): string {
    const raw = `${config.spotify.clientId}:${config.spotify.clientSecret}`;
    return `Basic ${Buffer.from(raw, 'utf8').toString('base64')}`;
  }

  private async requestToken(body: Record<string, string>): Promise<TokenResponse> {
    this.assertConfigured();
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: this.basicAuth(),
      },
      body: new URLSearchParams(body).toString(),
    });

    const text = await res.text();
    let json: (TokenResponse & { error?: string; error_description?: string }) | null = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* non-JSON error body */
    }

    if (!res.ok || !json?.access_token) {
      const detail = json?.error_description ?? json?.error ?? text ?? `HTTP ${res.status}`;
      throw new SpotifyApiError(`Spotify token request failed: ${detail}`, res.status, json);
    }
    return json;
  }

  /** Swap the one-time authorization code for tokens and cache them. */
  async exchangeCode(code: string): Promise<StoredTokens> {
    const json = await this.requestToken({
      grant_type: 'authorization_code',
      code,
      redirect_uri: config.spotify.redirectUri,
    });
    if (!json.refresh_token) {
      throw new SpotifyApiError('Spotify did not return a refresh token. Remove the app from your Spotify account and log in again.', 502);
    }
    return this.persist(json, json.refresh_token);
  }

  private async persist(json: TokenResponse, refreshToken: string): Promise<StoredTokens> {
    const obtainedAt = Date.now();
    const tokens: StoredTokens = {
      accessToken: json.access_token,
      refreshToken,
      expiresAt: obtainedAt + (json.expires_in ?? 3600) * 1000,
      scope: json.scope,
      obtainedAt,
    };
    this.tokens = tokens;
    await this.store.save(tokens);
    return tokens;
  }

  private async refresh(): Promise<StoredTokens> {
    const current = this.tokens ?? (await this.store.load());
    this.tokens = current;
    if (!current?.refreshToken) throw new NotAuthenticatedError();

    if (!this.refreshing) {
      this.refreshing = (async () => {
        const json = await this.requestToken({
          grant_type: 'refresh_token',
          refresh_token: current.refreshToken,
        });
        // Spotify may or may not rotate the refresh token; keep the old one if absent.
        return this.persist(json, json.refresh_token ?? current.refreshToken);
      })().finally(() => {
        this.refreshing = null;
      });
    }
    return this.refreshing;
  }

  /** Returns a valid access token, refreshing transparently when needed. */
  async accessToken(): Promise<string> {
    if (!this.tokens) this.tokens = await this.store.load();
    if (!this.tokens) throw new NotAuthenticatedError();
    if (Date.now() < this.tokens.expiresAt - EXPIRY_SKEW_MS) return this.tokens.accessToken;
    const refreshed = await this.refresh();
    return refreshed.accessToken;
  }

  /**
   * Calls the Web API. Retries once after a forced refresh on 401.
   * Spotify returns 204 with an empty body for several player endpoints.
   */
  async api<T = unknown>(pathname: string, init: RequestInit = {}, retryOn401 = true): Promise<T> {
    const token = await this.accessToken();
    const headers = new Headers(init.headers);
    headers.set('authorization', `Bearer ${token}`);
    if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');

    const res = await fetch(`${API_BASE}${pathname}`, { ...init, headers });

    if (res.status === 401 && retryOn401) {
      await this.refresh();
      return this.api<T>(pathname, init, false);
    }

    if (res.status === 204) return null as T;

    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }

    if (!res.ok) {
      const body = json as { error?: { message?: string; reason?: string } } | null;
      let message = body?.error?.message ?? `Spotify request failed (HTTP ${res.status})`;
      if (body?.error?.reason === 'NO_ACTIVE_DEVICE') {
        message = 'No active Spotify device. Open Spotify Desktop on the laptop and start a track.';
      }
      if (res.status === 403) {
        message = `${message} (403: the Host account needs Spotify Premium for playback control)`;
      }
      throw new SpotifyApiError(message, res.status, json);
    }

    return json as T;
  }
}
