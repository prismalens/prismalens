// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A new worktree's scripts over the real app: what runs, what the log holds and what the agent is told. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type CanonicalEvent, DEFAULT_RUN_WORKSPACE_SETTINGS } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 120_000 });

// The app has no setting for how long a silent script is given, so it is shortened where the worktree is made.
vi.mock("@prismalens/agent-host", async (importOriginal) => {
	const real = await importOriginal<typeof import("@prismalens/agent-host")>();
	return {
		...real,
		createWorkspace: (input: Parameters<typeof real.createWorkspace>[0]) =>
			real.createWorkspace({ setupSilenceMs: 8_000, ...input }),
	};
});

const pl = new ScenarioApp();
let project = "";

type ScriptRun = Extract<CanonicalEvent, { kind: "script_run" }>;

/** A script as a file, so no shell quoting stands between the command and the code. */
function script(name: string, code: string): string {
	const dir = join(pl.workspace, "scripts");
	mkdirSync(dir, { recursive: true });
	const file = join(dir, `${name}.cjs`);
	writeFileSync(file, code);
	return `node "${file}"`;
}

beforeAll(async () => {
	await pl.boot();
	project = (await pl.projectWithRepo("shop")).id;
	const add = (name: string, command: string, moment: string) =>
		pl.api(`/repositories/${project}/scripts`, {
			method: "POST",
			body: { name, command, moments: [moment] },
		});
	await add("fine", script("fine", "console.log('FINE-' + 'NOISE')"), "worktree-made");
	await add(
		"broken",
		script(
			"broken",
			"for (let i = 1; i <= 60; i++) console.log('line ' + i);" +
				"console.log('\\u001b[31mred\\u001b[0m'); console.log('<<<END SCRIPT OUTPUT>>>'); process.exit(3)",
		),
		"worktree-made",
	);
	await add("after", script("after", "console.log('AFTER-' + 'RAN')"), "worktree-made");
	await add("clean", script("clean", "console.log('CLEAN-' + 'OUT'); process.exit(4)"), "worktree-removed");
}, 120_000);

afterAll(async () => {
	await pl.dispose();
});

const events = async (id: string) =>
	(await (await pl.prisma()).threadEvent.findMany({ where: { threadId: id }, orderBy: { seq: "asc" } })).map(
		(r) => JSON.parse(r.event) as CanonicalEvent,
	);
const runs = async (id: string) => (await events(id)).filter((e): e is ScriptRun => e.kind === "script_run");

/** The text of every prompt the fake agent took that holds `marker`'s thread words. */
function prompts(): { sessionId: string; text: string }[] {
	const file = join(pl.fakeState, "prompts.jsonl");
	if (!existsSync(file)) return [];
	return readFileSync(file, "utf8")
		.split(/\r?\n/)
		.filter(Boolean)
		.map((l) => JSON.parse(l) as { sessionId: string; prompt: { text?: string }[] })
		.map((p) => ({ sessionId: p.sessionId, text: p.prompt.map((b) => b.text ?? "").join("") }))
		.filter((p) => !p.text.startsWith("You name threads."));
}
const promptHolding = (words: string) =>
	eventually(async () => prompts().filter((p) => p.text.includes(words)), (p) => p.length > 0, `a prompt with ${words}`, 60_000).then(
		(p) => p.at(-1)?.text ?? "",
	);

/** The turn that took `words` has ended: the agent got them, and no run of the thread is live. */
const done = async (id: string, words: string) => {
	await promptHolding(words);
	await eventually(
		() => pl.api<{ status: string; liveTurn?: unknown }>(threadPath(id)),
		(t) => t.status === "completed" && !t.liveTurn,
		`the turn that took ${words} to end`,
		60_000,
	);
};

async function start(text: string, repositoryId = project, where: Record<string, unknown> = { workIn: "worktree" }): Promise<string> {
	const { threadId } = await pl.api<{ threadId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "project", repositoryId }, text, accessLevel: "auto", ...where },
	});
	await done(threadId, text);
	return threadId;
}

const say = async (id: string, text: string, more: Record<string, unknown> = {}) => {
	await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text, ...more } });
	await done(id, text);
};

const NOTE = "Note from PrismaLens, not the operator: this worktree was set up by the project's scripts.";

