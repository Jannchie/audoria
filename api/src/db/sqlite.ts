import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { setDb } from './index.js'

function rebuildLegacyTracksTable(sqlite: Database.Database): void {
  sqlite.exec(`
    BEGIN;

    CREATE TABLE tracks__migrated (
      id TEXT PRIMARY KEY,
      filename TEXT NOT NULL,
      storage_backend TEXT NOT NULL,
      storage_key TEXT NOT NULL,
      cover_storage_backend TEXT,
      cover_storage_key TEXT,
      cover_content_type TEXT,
      cover_thumb_storage_backend TEXT,
      cover_thumb_storage_key TEXT,
      cover_thumb_content_type TEXT,
      cover_thumbhash TEXT,
      title TEXT,
      artists TEXT,
      album TEXT,
      source TEXT,
      source_identifier TEXT,
      duration_text TEXT,
      duration_seconds INTEGER,
      size INTEGER NOT NULL,
      content_type TEXT,
      lyrics TEXT,
      created_at INTEGER NOT NULL
    );

    INSERT INTO tracks__migrated (
      id,
      filename,
      storage_backend,
      storage_key,
      cover_storage_backend,
      cover_storage_key,
      cover_content_type,
      cover_thumb_storage_backend,
      cover_thumb_storage_key,
      cover_thumb_content_type,
      cover_thumbhash,
      title,
      artists,
      album,
      source,
      source_identifier,
      duration_text,
      duration_seconds,
      size,
      content_type,
      lyrics,
      created_at
    )
    SELECT
      id,
      filename,
      COALESCE(storage_backend, 's3'),
      storage_key,
      cover_storage_backend,
      cover_storage_key,
      cover_content_type,
      cover_thumb_storage_backend,
      cover_thumb_storage_key,
      cover_thumb_content_type,
      cover_thumbhash,
      title,
      artists,
      album,
      source,
      source_identifier,
      duration_text,
      duration_seconds,
      size,
      content_type,
      lyrics,
      created_at
    FROM tracks;

    DROP TABLE tracks;
    ALTER TABLE tracks__migrated RENAME TO tracks;

    COMMIT;
  `)
}

