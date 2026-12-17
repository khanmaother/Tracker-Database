export const MEDIA_TYPES = ['tv', 'book', 'anime', 'manga'] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

export const ITEM_STATUSES = [
  'Running',
  'In Development',
  'To Be Determined',
  'Ended',
] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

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
  image: string | null;
  nextRelease: NextRelease | null;
  /** Unix timestamp in seconds */
  updatedAt: number;
}

export type CatalogKey = `${MediaType}_${string}`;
export type CatalogMap = Record<string, CatalogItem>;

export interface CatalogMeta {
  /** Unix timestamp in seconds of the last sync that modified catalog data */
  lastSyncedAt: number;
  counts: {
    active: number;
    completed: number;
  };
  hashes: {
    active: string;
    completed: string;
  };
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

export function isActiveStatus(status: ItemStatus): boolean {
  return status !== 'Ended';
}
