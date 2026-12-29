// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { generateToken } from "../host/auth/index.js";
import { WORKSPACE_LOCK_FILE } from "../host/config/index.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	awaitTrial,
	failureLine,
	readLastLogLines,
	commitUpdate,
	completePendingRestore,
	finish,
	pendingUpdate,
	readOutcome,
	readTrial,
	recordKept,
	restorePending,
	restoreSnapshot,
	SNAPSHOT_DIR,
	settleTrial,
	switchInstallerRuntime,
	takeSnapshot,
	updateCommitted,
} from "./upgrade-trial.js";

/** Deleting this folder takes its database file, then fails as a busy folder does. */
const halfDelete = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:fs", async (original) => {
	const fs = await original<typeof import("node:fs")>();
	const rmSync: typeof fs.rmSync = (path, options) => {
		if (!options?.recursive || path !== halfDelete.dir) return fs.rmSync(path, options);
		fs.rmSync(`${halfDelete.dir}/prismalens.db`);
		throw Object.assign(new Error("ENOTEMPTY"), { code: "ENOTEMPTY" });
	};
	return { ...fs, rmSync, default: { ...fs, rmSync } };
});

/** A folder another program holds open, so no rename moves it. */
const heldOpen = vi.hoisted(() => ({ dir: "" }));
/** Runs once the home's lock is gone, before anything else in this process: where another one can take it. */
const lockFreed = vi.hoisted(() => ({ path: "", then: () => {} }));
vi.mock("../host/config/held-files.js", async (original) => {
	const files = await original<typeof import("../host/config/held-files.js")>();
	const renameSync: typeof files.renameSync = (from, to) => {
		if (from === heldOpen.dir) throw Object.assign(new Error("EPERM: held open"), { code: "EPERM" });
		files.renameSync(from, to);
	};
	const unlinkSync: typeof files.unlinkSync = (path) => {
		files.unlinkSync(path);
		if (path === lockFreed.path) lockFreed.then();
	};
	return { ...files, renameSync, unlinkSync };
});

const trial = { from: "0.5.1", to: "0.5.2", channel: "installer", startedAt: "t" };
let ws: string;
const read = (name: string) => readFileSync(join(ws, "data", name), "utf8");

beforeEach(() => {
	ws = mkdtempSync(join(tmpdir(), "pl-trial-"));
	mkdirSync(join(ws, "data"));
	writeFileSync(join(ws, "data", "prismalens.db"), "old-db");
	writeFileSync(join(ws, "data", "prismalens.db-wal"), "old-wal");
});

/** What a trial's migration leaves behind. */
function migrate() {
	writeFileSync(join(ws, "data", "prismalens.db"), "new-db");
	writeFileSync(join(ws, "data", "prismalens.db-wal"), "new-wal");
	writeFileSync(join(ws, "data", "prismalens.db-shm"), "new-shm");
}

