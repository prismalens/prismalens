// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SettlePreview, ThreadCommands } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { threadKit } from "./support/thread-kit.js";
import { toolClient } from "./support/tool-client.js";

vi.setConfig({ testTimeout: 90_000 });

const pl = new ScenarioApp({ mcp: true });
const kit = threadKit(pl);
const db = () => pl.prisma();
const thread = async (data: Parameters<typeof kit.thread>[1]) => ({ id: await kit.thread("A thread", data) });
const row = async (id: string) => (await db()).thread.findUnique({ where: { id } });
const ok = <T>(path: string, body: unknown = {}) => pl.api<T>(path, { method: "POST", body });
const WAIT_MS = 30_000;
const folders: string[] = [];
const receipts: string[] = [];

/** Every script ends by itself after two minutes, so a failed test leaves nothing running for long. */
const BACKSTOP = "setTimeout(() => process.exit(99), 120_000);";
const SCRIPTS = {
	"zero.mjs": `import { writeFileSync } from "node:fs"; writeFileSync("ran-here.txt", ""); process.stdout.write("first\\nsecond\\n");`,
	"three.mjs": `process.stderr.write("broke\\n"); process.exitCode = 3;`,
	"big.mjs": `process.stdout.write(Array.from({ length: 2000 }, (_, i) => String(i).padStart(9, "0") + "\\n").join(""));`,
	"mark.mjs": `import { appendFileSync } from "node:fs"; appendFileSync("marker.txt", "x");`,
	// Writes its own pid and a child's, then exits 5 once the file named by its argument appears.
	"wait.mjs": `import { spawn } from "node:child_process"; import { existsSync, renameSync, writeFileSync } from "node:fs";
const name = process.argv[2];
const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)"], { stdio: "ignore" });
writeFileSync(name + ".tmp", JSON.stringify([process.pid, child.pid]));
renameSync(name + ".tmp", name + ".pids");
setInterval(() => { if (existsSync(name)) { child.kill(); process.stdout.write("released\\n", () => process.exit(5)); } }, 100);
${BACKSTOP}`,
};

function withScripts(dir: string) {
	for (const [name, body] of Object.entries(SCRIPTS)) writeFileSync(join(dir, name), body);
	folders.push(dir);
	return dir;
}

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
const kill = (pid: number) => {
	try {
		process.kill(pid, "SIGKILL");
	} catch {
		// Already gone.
	}
};

async function commandDir(threadId: string, id: string) {
	const { runDirFor } = await import("../../src/threads/dispatch/thread-run.js");
	return join(runDirFor(threadId), "commands", id);
}
async function receiptPid(dir: string) {
	const { readReceipt } = await import("../../src/threads/dispatch/harness-receipt.js");
	return readReceipt(dir)?.pid;
}

beforeAll(async () => {
	await pl.boot();
}, 120_000);

afterEach(async () => {
	for (const dir of receipts.splice(0)) {
		const pid = await receiptPid(dir);
		if (pid) kill(pid);
	}
	for (const dir of folders.splice(0))
		if (existsSync(dir))
			for (const f of readdirSync(dir).filter((n) => n.endsWith(".pids")))
				(JSON.parse(readFileSync(join(dir, f), "utf8")) as number[]).forEach(kill);
});

afterAll(async () => {
	await pl.dispose();
}, 30_000);

/** A stored thread in its own folder, with no run behind it. */
async function owner(accessLevel = "full-access", data: Record<string, unknown> = {}, dir?: string) {
	const folder = dir ?? join(pl.workspace, `folder-${randomUUID().slice(0, 8)}`);
	mkdirSync(folder, { recursive: true });
	withScripts(folder);
	const workspace = JSON.stringify({ layout: "folder", cwd: folder, repos: [] });
	const { id } = await thread({ accessLevel, workspace, ...data });
	return { id, folder };
}

const tool = async (threadId: string, name: string, args: Record<string, unknown> = {}) =>
	(await toolClient(pl, threadId))(name, args);
