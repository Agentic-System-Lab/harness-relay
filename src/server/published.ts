// The user's templates sent to the template gallery from here (`published_templates`), and the key
// the gallery gave for each: the only way to send an update or take the template down. The key is a
// secret like an API key: in the credential store when there is one (`template-<gallery id>`), else in
// the database (RELAY_KEYRING=off, or a Linux server without a keyring). It never goes to the browser.

import type { Database } from './db';
import type { SecretStore } from './secrets';

/** A template of the user's in the gallery, as this computer knows it. */
export interface PublishedRecord {
  presetId: string;
  /** The gallery it was sent to (its website), and its id there. */
  galleryUrl: string;
  galleryId: string;
  /** The name it is shown under. */
  author: string;
  sentAt: number;
  updatedAt: number;
}

interface Row {
  preset_id: string;
  gallery_url: string;
  gallery_id: string;
  author: string;
  edit_key: string | null;
  sent_at: number;
  updated_at: number;
}

const keyName = (galleryId: string) => `template-${galleryId}`;

const toRecord = (r: Row): PublishedRecord => ({
  presetId: r.preset_id,
  galleryUrl: r.gallery_url,
  galleryId: r.gallery_id,
  author: r.author,
  sentAt: r.sent_at,
  updatedAt: r.updated_at,
});

export class PublishedTemplates {
  constructor(
    private db: Database,
    private keyring?: SecretStore,
  ) {}

  /** Every template sent from here: what the template list shows of it (no keys). */
  list(): PublishedRecord[] {
    return (this.db.prepare('SELECT * FROM published_templates').all() as unknown as Row[]).map(toRecord);
  }

  get(presetId: string): PublishedRecord | undefined {
    const r = this.db.prepare('SELECT * FROM published_templates WHERE preset_id = ?').get(presetId) as Row | undefined;
    return r ? toRecord(r) : undefined;
  }

  /** The key for a template sent from here; undefined when it is lost (a credential store that was cleared). */
  key(presetId: string): string | undefined {
    const r = this.db.prepare('SELECT * FROM published_templates WHERE preset_id = ?').get(presetId) as Row | undefined;
    if (!r) return undefined;
    if (r.edit_key) return r.edit_key;
    try {
      return this.keyring?.get(keyName(r.gallery_id)) ?? undefined;
    } catch (err) {
      console.warn(`[published] could not read a template's key from the system keyring: ${(err as Error).message}`);
      return undefined;
    }
  }

  /**
   * A template sent (or sent again): its record, and its key when the gallery gave a new one. The key
   * goes to the credential store; to the database only when there is none, or it cannot take it.
   */
  save(r: PublishedRecord, key?: string): void {
    let inDb: string | null = null;
    if (key !== undefined) {
      inDb = key;
      if (this.keyring) {
        try {
          this.keyring.set(keyName(r.galleryId), key);
          if (this.keyring.get(keyName(r.galleryId)) !== key) throw new Error('the stored key reads back differently');
          inDb = null;
        } catch (err) {
          console.warn(
            `[published] could not keep a template's key in the system keyring, keeping it in the database: ${(err as Error).message}`,
          );
        }
      }
    }
    this.db
      .prepare(
        `INSERT INTO published_templates (preset_id, gallery_url, gallery_id, author, edit_key, sent_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(preset_id) DO UPDATE SET author = excluded.author, updated_at = excluded.updated_at`,
      )
      .run(r.presetId, r.galleryUrl, r.galleryId, r.author, inDb, r.sentAt, r.updatedAt);
  }

  /** A template taken out of the gallery (or deleted here): its record and its key go. */
  forget(presetId: string): void {
    const r = this.get(presetId);
    if (!r) return;
    try {
      this.keyring?.delete(keyName(r.galleryId));
    } catch (err) {
      console.warn(`[published] could not remove a template's key from the system keyring: ${(err as Error).message}`);
    }
    this.db.prepare('DELETE FROM published_templates WHERE preset_id = ?').run(presetId);
  }
}