describe("settleTrial", () => {
	it("commits a healthy trial and drops the snapshot", async () => {
		takeSnapshot(ws, trial);
		migrate();
		const stop = vi.fn();
		const outcome = await settleTrial({
			workspace: ws,
			trial,
			check: async () => ({ ok: true }),
			stop,
			start: () => true,
			switchBack: () => null,
		});
		expect(outcome.result).toBe("committed");
		expect(stop).not.toHaveBeenCalled();
		expect(read("prismalens.db")).toBe("new-db");
		expect(existsSync(join(ws, SNAPSHOT_DIR))).toBe(false);
	});

	it("a healthy trial another pl upgrade judges as failed is still kept", async () => {
		takeSnapshot(ws, trial);
		migrate();
		const start = vi.fn(() => true);
		const switchBack = vi.fn(() => null);
		const stop = vi.fn(() => true);
		const judge = (check: () => Promise<{ ok: true } | { ok: false; reason: string }>) =>
			settleTrial({ workspace: ws, trial, check, stop, start, switchBack });
		await judge(async () => ({ ok: true }));

		const outcome = await judge(async () => ({ ok: false, reason: "timed out" }));

		expect(outcome).toMatchObject({ to: "0.5.2", result: "committed", restored: false, reason: "timed out" });
		expect([stop, switchBack, start].map((fn) => fn.mock.calls.length)).toEqual([0, 0, 0]);
		expect(read("prismalens.db")).toBe("new-db");
	});

	it("rolls a failed trial back: stop, restore, switch back, start", async () => {
		takeSnapshot(ws, trial);
		migrate();
		const calls: string[] = [];
		const outcome = await settleTrial({
			workspace: ws,
			trial,
			check: async () => ({ ok: false, reason: "timed out" }),
			stop: () => {
				calls.push("stop");
				return true;
			},
			switchBack: () => {
				calls.push(`switch:${read("prismalens.db")}`);
				return null;
			},
			start: () => {
				calls.push("start");
				return true;
			},
		});
		expect(calls).toEqual(["stop", "switch:old-db", "start"]);
		expect(outcome).toMatchObject({ result: "rolled-back", restored: true, reason: "timed out" });
		expect(read("prismalens.db-wal")).toBe("old-wal");
		expect(existsSync(join(ws, "data", "prismalens.db-shm"))).toBe(false);
		expect(readOutcome(ws)).toMatchObject({ result: "rolled-back", restored: true });
		expect(existsSync(join(ws, SNAPSHOT_DIR))).toBe(false);
	});

	it("leaves the previous version's pl up no restore to repeat, and records a crash before it starts", async () => {
		takeSnapshot(ws, trial);
		migrate();
		const seen: unknown[] = [];
		await settleTrial({
			workspace: ws,
			trial,
			check: async () => ({ ok: false, reason: "crashed" }),
			stop: () => true,
			switchBack: () => null,
			start: () => {
				seen.push(completePendingRestore(ws), existsSync(join(ws, SNAPSHOT_DIR)), readOutcome(ws));
				writeFileSync(join(ws, "data", "prismalens.db"), "old-db, used again");
				return true;
			},
		});
		expect(seen).toEqual([
			false,
			false,
			expect.objectContaining({
				result: "restored-only",
				restored: true,
				reason: "crashed; 0.5.1 didn't start again, so the service is stopped",
			}),
		]);
		expect(read("prismalens.db")).toBe("old-db, used again");
		expect(readOutcome(ws)).toMatchObject({ result: "rolled-back", restored: true, reason: "crashed" });
	});

	it("has nothing left to restore once another process can take the home, and says so if it is cut short there", async () => {
		takeSnapshot(ws, trial);
		migrate();
		const seen: unknown[] = [];
		lockFreed.path = join(ws, WORKSPACE_LOCK_FILE);
		lockFreed.then = () => seen.push(restorePending(ws), existsSync(join(ws, SNAPSHOT_DIR)), read("prismalens.db"), readOutcome(ws));
		try {
			await settleTrial({
				workspace: ws,
				trial,
				check: async () => ({ ok: false, reason: "crashed" }),
				stop: () => true,
				switchBack: () => null,
				start: () => true,
			});
		} finally {
			lockFreed.path = "";
		}
		expect(seen).toEqual([
			false,
			false,
			"old-db",
			expect.objectContaining({
				result: "restored-only",
				restored: true,
				reason: "crashed; switching back to 0.5.1 was cut short, so the service is stopped",
			}),
		]);
		expect(readOutcome(ws)).toMatchObject({ result: "rolled-back", restored: true, reason: "crashed" });
	});

	it.each([
		["before it finished the staged restore", false],
		["after it finished the staged restore and migrated", true],
	])("a trial that fails %s ends on the restored database, which the previous version keeps writing to", async (_, consumed) => {
		const staged = join(ws, "data", "prismalens.db.restore");
		const db = join(ws, "data", "prismalens.db");
		const finishStaged = () => {
			for (const side of ["-wal", "-shm"]) rmSync(`${db}${side}`, { force: true });
			if (existsSync(staged)) renameSync(staged, db);
		};
		writeFileSync(staged, "restored-db");
		takeSnapshot(ws, trial);
		if (consumed) {
			finishStaged();
			migrate();
		}
		let started = "";
		const outcome = await settleTrial({
			workspace: ws,
			trial,
			check: async () => ({ ok: false, reason: "crashed" }),
			stop: () => true,
			switchBack: () => null,
			start: () => {
				finishStaged();
				started = read("prismalens.db");
				writeFileSync(db, "restored-db, used again");
				// The previous version's own `pl up` looks for a restore to repeat.
				completePendingRestore(ws);
				return true;
			},
		});
		expect(outcome).toMatchObject({ result: "rolled-back", restored: true, reason: "crashed" });
		expect(started).toBe("restored-db");
		expect(read("prismalens.db")).toBe("restored-db, used again");
		expect(existsSync(staged)).toBe(false);
		expect(existsSync(join(ws, "data", "prismalens.db-wal"))).toBe(false);
		expect(readTrial(ws)).toBeNull();
	});

	it("still starts the previous version when the snapshot is only half deleted, and never restores from it again", async () => {
		takeSnapshot(ws, trial);
		migrate();
		halfDelete.dir = join(ws, SNAPSHOT_DIR);
		const outcome = await settleTrial({
			workspace: ws,
			trial,
			check: async () => ({ ok: false, reason: "crashed" }),
			stop: () => true,
			switchBack: () => null,
			start: () => {
				writeFileSync(join(ws, "data", "prismalens.db"), `${read("prismalens.db")}, used again`);
				return true;
			},
		}).finally(() => {
			halfDelete.dir = "";
		});
		expect(outcome).toMatchObject({ result: "rolled-back", restored: true, reason: "crashed" });
		expect(existsSync(join(ws, SNAPSHOT_DIR, "prismalens.db-wal"))).toBe(true);
		expect(existsSync(join(ws, SNAPSHOT_DIR, "prismalens.db"))).toBe(false);
		expect(readTrial(ws)).toBeNull();
		expect(completePendingRestore(ws)).toBe(false);
		expect(read("prismalens.db")).toBe("old-db, used again");
	});

	it.each([
		["answers once it starts again", true, { result: "committed", reason: undefined }],
		["still doesn't answer", false, { result: "committed", restored: false, reason: "timed out" }],
	])("a trial that commits while it is being stopped is started again and kept: it %s", async (_how, answers, expected) => {
		takeSnapshot(ws, trial);
		migrate();
		const started: string[] = [];
		const switchBack = vi.fn(() => null);
		const outcome = await settleTrial({
			workspace: ws,
			trial,
			check: async () => ({ ok: false, reason: "timed out" }),
			stop: () => {
				commitUpdate(ws, "0.5.2");
				return true;
			},
			switchBack,
			start: (version) => {
				started.push(version);
				return answers;
			},
		});
		expect({ result: outcome.result, reason: outcome.reason, ...(answers ? {} : { restored: outcome.restored }) }).toEqual(expected);
		expect(started).toEqual(["0.5.2"]);
		expect(switchBack).not.toHaveBeenCalled();
		expect(read("prismalens.db")).toBe("new-db");
	});

	describe("once a later update has the home", () => {
		const first = { ...trial, startedAt: "2026-01-01T00:00:00.000Z" };
		const second = { from: "0.5.2", to: "0.5.3", channel: "installer", startedAt: "2026-01-01T00:01:00.000Z" };
		const tried = () => {
			writeFileSync(join(ws, "data", "prismalens.db"), "0.5.2 wrote");
			takeSnapshot(ws, second);
			writeFileSync(join(ws, "data", "prismalens.db"), "0.5.3 wrote");
		};
		const failed = async () => ({ ok: false as const, reason: "timed out" });
		/** Judges the first update, whose version committed or was closed before the second began. */
		async function judgeFirst(over: Partial<Parameters<typeof settleTrial>[0]>) {
			const did: string[] = [];
			const outcome = await settleTrial({
				workspace: ws,
				trial: first,
				check: failed,
				stop: () => did.push("stop") > 0,
				switchBack: () => {
					did.push("switch back");
					return null;
				},
				start: (version) => did.push(`start ${version}`) > 0,
				...over,
			});
			return { result: outcome.result, did };
		}

		it.each([
			["committed", failed, () => commitUpdate(ws, "0.5.3"), { to: "0.5.3", result: "committed" }],
			["is still being tried", failed, () => {}, { to: "0.5.2", result: "committed" }],
			["is still being tried and the first one answered", async () => ({ ok: true as const }), () => {}, { to: "0.5.2", result: "committed" }],
			["was rolled back", failed, () => finish(ws, { from: "0.5.2", to: "0.5.3", result: "rolled-back", at: new Date().toISOString() }), { to: "0.5.3", result: "rolled-back" }],
		])("the first one's judgement does nothing when the later one %s", async (_how, check, then, recorded) => {
			takeSnapshot(ws, first);
			commitUpdate(ws, "0.5.2");
			tried();
			then();
			const open = readTrial(ws);

			expect(await judgeFirst({ check })).toEqual({ result: "superseded", did: [] });

			expect(readOutcome(ws)).toMatchObject(recorded);
			expect(readTrial(ws)).toEqual(open);
			expect(read("prismalens.db")).toBe("0.5.3 wrote");
		});

		it("starts the later version again when it took over while the first one was being stopped", async () => {
			takeSnapshot(ws, first);
			const did: string[] = [];
			const { result } = await judgeFirst({
				stop: () => {
					commitUpdate(ws, "0.5.2");
					tried();
					commitUpdate(ws, "0.5.3");
					return true;
				},
				start: (version) => did.push(version) > 0,
			});

			expect({ result, did }).toEqual({ result: "superseded", did: ["0.5.3"] });
			expect(readOutcome(ws)).toMatchObject({ from: "0.5.2", to: "0.5.3", result: "committed" });
			expect(read("prismalens.db")).toBe("0.5.3 wrote");
		});
	});

	it("restores nothing while another process has the home", async () => {
		takeSnapshot(ws, trial);
		migrate();
		holdElsewhere();
		const start = vi.fn(() => true);
		const outcome = await settleTrial({
			workspace: ws,
			trial,
			check: async () => ({ ok: false, reason: "crashed" }),
			stop: () => true,
			start,
			switchBack: () => null,
		});
		expect(outcome).toMatchObject({ result: "restored-only", restored: false });
		expect(start).not.toHaveBeenCalled();
		expect(read("prismalens.db")).toBe("new-db");
		expect(readTrial(ws)).toEqual(trial);
	});

	it("leaves the service stopped when the channel can't switch back", async () => {
		takeSnapshot(ws, trial);
		migrate();
		const start = vi.fn(() => true);
		const outcome = await settleTrial({
			workspace: ws,
			trial,
			check: async () => ({ ok: false, reason: "crashed" }),
			stop: () => true,
			start,
			switchBack: () => "homebrew can't reinstall 0.5.1",
		});
		expect(start).not.toHaveBeenCalled();
		expect(outcome).toMatchObject({
			result: "restored-only",
			restored: true,
			reason: "crashed; homebrew can't reinstall 0.5.1, so the service is stopped",
		});
		expect(read("prismalens.db")).toBe("old-db");
	});

	it("rolls back immediately when service probe reports failed without waiting for timeout", async () => {
		takeSnapshot(ws, trial);
		migrate();
		const logDir = join(ws, "logs");
		mkdirSync(logDir, { recursive: true });
		writeFileSync(
			join(logDir, "service.log"),
			Array.from({ length: 30 }, (_, i) => `log line ${i + 1}`).join("\n"),
		);

		const start = Date.now();
		const outcome = await settleTrial({
			workspace: ws,
			trial,
			check: () =>
				awaitTrial({
					base: "http://127.0.0.1:9999",
					instanceId: "inst",
					version: "0.5.2",
					deadlineMs: 60_000,
					intervalMs: 100,
					logPath: join(logDir, "service.log"),
					serviceProbe: () => true,
				}),
			stop: () => true,
			start: () => true,
			switchBack: () => null,
		});

		const elapsed = Date.now() - start;
		expect(elapsed).toBeLessThan(5_000);
		expect(outcome.result).toBe("rolled-back");
		expect(outcome.reason).toContain("0.5.2 exited during the trial");
		expect(outcome.reason).toContain("log line 30");
		expect(outcome.reason).not.toContain("log line 29");
		expect(outcome.reason).toContain(
			`(full log: ${join(logDir, "service.log")})`,
		);
		expect(read("prismalens.db")).toBe("old-db");
	});
});

