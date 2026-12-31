/**
 * The tables, and the few ways to use them. The table and column names, and the words in them, are in
 * the owner's live database, so they stay as they are. That's why services are still called apps here
 * and in the files that read those tables. Nowhere else.
 */
export type Row = Record<string, SqlStorageValue>;

const TABLES = `
	CREATE TABLE IF NOT EXISTS connections (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, created INTEGER NOT NULL, used INTEGER, ends INTEGER, revoked INTEGER, version INTEGER NOT NULL DEFAULT 1);
	CREATE TABLE IF NOT EXISTS apps (connection TEXT, app TEXT, PRIMARY KEY (connection, app));
	CREATE TABLE IF NOT EXISTS actions (connection TEXT, action TEXT, PRIMARY KEY (connection, action));
	CREATE TABLE IF NOT EXISTS keys (hash TEXT PRIMARY KEY, connection TEXT NOT NULL);
	CREATE TABLE IF NOT EXISTS log (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, connection TEXT, action TEXT, outcome TEXT NOT NULL, detail TEXT);
	CREATE INDEX IF NOT EXISTS log_at ON log (at);
	CREATE TABLE IF NOT EXISTS passkeys (id TEXT PRIMARY KEY, public_key TEXT NOT NULL, alg INTEGER NOT NULL, counter INTEGER NOT NULL, created INTEGER NOT NULL);
	CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, github INTEGER NOT NULL, started INTEGER NOT NULL, seen INTEGER NOT NULL);
	CREATE TABLE IF NOT EXISTS once (id TEXT PRIMARY KEY, about TEXT NOT NULL, expires INTEGER NOT NULL);
	CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT);
`;

export class Database {
	constructor(private storage: DurableObjectStorage) {
		this.run(TABLES);
	}
	run = (query: string, ...values: SqlStorageValue[]) => this.storage.sql.exec(query, ...values);
	all = (query: string, ...values: SqlStorageValue[]): Row[] => this.run(query, ...values).toArray();
	first = (query: string, ...values: SqlStorageValue[]): Row | undefined => this.all(query, ...values)[0];
	/** Does all of the work or none of it. */
	together = <T>(work: () => T): T => this.storage.transactionSync(work);
	/** Single facts, such as which setup codes were used. */
	fact = (name: string) => this.first("SELECT value FROM meta WHERE name = ?", name)?.value as string | undefined;
	setFact = (name: string, value: string) => this.run("INSERT OR REPLACE INTO meta VALUES (?, ?)", name, value);
}
