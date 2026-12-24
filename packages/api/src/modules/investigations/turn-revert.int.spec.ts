// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Real-git tests for the agent's pl_turn_revert tool: it queues an undo of a completed turn and the
 * undo runs only when the running turn ends.
 */
import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RunWorkspace } from "@prismalens/contracts";
import type { CanonicalEvent } from "@prismalens/contracts/schemas";
import { runInvestigation } from "@prismalens/engine";
import { executeTool, resultValue } from "@prismalens/integrations/harness";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { worktreeRoots } from "../../core/harness/run-worktree.js";
import { watchTools, type WatchesData } from "../gateway/tools/watches.js";
import { ThreadWatchesService } from "../threads/thread-watches.service.js";
import { tryExclusive } from "../threads/thread-gate.js";
import { activeTurns, finishRevert, queueRevert } from "./turn-revert.js";
import { readScopedChanges, revertChanges, snapshotTurn } from "./worktree-scopes.js";

vi.setConfig({ testTimeout: 15_000 });
/** For the cases with the most git runs: up to 13.6 s on a busy PC; 3x, rounded down (#1154). */
const MANY_GIT_RUNS = 40_000;

const A0 = "zero\n";
const A1 = "one, by turn 1\n";
const A2 = "two, by turn 2\n";
const USER = "three, saved by the user during turn 3\n";
const RUNNING = 3;
const FAKE = fileURLToPath(
	new URL("../../../../@prismalens/engine/src/run/__fixtures__/fake-acp-harness.mjs", import.meta.url),
);