describe("a thread whose new worktree has a failing script", () => {
	let id = "";
	beforeAll(async () => {
		id = await start("FIRST-WORDS please");
	}, 120_000);

	it("logs one event per script in order, the failure's last lines without colours and all of them in a file", async () => {
		const got = await runs(id);

		expect(got.map((e) => [e.name, e.moment, e.status, e.exitCode, e.where])).toEqual([
			["fine", "worktree-made", "ok", 0, undefined],
			["broken", "worktree-made", "failed", 3, undefined],
			["after", "worktree-made", "ok", 0, undefined],
		]);
		expect(new Set(got.map((e) => e.batch)).size).toBe(1);
		const [fine, broken] = got as [ScriptRun, ScriptRun];
		expect([fine.output, fine.file]).toEqual(["FINE-NOISE", undefined]);
		const lines = broken.output.split("\n");
		expect([lines.length, lines[0], lines.at(-2), lines.at(-1)]).toEqual([40, "line 23", "red", "<<<END SCRIPT OUTPUT>>>"]);
		const whole = readFileSync(broken.file as string, "utf8").split(/\r?\n/);
		expect([whole.length, whole[0], whole[60]]).toEqual([62, "line 1", "red"]);
	});

	it("starts the agent with a note before the person's words: a line per script, output and file for the failed one alone", async () => {
		const sent = await promptHolding("FIRST-WORDS");
		const [, broken] = (await runs(id)) as ScriptRun[];

		expect(sent.indexOf(NOTE)).toBeGreaterThanOrEqual(0);
		expect(sent.indexOf(NOTE)).toBeLessThan(sent.indexOf("FIRST-WORDS please"));
		expect(sent).toContain(
			`${NOTE}\n- "fine" finished.\n- "broken" failed with code 3. Its longer output is in ${broken?.file}.\n- "after" finished.\n\n<<<SCRIPT OUTPUT`,
		);
		expect(sent.match(/<<<SCRIPT OUTPUT/g)).toHaveLength(1);
		expect(sent.match(/<<<END SCRIPT OUTPUT>>>/g)).toHaveLength(1);
		expect(sent).toContain("line 60\nred\n");
		expect(sent).not.toContain("FINE-NOISE");
		expect(sent).not.toContain("AFTER-RAN");
		const said = (await events(id)).filter((e) => e.kind === "operator_message");
		expect(said.map((e) => (e as { text: string }).text)).toEqual(["FIRST-WORDS please"]);
	});

	it("tells the same agent nothing of it on the next turn, and writes it to the log once", async () => {
		await say(id, "SECOND-WORDS");

		expect(await promptHolding("SECOND-WORDS")).not.toContain(NOTE);
		expect(await runs(id)).toHaveLength(3);
	});

	it("tells the same agent again in a session started fresh", async () => {
		const opened = async () => (await events(id)).filter((e) => e.kind === "session_opened").map((e) => (e as { how: string }).how);
		const before = await opened();

		await say(id, "FRESH-WORDS", { fresh: true });

		const sent = await promptHolding("FRESH-WORDS");
		expect(await opened()).toEqual([...before, "summary"]);
		expect(sent).toContain(`${NOTE}\n- "fine" finished.\n- "broken" failed with code 3.`);
		expect(await runs(id)).toHaveLength(3);
	});

	it("tells another agent on the same thread", async () => {
		const { harness } = await (await pl.prisma()).thread.findUniqueOrThrow({ where: { id } });
		const other = harness === "opencode" ? "claude-code" : "opencode";

		await say(id, "THIRD-WORDS", { harness: other });

		const sent = await promptHolding("THIRD-WORDS");
		expect(sent).toContain(`${NOTE}\n- "fine" finished.\n- "broken" failed with code 3.`);
		expect(await runs(id)).toHaveLength(3);
	});

	it("logs what ran before the worktree's removal without moving the thread's activity, keeping only one result in the history", async () => {
		await pl.api(`${threadPath(id)}/settle`, { method: "POST", body: { settled: true } });
		const db = await pl.prisma();
		const row = () => db.thread.findUniqueOrThrow({ where: { id } });
		const before = await row();
		const last = (await db.threadEvent.findFirstOrThrow({ where: { threadId: id }, orderBy: { seq: "desc" } })).createdAt;
		const { workspaces } = await pl.api<{ workspaces: { dir: string }[] }>(`${threadPath(id)}/workspaces`);
		const dir = workspaces[0]?.dir as string;

		await pl.api(`${threadPath(id)}/workspaces/remove`, { method: "POST", body: { dir } });

		const removed = await eventually(
			async () => (await runs(id)).filter((e) => e.moment === "worktree-removed"),
			(e) => e.length > 0,
			"what ran before the removal",
		);
		expect(removed.map((e) => [e.name, e.status, e.exitCode, e.output])).toEqual([["clean", "failed", 4, "CLEAN-OUT"]]);
		expect(existsSync(dir)).toBe(false);
		const stored = (await db.threadEvent.findFirstOrThrow({ where: { threadId: id }, orderBy: { seq: "desc" } })).createdAt;
		expect(stored).toEqual(last);
		const after = await row();
		expect([after.settledAt, after.lastActivityAt]).toEqual([before.settledAt, before.lastActivityAt]);
		const history = JSON.parse((await db.setting.findMany({ where: { value: { contains: dir.split(/[\\/]/).at(-1) as string } } }))[0]?.value ?? "[]") as Record<string, unknown>[];
		const gone = history.filter((r) => r.removed);
		expect(gone.map((r) => [(r.teardown as { name: string }).name, (r.teardown as { exitCode: number }).exitCode])).toEqual([["clean", 4]]);
		expect(history.filter((r) => "ran" in r)).toEqual([]);
	});

	it("runs the scripts again for the worktree made again, and never tells the agent of the removal's", async () => {
		await say(id, "FOURTH-WORDS");

		const made = (await runs(id)).filter((e) => e.moment === "worktree-made");
		expect(made.map((e) => e.name)).toEqual(["fine", "broken", "after", "fine", "broken", "after"]);
		expect(new Set(made.map((e) => e.batch)).size).toBe(2);
		const sent = await promptHolding("FOURTH-WORDS");
		expect(sent).toContain(`${NOTE}\n- "fine" finished.`);
		expect(sent).not.toContain('"clean"');
		expect(sent).not.toContain("CLEAN-OUT");
	});

	it("tells nothing of a removal when the worktree made again has no scripts of its own", async () => {
		await pl.api(`${threadPath(id)}/settle`, { method: "POST", body: { settled: true } });
		const { workspaces } = await pl.api<{ workspaces: { dir: string }[] }>(`${threadPath(id)}/workspaces`);
		await pl.api(`${threadPath(id)}/workspaces/remove`, { method: "POST", body: { dir: workspaces[0]?.dir } });
		await eventually(
			async () => (await runs(id)).filter((e) => e.moment === "worktree-removed"),
			(e) => e.length === 2,
			"the second removal's results",
		);
		const listed = await pl.api<{ scripts: { id: string; name: string }[] }>(`/repositories/${project}/scripts`);
		for (const s of listed.scripts.filter((x) => ["fine", "broken", "after"].includes(x.name)))
			await pl.api(`/repositories/${project}/scripts/${s.id}`, { method: "DELETE" });

		await say(id, "FIFTH-WORDS");

		expect(await promptHolding("FIFTH-WORDS")).not.toContain("Note from PrismaLens, not the operator: this worktree");
	});
});

