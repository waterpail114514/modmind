import { DatabaseSync } from 'node:sqlite'
import { ConversationJournalIndex, type DiskJournalVersions } from './conversationJournalIndex'

/** SQLite owns the temporary file, including cleanup when this process exits. */
function diskVersions(): DiskJournalVersions {
  const db = new DatabaseSync('')
  db.exec('PRAGMA cache_size=-4096; CREATE TABLE versions(hash BLOB PRIMARY KEY, seq INTEGER NOT NULL) WITHOUT ROWID; BEGIN')
  const insert = db.prepare('INSERT INTO versions VALUES (?, ?) ON CONFLICT(hash) DO UPDATE SET seq = max(seq, excluded.seq)')
  return {
    add(hash, sequence) { insert.run(Buffer.from(hash, 'hex'), sequence) },
    async table() {
      db.exec('COMMIT')
      const size = Number(db.prepare('SELECT count(*) AS n FROM versions').get()!.n)
      const buffer = Buffer.allocUnsafe(size * 40)
      let offset = 0
      for (const row of db.prepare('SELECT hash, seq FROM versions ORDER BY hash').iterate()) {
        buffer.set(row.hash as Uint8Array, offset)
        buffer.writeDoubleBE(Number(row.seq), offset + 32)
        offset += 40
      }
      return buffer
    },
    close() { db.close() }
  }
}

new ConversationJournalIndex(undefined, diskVersions).get(process.argv[2]).then(
  entry => process.exit(entry ? 0 : 1),
  error => { process.parentPort?.postMessage(String(error?.message ?? error)); process.exit(1) }
)