/** A live process other than this one has the home: this test's parent. */
function holdElsewhere() {
	mkdirSync(join(ws, "run"), { recursive: true });
	writeFileSync(
		join(ws, WORKSPACE_LOCK_FILE),
		JSON.stringify({ pid: process.ppid, port: 6473, startedAt: "2026-01-01T00:00:00.000Z" }),
	);
}

describe("pendingUpdate", () => {
	const handoff = (result: string) => {
		mkdirSync(join(ws, "state", "update"), { recursive: true });
		writeFileSync(join(ws, "state", "update", "handoff.json"), JSON.stringify({ from: "0.6.0", to: "0.6.1", startedAt: 7 }));
		writeFileSync(join(ws, "state", "update", "result.json"), result);
	};

	it("is an Install and restart to this version until its handoff judged it or it committed", () => {
		handoff("{}\n");
		expect(pendingUpdate(ws, "0.6.1")).toEqual({ from: "0.6.0", to: "0.6.1", startedAt: "7" });
		expect(pendingUpdate(ws, "0.6.0")).toBeNull();
		commitUpdate(ws, "0.6.1");
		expect(pendingUpdate(ws, "0.6.1")).toBeNull();
		expect(readOutcome(ws)).toMatchObject({ from: "0.6.0", to: "0.6.1", result: "committed", startedAt: "7" });
	});

	it.each([
		["to another version, from a version that names no install", { to: "0.6.0" }],
		["to this version", { to: "0.6.1", startedAt: 3 }],
	])("is still there when the result is of an earlier install %s", (_what, result) => {
		handoff(JSON.stringify({ from: "0.5.9", result: "done", at: "t", ...result }));
		expect(pendingUpdate(ws, "0.6.1")).toEqual({ from: "0.6.0", to: "0.6.1", startedAt: "7" });
		handoff(JSON.stringify({ from: "0.6.0", to: "0.6.1", result: "done", at: "t", startedAt: 7 }));
		expect(pendingUpdate(ws, "0.6.1")).toBeNull();
	});

	it("is nothing once the handoff recorded a result, and a start then writes no outcome", () => {
		handoff(JSON.stringify({ from: "0.6.0", to: "0.6.1", result: "done", at: "t" }));
		expect(pendingUpdate(ws, "0.6.1")).toBeNull();
		commitUpdate(ws, "0.6.1");
		expect(readOutcome(ws)).toBeNull();
	});
});

