import { closeSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

let database;

function modelLog() {
	const directory = process.env.OPENCUT_AD_HOME || join(homedir(), "Library/Application Support/OpenCut/AdLibrary");
	const file = directory + ".model-events.sqlite";
	if (database?.file === file) return database;
	database?.db.close();
	database = undefined;
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	closeSync(openSync(file, "a", 0o600));
	const db = new DatabaseSync(file);
	db.exec(`
		PRAGMA busy_timeout=3000;
		PRAGMA journal_mode=WAL;
		CREATE TABLE IF NOT EXISTS model_event (
			seq INTEGER PRIMARY KEY AUTOINCREMENT,
			projectId TEXT NOT NULL,
			runId TEXT NOT NULL,
			payload TEXT NOT NULL
		);
		CREATE INDEX IF NOT EXISTS model_event_run ON model_event(projectId, runId, seq);
	`);
	database = {
		file,
		db,
		write: db.prepare("INSERT INTO model_event(projectId, runId, payload) VALUES (?, ?, ?)"),
		read: db.prepare("SELECT seq, payload FROM model_event WHERE projectId = ? AND runId = ? AND seq > ? ORDER BY seq LIMIT 32"),
	};
	return database;
}

export function appendModelLog(scope, { callId, phase, model, provider, text, partial }) {
	modelLog().write.run(scope.projectId, scope.runId, JSON.stringify({
		...scope, callId, phase, model, provider, text, partial, timestamp: Date.now(),
	}));
}

export function readModelLog({ projectId, runId, after }) {
	const events = modelLog().read.all(projectId, runId, after).map(({ seq, payload }) => ({ seq, ...JSON.parse(payload) }));
	return { events, nextAfter: events.at(-1)?.seq ?? after };
}
