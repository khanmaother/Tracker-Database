export const MEDIA_TYPES = ['tv', 'book', 'anime', 'manga'] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

export const ITEM_STATUSES = [
  'Running',
  'In Development',
  'To Be Determined',
  'Ended',
] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const SHOW_BUCKETS = [
  'releasing',
  'active',
  'tbd',
  'in-development',
  'completed',
] as const;
export type ShowBucket = (typeof SHOW_BUCKETS)[number];

export const NON_ENDED_BUCKETS: readonly ShowBucket[] = [
  'releasing',
  'active',
  'tbd',
  'in-development',
] as const;

export const EPISODE_SEED_DEFAULT_BUCKETS: readonly ShowBucket[] = [
  'releasing',
  'active',
  'tbd',
] as const;

export const EPISODE_SHARD_COUNT = 200;

export interface NextRelease {
  season: number | null;
  number: number | null;
  title: string;
  /** ISO calendar date in YYYY-MM-DD format */
  date: string;
  /** Full ISO 8601 timestamp with timezone offset when available */
  timestamp: string | null;
}

export interface CatalogItem {
  id: string;
  type: MediaType;
  title: string;
  status: ItemStatus;
  platform: string | null;
  /** Show language reported by provider (e.g. "English", "Japanese", "Spanish") */
  language: string | null;
  /** ISO 3166-1 alpha-2 country code of original network/channel (e.g. "US", "GB") */
  country: string | null;
  /** Provider show category (e.g. "Scripted", "Animation", "Reality", "Documentary") */
  showType: string | null;
  /** Genre tags (e.g. ["Drama", "Sci-Fi", "Thriller"]) */
  genres: string[];
  image: string | null;
  nextRelease: NextRelease | null;
  /**
   * Episode shard ID (e.g. "042" -> data/shows/episodes/042.json),
   * or null when episode history has not been cached in the repo yet.
   */
  fileId: string | null;
  /** Unix timestamp in seconds */
  updatedAt: number;
}

export type CatalogKey = `${MediaType}_${string}`;
export type CatalogMap = Record<string, CatalogItem>;
export type ShowBucketsMap = Record<ShowBucket, CatalogMap>;

export interface CompactEpisode {
  /** Season number (null for specials/unnumbered) */
  s: number | null;
  /** Episode number within season */
  n: number | null;
  /** Episode title */
  t: string;
  /** Release date in YYYY-MM-DD format (null if TBA) */
  d: string | null;
}

export interface ShowEpisodeRecord {
  id: string;
  title: string;
  updatedAt: number;
  episodes: CompactEpisode[];
}

export type EpisodeShardMap = Record<string, ShowEpisodeRecord>;

export interface CatalogMeta {
  /** Unix timestamp in seconds of the last sync that modified catalog data */
  lastSyncedAt: number;
  shardCount: number;
  counts: Record<ShowBucket, number>;
  hashes: Record<ShowBucket, string>;
  episodesCachedCount: number;
  /** Platform names sorted by total show count across all buckets (for frontend filter chips) */
  platforms: Record<string, number>;
  /** Show categories sorted by count (e.g. Scripted, Reality, Animation) */
  showTypes: Record<string, number>;
  /** Genre tags sorted by count (e.g. Drama, Comedy, Action) */
  genres: Record<string, number>;
  /** Highest provider-specific numeric ID seen (used to auto-discover brand-new shows during daily sync) */
  maxSeenIds: Partial<Record<MediaType, number>>;
}

export interface RequestedItem {
  docId: string;
  id: string;
  type: MediaType;
  /** Unix timestamp in seconds */
  requestedAt: number;
}

export type ReleaseEventType = 'announced' | 'shifted';

export interface ReleaseNotificationEvent {
  itemKey: string;
  item: CatalogItem;
  previousDate: string | null;
  releaseDate: string;
  eventType: ReleaseEventType;
}

export function makeItemKey(type: MediaType, id: string): CatalogKey {
  return `${type}_${id}`;
}

export function isMediaType(value: unknown): value is MediaType {
  return typeof value === 'string' && (MEDIA_TYPES as readonly string[]).includes(value);
}

export function isItemStatus(value: unknown): value is ItemStatus {
  return typeof value === 'string' && (ITEM_STATUSES as readonly string[]).includes(value);
}

export function isShowBucket(value: unknown): value is ShowBucket {
  return typeof value === 'string' && (SHOW_BUCKETS as readonly string[]).includes(value);
}

export function isActiveStatus(status: ItemStatus): boolean {
  return status !== 'Ended';
}

export function getShowBucket(item: Pick<CatalogItem, 'status' | 'nextRelease'>): ShowBucket {
  switch (item.status) {
    case 'Ended':
      return 'completed';
    case 'In Development':
      return 'in-development';
    case 'To Be Determined':
      return 'tbd';
    case 'Running':
      return item.nextRelease !== null ? 'releasing' : 'active';
  }
}

/**
 * Computes a deterministic zero-padded episode shard ID ("000".."199")
 * for any show ID so a show stays in the same shard across status transitions.
 */
export function computeEpisodeFileId(id: string, shardCount: number = EPISODE_SHARD_COUNT): string {
  const numeric = Number(id);
  let bucketIndex: number;
  if (Number.isInteger(numeric) && numeric >= 0) {
    bucketIndex = numeric % shardCount;
  } else {
    let hash = 0;
    for (let i = 0; i < id.length; i++) {
      hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
    }
    bucketIndex = hash % shardCount;
  }
  return String(bucketIndex).padStart(3, '0');
}