describe("commitUpdate", () => {
	it("records the version that started, when it is a later one than the update was for", () => {
		takeSnapshot(ws, trial);
		commitUpdate(ws, "0.5.3");
		expect(readOutcome(ws)).toMatchObject({ from: "0.5.1", to: "0.5.3", result: "committed", startedAt: "t" });
		expect(recordKept(ws, trial, "crashed")).toMatchObject({ to: "0.5.3", reason: "crashed" });
	});

	it("throws while the snapshot can't be moved away, and the next commit moves it", () => {
		takeSnapshot(ws, trial);
		heldOpen.dir = join(ws, SNAPSHOT_DIR);
		try {
			expect(() => commitUpdate(ws, "0.5.2")).toThrow("EPERM: held open");
		} finally {
			heldOpen.dir = "";
		}
		expect(updateCommitted(ws, "t")).toBe(true);
		expect(existsSync(join(ws, SNAPSHOT_DIR))).toBe(true);

		commitUpdate(ws, "0.5.2");

		const update = dirname(join(ws, SNAPSHOT_DIR));
		expect(readdirSync(update).filter((name) => name.startsWith(basename(SNAPSHOT_DIR)))).toEqual([]);
	});
});

describe("snapshot", () => {
	it("is not taken while another process has the home", () => {
		holdElsewhere();
		const lock = join(ws, WORKSPACE_LOCK_FILE);
		expect(() => takeSnapshot(ws, trial)).toThrow(
			`Another PrismaLens process (pid ${process.ppid}, port 6473, started 2026-01-01T00:00:00.000Z) is using this workspace. Stop it first, or use --home for a separate one. Lock: ${lock}`,
		);
		expect(existsSync(join(ws, SNAPSHOT_DIR))).toBe(false);
	});

	it("snapshots data database files flat and restores them after data is removed", () => {
		const db = readFileSync(join(ws, "data", "prismalens.db"));
		const wal = readFileSync(join(ws, "data", "prismalens.db-wal"));
		takeSnapshot(ws, trial);
		expect(readdirSync(join(ws, SNAPSHOT_DIR)).sort()).toEqual(["prismalens.db", "prismalens.db-wal", "trial.json"]);
		expect(readFileSync(join(ws, SNAPSHOT_DIR, "prismalens.db"))).toEqual(db);
		expect(readFileSync(join(ws, SNAPSHOT_DIR, "prismalens.db-wal"))).toEqual(wal);
		rmSync(join(ws, "data"), { recursive: true });
		restoreSnapshot(ws);
		expect(readFileSync(join(ws, "data", "prismalens.db"))).toEqual(db);
		expect(readFileSync(join(ws, "data", "prismalens.db-wal"))).toEqual(wal);
		writeFileSync(join(ws, "data", "prismalens.db-shm"), "new-shm");
		restoreSnapshot(ws);
		expect(existsSync(join(ws, "data", "prismalens.db-shm"))).toBe(false);
	});

	it("snapshots the database a staged restore is about to put back, not the one it replaces", () => {
		writeFileSync(join(ws, "data", "prismalens.db.restore"), "restored-db");
		takeSnapshot(ws, trial);
		// What the trial does: finishes the staged restore, then migrates.
		rmSync(join(ws, "data", "prismalens.db.restore"));
		writeFileSync(join(ws, "data", "prismalens.db"), "new-db");
		restoreSnapshot(ws);
		expect(read("prismalens.db")).toBe("restored-db");
		expect(existsSync(join(ws, "data", "prismalens.db-wal"))).toBe(false);
	});

	it("keeps the first snapshot of an unfinished upgrade", () => {
		takeSnapshot(ws, trial);
		migrate();
		expect(takeSnapshot(ws, { ...trial, to: "0.5.3" }).to).toBe("0.5.2");
		expect(readFileSync(join(ws, SNAPSHOT_DIR, "prismalens.db"), "utf8")).toBe("old-db");
	});

	it("finishes a restore cut short before anything boots", () => {
		takeSnapshot(ws, trial);
		migrate();
		// A crash after the marker and the first file: the rest is still the trial's.
		writeFileSync(join(ws, SNAPSHOT_DIR, "RESTORE"), "");
		writeFileSync(join(ws, "data", "prismalens.db"), "old-db");
		expect(restorePending(ws)).toBe(true);
		expect(completePendingRestore(ws)).toBe(true);
		expect(read("prismalens.db-wal")).toBe("old-wal");
		expect(existsSync(join(ws, "data", "prismalens.db-shm"))).toBe(false);
		expect(readTrial(ws)).toBe(null);
		expect(readOutcome(ws)).toMatchObject({ result: "restored-only", restored: true });
		expect(completePendingRestore(ws)).toBe(false);
	});
});

