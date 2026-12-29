// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// A thread's first message, with files and no words, when PrismaLens is killed on either side of
// the send. The prompt's body is stored in both; only the agent knows whether it arrived.

import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { CanonicalEvent } from "@prismalens/wire";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { installFakeAgent } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, type Thread, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 120_000 });

const STEP_MS = 30_000;
const AT_PROMPT = pathToFileURL(resolve("test/scenarios/support/at-prompt.mjs")).href;
const pl = new ScenarioApp();
let source: string;

beforeAll(async () => {
	const session = join(pl.workspace, "says-done.json");
	writeFileSync(session, JSON.stringify({ commands: false, turns: [[{ say: "Done." }]], followUp: [{ say: "Done again." }] }));
	installFakeAgent(join(pl.workspace, "harness-bin"), { session, stateDir: pl.fakeState });
	await pl.boot();
	await pl.api("/settings/harness", { method: "PATCH", body: { harness: "claude-code", threadTitles: { enabled: false } } });
	const { threadId } = await pl.api<{ threadId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: "the thread quoted later", harness: "claude-code" },
	});
	source = threadId;
	await eventually(() => pl.thread(source), settled, "the quoted thread", STEP_MS);
}, 60_000);
afterAll(async () => {
	await pl.dispose();
});

const settled = (t: Thread) => !["pending", "running"].includes(t.status);

type Wire = { sessionId: string; prompt: { type: string; text?: string; resource?: { text?: string } }[] };
/** The prompts the fake agent took, as one text each. */
const prompts = () => {
	const file = join(pl.fakeState, "prompts.jsonl");
	const lines = existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean) : [];
	return lines.map((l) => {
		const w = JSON.parse(l) as Wire;
		return { sessionId: w.sessionId, text: w.prompt.map((b) => b.text ?? b.resource?.text ?? "").join("\n") };
	});
};

async function stored(id: string) {
	const db = await pl.prisma();
	const rows = await db.threadEvent.findMany({ where: { threadId: id }, orderBy: { ordinal: "asc" } });
	return {
		events: rows.map((r) => JSON.parse(r.event) as CanonicalEvent),
		bodies: await db.turnInput.count({ where: { threadId: id } }),
	};
}

async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	const { port } = server.address() as { port: number };
	await new Promise<void>((done) => server.close(() => done()));
	return port;
}

/** PrismaLens in a process of its own that stops for good at its first prompt; `kill` takes its agents too. */
async function heldApp(at: "before" | "after") {
	const port = await freePort();
	const reached = join(pl.workspace, `reached-${randomUUID()}`);
	const child = spawn(process.execPath, ["--import", AT_PROMPT, resolve("dist/src/bootstrap/main.js")], {
		env: { ...process.env, PRISMALENS_PORT: String(port), PROMPT_AT: at, REACHED: reached },
		stdio: "ignore",
		detached: process.platform !== "win32",
		windowsHide: true,
	});
	pl.url = `http://127.0.0.1:${port}`;
	await eventually(
		async () => (await pl.fetchAs("PATCH", "/settings/harness", {}).catch(() => null))?.status ?? 0,
		(status) => status === 200,
		"the second process to listen",
		60_000,
	);
	return {
		reached: () => eventually(async () => existsSync(reached), Boolean, "the first prompt", STEP_MS),
		kill: async () => {
			const exited = new Promise<void>((done) => child.once("exit", () => done()));
			if (process.platform === "win32")
				execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
			else process.kill(-(child.pid as number), "SIGKILL");
			await exited;
		},
	};
}

it.each([
	["before", 0, "a file", false],
	["before", 0, "a file and a quote", true],
	["after", 1, "a file", false],
	["after", 1, "a file and a quote", true],
] as const)("killed %s the send (%i delivered): the recovery sends one note that says PrismaLens stopped, with %s", async (at, delivered, _what, quoted) => {
	const mark = `PL-FILE-${at}-${quoted}`;
	const quote = `quoted words ${at}`;
	const had = prompts().length;
	await pl.ranSince(new Date(Date.now() - 10 * 60_000));
	await pl.stop();
	const app = await heldApp(at);
	const draftKey = randomUUID();
	const file = await pl.upload(`/threads/drafts/${draftKey}/attachments`, `${mark} pods: 3\n`, "notes");
	const { threadId: id } = await pl.api<{ threadId: string }>("/threads", {
		method: "POST",
		body: {
			subject: { kind: "none" },
			text: "",
			harness: "claude-code",
			attachments: [file.id],
			draftKey,
			...(quoted ? { quotes: [{ source: { threadId: source, kind: "transcript" }, text: quote }] } : {}),
		},
	});
	await app.reached();
	if (at === "after") await eventually(async () => prompts().length, (n) => n === had + 1, "the agent to take the prompt", STEP_MS);
	await app.kill();
	expect(prompts().length - had).toBe(delivered);

	await pl.boot({ pauseDispatch: true });
	const cut = await stored(id);
	// The same records either way, so nothing stored tells the two apart.
	expect({ bodies: cut.bodies, kinds: cut.events.map((e) => e.kind) }).toEqual({
		bodies: 1,
		kinds: ["session_opened", "run_interrupted"],
	});
	(await pl.admission()).restore();
	await (await pl.prisma()).job.updateMany({ where: { threadId: id, status: "pending" }, data: { runAt: new Date() } });
	await pl.tick();
	const end = await eventually(() => pl.thread(id), settled, "the recovery", STEP_MS);

	expect({ status: end.status, error: end.error ?? null }).toEqual({ status: "completed", error: null });
	const sent = prompts().slice(had);
	expect(sent).toHaveLength(delivered + 1);
	const note = sent.at(-1)?.text ?? "";
	expect(note).toMatch(/^\[From PrismaLens, not the user\]\nPrismaLens stopped at /);
	expect(note).toContain("Your last command may or may not have completed: check before relying on its effect.");
	expect(note.split(`${mark} pods: 3`)).toHaveLength(2);
	expect(note.split(quote)).toHaveLength(quoted ? 2 : 1);
	const rows = (await stored(id)).events.flatMap((e) => (e.kind === "operator_message" ? [e] : []));
	expect(rows.map((r) => ({ from: r.origin?.kind, delivered: r.delivered, files: r.attachments?.map((a) => a.id), quotes: r.quotes?.map((q) => q.text) }))).toEqual([
		{ from: "system", delivered: true, files: [file.id], quotes: quoted ? [quote] : undefined },
	]);
});
