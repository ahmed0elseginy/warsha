import { projectEventPayloads, type EventEnvelope, type ProjectEventType, type ProjectState } from '@warsha/contracts';
import { applyProjectEvent, emptyProject } from '@warsha/model';
import { EventStore, type Db, type StoreOptions, type StoreSpec } from './eventStore.js';

const noop = (): void => undefined;

function indexNote(db: Db, noteId: string): void {
  db.prepare('DELETE FROM notes_fts WHERE note_id = ?').run(noteId);
  db.prepare('INSERT INTO notes_fts (note_id, title, body) SELECT note_id, title, body FROM notes WHERE note_id = ? AND forgotten = 0').run(noteId);
}

/** Keep the search index in step with the notes. Only notes in use can be found. */
const noteProjectors = {
  'note.added': (db: Db, e: EventEnvelope<'note.added'>) => {
    db.prepare('INSERT INTO notes (note_id, title, body) VALUES (?, ?, ?)').run(e.payload.noteId, e.payload.title, e.payload.body);
    indexNote(db, e.payload.noteId);
  },
  'note.edited': (db: Db, e: EventEnvelope<'note.edited'>) => {
    db.prepare('UPDATE notes SET title = ?, body = ? WHERE note_id = ?').run(e.payload.title, e.payload.body, e.payload.noteId);
    indexNote(db, e.payload.noteId);
  },
  'note.forgotten': (db: Db, e: EventEnvelope<'note.forgotten'>) => {
    db.prepare('UPDATE notes SET forgotten = 1 WHERE note_id = ?').run(e.payload.noteId);
    indexNote(db, e.payload.noteId);
  },
  'note.restored': (db: Db, e: EventEnvelope<'note.restored'>) => {
    db.prepare('UPDATE notes SET forgotten = 0 WHERE note_id = ?').run(e.payload.noteId);
    indexNote(db, e.payload.noteId);
  },
};

/**
 * Ids of the notes in use whose words match, best first. Every word must appear, as a
 * word or the start of one; when none match that way, any word will do.
 */
export function searchNotes(db: Db, query: string, limit = 20): string[] {
  const words = query.match(/[\p{L}\p{N}_]+/gu) ?? [];
  if (words.length === 0) return [];
  const terms = words.slice(0, 12).map((w) => `"${w}"*`);
  const find = db.prepare('SELECT note_id FROM notes_fts WHERE notes_fts MATCH ? ORDER BY bm25(notes_fts, 0, 4, 1) LIMIT ?');
  let rows = find.all(terms.join(' '), limit) as { note_id: string }[];
  if (rows.length === 0 && terms.length > 1) rows = find.all(terms.join(' OR '), limit) as { note_id: string }[];
  return rows.map((r) => r.note_id);
}

function spec(projectId: string): StoreSpec<ProjectEventType, ProjectState> {
  return {
    migrations: [
      // Thread history is read by thread, straight from the log.
      `CREATE INDEX events_thread_items ON events (json_extract(payload, '$.threadId'), seq) WHERE type = 'thread.item';`,
      // Memory (plan 3.9): the text of every note, and a full-text index of the ones in use.
      `CREATE TABLE notes (note_id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, forgotten INTEGER NOT NULL DEFAULT 0) STRICT;
       CREATE VIRTUAL TABLE notes_fts USING fts5(note_id UNINDEXED, title, body, tokenize = 'unicode61 remove_diacritics 2');`,
    ],
    projectionTables: ['notes', 'notes_fts'],
    // A project's read model lives in memory, folded by the same code clients use.
    projectors: {
      ...(Object.fromEntries(Object.keys(projectEventPayloads).map((type) => [type, noop])) as unknown as StoreSpec<ProjectEventType, ProjectState>['projectors']),
      ...noteProjectors,
    },
    state: {
      initial: () => emptyProject(projectId),
      apply: applyProjectEvent,
      ignores: ['thread.item'],
    },
  };
}

export type ProjectStore = EventStore<ProjectEventType, ProjectState>;

export function openProjectStore(
  file: string,
  options: StoreOptions & { projectId: string; ownerId: string },
): ProjectStore {
  return new EventStore(file, spec(options.projectId), options);
}