describe("awaitTrial", () => {
	const answering = (body: object) =>
		(async () => new Response(JSON.stringify(body))) as unknown as typeof fetch;

	it("waits for this instance on the new version", async () => {
		expect(
			await awaitTrial({
				base: "http://127.0.0.1:1",
				instanceId: "a",
				version: "0.5.2",
				deadlineMs: 0,
				fetchImpl: answering({ instanceId: "a", version: "0.5.2" }),
			}),
		).toEqual({ ok: true });
	});

	it("counts a version that became ready during the last wait", async () => {
		vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
		try {
			let asked = 0;
			const ready = awaitTrial({
				base: "http://x",
				instanceId: "a",
				version: "0.5.2",
				deadlineMs: 10,
				intervalMs: 50,
				fetchImpl: (async () =>
					new Response(JSON.stringify({ instanceId: "a", version: asked++ ? "0.5.2" : "0.5.1" }))) as unknown as typeof fetch,
			});
			while (vi.getTimerCount() === 0) await new Promise((next) => setImmediate(next));
			vi.advanceTimersByTime(50);
			expect(await ready).toEqual({ ok: true });
			expect(asked).toBe(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it("fails when the old version or another instance answers", async () => {
		const old = await awaitTrial({
			base: "http://x",
			instanceId: "a",
			version: "0.5.2",
			deadlineMs: 20,
			intervalMs: 5,
			fetchImpl: answering({ instanceId: "a", version: "0.5.1" }),
		});
		expect(old).toMatchObject({ ok: false });
		expect(!old.ok && old.reason).toContain("answers as 0.5.1");
		const other = await awaitTrial({
			base: "http://x",
			instanceId: "a",
			version: "0.5.2",
			deadlineMs: 0,
			fetchImpl: answering({ instanceId: "b", version: "0.5.2" }),
		});
		expect(!other.ok && other.reason).toContain("different instance");
	});
});

describe("switchInstallerRuntime", () => {
	// #937: the installer's sh wrappers only exist on Linux and macOS; Windows uses .cmd
	it.skipIf(process.platform === "win32")(
		"points the wrappers and receipt at the kept runtime",
		() => {
			const data = join(ws, "data");
			const bin = join(ws, "bin");
			mkdirSync(join(data, "runtime", "0.5.1", "bin"), { recursive: true });
			writeFileSync(join(data, "runtime", "0.5.1", "bin", "pl"), "");
			mkdirSync(bin);
			for (const name of ["pl", "prismalens"]) {
				writeFileSync(
					join(bin, name),
					`#!/bin/sh\n# marker\nexec "${data}/runtime/0.5.2/bin/${name}" "$@"\n`,
				);
			}
			writeFileSync(join(data, "receipt"), "version=0.5.2\nchannel=installer\n");
			expect(switchInstallerRuntime({ dataDir: data, binDir: bin, version: "0.5.1" })).toBe(null);
			expect(readFileSync(join(bin, "prismalens"), "utf8")).toContain(
				`exec "${data}/runtime/0.5.1/bin/prismalens" "$@"`,
			);
			expect(statSync(join(bin, "pl")).mode & 0o777).toBe(0o755);
			expect(readFileSync(join(data, "receipt"), "utf8")).toContain("version=0.5.1\n");
		},
	);

	// install.ps1's wrappers: relative to %~dp0 inside the data root, absolute outside it.
	describe.each([
		["relative to %~dp0", (version: string, name: string) => `%~dp0..\\runtime\\${version}\\bin\\${name}.cmd`],
		[
			"absolute",
			(version: string, name: string) =>
				`C:\\Users\\ada\\AppData\\Local\\prismalens\\runtime\\${version}\\bin\\${name}.cmd`,
		],
	])("on Windows, with wrappers %s", (_form, target) => {
		const wrapper = (version: string, name: string) =>
			`@echo off\r\nrem Added by the PrismaLens installer\r\n"${target(version, name)}" %*\r\n`;
		const receipt = (version: string) => `version=${version}\r\nchannel=installer\r\n`;
		const read = (...path: string[]) => readFileSync(join(...path), "utf8");

		function installed() {
			const data = join(ws, "data");
			const bin = join(ws, "bin");
			mkdirSync(join(data, "runtime", "0.6.0", "bin"), { recursive: true });
			writeFileSync(join(data, "runtime", "0.6.0", "bin", "pl.cmd"), "");
			mkdirSync(bin);
			for (const name of ["pl", "prismalens"]) writeFileSync(join(bin, `${name}.cmd`), wrapper("0.6.1", name));
			writeFileSync(join(data, "receipt"), receipt("0.6.1"));
			return { data, bin };
		}

		it("points both .cmd wrappers and the receipt at the kept runtime", () => {
			const { data, bin } = installed();
			expect(switchInstallerRuntime({ dataDir: data, binDir: bin, version: "0.6.0", platform: "win32" })).toBe(null);
			expect(read(bin, "pl.cmd")).toBe(wrapper("0.6.0", "pl"));
			expect(read(bin, "prismalens.cmd")).toBe(wrapper("0.6.0", "prismalens"));
			expect(read(data, "receipt")).toBe(receipt("0.6.0"));
		});

		it("says the runtime is gone and changes nothing without its pl.cmd", () => {
			const { data, bin } = installed();
			rmSync(join(data, "runtime", "0.6.0", "bin", "pl.cmd"));
			// An sh wrapper beside it must not count on Windows.
			writeFileSync(join(data, "runtime", "0.6.0", "bin", "pl"), "");
			expect(switchInstallerRuntime({ dataDir: data, binDir: bin, version: "0.6.0", platform: "win32" })).toBe(
				"the installer no longer keeps 0.6.0",
			);
			expect(read(bin, "pl.cmd")).toBe(wrapper("0.6.1", "pl"));
			expect(read(bin, "prismalens.cmd")).toBe(wrapper("0.6.1", "prismalens"));
			expect(read(data, "receipt")).toBe(receipt("0.6.1"));
		});
	});

	it("says so when the previous runtime is gone", () => {
		expect(
			switchInstallerRuntime({ dataDir: ws, binDir: ws, version: "0.4.0" }),
		).toContain("no longer keeps 0.4.0");
	});

	it("restores nothing while the trial can't be stopped", async () => {
		takeSnapshot(ws, trial);
		migrate();
		const start = vi.fn(() => true);
		const switchBack = vi.fn(() => null);
		const outcome = await settleTrial({
			workspace: ws,
			trial,
			check: async () => ({ ok: false, reason: "crashed" }),
			stop: async () => false,
			start,
			switchBack,
		});
		expect(start).not.toHaveBeenCalled();
		expect(switchBack).not.toHaveBeenCalled();
		const unrestored = {
			result: "restored-only",
			restored: false,
			reason: "crashed; 0.5.2 couldn't be stopped, so nothing is restored yet and pl upgrade retries",
		};
		expect(outcome).toMatchObject(unrestored);
		expect(readOutcome(ws)).toMatchObject(unrestored);
		expect(read("prismalens.db")).toBe("new-db");
		expect(existsSync(join(ws, SNAPSHOT_DIR))).toBe(true);
	});
});

describe("trial failure reason (#673)", () => {
	const TOKEN = "pl_pair_Zq8xK2mN4vB7cT1yR9wE";
	const console = [
		"ℹ Open: http://localhost:6473/pair#" + TOKEN,
		"ℹ It works once, for 15 minutes; treat it as a password.",
		`{"level":50,"msg":"the database is locked","token":"${TOKEN}"}`,
		"\u001b[31mError: listen EADDRINUSE: address already in use 127.0.0.1:6473\u001b[39m",
		`  at Server.listen (node:net:1) token=${TOKEN}`,
	];

	it("a token in the trial's console never reaches the reason", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pl-trial-"));
		const log = join(dir, "service.log");
		writeFileSync(log, `${console.join("\n")}\n`);
		const outcome = await awaitTrial({
			base: "http://127.0.0.1:9",
			instanceId: "a",
			version: "0.5.2",
			deadlineMs: 0,
			logPath: log,
			serviceProbe: () => true,
		});
		const reason = outcome.ok ? "" : outcome.reason;
		expect(reason).not.toContain(TOKEN);
		expect(reason).toBe(
			`0.5.2 exited during the trial: Error: listen EADDRINUSE: address already in use 127.0.0.1:6473 (full log: ${log})`,
		);
		expect(failureLine([`listen failed token=${TOKEN}`])).toBe(
			"listen failed token=[redacted]",
		);
	});

	it("prefers the last error line and never the pairing link", () => {
		for (let n = 1; n <= console.length; n++) {
			expect(failureLine(console.slice(0, n)) ?? "").not.toContain(TOKEN);
		}
		expect(failureLine(console.slice(0, 4))).toBe(
			"Error: listen EADDRINUSE: address already in use 127.0.0.1:6473",
		);
		expect(failureLine(console.slice(0, 3))).toBe(
			"error: the database is locked",
		);
		expect(failureLine(console.slice(0, 1))).toBe(
			"ℹ Open: http://localhost:6473/pair#[redacted]",
		);
		expect(failureLine([])).toBeNull();
	});

	it("names the app's error, not the supervisor's line after it, and drops the record's fields", () => {
		const fields = '{"service":{"name":"prismalens-api"},"context":"Bootstrap"}';
		const supervisor = "2026-12-28T10:00:00.000Z [service] PrismaLens exited (1); starting it again in 5s";
		expect(failureLine([`ERROR: Port 6473 on 127.0.0.1 is already in use. ${fields}`, supervisor])).toBe(
			"Port 6473 on 127.0.0.1 is already in use.",
		);
		expect(failureLine(["[error] Port 6473 is in use.", supervisor])).toBe("Port 6473 is in use.");
	});

	it("redacts a bare pairing token in an error line", () => {
		const bare = generateToken();
		const reason = failureLine([`Error: pairing rejected ${bare}`]);
		expect(reason).not.toContain(bare);
		expect(reason).toBe("Error: pairing rejected [redacted]");
	});
});

describe("readLastLogLines (#776 review)", () => {
	it("reads only the end of a large log", () => {
		const dir = mkdtempSync(join(tmpdir(), "pl-log-"));
		const log = join(dir, "service.log");
		const filler = `${"x".repeat(199)}\n`.repeat(5_000);
		writeFileSync(log, `${filler}second to last\nlast\n`);
		expect(statSync(log).size).toBeGreaterThan(64 * 1024);
		expect(readLastLogLines(log, 2)).toEqual(["second to last", "last"]);
		const tail = readLastLogLines(log, 10_000);
		expect(tail.length).toBeLessThan(400);
		expect(tail.every((line) => line === "x".repeat(199) || line.includes("last"))).toBe(true);
	});

	it("returns nothing for a missing log", () => {
		expect(readLastLogLines(join(tmpdir(), "pl-no-such.log"))).toEqual([]);
	});
});