const startCall = (threadId: string, command: string, requestId: string = randomUUID()) =>
	tool(threadId, "pl_command_start", { command, reason: "a long check", requestId });
const read = async (threadId: string, id: string) => (await tool(threadId, "pl_command_read", { id })).value;
const rows = async (threadId: string) =>
	(await db()).threadCommand.findMany({ where: { threadId } });
const stateOf = async (id: string) => (await db()).threadCommand.findUnique({ where: { id } }).then((r) => r?.state);

async function track(threadId: string, id: string) {
	receipts.push(await commandDir(threadId, id));
}
async function start(threadId: string, command: string) {
	const res = await startCall(threadId, command);
	expect([res.isError, res.value.state]).toEqual([false, "running"]);
	const id = res.value.id as string;
	await track(threadId, id);
	return id;
}
const ended = (threadId: string, id: string) =>
	eventually(() => read(threadId, id), (v) => v.state !== "running", `command ${id} to end`, WAIT_MS);

/** A `wait.mjs` command that is up, with the pids of it and its child. */
async function waiting(threadId: string, folder: string, name = "go") {
	const id = await start(threadId, `node wait.mjs ${name}`);
	const pids = await pidsOf(folder, name);
	return { id, pids, release: () => writeFileSync(join(folder, name), "") };
}
async function pidsOf(folder: string, name: string) {
	const file = join(folder, `${name}.pids`);
	await eventually(async () => existsSync(file), Boolean, `${file} to be written`, WAIT_MS);
	const pids = JSON.parse(readFileSync(file, "utf8")) as number[];
	expect(pids.map(alive)).toEqual([true, true]);
	return pids;
}
const gone = (pids: number[]) =>
	eventually(async () => pids.map(alive), (a) => !a.includes(true), `pids ${pids} to be gone`, WAIT_MS);

/** A real thread held mid-turn at Full access; `release` lets the turn close. */
async function heldTurn(accessLevel = "full-access", scripts = true) {
	const key = `command-${randomUUID()}`;
	const { threadId: id } = await pl.api<{ threadId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: `fake-session:held-first-turn ${key}`, accessLevel },
	});
	await eventually(
		async () => (await db()).threadEvent.findMany({ where: { threadId: id } }),
		(es) => es.some((e) => (JSON.parse(e.event) as { kind: string }).kind === "turn_input"),
		"the turn to begin",
		WAIT_MS,
	);
	const { cwd } = JSON.parse((await row(id))?.workspace as string) as { cwd: string };
	await eventually(async () => existsSync(cwd), Boolean, "the turn's folder to be made", WAIT_MS);
	const folder = scripts ? withScripts(cwd) : cwd;
	return { id, folder, release: () => releaseRun(key, pl.fakeState) };
}

async function restart() {
	await pl.stop();
	await pl.boot();
}

async function cards(threadId: string) {
	const asks = await (await db()).toolAsk.findMany({ where: { threadId } });
	return asks.map((r) => ({ askId: r.askId, ...(JSON.parse(r.ask) as { title: string; detail: string; permission: { options: { name: string }[] } }) }));
}
const answer = (threadId: string, askId: string, decision: "approve" | "deny") =>
	ok(`${threadPath(threadId)}/asks/${askId}`, { answer: { kind: "permission", decision } });
const actionIs = (callerId: string, state: string) =>
	eventually(
		async () => (await (await db()).pendingAction.findFirst({ where: { callerId } }))?.state,
		(s) => s === state,
		`the action to be ${state}`,
		WAIT_MS,
	);

