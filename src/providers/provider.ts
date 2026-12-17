import type { CatalogItem, MediaType } from '../types.js';

export interface MediaProvider {
  readonly type: MediaType;
  /** Fetch a single catalog item by provider-specific ID. Returns null on 404. */
  fetchById(id: string): Promise<CatalogItem | null>;
  /** Fetch map of provider ID -> latest remote Unix timestamp (seconds) for recent updates. */
  fetchDeltaUpdates(): Promise<Record<string, number>>;
}
