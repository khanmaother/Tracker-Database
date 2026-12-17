import { TvMazeClient, type TvMazeEpisode, type TvMazeShow } from '../lib/tvmaze.js';
import type {
  CatalogItem,
  CompactEpisode,
  ItemStatus,
  MediaType,
  NextRelease,
} from '../types.js';
import type { MediaProvider } from './provider.js';

export function normalizeTvMazeStatus(status: string | null | undefined): ItemStatus {
  switch (status) {
    case 'Running':
      return 'Running';
    case 'In Development':
      return 'In Development';
    case 'To Be Determined':
      return 'To Be Determined';
    case 'Ended':
      return 'Ended';
    default:
      return 'To Be Determined';
  }
}

export function mapTvMazeEpisodeToNextRelease(
  episode: TvMazeEpisode | null | undefined,
): NextRelease | null {
  if (!episode || !episode.airdate || episode.airdate.trim() === '') {
    return null;
  }

  const trimmedTitle = episode.name?.trim();
  return {
    season: typeof episode.season === 'number' ? episode.season : null,
    number: typeof episode.number === 'number' ? episode.number : null,
    title: trimmedTitle && trimmedTitle.length > 0 ? trimmedTitle : 'TBA',
    date: episode.airdate.trim(),
    timestamp: episode.airstamp?.trim() || null,
  };
}

export function mapTvMazeEpisodeToCompact(episode: TvMazeEpisode): CompactEpisode {
  const trimmedTitle = episode.name?.trim();
  const trimmedDate = episode.airdate?.trim();
  return {
    s: typeof episode.season === 'number' ? episode.season : null,
    n: typeof episode.number === 'number' ? episode.number : null,
    t: trimmedTitle && trimmedTitle.length > 0 ? trimmedTitle : 'TBA',
    d: trimmedDate && trimmedDate.length > 0 ? trimmedDate : null,
  };
}

export function mapTvMazeShowToCatalogItem(
  show: TvMazeShow,
  options: {
    overrideNextRelease?: NextRelease | null;
    fileId?: string | null;
  } = {},
): CatalogItem {
  const status = normalizeTvMazeStatus(show.status);
  const platform = show.webChannel?.name?.trim() || show.network?.name?.trim() || null;
  const language = show.language?.trim() || null;
  const country =
    show.webChannel?.country?.code?.trim() || show.network?.country?.code?.trim() || null;
  const showType = show.type?.trim() || null;
  const genres = Array.isArray(show.genres)
    ? show.genres.map((g) => g.trim()).filter(Boolean)
    : [];
  const image = show.image?.medium || show.image?.original || null;

  const nextRelease =
    status === 'Ended'
      ? null
      : options.overrideNextRelease !== undefined
        ? options.overrideNextRelease
        : mapTvMazeEpisodeToNextRelease(show._embedded?.nextepisode);

  const updatedAt =
    typeof show.updated === 'number' && Number.isFinite(show.updated)
      ? show.updated
      : Math.floor(Date.now() / 1000);

  return {
    id: String(show.id),
    type: 'tv',
    title: show.name.trim(),
    status,
    platform,
    language,
    country,
    showType,
    genres,
    image,
    nextRelease,
    fileId: options.fileId ?? null,
    updatedAt,
  };
}

export class TvMazeProvider implements MediaProvider {
  readonly type: MediaType = 'tv';
  readonly client: TvMazeClient;

  constructor(client: TvMazeClient = new TvMazeClient()) {
    this.client = client;
  }

  async fetchById(id: string): Promise<CatalogItem | null> {
    const show = await this.client.getShowWithNextEpisode(id);
    if (!show) return null;
    return mapTvMazeShowToCatalogItem(show);
  }

  async fetchEpisodesById(id: string): Promise<CompactEpisode[] | null> {
    const episodes = await this.client.getShowEpisodes(id);
    if (!episodes) return null;
    return episodes.map(mapTvMazeEpisodeToCompact);
  }

  async fetchDeltaUpdates(): Promise<Record<string, number>> {
    return this.client.getUpdatesSinceDay();
  }
}

export function createProviders(): Map<MediaType, MediaProvider> {
  const map = new Map<MediaType, MediaProvider>();
  const tvProvider = new TvMazeProvider();
  map.set(tvProvider.type, tvProvider);
  // Future providers (book, anime, manga) register here.
  return map;
}