describe("A command's end is recorded", () => {
	it("Given commands exiting 0 and 3 in the thread's folder, Then each reads exited with its code, output and byte count, and the list is newest first without output", async () => {
		const t = await owner();
		const zero = await start(t.id, "node zero.mjs");
		expect(await ended(t.id, zero)).toMatchObject({ id: zero, command: "node zero.mjs", state: "exited", exitCode: 0, output: "first\nsecond\n", outputBytes: 13 });
		expect(existsSync(join(t.folder, "ran-here.txt"))).toBe(true);
		const three = await start(t.id, "node three.mjs");
		expect(await ended(t.id, three)).toMatchObject({ state: "exited", exitCode: 3, output: "broke\n", outputBytes: 6 });
		const list = (await tool(t.id, "pl_command_read")).value.commands as Record<string, unknown>[];
		expect(list.map((c) => [c.id, c.state, c.exitCode, "output" in c])).toEqual([
			[three, "exited", 3, false],
			[zero, "exited", 0, false],
		]);
	});

	it("Given 20000 bytes of output, Then output is exactly the last 8192 and outputBytes is 20000", async () => {
		const t = await owner();
		const all = Array.from({ length: 2000 }, (_, i) => `${String(i).padStart(9, "0")}\n`).join("");
		const id = await start(t.id, "node big.mjs");
		const view = await ended(t.id, id);
		expect([view.outputBytes, view.output]).toEqual([20_000, all.slice(-8192)]);
	});

	it("Given a thread with no folder, Then the start is refused as disabled and no row is written", async () => {
		const { id } = await thread({ accessLevel: "full-access" });
		const res = await startCall(id, "node zero.mjs");
		expect([res.isError, res.value.error]).toEqual([true, "disabled"]);
		expect(await rows(id)).toEqual([]);
	});
});

describe("A command outlives the turn and PrismaLens", () => {
	it("Given the starting turn ends and PrismaLens restarts, Then the command is still running and later records its exit", async () => {
		const turn = await heldTurn();
		const cmd = await waiting(turn.id, turn.folder);
		turn.release();
		await eventually(() => pl.thread(turn.id), (i) => i.status === "completed", "the turn to end", WAIT_MS);
		expect([(await read(turn.id, cmd.id)).state, cmd.pids.map(alive)]).toEqual(["running", [true, true]]);
		await restart();
		expect([(await read(turn.id, cmd.id)).state, cmd.pids.map(alive)]).toEqual(["running", [true, true]]);
		cmd.release();
		expect(await ended(turn.id, cmd.id)).toMatchObject({ state: "exited", exitCode: 5, output: "released\n" });
	});

	it("Given a command that ends while PrismaLens is down, Then the next boot records its real exit code", async () => {
		const t = await owner();
		const cmd = await waiting(t.id, t.folder);
		const dir = await commandDir(t.id, cmd.id);
		await pl.stop();
		expect(cmd.pids.map(alive)).toEqual([true, true]);
		cmd.release();
		await eventually(async () => existsSync(join(dir, "result.json")), Boolean, "result.json", WAIT_MS);
		await pl.boot();
		await eventually(() => stateOf(cmd.id), (s) => s === "exited", "the row to read exited", WAIT_MS);
		expect(await read(t.id, cmd.id)).toMatchObject({ state: "exited", exitCode: 5, output: "released\n", outputBytes: 9 });
	});

	it("Given processes killed with no result while PrismaLens is down, Then it reads unknown with a note and no exit code", async () => {
		const t = await owner();
		const cmd = await waiting(t.id, t.folder);
		const dir = await commandDir(t.id, cmd.id);
		const wrapper = await receiptPid(dir);
		expect(typeof wrapper).toBe("number");
		await pl.stop();
		kill(wrapper as number);
		cmd.pids.forEach(kill);
		await gone([wrapper as number, ...cmd.pids]);
		expect(existsSync(join(dir, "result.json"))).toBe(false);
		await pl.boot();
		const view = await ended(t.id, cmd.id);
		expect([view.state, "exitCode" in view]).toEqual(["unknown", false]);
		expect(view.note).toEqual(expect.stringMatching(/\S/));
	});
});