export function initSqlite(dbPath: string): void {
  const sqlite = new Database(dbPath)

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS tracks (
      id TEXT PRIMARY KEY,
      filename TEXT NOT NULL,
      storage_backend TEXT NOT NULL,
      storage_key TEXT NOT NULL,
      cover_storage_backend TEXT,
      cover_storage_key TEXT,
      cover_content_type TEXT,
      cover_thumb_storage_backend TEXT,
      cover_thumb_storage_key TEXT,
      cover_thumb_content_type TEXT,
      cover_thumbhash TEXT,
      cover_mask_requested_at INTEGER,
      title TEXT,
      artists TEXT,
      album TEXT,
      source TEXT,
      source_identifier TEXT,
      duration_text TEXT,
      duration_seconds INTEGER,
      size INTEGER NOT NULL,
      content_type TEXT,
      lyrics TEXT,
      lyrics_doc TEXT,
      vocals_storage_backend TEXT,
      vocals_storage_key TEXT,
      vocals_updated_at INTEGER,
      waveform TEXT,
      sort_order INTEGER,
      play_count INTEGER NOT NULL DEFAULT 0,
      skip_count INTEGER NOT NULL DEFAULT 0,
      listened_seconds INTEGER NOT NULL DEFAULT 0,
      last_played_at INTEGER,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS music_import_candidates (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      song_name TEXT NOT NULL,
      singers TEXT NOT NULL,
      album TEXT NOT NULL,
      ext TEXT NOT NULL,
      file_size TEXT NOT NULL,
      duration TEXT NOT NULL,
      cover_url TEXT,
      downloadable INTEGER NOT NULL,
      song_info_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS music_import_jobs (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      song_name TEXT NOT NULL,
      singers TEXT NOT NULL,
      status TEXT NOT NULL,
      song_info_json TEXT NOT NULL,
      track_id TEXT,
      error_message TEXT,
      progress_bytes INTEGER,
      total_bytes INTEGER,
      progress_percent INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      started_at INTEGER,
      finished_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS playlists (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS playlist_tracks (
      playlist_id TEXT NOT NULL,
      track_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (playlist_id, track_id)
    );

    CREATE INDEX IF NOT EXISTS playlist_tracks_playlist_position_idx
    ON playlist_tracks (playlist_id, position);

    CREATE INDEX IF NOT EXISTS playlist_tracks_track_idx
    ON playlist_tracks (track_id);

    CREATE TABLE IF NOT EXISTS play_events (
      id TEXT PRIMARY KEY,
      track_id TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      ended_at INTEGER,
      listened_seconds INTEGER NOT NULL DEFAULT 0,
      duration_seconds INTEGER,
      counted INTEGER NOT NULL DEFAULT 0,
      completed INTEGER NOT NULL DEFAULT 0,
      skipped INTEGER NOT NULL DEFAULT 0,
      end_reason TEXT
    );

    CREATE INDEX IF NOT EXISTS play_events_track_idx
    ON play_events (track_id);

    CREATE INDEX IF NOT EXISTS play_events_started_at_idx
    ON play_events (started_at);
  `)

  // Legacy migration: add missing columns
  const trackColumns = sqlite.prepare('PRAGMA table_info(tracks)').all() as Array<{ name: string }>
  const hasLegacyS3Key = trackColumns.some(column => column.name === 's3_key')
  const hasLegacyCoverS3Key = trackColumns.some(column => column.name === 'cover_s3_key')

  if (!trackColumns.some(column => column.name === 'storage_backend')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN storage_backend TEXT')
  }
  if (!trackColumns.some(column => column.name === 'storage_key')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN storage_key TEXT')
  }
  if (!trackColumns.some(column => column.name === 'cover_storage_backend')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN cover_storage_backend TEXT')
  }
  if (!trackColumns.some(column => column.name === 'cover_storage_key')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN cover_storage_key TEXT')
  }
  if (!trackColumns.some(column => column.name === 'cover_content_type')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN cover_content_type TEXT')
  }
  if (!trackColumns.some(column => column.name === 'cover_thumb_storage_backend')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN cover_thumb_storage_backend TEXT')
  }
  if (!trackColumns.some(column => column.name === 'cover_thumb_storage_key')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN cover_thumb_storage_key TEXT')
  }
  if (!trackColumns.some(column => column.name === 'cover_thumb_content_type')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN cover_thumb_content_type TEXT')
  }
  if (!trackColumns.some(column => column.name === 'cover_thumbhash')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN cover_thumbhash TEXT')
  }
  if (!trackColumns.some(column => column.name === 'title')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN title TEXT')
  }
  if (!trackColumns.some(column => column.name === 'artists')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN artists TEXT')
  }
  if (!trackColumns.some(column => column.name === 'album')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN album TEXT')
  }
  if (!trackColumns.some(column => column.name === 'source')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN source TEXT')
  }
  if (!trackColumns.some(column => column.name === 'source_identifier')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN source_identifier TEXT')
  }
  if (!trackColumns.some(column => column.name === 'duration_text')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN duration_text TEXT')
  }
  if (!trackColumns.some(column => column.name === 'duration_seconds')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN duration_seconds INTEGER')
  }
  if (!trackColumns.some(column => column.name === 'lyrics')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN lyrics TEXT')
  }
  if (!trackColumns.some(column => column.name === 'sort_order')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN sort_order INTEGER')
  }

  if (hasLegacyS3Key) {
    sqlite.exec(`
      UPDATE tracks
      SET
        storage_backend = COALESCE(storage_backend, 's3'),
        storage_key = COALESCE(storage_key, s3_key)
      WHERE storage_backend IS NULL
        OR storage_key IS NULL;
    `)
  }
  else {
    sqlite.exec(`
      UPDATE tracks
      SET storage_backend = COALESCE(storage_backend, 's3')
      WHERE storage_backend IS NULL;
    `)
  }

  if (hasLegacyCoverS3Key) {
    sqlite.exec(`
      UPDATE tracks
      SET
        cover_storage_backend = COALESCE(cover_storage_backend, CASE WHEN cover_s3_key IS NOT NULL THEN 's3' END),
        cover_storage_key = COALESCE(cover_storage_key, cover_s3_key)
      WHERE cover_storage_backend IS NULL
        OR cover_storage_key IS NULL;
    `)
  }

  if (hasLegacyS3Key || hasLegacyCoverS3Key) {
    rebuildLegacyTracksTable(sqlite)
  }

  // Play statistics columns (added after the legacy rebuild so they survive it)
  const statColumns = new Set((sqlite.prepare('PRAGMA table_info(tracks)').all() as Array<{ name: string }>).map(column => column.name))
  if (!statColumns.has('sort_order')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN sort_order INTEGER')
  }
  if (!statColumns.has('play_count')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN play_count INTEGER NOT NULL DEFAULT 0')
  }
  if (!statColumns.has('skip_count')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN skip_count INTEGER NOT NULL DEFAULT 0')
  }
  if (!statColumns.has('listened_seconds')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN listened_seconds INTEGER NOT NULL DEFAULT 0')
  }
  if (!statColumns.has('last_played_at')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN last_played_at INTEGER')
  }
  if (!statColumns.has('cover_mask_requested_at')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN cover_mask_requested_at INTEGER')
  }
  if (!statColumns.has('lyrics_doc')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN lyrics_doc TEXT')
  }
  if (!statColumns.has('vocals_storage_backend')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN vocals_storage_backend TEXT')
  }
  if (!statColumns.has('vocals_storage_key')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN vocals_storage_key TEXT')
  }
  if (!statColumns.has('vocals_updated_at')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN vocals_updated_at INTEGER')
  }
  if (!statColumns.has('waveform')) {
    sqlite.exec('ALTER TABLE tracks ADD COLUMN waveform TEXT')
  }

  for (const column of ['audio_sha256', 'cover_sha256', 'cover_thumb_sha256', 'cover_mask_sha256', 'vocals_sha256']) {
    if (!statColumns.has(column)) {
      sqlite.exec(`ALTER TABLE tracks ADD COLUMN ${column} TEXT`)
    }
  }

  sqlite.exec(`
    CREATE INDEX IF NOT EXISTS tracks_audio_sha256_idx ON tracks (audio_sha256);
    CREATE INDEX IF NOT EXISTS tracks_cover_sha256_idx ON tracks (cover_sha256);
    CREATE INDEX IF NOT EXISTS tracks_cover_thumb_sha256_idx ON tracks (cover_thumb_sha256);
    CREATE INDEX IF NOT EXISTS tracks_cover_mask_sha256_idx ON tracks (cover_mask_sha256);
    CREATE INDEX IF NOT EXISTS tracks_vocals_sha256_idx ON tracks (vocals_sha256);

    CREATE TABLE IF NOT EXISTS changes (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      entity TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0,
      fields TEXT,
      changed_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS changes_entity_idx ON changes (entity, entity_id);

    CREATE TABLE IF NOT EXISTS applied_ops (
      op_id TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_seen_at INTEGER,
      revoked_at INTEGER
    );

    CREATE INDEX IF NOT EXISTS devices_token_hash_idx ON devices (token_hash);

    CREATE TABLE IF NOT EXISTS offline_pins (
      entity TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      pinned_at INTEGER NOT NULL,
      PRIMARY KEY (entity, entity_id)
    );

    CREATE TABLE IF NOT EXISTS audio_cache (
      track_id TEXT PRIMARY KEY,
      size INTEGER NOT NULL,
      cached_at INTEGER NOT NULL,
      last_used_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sync_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS track_scores (
      id TEXT PRIMARY KEY,
      track_id TEXT NOT NULL,
      name TEXT NOT NULL,
      format TEXT NOT NULL,
      source TEXT NOT NULL,
      parts TEXT NOT NULL,
      sync TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS track_scores_track_idx ON track_scores (track_id);
  `)

  const importJobColumns = sqlite.prepare('PRAGMA table_info(music_import_jobs)').all() as Array<{ name: string }>
  if (!importJobColumns.some(column => column.name === 'progress_bytes')) {
    sqlite.exec('ALTER TABLE music_import_jobs ADD COLUMN progress_bytes INTEGER')
  }
  if (!importJobColumns.some(column => column.name === 'total_bytes')) {
    sqlite.exec('ALTER TABLE music_import_jobs ADD COLUMN total_bytes INTEGER')
  }
  if (!importJobColumns.some(column => column.name === 'progress_percent')) {
    sqlite.exec('ALTER TABLE music_import_jobs ADD COLUMN progress_percent INTEGER')
  }

  const drizzleDb = drizzle(sqlite)
  setDb(drizzleDb, 'sqlite')
}