describe("pl_turn_revert queues an undo that runs when the running turn ends", () => {
	let baseDir: string;
	let loc: string;
	let root: string;
	let ws: RunWorkspace;
	let restoreHome: () => void;
	const runId = "11111111-2222-4333-8444-777777777777";
	const sig = new AbortController().signal;

	const git = (args: string[]) =>
		execFileSync("git", ["-c", "user.email=t@t.local", "-c", "user.name=T", ...args], {
			cwd: root,
			encoding: "utf8",
		}).trim();
	const read = (p: string) => readFileSync(join(root, p), "utf8");
	const write = (p: string, s: string) => writeFileSync(join(root, p), s);
	const turn = async (seq: number, work: () => void) => {
		await snapshotTurn(ws, runId, "start", seq, sig);
		work();
		await snapshotTurn(ws, runId, "end", seq, sig);
	};
	const call = async (args: { turn?: number }) => {
		const data = { queueRevert } as unknown as WatchesData;
		const tool = watchTools(data).find((t) => t.name === "pl_turn_revert");
		if (!tool) throw new Error("pl_turn_revert missing");
		const c = await executeTool(tool, args, { runId, signal: sig, byLevel: (t, input, ctx) => t.run(input, ctx) });
		return { isError: c.isError, body: resultValue(c.output) as Record<string, unknown> };
	};
	/** Turns 1 and 2 are complete and turn 3 is running. */
	const runningThird = async () => {
		await turn(1, () => write("a.txt", A1));
		await turn(2, () => write("a.txt", A2));
		await snapshotTurn(ws, runId, "start", RUNNING, sig);
		activeTurns.set(runId, { ws, turnId: RUNNING });
	};

	beforeEach(() => {
		baseDir = mkdtempSync(join(tmpdir(), "pl-turn-revert-spec-"));
		restoreHome = openTestHome(join(baseDir, "data")).restore;
		loc = worktreeRoots()[0] as string;
		root = join(loc, `pl-${runId}`);
		mkdirSync(root, { recursive: true });
		git(["init", "-q", "-b", "main"]);
		git(["config", "core.autocrlf", "false"]);
		write("a.txt", A0);
		git(["add", "-A"]);
		git(["commit", "-q", "-m", "init"]);
		ws = {
			layout: "single",
			cwd: root,
			repos: [
				{
					name: "repo",
					dir: root,
					sourceKind: "folder",
					url: root,
					subPath: null,
					connectionId: null,
					head: git(["rev-parse", "HEAD"]),
					branch: "main",
				},
			],
		};
	});

	afterEach(() => {
		activeTurns.delete(runId);
		restoreHome();
		rmSync(baseDir, { recursive: true, force: true, maxRetries: 5 });
	});

	const runQueued = async (promptError: boolean) => {
		await turn(1, () => write("a.txt", A1));
		await turn(2, () => write("a.txt", A2));
		let queued: unknown;
		const events: CanonicalEvent[] = [];
		const afterTurn = vi.fn((turnId: number, safe: boolean) => finishRevert(runId, turnId, safe));
		for await (const event of runInvestigation({
			runId,
			// A chat records its opening message one seq ahead of its turn.
			seqStart: RUNNING - 2,
			context: {
				mode: "service-check",
			},
			harness: "opencode",
			descriptor: {
				binary: process.execPath,
				acpArgs: () => [FAKE],
				acpEnv: ({ configDir }) => ({ FAKE_MARKER: configDir }),
				configFiles: () => ({ "marker.json": "{}" }),
			},
			cwd: root,
			runDir: mkdtempSync(join(baseDir, "run-")),
			env: {
				...process.env,
				FAKE_ACP_MODE: "ok",
				FAKE_MODES: "build=Build",
				FAKE_PROMPT_ERROR: promptError
					? JSON.stringify({ code: -32603, message: "The command failed" })
					: "",
			},
			onTurn: async (phase, id, signal) => {
				await snapshotTurn(ws, runId, phase, id, signal);
				if (phase === "start") {
					activeTurns.set(runId, { ws, turnId: id });
					queued = (await call({})).body.turn;
				}
			},
			afterTurn,
		})) events.push(event);
		expect(queued).toBe(2);
		expect(afterTurn.mock.calls).toEqual([[RUNNING, !promptError]]);
		return events.filter((event) => event.kind === "turn_reverted");
	};

	it("reports a blocked undo in the transcript after a prompt error and leaves the file untouched", async () => {
		const events = await runQueued(true);
		expect(events).toMatchObject([{
			turn: 2, repo: "repo",
			result: { state: "refused", reason: "blocked", paths: [], block: "running" },
		}]);
		expect(read("a.txt")).toBe(A2);
	}, MANY_GIT_RUNS);

	it("reports the completed undo in the transcript after a normal prompt and restores the file", async () => {
		const events = await runQueued(false);
		expect(events).toMatchObject([{
			turn: 2, repo: "repo",
			result: { state: "done", paths: ["a.txt"] },
		}]);
		expect(read("a.txt")).toBe(A1);
	}, MANY_GIT_RUNS);

	it("refuses an unknown turn and the running turn, queues nothing, and writes nothing", async () => {
		await runningThird();

		const unknown = await call({ turn: 99 });
		const current = await call({ turn: RUNNING });

		expect(unknown.isError).toBe(true);
		expect(unknown.body.error).toBe("not_found");
		expect(current.isError).toBe(true);
		expect(current.body.error).toBe("invalid_input");
		expect(read("a.txt")).toBe(A2);
		expect(await finishRevert(runId, RUNNING)).toBeUndefined();
		expect(read("a.txt")).toBe(A2);
	});

	it("refuses when no turn is running", async () => {
		const r = await queueRevert(runId, 1);

		expect(r).toMatchObject({ error: "disabled" });
	});

	it("with the turn omitted it selects the latest completed turn, and says it runs when this turn ends", async () => {
		await runningThird();

		const r = await call({});

		expect(r.isError).toBe(false);
		expect(r.body).toEqual({ turn: 2, message: "queued, runs when this turn ends" });
		expect(read("a.txt")).toBe(A2);
	}, MANY_GIT_RUNS);

	it("an explicit earlier turn queues that turn, not the latest", async () => {
		await turn(1, () => write("a.txt", A1));
		await turn(2, () => write("b.txt", "two\n"));
		await snapshotTurn(ws, runId, "start", RUNNING, sig);
		activeTurns.set(runId, { ws, turnId: RUNNING });

		expect((await call({ turn: 1 })).body.turn).toBe(1);
		const end = await finishRevert(runId, RUNNING);

		expect(end?.turn).toBe(1);
		expect(end?.repo).toBe("repo");
		expect(end?.result).toMatchObject({ state: "done", paths: ["a.txt"] });
		expect([read("a.txt"), read("b.txt")]).toEqual([A0, "two\n"]);
	}, MANY_GIT_RUNS);

	it("an earlier turn whose file a later turn changed again is refused at the end and nothing is written", async () => {
		await runningThird();
		await call({ turn: 1 });

		const end = await finishRevert(runId, RUNNING);

		expect(end?.result).toMatchObject({ state: "refused", reason:"conflict", paths:["a.txt"] });
		expect(read("a.txt")).toBe(A2);
	});

	it("runs the undo only at the end: files are untouched while queued, then set back to the turn's start", async () => {
		await runningThird();
		await call({});
		write("a.txt", A2); // the running turn rewrites the same content
		expect(read("a.txt")).toBe(A2);

		const end = await finishRevert(runId, RUNNING);

		expect(end?.turn).toBe(2);
		expect(end?.from).toMatch(/^[0-9a-f]{40}$/);
		expect(end?.result).toMatchObject({ state: "done", paths: ["a.txt"] });
		expect(read("a.txt")).toBe(A1);
	});

	it("finishing a different turn id runs nothing and leaves the queue in place", async () => {
		await runningThird();
		await call({});

		expect(await finishRevert(runId, 2)).toBeUndefined();
		expect(read("a.txt")).toBe(A2);
		expect((await finishRevert(runId, RUNNING))?.result).toMatchObject({ state: "done" });
		expect(read("a.txt")).toBe(A1);
	});

	it("a user save during the turn is not overwritten: the undo refuses at the end and the save stays", async () => {
		await runningThird();
		await call({});
		write("a.txt", USER);

		const end = await finishRevert(runId, RUNNING);

		expect(end?.result).toMatchObject({ state: "refused", reason:"conflict", paths:["a.txt"] });
		expect(read("a.txt")).toBe(USER);
	});

	it("queues one turn at a time: the same turn again is accepted and another is refused with limit_reached", async () => {
		await runningThird();
		await call({ turn: 2 });

		expect((await call({ turn: 2 })).body.turn).toBe(2);
		const other = await call({ turn: 1 });

		expect(other.isError).toBe(true);
		expect(other.body.error).toBe("limit_reached");
		expect((await finishRevert(runId, RUNNING))?.turn).toBe(2);
	});

	it("the queue drains once: a second finish does nothing and a revert queued after the end is refused", async () => {
		await runningThird();
		await call({});

		const first = await finishRevert(runId, RUNNING);
		const second = await finishRevert(runId, RUNNING);

		expect(first?.result).toMatchObject({ state: "done" });
		expect(second).toBeUndefined();
		expect(read("a.txt")).toBe(A1);
		expect(await queueRevert(runId, 1)).toMatchObject({ error: "disabled" });
	});

	it("a turn that ends with nothing queued runs nothing", async () => {
		await runningThird();

		expect(await finishRevert(runId, RUNNING)).toBeUndefined();
		expect(read("a.txt")).toBe(A2);
	});

	it("Redo: undoing the done revert brings the turn's edit back", async () => {
		await runningThird();
		await call({});
		const end = await finishRevert(runId, RUNNING);
		if (end?.result.state !== "done") throw new Error(`expected done, got ${JSON.stringify(end)}`);
		expect(read("a.txt")).toBe(A1);

		const redo = await revertChanges(
			ws,
			{
				id: runId,
				repo: "repo",
				scope: "turn",
				from: end.from,
				target: { kind: "undo", revertId: end.result.revertId },
				expect: {},
			},
			{ runId, running: false, canWrite: true },
		);

		expect(redo).toMatchObject({ state: "done", paths: ["a.txt"] });
		expect(read("a.txt")).toBe(A2);
	}, MANY_GIT_RUNS);

	const idle = { runId, running: false, canWrite: true };
	const undoneBy = async (turn: number) => {
		const [repo] = (await readScopedChanges(ws, "turn", turn, idle)).repos;
		if (repo?.state !== "ok") throw new Error(`turn ${turn} did not read`);
		return repo.scoped?.undone;
	};
	const send = async (target: { kind: "turn"; seq: number } | { kind: "undo"; revertId: string }) => {
		const r = await revertChanges(ws, { id: runId, repo: "repo", scope: "turn", from: "", target, expect: {} }, idle);
		if (r.state !== "done") throw new Error(`expected done, got ${JSON.stringify(r)}`);
		return r.revertId;
	};

	it("an undone turn reads as undone, and no other turn does, until Redo brings it back", async () => {
		await turn(1, () => write("a.txt", A1));
		await turn(2, () => write("a.txt", A2));
		const id = await send({ kind: "turn", seq: 2 });
		expect([await undoneBy(1), await undoneBy(2)]).toEqual([undefined, id]);

		await send({ kind: "undo", revertId: id });
		expect(read("a.txt")).toBe(A2);
		expect(await undoneBy(2)).toBeUndefined();
	}, MANY_GIT_RUNS);

	it("a turn undone twice names the later undo", async () => {
		await turn(1, () => write("a.txt", A1));
		const first = await send({ kind: "turn", seq: 1 });
		write("a.txt", A1); // put back by hand
		const second = await send({ kind: "turn", seq: 1 });
		expect(second).not.toBe(first);
		expect(await undoneBy(1)).toBe(second);
	}, MANY_GIT_RUNS);

	it("a turn whose undo was refused does not read as undone", async () => {
		await runningThird();
		await call({});
		write("a.txt", USER);
		expect((await finishRevert(runId, RUNNING))?.result.state).toBe("refused");
		const [repo] = (await readScopedChanges(ws, "turn", 2, { runId, running: false, canWrite: true })).repos;
		if (repo?.state !== "ok") throw new Error("turn 2 did not read");
		expect(repo.scoped?.turn).toBe(2);
		expect(repo.scoped?.undone).toBeUndefined();
	}, MANY_GIT_RUNS);

	describe("an undo the user allowed", () => {
		const recorded: Record<string, unknown>[] = [];
		const service = (status: string, workspace: unknown = ws) => {
			recorded.length = 0;
			const investigationEvent = {
				aggregate: async () => ({ _max: { seq: 9 } }),
				create: async ({ data }: { data: { event: string } }) => recorded.push(JSON.parse(data.event)),
			};
			const prisma = {
				investigation: { findUnique: async () => ({ status, workspace: JSON.stringify(workspace) }) },
				$transaction: async (work: (tx: unknown) => Promise<unknown>) => work({ investigationEvent }),
			};
			return new ThreadWatchesService(prisma as never, {} as never, {} as never, {} as never, { publish: async () => {} } as never);
		};
		const twoTurns = async () => {
			await turn(1, () => write("a.txt", A1));
			await turn(2, () => write("a.txt", A2));
		};

		it("names the last completed turn before anyone is asked, and refuses one that is not there", async () => {
			await runningThird();
			const watches = service("running");
			const files = [{ path: "a.txt", additions: 1, deletions: 1 }];
			const changes = { total: 1, additions: 1, deletions: 1, files };
			expect(await watches.toUndo(runId)).toEqual({ turn: 2, action: { kind: "undo_turn", turn: 2, changes } });
			expect(await watches.toUndo(runId, 1)).toEqual({ turn: 1, action: { kind: "undo_turn", turn: 1, changes } });
			expect(await watches.toUndo(runId, 99)).toMatchObject({ error: "not_found" });
			expect(read("a.txt")).toBe(A2);
			expect(await finishRevert(runId, RUNNING)).toBeUndefined();
		});

		it("names a turn by its place in the Changes panel, which is not its place in the event log", async () => {
			await turn(5, () => write("a.txt", A1));
			await turn(41, () => {
				write("a.txt", A2);
				writeFileSync(join(root, "logo.bin"), Buffer.from([0, 1, 2, 0]));
			});
			await snapshotTurn(ws, runId, "start", 60, sig);
			activeTurns.set(runId, { ws, turnId: 60 });
			write("later.txt", USER);
			expect(await service("running").toUndo(runId)).toEqual({
				turn: 41,
				action: {
					kind: "undo_turn",
					turn: 2,
					changes: { total: 2, additions: 1, deletions: 1, files: [{ path: "a.txt", additions: 1, deletions: 1 }, { path: "logo.bin" }] },
				},
			});
		});

		it("names each file's repository when the thread has two, and leaves the totals out when one can't be read", async () => {
			const second = join(loc, `pl-${runId}-two`);
			mkdirSync(second, { recursive: true });
			const inSecond = (...args: string[]) => execFileSync("git", ["-c", "user.email=t@t.local", "-c", "user.name=T", ...args], { cwd: second, encoding: "utf8" }).trim();
			inSecond("init", "-q", "-b", "main");
			writeFileSync(join(second, "b.txt"), A0);
			inSecond("add", "-A");
			inSecond("commit", "-q", "-m", "init");
			const [first] = ws.repos;
			ws.repos.push({ ...(first as (typeof ws.repos)[number]), name: "two", dir: second, url: second, head: inSecond("rev-parse", "HEAD") });
			await turn(1, () => {
				write("a.txt", A1);
				writeFileSync(join(second, "b.txt"), A1);
			});
			await snapshotTurn(ws, runId, "start", 2, sig);
			activeTurns.set(runId, { ws, turnId: 2 });
			const watches = service("running");
			const a = { path: "repo/a.txt", additions: 1, deletions: 1 };
			expect(await watches.toUndo(runId)).toEqual({
				turn: 1,
				action: { kind: "undo_turn", turn: 1, changes: { total: 2, additions: 2, deletions: 2, files: [a, { ...a, path: "two/b.txt" }] } },
			});
			rmSync(second, { recursive: true, force: true, maxRetries: 5 });
			expect(await watches.toUndo(runId)).toEqual({ turn: 1, action: { kind: "undo_turn", turn: 1, changes: { files: [a] } } });
		});

		it("runs at once when the turn has ended: the file is back and the thread shows the undo", async () => {
			await twoTurns();
			expect(await service("completed").undoTurn(runId, 2)).toEqual({ value: { turn: 2, message: "turn 2 is undone in 1 file." } });
			expect(read("a.txt")).toBe(A1);
			expect(recorded).toEqual([
				expect.objectContaining({
					kind: "turn_reverted",
					turn: 2,
					repo: "repo",
					from: expect.stringMatching(/^[0-9a-f]{40}$/),
					result: expect.objectContaining({ state: "done", paths: ["a.txt"] }),
				}),
			]);
		});

		it("waits for the running turn's end", async () => {
			await runningThird();
			expect(await service("running").undoTurn(runId, 2)).toEqual({ value: { turn: 2, message: "queued, runs when this turn ends" } });
			expect(read("a.txt")).toBe(A2);
			expect((await finishRevert(runId, RUNNING))?.result).toMatchObject({ state: "done" });
			expect(read("a.txt")).toBe(A1);
		});

		it("keeps what the user saved since, and says so to the agent and in the thread", async () => {
			await twoTurns();
			write("a.txt", USER);
			expect(await service("completed").undoTurn(runId, 2)).toEqual({
				error: "disabled",
				message: "Turn 2 was not undone (conflict).",
				next: "Open Changes in the thread.",
			});
			expect(read("a.txt")).toBe(USER);
			expect(recorded).toMatchObject([{ kind: "turn_reverted", turn: 2, result: { state: "refused", reason: "conflict" } }]);
		});

		it("writes nothing while the next turn is starting, while another action holds the thread, or for a turn it no longer has", async () => {
			await twoTurns();
			expect(await service("pending").undoTurn(runId, 2)).toMatchObject({ error: "disabled", message: "Turn 2 was not undone (running)." });
			const release = tryExclusive(runId);
			expect(await service("completed").undoTurn(runId, 2)).toMatchObject({ error: "disabled", message: "Another action is running on this thread." });
			release?.();
			expect(await service("completed").undoTurn(runId, 99)).toMatchObject({ error: "not_found" });
			expect(await service("completed", null).undoTurn(runId, 2)).toMatchObject({ error: "not_found" });
			expect(read("a.txt")).toBe(A2);
		});
	});
});