/** One pass over the due wakes, as the beat does every 30 seconds. */
async function beat() {
	const { SessionLifecycleService } = await import("../../src/automation/wakes/session-lifecycle.service.js");
	await pl.resolve<InstanceType<typeof SessionLifecycleService>>(SessionLifecycleService)!.process(new Date());
}
const wakesOf = async (threadId: string) =>
	(await (await db()).threadWake.findMany({ where: { threadId, kind: "command" } })).map((w) => ({ id: w.id, state: w.state, held: w.stoppedAt !== null }));
/** The messages a wake sent the thread's agent, as recorded. */
const woken = async (threadId: string) =>
	(await (await db()).threadEvent.findMany({ where: { threadId }, orderBy: { seq: "asc" } }))
		.map((e) => JSON.parse(e.event) as { kind: string; text?: string; origin?: { kind: string; id?: string } })
		.filter((e) => e.kind === "operator_message" && e.origin?.kind === "wake")
		.map((e) => ({ id: e.origin?.id, text: e.text }));
const idle = (threadId: string) =>
	eventually(
		async () => (await db()).thread.findUniqueOrThrow({ where: { id: threadId } }),
		(r) => r.status === "completed" && r.liveTurn === null,
		"the turn to end",
		WAIT_MS,
	);
const endMessage = (id: string, name = "go") =>
	`The command you started (pl_command_start) ended with exit code 5: node wait.mjs ${name}\nYou started it for: a long check\nRead its output with pl_command_read, id ${id}.`;

