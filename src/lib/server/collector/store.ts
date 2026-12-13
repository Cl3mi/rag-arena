/**
 * SQLite scratch store for the collector container.
 *
 * Local to the partner's machine and never transmitted — the exported
 * `report.json` is the only thing that leaves. better-sqlite3's synchronous API
 * serialises concurrent writes for us, so no pooling or migrations are needed.
 */
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { CollectorRow } from './scoring';

export class CollectorStore {
  private db: Database.Database;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.db.pragma('journal_mode = WAL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS runs (
        session_id   TEXT NOT NULL,
        system_label TEXT NOT NULL,
        query_id     TEXT NOT NULL,
        seq          INTEGER NOT NULL,
        row_json     TEXT NOT NULL,
        created_at   TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (session_id, query_id)
      );
      CREATE INDEX IF NOT EXISTS runs_session_idx ON runs(session_id, seq);
    `);
  }

  /**
   * Record one answered question. Re-submitting the same query within a session
   * overwrites the earlier attempt, so a partially-failed run can be re-run
   * without double-counting the query in the report.
   */
  insert(sessionId: string, systemLabel: string, row: CollectorRow): void {
    const next = this.db
      .prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM runs WHERE session_id = ?')
      .get(sessionId) as { seq: number };
    this.db
      .prepare(
        `INSERT INTO runs (session_id, system_label, query_id, seq, row_json)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(session_id, query_id) DO UPDATE SET
           system_label = excluded.system_label,
           row_json     = excluded.row_json,
           created_at   = datetime('now')`
      )
      .run(sessionId, systemLabel, row.queryId, next.seq, JSON.stringify(row));
  }

  rowsForSession(sessionId: string): CollectorRow[] {
    const rows = this.db
      .prepare('SELECT row_json FROM runs WHERE session_id = ? ORDER BY seq ASC')
      .all(sessionId) as { row_json: string }[];
    return rows.map((r) => JSON.parse(r.row_json) as CollectorRow);
  }

  systemLabel(sessionId: string): string | null {
    const r = this.db
      .prepare('SELECT system_label FROM runs WHERE session_id = ? ORDER BY seq ASC LIMIT 1')
      .get(sessionId) as { system_label: string } | undefined;
    return r?.system_label ?? null;
  }

  sessions(): string[] {
    const rows = this.db
      .prepare('SELECT DISTINCT session_id FROM runs ORDER BY session_id ASC')
      .all() as { session_id: string }[];
    return rows.map((r) => r.session_id);
  }

  close(): void {
    this.db.close();
  }
}

let cached: CollectorStore | null = null;

export function getCollectorStore(dbPath: string): CollectorStore {
  if (!cached) cached = new CollectorStore(dbPath);
  return cached;
}
