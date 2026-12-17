const TVMAZE_BASE_URL = 'https://api.tvmaze.com';
const DEFAULT_MIN_INTERVAL_MS = 550; // ~18 req / 10s (under TVmaze's 20 req / 10s limit)
const DEFAULT_MAX_RETRIES = 5;
const REQUEST_TIMEOUT_MS = 20_000;

export interface TvMazeImage {
  medium?: string | null;
  original?: string | null;
}

export interface TvMazeChannel {
  id?: number;
  name: string;
  country?: {
    name?: string;
    code?: string | null;
    timezone?: string;
  } | null;
}

export interface TvMazeEpisode {
  id: number;
  name: string | null;
  season: number | null;
  number: number | null;
  airdate: string | null;
  airstamp: string | null;
  show?: TvMazeShow;
  _embedded?: {
    show?: TvMazeShow;
  };
}

export interface TvMazeShow {
  id: number;
  name: string;
  type?: string | null;
  language?: string | null;
  genres?: string[];
  status: string | null;
  network: TvMazeChannel | null;
  webChannel: TvMazeChannel | null;
  image: TvMazeImage | null;
  updated: number | null;
  _links?: {
    nextepisode?: {
      href?: string;
      name?: string;
    };
  };
  _embedded?: {
    nextepisode?: TvMazeEpisode;
  };
}

export interface TvMazeClientOptions {
  minIntervalMs?: number;
  maxRetries?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class TvMazeClient {
  private readonly minIntervalMs: number;
  private readonly maxRetries: number;
  private nextAllowedAt = 0;
  private requestCount = 0;

  constructor(options: TvMazeClientOptions = {}) {
    this.minIntervalMs = options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  }

  get totalRequests(): number {
    return this.requestCount;
  }

  private async waitForSlot(): Promise<void> {
    const now = Date.now();
    const waitMs = this.nextAllowedAt - now;
    if (waitMs > 0) {
      await sleep(waitMs);
    }
    this.nextAllowedAt = Date.now() + this.minIntervalMs;
  }

  private async requestJson<T>(url: string): Promise<T | null> {
    let attempt = 0;

    while (true) {
      await this.waitForSlot();
      this.requestCount++;

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

      try {
        const res = await fetch(url, {
          headers: {
            Accept: 'application/json',
            'User-Agent': 'Tracker-Database/1.0 (TVmaze sync)',
          },
          signal: controller.signal,
        });

        clearTimeout(timeout);

        if (res.status === 404) {
          return null;
        }

        if (res.status === 429 || res.status >= 500) {
          if (attempt >= this.maxRetries) {
            throw new Error(`TVmaze request failed after ${attempt + 1} attempts (${res.status}): ${url}`);
          }
          attempt++;
          const retryAfterHeader = res.headers.get('retry-after');
          const retryAfterSeconds = retryAfterHeader ? Number(retryAfterHeader) : NaN;
          const backoffMs = Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
            ? retryAfterSeconds * 1000
            : Math.min(30_000, 1500 * Math.pow(2, attempt - 1));

          console.warn(
            `[tvmaze] HTTP ${res.status} on ${url} — retrying in ${Math.round(backoffMs / 1000)}s (attempt ${attempt}/${this.maxRetries})`,
          );
          await sleep(backoffMs);
          continue;
        }

        if (!res.ok) {
          throw new Error(`TVmaze HTTP ${res.status} (${res.statusText}) for ${url}`);
        }

        return (await res.json()) as T;
      } catch (err) {
        clearTimeout(timeout);
        if (attempt >= this.maxRetries) {
          throw err;
        }
        attempt++;
        const backoffMs = Math.min(30_000, 1500 * Math.pow(2, attempt - 1));
        console.warn(
          `[tvmaze] Network error on ${url} (${(err as Error).message}) — retrying in ${Math.round(backoffMs / 1000)}s (attempt ${attempt}/${this.maxRetries})`,
        );
        await sleep(backoffMs);
      }
    }
  }

  async getShowsPage(page: number): Promise<TvMazeShow[] | null> {
    return this.requestJson<TvMazeShow[]>(`${TVMAZE_BASE_URL}/shows?page=${page}`);
  }

  async getShowWithNextEpisode(id: string): Promise<TvMazeShow | null> {
    return this.requestJson<TvMazeShow>(
      `${TVMAZE_BASE_URL}/shows/${encodeURIComponent(id)}?embed[]=nextepisode`,
    );
  }

  async getShowEpisodes(id: string): Promise<TvMazeEpisode[] | null> {
    return this.requestJson<TvMazeEpisode[]>(
      `${TVMAZE_BASE_URL}/shows/${encodeURIComponent(id)}/episodes`,
    );
  }

  async getUpdatesSinceDay(): Promise<Record<string, number>> {
    const result = await this.requestJson<Record<string, number>>(
      `${TVMAZE_BASE_URL}/updates/shows?since=day`,
    );
    return result ?? {};
  }

  async getFullSchedule(): Promise<TvMazeEpisode[]> {
    const result = await this.requestJson<TvMazeEpisode[]>(`${TVMAZE_BASE_URL}/schedule/full`);
    return result ?? [];
  }

  async getSchedule(date?: string): Promise<TvMazeEpisode[]> {
    const query = date ? `?date=${encodeURIComponent(date)}` : '';
    const result = await this.requestJson<TvMazeEpisode[]>(`${TVMAZE_BASE_URL}/schedule${query}`);
    return result ?? [];
  }

  async getWebSchedule(date?: string): Promise<TvMazeEpisode[]> {
    const query = date ? `?date=${encodeURIComponent(date)}` : '';
    const result = await this.requestJson<TvMazeEpisode[]>(
      `${TVMAZE_BASE_URL}/schedule/web${query}`,
    );
    return result ?? [];
  }

  async getEpisodeByHref(href: string): Promise<TvMazeEpisode | null> {
    const parsed = new URL(href);
    if (parsed.hostname !== 'api.tvmaze.com') {
      throw new Error(`Refusing to fetch non-TVmaze URL: ${href}`);
    }
    parsed.protocol = 'https:';
    return this.requestJson<TvMazeEpisode>(parsed.toString());
  }
}