describe("A command's end takes its thread up again", () => {
	const stateIn = async (threadId: string) => {
		const { ThreadStatusService } = await import("../../src/threads/thread-status.service.js");
		return (await pl.resolve<InstanceType<typeof ThreadStatusService>>(ThreadStatusService)!.byIds([threadId])).statuses[threadId];
	};

	it("Given the turn is over, Then the thread waits for the command, and its end is told once, also after a restart", async () => {
		const turn = await heldTurn();
		const cmd = await waiting(turn.id, turn.folder);
		turn.release();
		await idle(turn.id);
		const row = (await rows(turn.id))[0]!;
		expect(await stateIn(turn.id)).toMatchObject({
			status: "waiting",
			waitingOn: { kind: "command", command: "node wait.mjs go", since: row.startedAt.toISOString() },
		});
		await beat();
		expect(await woken(turn.id)).toEqual([]);

		cmd.release();
		await eventually(() => stateOf(cmd.id), (s) => s === "exited", "the row to read exited", WAIT_MS);
		await beat();
		await eventually(() => woken(turn.id), (w) => w.length > 0, "the agent to be told", WAIT_MS);
		await idle(turn.id);
		await restart();
		await beat();
		await idle(turn.id);

		expect(await woken(turn.id)).toEqual([{ id: cmd.id, text: endMessage(cmd.id) }]);
		expect(await wakesOf(turn.id)).toEqual([{ id: cmd.id, state: "done", held: false }]);
	});

	it("Given a command that ends while PrismaLens is off, Then the next start tells the agent once", async () => {
		const turn = await heldTurn();
		const cmd = await waiting(turn.id, turn.folder);
		turn.release();
		await idle(turn.id);
		const dir = await commandDir(turn.id, cmd.id);
		await pl.stop();
		cmd.release();
		await eventually(async () => existsSync(join(dir, "result.json")), Boolean, "result.json", WAIT_MS);
		await pl.boot();
		await eventually(() => stateOf(cmd.id), (s) => s === "exited", "the row to read exited", WAIT_MS);
		await beat();
		await eventually(() => woken(turn.id), (w) => w.length > 0, "the agent to be told", WAIT_MS);
		await idle(turn.id);
		await beat();

		expect(await woken(turn.id)).toEqual([{ id: cmd.id, text: endMessage(cmd.id) }]);
	});

	it("Given two commands that end together, Then each is told once", async () => {
		const turn = await heldTurn();
		const a = await waiting(turn.id, turn.folder, "a");
		const b = await waiting(turn.id, turn.folder, "b");
		turn.release();
		await idle(turn.id);
		a.release();
		b.release();
		await eventually(async () => [await stateOf(a.id), await stateOf(b.id)], (s) => s.every((x) => x === "exited"), "both rows to read exited", WAIT_MS);
		await beat();
		await eventually(() => woken(turn.id), (w) => w.length > 0, "the first to be told", WAIT_MS);
		await idle(turn.id);
		await beat();
		await eventually(() => woken(turn.id), (w) => w.length > 1, "the second to be told", WAIT_MS);
		await idle(turn.id);
		await beat();

		const told = (await woken(turn.id)).sort((x, y) => (x.text! < y.text! ? -1 : 1));
		expect(told).toEqual([
			{ id: a.id, text: endMessage(a.id, "a") },
			{ id: b.id, text: endMessage(b.id, "b") },
		]);
	});

	it("Given the agent reads the end in the same turn, Then nothing takes the thread up again", async () => {
		const turn = await heldTurn();
		const cmd = await waiting(turn.id, turn.folder);
		cmd.release();
		await eventually(() => stateOf(cmd.id), (s) => s === "exited", "the row to read exited", WAIT_MS);
		await beat();
		expect(await wakesOf(turn.id)).toEqual([{ id: cmd.id, state: "pending", held: false }]);
		expect(await read(turn.id, cmd.id)).toMatchObject({ state: "exited", exitCode: 5 });
		turn.release();
		await idle(turn.id);
		await beat();

		expect(await wakesOf(turn.id)).toEqual([{ id: cmd.id, state: "skipped", held: false }]);
		expect(await woken(turn.id)).toEqual([]);
	});

	it("Given a command that ended before the person pressed Stop, Then its wake is held until Resume", async () => {
		const turn = await heldTurn();
		const cmd = await waiting(turn.id, turn.folder);
		cmd.release();
		await eventually(() => stateOf(cmd.id), (s) => s === "exited", "the row to read exited", WAIT_MS);
		await pl.api(`${threadPath(turn.id)}/cancel`, { method: "POST" });
		await eventually(() => row(turn.id), (r) => r?.liveTurn === null && r.status !== "running", "the turn to stop", WAIT_MS);
		await beat();
		expect(await wakesOf(turn.id)).toEqual([{ id: cmd.id, state: "pending", held: true }]);
		expect(await woken(turn.id)).toEqual([]);

		const { CronService } = await import("../../src/automation/cron/cron.service.js");
		expect(await pl.resolve<InstanceType<typeof CronService>>(CronService)!.resumeStopped(turn.id)).toEqual({ resumed: 1 });
		await beat();
		await eventually(() => woken(turn.id), (w) => w.length > 0, "the agent to be told", WAIT_MS);
		await idle(turn.id);
		expect(await woken(turn.id)).toEqual([{ id: cmd.id, text: endMessage(cmd.id) }]);
	});
});

