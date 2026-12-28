// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The real handoff script, over real processes and a real SQLite database, when the new version fails. */

import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openHome, readHomeMarker } from "../config/index.js";
import { runMigrations } from "../../store/migrator/index.js";
import { generate } from "selfsigned";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { HandoffConfig } from "./update-handoff.js";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 30_000 }); // slowest test about 20 s on a fully loaded machine

const ITEMS = 500;
const fixture = (name: string) => fileURLToPath(new URL(`./__fixtures__/${name}`, import.meta.url));
const script = fileURLToPath(new URL("./update-handoff.ts", import.meta.url));
/** The fixture imports the runtime's sources, from whatever folder the handoff starts it in. */
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

let root: string;
let oldMigrations: string;
let newMigrations: string;
let seed: string;

beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), "pl-handoff-restore-"));
	oldMigrations = join(root, "migrations-old");
	newMigrations = join(root, "migrations-new");
	const base = "CREATE TABLE item (id INTEGER PRIMARY KEY, body TEXT NOT NULL);";
	for (const dir of [oldMigrations, newMigrations]) migration(dir, "20260101000000_base", base);
	migration(newMigrations, "20260102000000_note", "CREATE TABLE note (id INTEGER PRIMARY KEY, body TEXT NOT NULL);");
	seed = join(root, "seed");
	openHome(seed);
	const databaseFile = join(seed, "data", "prismalens.db");
	await runMigrations({ databaseFile, migrationsDir: oldMigrations });
	const db = new DatabaseSync(databaseFile);
	db.exec("PRAGMA journal_mode = WAL; BEGIN");
	const insert = db.prepare("INSERT INTO item (body) VALUES (?)");
	for (let i = 0; i < ITEMS; i++) insert.run(`${i} `.repeat(300));
	db.exec("COMMIT");
	db.close();
});
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

function migration(dir: string, name: string, sql: string) {
	mkdirSync(join(dir, name), { recursive: true });
	writeFileSync(join(dir, name, "migration.sql"), sql);
}

/** An install whose 0.6.1 behaves as `role`, and the handoff's config for upgrading to it from 0.6.0. */
function install(name: string, role: "crash" | "hold") {
	const dir = join(root, name);
	const home = join(dir, "home");
	const record = join(dir, "new-runtime.pid");
	cpSync(seed, home, { recursive: true });
	mkdirSync(join(home, "state", "update"), { recursive: true });
	const runtimeRoot = join(dir, "install", "runtime");
	for (const [version, as, migrations] of [
		["0.6.0", "old", oldMigrations],
		["0.6.1", role, newMigrations],
	]) {
		const bin = join(runtimeRoot, version, "bin");
		mkdirSync(bin, { recursive: true });
		const args = ["--import", TSX, fixture("handoff-runtime.mjs"), as, home, migrations, record].map((a) => `"${a}"`).join(" ");
		writeFileSync(join(bin, "pl.cmd"), `@"${process.execPath}" ${args}\r\n`);
		writeFileSync(join(bin, "pl"), `#!/bin/sh\nexec "${process.execPath}" ${args}\n`, { mode: 0o755 });
	}
	const cfg: HandoffConfig = {
		pid: 2 ** 22 + 1, // above every platform's pids in use: the old server is gone
		mode: "terminal",
		from: "0.6.0",
		to: "0.6.1",
		healthUrl: "http://127.0.0.1:1/api/instance",
		workspaceDir: home,
		startedAt: Date.now(),
		deadlineMs: 2_000,
		logPath: join(dir, "restart.log"),
		binDir: join(dir, "bin"),
		runtimeRoot,
		upArgs: [],
		platform: process.platform,
		uid: 0,
	};
	const cfgPath = join(dir, "handoff.json");
	writeFileSync(cfgPath, JSON.stringify(cfg));
	return { home, record, cfgPath, databaseFile: join(home, "data", "prismalens.db") };
}

