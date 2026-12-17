import { cert, getApps, initializeApp, type App, type ServiceAccount } from 'firebase-admin/app';
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { getMessaging, type Messaging } from 'firebase-admin/messaging';
import {
  isMediaType,
  type ReleaseNotificationEvent,
  type RequestedItem,
} from '../types.js';

export const REQUESTED_ITEMS_COLLECTION = 'requested_items';
const FCM_TOPIC_REGEX = /^[a-zA-Z0-9-_.~%]+$/;
const FIRESTORE_BATCH_LIMIT = 450; // Stay safely under Firestore's 500-op batch limit

export interface PendingRequestsResult {
  valid: RequestedItem[];
  invalidDocIds: string[];
}

export interface NotificationDispatchResult {
  sent: number;
  failed: number;
}

function parseServiceAccount(raw: string): ServiceAccount {
  const trimmed = raw.trim();
  const jsonText = trimmed.startsWith('{')
    ? trimmed
    : Buffer.from(trimmed, 'base64').toString('utf8');

  const parsed = JSON.parse(jsonText) as ServiceAccount;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('FIREBASE_SERVICE_ACCOUNT did not parse into a JSON object');
  }
  return parsed;
}

function formatEpisodeLabel(event: ReleaseNotificationEvent): string {
  const nr = event.item.nextRelease;
  if (!nr) return '';
  const epCode =
    nr.season !== null && nr.number !== null
      ? `S${nr.season}E${nr.number}`
      : nr.season !== null
        ? `Season ${nr.season}`
        : '';
  const epTitle = nr.title && nr.title !== 'TBA' ? `"${nr.title}"` : '';
  return [epCode, epTitle].filter(Boolean).join(' ');
}

export function buildNotificationCopy(event: ReleaseNotificationEvent): {
  title: string;
  body: string;
} {
  const label = formatEpisodeLabel(event);
  const prefix = label ? `${label} ` : '';

  if (event.eventType === 'shifted' && event.previousDate) {
    return {
      title: event.item.title,
      body: `${prefix}release date moved to ${event.releaseDate} (was ${event.previousDate}).`,
    };
  }

  return {
    title: event.item.title,
    body: `${prefix}releases on ${event.releaseDate}.`,
  };
}

export class FirebaseBridge {
  private readonly app: App;
  private readonly db: Firestore;
  private readonly messaging: Messaging;

  private constructor(app: App) {
    this.app = app;
    this.db = getFirestore(this.app);
    this.messaging = getMessaging(this.app);
  }

  static fromEnv(): FirebaseBridge | null {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (!raw || raw.trim() === '') {
      return null;
    }

    const existing = getApps()[0];
    if (existing) {
      return new FirebaseBridge(existing);
    }

    const serviceAccount = parseServiceAccount(raw);
    const app = initializeApp({
      credential: cert(serviceAccount),
    });
    return new FirebaseBridge(app);
  }

  async fetchPendingRequests(): Promise<PendingRequestsResult> {
    const snapshot = await this.db.collection(REQUESTED_ITEMS_COLLECTION).get();
    const valid: RequestedItem[] = [];
    const invalidDocIds: string[] = [];

    for (const doc of snapshot.docs) {
      const data = doc.data();
      const rawId = data.id;
      const rawType = data.type;

      const id =
        typeof rawId === 'string'
          ? rawId.trim()
          : typeof rawId === 'number' && Number.isFinite(rawId)
            ? String(rawId)
            : '';

      if (!id || !isMediaType(rawType)) {
        console.warn(`[firebase] Skipping malformed request doc "${doc.id}"`);
        invalidDocIds.push(doc.id);
        continue;
      }

      let requestedAt = Math.floor(Date.now() / 1000);
      if (data.requestedAt instanceof Timestamp) {
        requestedAt = Math.floor(data.requestedAt.toMillis() / 1000);
      } else if (typeof data.requestedAt === 'number' && Number.isFinite(data.requestedAt)) {
        requestedAt =
          data.requestedAt > 1e12 ? Math.floor(data.requestedAt / 1000) : Math.floor(data.requestedAt);
      }

      valid.push({
        docId: doc.id,
        id,
        type: rawType,
        requestedAt,
      });
    }

    return { valid, invalidDocIds };
  }

  async deleteProcessedRequests(docIds: string[]): Promise<number> {
    if (docIds.length === 0) return 0;

    let deleted = 0;
    for (let i = 0; i < docIds.length; i += FIRESTORE_BATCH_LIMIT) {
      const chunk = docIds.slice(i, i + FIRESTORE_BATCH_LIMIT);
      const batch = this.db.batch();
      for (const docId of chunk) {
        batch.delete(this.db.collection(REQUESTED_ITEMS_COLLECTION).doc(docId));
      }
      await batch.commit();
      deleted += chunk.length;
    }

    return deleted;
  }

  async sendReleaseNotifications(
    events: ReleaseNotificationEvent[],
    options: { dryRun?: boolean } = {},
  ): Promise<NotificationDispatchResult> {
    const { dryRun = false } = options;
    let sent = 0;
    let failed = 0;

    for (const event of events) {
      const topic = event.itemKey;
      if (!FCM_TOPIC_REGEX.test(topic)) {
        console.warn(`[firebase] Invalid FCM topic name "${topic}" — skipping notification.`);
        failed++;
        continue;
      }

      const copy = buildNotificationCopy(event);
      if (dryRun) {
        console.log(`[firebase][dry-run] Would notify topic "${topic}": ${copy.title} — ${copy.body}`);
        sent++;
        continue;
      }

      try {
        await this.messaging.send({
          topic,
          notification: {
            title: copy.title,
            body: copy.body,
          },
          data: {
            itemKey: event.itemKey,
            type: event.item.type,
            id: event.item.id,
            releaseDate: event.releaseDate,
            previousDate: event.previousDate ?? '',
            eventType: event.eventType,
          },
        });
        sent++;
      } catch (err) {
        failed++;
        console.error(
          `[firebase] Failed to send FCM notification for topic "${topic}": ${(err as Error).message}`,
        );
      }
    }

    return { sent, failed };
  }
}