describe("A command is ended", () => {
	it("Given a settled thread, Then the preview counted the command, its processes are gone and the row says stopped", async () => {
		const t = await owner();
		const cmd = await waiting(t.id, t.folder);
		const preview = await pl.api<SettlePreview>(`${threadPath(t.id)}/settle-preview`);
		expect(preview.commands).toBe(1);
		await ok(`${threadPath(t.id)}/settle`, { settled: true });
		await gone(cmd.pids);
		await eventually(() => stateOf(cmd.id), (s) => s === "stopped", "the row to read stopped", WAIT_MS);
	});

	it("Given the person presses Stop on the thread, Then its processes are gone, the row says stopped and no wake is left", async () => {
		const turn = await heldTurn();
		const cmd = await waiting(turn.id, turn.folder);
		await pl.api(`${threadPath(turn.id)}/cancel`, { method: "POST" });
		await gone(cmd.pids);
		await eventually(() => stateOf(cmd.id), (s) => s === "stopped", "the row to read stopped", WAIT_MS);
		expect(await wakesOf(turn.id)).toEqual([]);
	});

	it("Given pl_command_stop, Then it answers stopped true and ends the processes, and a second call answers stopped false", async () => {
		const t = await owner();
		const cmd = await waiting(t.id, t.folder);
		const first = (await tool(t.id, "pl_command_stop", { id: cmd.id })).value;
		expect([first.stopped, (first.command as { state: string }).state]).toEqual([true, "stopped"]);
		await gone(cmd.pids);
		const second = (await tool(t.id, "pl_command_stop", { id: cmd.id })).value;
		expect([second.stopped, (second.command as { state: string }).state]).toEqual([false, "stopped"]);
		expect(await stateOf(cmd.id)).toBe("stopped");
	});

	it("Given a person stops one of two running commands, Then only that one ends, the list holds the other, and a second Stop answers false", async () => {
		const t = await owner();
		const one = await waiting(t.id, t.folder, "one");
		const two = await waiting(t.id, t.folder, "two");
		const list = () => pl.api<ThreadCommands>(`${threadPath(t.id)}/commands`);
		const stop = () => ok<{ stopped: boolean }>(`${threadPath(t.id)}/commands/${one.id}/stop`);
		expect((await list()).commands.map((c) => [c.id, c.command, c.reason])).toEqual([
			[one.id, "node wait.mjs one", "a long check"],
			[two.id, "node wait.mjs two", "a long check"],
		]);
		expect(await stop()).toEqual({ stopped: true });
		await gone(one.pids);
		expect(two.pids.map(alive)).toEqual([true, true]);
		expect((await list()).commands.map((c) => c.id)).toEqual([two.id]);
		expect(await stop()).toEqual({ stopped: false });
	});

	it("Given a person stops a command through another thread, Then it answers 404 and the command keeps running", async () => {
		const mine = await owner();
		const other = await owner();
		const cmd = await waiting(mine.id, mine.folder);
		const res = await pl.fetchAs("POST", `${threadPath(other.id)}/commands/${cmd.id}/stop`, {});
		expect(res.status).toBe(404);
		expect([await stateOf(cmd.id), cmd.pids.map(alive)]).toEqual(["running", [true, true]]);
	});

	it("Given another thread's command id or an unknown id, Then read and stop answer not_found and it keeps running", async () => {
		const mine = await owner();
		const other = await owner();
		const cmd = await waiting(mine.id, mine.folder);
		const answers = [
			await tool(other.id, "pl_command_read", { id: cmd.id }),
			await tool(other.id, "pl_command_stop", { id: cmd.id }),
			await tool(mine.id, "pl_command_read", { id: randomUUID() }),
		];
		expect(answers.map((a) => [a.isError, a.value.error])).toEqual(Array(3).fill([true, "not_found"]));
		expect((await tool(other.id, "pl_command_read")).value).toEqual({ commands: [] });
		expect([await stateOf(cmd.id), cmd.pids.map(alive)]).toEqual(["running", [true, true]]);
	});
});