/** Runs the handoff script, with these fixtures preloaded, to its end; its exit code, or null for a signal. */
function handoff(cfgPath: string, preload: string[] = [], env: Record<string, string> = {}): Promise<number | null> {
	const imports = ["tsx", ...preload.map((name) => pathToFileURL(fixture(name)).href)];
	const child = spawn(process.execPath, [...imports.flatMap((url) => ["--import", url]), script, cfgPath], {
		stdio: "ignore",
		env: { ...process.env, ...env },
	});
	return new Promise((resolve, reject) => {
		child.on("error", reject);
		child.on("exit", resolve);
	});
}

async function until(what: string, ready: () => boolean) {
	await vi.waitFor(() => expect(ready(), what).toBe(true), { timeout: 60_000, interval: 100 });
}

it("a new version that answers over HTTPS with a certificate for another name is kept", async () => {
	const { private: key, cert } = await generate([{ name: "commonName", value: "prismalens.example" }]);
	const instanceId = readHomeMarker(seed)?.instanceId;
	const server = createServer({ key, cert }, (_req, res) => res.end(JSON.stringify({ instanceId, version: "0.6.1" })));
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	try {
		const { home, record, cfgPath } = install("https", "hold");
		const cfg = JSON.parse(readFileSync(cfgPath, "utf8")) as HandoffConfig;
		const { port } = server.address() as AddressInfo;
		writeFileSync(cfgPath, JSON.stringify({ ...cfg, mode: "systemd", deadlineMs: 30_000, healthUrl: `https://127.0.0.1:${port}/api/instance` }));
		expect(await handoff(cfgPath)).toBe(0);
		expect(JSON.parse(readFileSync(join(home, "state", "update", "result.json"), "utf8"))).toMatchObject({
			to: "0.6.1",
			result: "done",
		});
		expect(existsSync(`${record}.old`)).toBe(false);
	} finally {
		server.close();
	}
});

describe("a failed upgrade's handoff", () => {
	it("killed at any file change of the database restore, the next start finds the whole old or the whole new database", async () => {
		const points = [1, 2, 3, 4, 5, 6, 7];
		const states = await Promise.all(
			points.map(async (nth) => {
				const { home, record, cfgPath, databaseFile } = install(`kill-${nth}`, "crash");
				const code = await handoff(cfgPath, ["deadline-from-record.mjs", "kill-at-data-write.mjs"], {
					RECORD: record,
					KILL_AT: String(nth),
					KILL_DIR: join(home, "data"),
					KILLED: `${record}.killed`,
				});
				if (!existsSync(`${record}.killed`)) return code === 0 ? "finished" : `exited ${code}`;
				// The next start: either version runs the migrator before anything opens the database.
				await runMigrations({ databaseFile, migrationsDir: newMigrations });
				const db = new DatabaseSync(databaseFile);
				const check = db.prepare("PRAGMA integrity_check").get()?.integrity_check;
				const items = db.prepare("SELECT count(*) n FROM item").get()?.n;
				const notes = db.prepare("SELECT count(*) n FROM note").get()?.n;
				db.close();
				return `${check}, ${items} items, ${notes} notes`;
			}),
		);
		const whole = { old: `ok, ${ITEMS} items, 0 notes`, new: `ok, ${ITEMS} items, 50 notes` };
		// The first change is the staged copy; its rename commits the restore. The last point is past every change.
		expect(states).toEqual([whole.new, whole.new, whole.old, whole.old, whole.old, whole.old, "finished"]);
	});

	it("restores the database only once the new version has let go of it", async () => {
		const { home, record, cfgPath } = install("hold", "hold");
		try {
			expect(await handoff(cfgPath, ["deadline-from-record.mjs"], { RECORD: record })).toBe(0);
			await until("the old version started again", () => existsSync(`${record}.old`));
			expect(JSON.parse(readFileSync(`${record}.old`, "utf8"))).toEqual({
				newRuntimeAlive: false,
				check: "ok",
				items: ITEMS,
				noteTable: 0,
			});
			const result = JSON.parse(readFileSync(join(home, "state", "update", "result.json"), "utf8"));
			expect(result.result).toBe("failed");
			expect(result.reason).toMatch(/; database restored from prismalens\.20260101000000_base-20260102000000_note\.\d+\.db$/);
		} finally {
			try {
				process.kill(Number(readFileSync(record, "utf8")), "SIGKILL");
			} catch {
				// Gone, as it should be.
			}
		}
	});
});
