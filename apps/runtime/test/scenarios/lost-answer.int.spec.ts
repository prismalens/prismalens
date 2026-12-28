// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The app is killed after it stored a send, a Stop or a removal and before the answer left. After the
 * next start the browser asks again. The built entry point, as a process of its own.
 */
// First, and bare so it stays first: it names the workspace before anything reads the config.
import "./support/scenario-app.js";
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { installFakeAgent, releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { createPairingLink, OPERATOR_SCOPES, prismaPairingStore } from "../../src/host/auth/index.js";
import { LAUNCHER_STOP_MESSAGE } from "../../src/host/config/index.js";
import { prisma } from "../../src/store/index.js";
import { eventually } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 120_000 });

const workspace = mkdtempSync(join(tmpdir(), "pl-lost-answer-"));
const state = join(workspace, "fake-agent-state");
let child: ChildProcess;
let port = 0;
let base = "";
let cookie = "";
const words: string[] = [];

async function freePort(): Promise<number> {
	for (;;) {
		const server = createServer();
		await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
		const { port: found } = server.address() as { port: number };
		await new Promise<void>((done) => server.close(() => done()));
		if (found < 3000 || found >= 3100) return found;
	}
}

async function launch() {
	child = spawn(
		process.execPath,
		[
			"--import",
			pathToFileURL(resolve("test/scenarios/support/hold-answer.mjs")).href,
			resolve("dist/src/bootstrap/main.js"),
		],
		{
			env: {
				...process.env,
				PATH: `${join(workspace, "bin")}${delimiter}${process.env.PATH ?? ""}`,
				NODE_ENV: "production",
				PRISMALENS_HOST: "127.0.0.1",
				PRISMALENS_PORT: String(port),
				PRISMALENS_STATIC_DIR: workspace,
				PRISMALENS_TELEMETRY: "off",
				PRISMALENS_UPDATE_CHECK: "off",
				PRISMALENS_LOG_CONSOLE: "quiet",
			},
			stdio: ["ignore", "ignore", "inherit", "ipc"],
			windowsHide: true,
		},
	);
	await eventually(
		() =>
			fetch(`${base}/health/ready`).then(
				(r) => r.status,
				() => 0,
			),
		(status) => status === 200,
		"the app to answer",
		90_000,
	);
}