describe("A command passes the approval gate", () => {
	const asker = async (level: string, dir?: string) => {
		const t = await owner(level, { status: "running" }, dir);
		return t;
	};

	it.each(["supervised", "auto-edits"])("Given %s, the allow setting and a chain allowance, Then an Allow once or Deny card shows the command, reason and folder, and Deny starts nothing", async (level) => {
		const value = JSON.stringify({ agentsStartThreads: "allow", children: 4, perTree: 10, turnsPerDay: 200 });
		await (await db()).setting.upsert({ where: { key: "threads.tree" }, create: { key: "threads.tree", value }, update: { value } });
		const t = await asker(level);
		await (await db()).treeAllowance.create({ data: { rootId: t.id, grantedBy: "host" } });

		const res = await startCall(t.id, "node mark.mjs");

		expect([res.isError, res.value.status]).toEqual([false, "pending_approval"]);
		const [card, ...more] = await cards(t.id);
		expect([more, card?.permission.options.map((o) => o.name)]).toEqual([[], ["Allow once", "Deny"]]);
		const shown = `${card?.title}\n${card?.detail}`;
		expect(["node mark.mjs", "a long check", t.folder].filter((s) => !shown.includes(s))).toEqual([]);

		await answer(t.id, card!.askId, "deny");
		await actionIs(t.id, "denied");
		expect([await rows(t.id), existsSync(join(t.folder, "marker.txt"))]).toEqual([[], false]);
	});

	it("Given an approved card, Then the command starts once and exits 0", async () => {
		const t = await asker("supervised");
		await startCall(t.id, "node mark.mjs");
		const [card] = await cards(t.id);
		expect(await rows(t.id)).toEqual([]);

		await answer(t.id, card!.askId, "approve");
		await actionIs(t.id, "done");

		const made = await rows(t.id);
		expect(made.length).toBe(1);
		expect(await ended(t.id, made[0]!.id)).toMatchObject({ state: "exited", exitCode: 0 });
		expect(readFileSync(join(t.folder, "marker.txt"), "utf8")).toBe("x");
	});

	it("Given a thread with no project whose empty folder went with its turn, When the card is approved, Then the command runs in that folder and exits 0", async () => {
		const turn = await heldTurn("supervised", false);
		await startCall(turn.id, 'node -p "process.cwd()"');
		const [card] = await cards(turn.id);
		turn.release();
		await eventually(async () => existsSync(turn.folder), (there) => !there, "the folder to go", WAIT_MS);

		await answer(turn.id, card!.askId, "approve");
		await actionIs(turn.id, "done");

		const made = await rows(turn.id);
		expect(made.length).toBe(1);
		expect(await ended(turn.id, made[0]!.id)).toMatchObject({ state: "exited", exitCode: 0, output: `${turn.folder}\n` });
	});

	it("Given a card for a folder of the user's that is gone, When it is approved, Then nothing starts and the folder is not made again", async () => {
		const t = await asker("supervised");
		await startCall(t.id, "node mark.mjs");
		const [card] = await cards(t.id);
		rmSync(t.folder, { recursive: true });

		await answer(t.id, card!.askId, "approve");
		await actionIs(t.id, "failed");

		expect([await rows(t.id), existsSync(t.folder)]).toEqual([[], false]);
	});

	it("Given Full access, Then it starts with no card", async () => {
		const t = await asker("full-access");
		const id = await start(t.id, "node mark.mjs");
		expect(await ended(t.id, id)).toMatchObject({ state: "exited", exitCode: 0 });
		expect(await cards(t.id)).toEqual([]);
	});

	it("Given Auto and git status in the thread's repository, Then the rules let it start with no card", async () => {
		const t = await asker("auto", pl.localRepo(randomUUID().slice(0, 8)));
		const id = await start(t.id, "git status");
		expect(await ended(t.id, id)).toMatchObject({ state: "exited", exitCode: 0 });
		expect(await cards(t.id)).toEqual([]);
	});

	it("Given Auto and git push, Then a card opens and nothing starts", async () => {
		const t = await asker("auto", pl.localRepo(randomUUID().slice(0, 8)));
		const res = await startCall(t.id, "git push");
		expect([res.isError, res.value.status, (await cards(t.id)).length]).toEqual([false, "pending_approval", 1]);
		expect(await rows(t.id)).toEqual([]);
	});

	it("Given the same requestId twice, Then one command starts and both answers carry its id", async () => {
		const t = await owner();
		const requestId = randomUUID();
		const first = await startCall(t.id, "node mark.mjs", requestId);
		const second = await startCall(t.id, "node mark.mjs", requestId);
		expect([first.isError, second.isError]).toEqual([false, false]);
		const made = await rows(t.id);
		expect(made.map((r) => r.id)).toEqual([first.value.id]);
		expect(second.value.id).toBe(first.value.id);
		await ended(t.id, made[0]!.id);
		expect(readFileSync(join(t.folder, "marker.txt"), "utf8")).toBe("x");
	});
});