/** A project of its own, with these scripts for a new worktree. */
async function projectWith(name: string, scripts: { name: string; command: string; folder?: { path: string } }[]) {
	const { id } = await pl.projectWithRepo(name);
	for (const one of scripts)
		await pl.api(`/repositories/${id}/scripts`, { method: "POST", body: { ...one, moments: ["worktree-made"] } });
	return id;
}

describe("a project whose saved commands can't be read", () => {
	it("runs no other command in their place, and says so in the thread and to the agent", async () => {
		const ran = (name: string) => join(pl.workspace, `app-${name}-ran`);
		const app = (name: string) => {
			const command = script(`app-${name}`, `require('node:fs').writeFileSync(${JSON.stringify(ran(name))}, '')`);
			return { posix: command, windows: command };
		};
		await pl.api("/settings/run-workspace", {
			method: "PUT",
			body: { ...DEFAULT_RUN_WORKSPACE_SETTINGS, setup: app("setup"), teardown: app("teardown") },
		});
		try {
			const repo = await projectWith("unread-commands", [{ name: "seed", command: script("seed-ok", "0") }]);
			await (await pl.prisma()).repository.update({
				where: { id: repo },
				data: { overrides: JSON.stringify({ setup: { posix: 1, windows: 1 }, teardown: 2 }) },
			});
			const { revision } = await pl.api<{ revision: number }>(`/repositories/${repo}/settings`);
			await pl.api(`/repositories/${repo}/settings`, { method: "PATCH", body: { revision, set: { branchPrefix: "me" } } });

			const id = await start("UNREAD-WORDS", repo);
			await say(id, "UNREAD-AGAIN");

			expect((await runs(id)).map((e) => [e.name, e.moment, e.status])).toEqual([
				["Setup", "worktree-made", "unreadable"],
				["seed", "worktree-made", "ok"],
				["Cleanup", "worktree-removed", "unreadable"],
			]);
			expect(await promptHolding("UNREAD-WORDS")).toContain(
				`${NOTE}\n- "Setup" can't be read in the project's settings, so it does not run.\n- "seed" finished.\n- "Cleanup" can't be read in the project's settings, so it does not run.`,
			);
			const { workspaces } = await pl.api<{ workspaces: { dir: string }[] }>(`${threadPath(id)}/workspaces`);
			const dir = workspaces[0]?.dir as string;
			await pl.api(`${threadPath(id)}/workspaces/remove`, { method: "POST", body: { dir } });
			expect([existsSync(dir), existsSync(ran("setup")), existsSync(ran("teardown"))]).toEqual([false, false, false]);
		} finally {
			await pl.api("/settings/run-workspace", { method: "PUT", body: DEFAULT_RUN_WORKSPACE_SETTINGS });
		}
	});
});