const send = (path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) =>
	fetch(`${base}/api${path}`, {
		method,
		headers: { origin: base, cookie, "content-type": "application/json", ...headers },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
const answer = async (res: Response) => ({ status: res.status, body: await res.json() });

/** Sends a request whose answer stays in the app, once what it asked for is done. */
async function lost(path: string, method: string, body?: unknown) {
	const gone = new AbortController();
	const held = new Promise<void>((done) => {
		const heard = (message: unknown) => {
			if (message !== "held") return;
			child.off("message", heard);
			done();
		};
		child.on("message", heard);
	});
	const asked = fetch(`${base}/api${path}`, {
		method,
		headers: { origin: base, cookie, "content-type": "application/json", "x-hold-answer": "1" },
		signal: gone.signal,
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	}).then(
		(r) => `answered ${r.status}`,
		() => "no answer",
	);
	expect(await Promise.race([held.then(() => "held"), asked])).toBe("held");
	gone.abort();
	expect(await asked).toBe("no answer");
}

beforeAll(async () => {
	mkdirSync(join(workspace, "bin"));
	installFakeAgent(join(workspace, "bin"), { session: "queue-held", stateDir: state });
	port = await freePort();
	base = `http://127.0.0.1:${port}`;
	await launch();
	const link = await createPairingLink(prismaPairingStore(prisma), { label: "lost", scopes: OPERATOR_SCOPES });
	const res = await fetch(`${base}/api/pairing/redeem`, {
		method: "POST",
		headers: { "content-type": "application/json", origin: base },
		body: JSON.stringify({ token: link.token, name: "lost" }),
	});
	cookie = res.headers.getSetCookie().find((c) => c.startsWith("prismalens.device."))?.split(";")[0] ?? "";
	expect(res.status).toBe(200);
	expect((await send("/previews/message-queue", "PUT", { on: true })).status).toBe(200);
	// The namer would prompt the agent with a first message's words again.
	expect((await send("/settings/harness", "PATCH", { threadTitles: { enabled: false } })).status).toBe(200);
}, 150_000);

afterAll(async () => {
	for (const word of words) releaseRun(word, state);
	if (child.exitCode === null && child.signalCode === null) {
		const exited = once(child, "exit");
		child.send(LAUNCHER_STOP_MESSAGE);
		const force = setTimeout(() => child.kill("SIGKILL"), 15_000);
		await exited;
		clearTimeout(force);
	}
	await prisma.$disconnect();
	rmSync(workspace, { recursive: true, force: true, maxRetries: 10 });
}, 60_000);

const word = () => {
	const made = `lost-${randomUUID().slice(0, 8)}`;
	words.push(made);
	return made;
};
/** How many prompts the agent got that hold `text`. */
const prompts = (text: string) => {
	try {
		return readFileSync(join(state, "prompts.jsonl"), "utf8").split("\n").filter((l) => l.includes(text)).length;
	} catch {
		return 0;
	}
};
const got = (text: string) =>
	eventually(async () => prompts(text), (n) => n > 0, `the agent to get ${text}`, 30_000);
const status = async (id: string) => (await prisma.thread.findUniqueOrThrow({ where: { id } })).status;
const becomes = (id: string, wanted: string) =>
	eventually(() => status(id), (s) => s === wanted, `thread ${id} to be ${wanted}`, 30_000);
/** The thread's line, this message alone: the turn the kill cut may be listed beside it. */
const inLine = async (t: { id: string; messageId: string }) =>
	((await (await send(`${threadPath(t.id)}/line`)).json()) as { messages: { messageId: string }[] }).messages
		.map((m) => m.messageId)
		.filter((id) => id === t.messageId);

async function started() {
	const key = word();
	const res = await send("/threads", "POST", {
		subject: { kind: "none" },
		text: `fake-session:queue-held ${key}`,
		harness: "opencode",
	});
	const { threadId } = (await res.json()) as { threadId: string };
	await got(key);
	return { id: threadId, key };
}

/** A running thread and a message whose send was stored and never answered. */
async function waiting() {
	const t = await started();
	const text = word();
	const messageId = randomUUID();
	const path = `${threadPath(t.id)}/messages`;
	const body = { text, mode: "queue", messageId };
	await lost(path, "POST", body);
	return { ...t, text, messageId, resend: () => send(path, "POST", body) };
}

const cancel = (id: string) => send(`${threadPath(id)}/cancel`, "POST");
const remove = (t: { id: string; messageId: string }) =>
	send(`${threadPath(t.id)}/messages/${t.messageId}`, "DELETE");

describe("a request whose answer was lost to a kill, asked again after the next start", () => {
	it("Given a follow-up, a Stop and a removal in either order, Then each answers what was stored and the agent gets a prompt at most once", async () => {
		const done = await started();
		releaseRun(done.key, state);
		await becomes(done.id, "completed");
		const follow = { text: word(), mode: "queue", messageId: randomUUID() };
		await lost(`${threadPath(done.id)}/messages`, "POST", follow);
		await got(follow.text);
		releaseRun(follow.text, state);
		await becomes(done.id, "completed");

		const stopped = [await waiting(), await waiting()];
		for (const t of stopped) await lost(`${threadPath(t.id)}/cancel`, "POST");
		const removed = [await waiting(), await waiting()];
		for (const t of removed) await lost(`${threadPath(t.id)}/messages/${t.messageId}`, "DELETE");

		const exited = once(child, "exit");
		child.kill("SIGKILL");
		await exited;
		await launch();

		expect(await answer(await send(`${threadPath(done.id)}/messages`, "POST", follow))).toEqual({
			status: 202,
			body: { state: "sent", messageId: follow.messageId },
		});

		const [sendFirst, stopFirst] = stopped as [(typeof stopped)[0], (typeof stopped)[0]];
		for (const t of stopped) await becomes(t.id, "cancelled");
		const already = (id: string) => ({
			status: 409,
			body: { defined: false, code: "CONFLICT", status: 409, message: `Thread ${id} is already cancelled` },
		});
		const queued = (t: { messageId: string }) => ({
			status: 202,
			body: { state: "queued", messageId: t.messageId },
		});
		expect(await answer(await sendFirst.resend())).toEqual(queued(sendFirst));
		expect(await answer(await cancel(sendFirst.id))).toEqual(already(sendFirst.id));
		expect(await answer(await cancel(stopFirst.id))).toEqual(already(stopFirst.id));
		expect(await answer(await stopFirst.resend())).toEqual(queued(stopFirst));
		for (const t of stopped) {
			expect(await inLine(t)).toEqual([t.messageId]);
			expect(prompts(t.text)).toBe(0);
		}

		const [sendThenRemove, removeThenSend] = removed as [(typeof removed)[0], (typeof removed)[0]];
		const gone = {
			status: 409,
			body: {
				defined: false,
				code: "CONFLICT",
				status: 409,
				message: "This message was removed before the agent got it.",
			},
		};
		const withdrawn = async (res: Response) => ({
			status: res.status,
			state: ((await res.json()) as { state?: string }).state,
		});
		expect(await answer(await sendThenRemove.resend())).toEqual(gone);
		expect(await withdrawn(await remove(sendThenRemove))).toEqual({ status: 200, state: "withdrawn" });
		expect(await withdrawn(await remove(removeThenSend))).toEqual({ status: 200, state: "withdrawn" });
		expect(await answer(await removeThenSend.resend())).toEqual(gone);
		for (const t of removed) {
			expect(await inLine(t)).toEqual([]);
			expect(prompts(t.text)).toBe(0);
		}

		// What the Stop left waiting goes when the person says, once.
		for (const t of stopped) {
			releaseRun(t.text, state);
			expect((await send(`${threadPath(t.id)}/messages/${t.messageId}/now`, "POST", {})).status).toBe(200);
			await got(t.text);
			await becomes(t.id, "completed");
			expect(await answer(await t.resend())).toEqual({
				status: 202,
				body: { state: "sent", messageId: t.messageId },
			});
			expect(prompts(t.text)).toBe(1);
		}
		expect(prompts(follow.text)).toBe(1);
	});
});