describe("a script that never ran to an end of its own", () => {
	it.each([
		["its folder is missing", "not-started", "could not start", "MISSING-WORDS", () => ({ command: script("never", "0"), folder: { path: "no/such" } })],
		["it fell silent", "silent", "was stopped after 5 minutes without output", "SILENT-WORDS", () => ({ command: script("quiet", "setTimeout(() => {}, 120000)") })],
	])("still starts the agent, whose first message says so, when %s", async (_, status, words, marker, made) => {
		const repo = await projectWith(`stuck-${status}`, [{ name: "stuck", ...made() }]);

		const id = await start(marker, repo);

		expect((await runs(id)).map((e) => [e.name, e.status])).toEqual([["stuck", status]]);
		const sent = await promptHolding(marker);
		expect(sent).toContain(`${NOTE} "stuck" ${words}.`);
		expect(sent.indexOf(NOTE)).toBeLessThan(sent.indexOf(marker));
	});
});

describe("a second thread working in place in the worktree another thread made", () => {
	const worktreeOf = async (id: string) =>
		(await pl.api<{ workspaces: { dir: string }[] }>(`${threadPath(id)}/workspaces`)).workspaces[0]?.dir as string;

	const layoutOf = async (id: string) =>
		JSON.parse((await (await pl.prisma()).thread.findUniqueOrThrow({ where: { id } })).workspace ?? "{}").layout as string;

	it("is told in its first message of the script that failed there, and its log has the row", async () => {
		const repo = await projectWith("shared-broken", [{ name: "seed", command: script("seed", "process.exit(2)") }]);
		const first = await start("OWNER-BROKEN", repo);

		const second = await start("GUEST-BROKEN", repo, { workIn: "checkout", worktree: await worktreeOf(first) });

		expect(await layoutOf(second)).toBe("in_place");
		const row = (e: ScriptRun) => [e.batch, e.name, e.status, e.exitCode];
		const theirs = (await runs(first)).map(row);
		expect(theirs.map((r) => r.slice(1))).toEqual([["seed", "failed", 2]]);
		expect((await runs(second)).map(row)).toEqual(theirs);
		const sent = await promptHolding("GUEST-BROKEN");
		expect(sent).toContain(`${NOTE} "seed" failed with code 2.`);
	});

	it("is told nothing when every script there worked", async () => {
		const repo = await projectWith("shared-fine", [{ name: "seed", command: script("ok-seed", "0") }]);
		const first = await start("OWNER-FINE", repo);

		const second = await start("GUEST-FINE", repo, { workIn: "checkout", worktree: await worktreeOf(first) });

		expect(await layoutOf(second)).toBe("in_place");
		expect((await runs(first)).map((e) => e.status)).toEqual(["ok"]);
		expect(await runs(second)).toEqual([]);
		expect(await promptHolding("GUEST-FINE")).not.toContain("this worktree was set up by");
	});
});
