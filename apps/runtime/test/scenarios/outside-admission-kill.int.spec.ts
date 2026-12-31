// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A connected app's queued start and send when the PrismaLens process is killed before an agent takes them. */
// First, and bare so it stays first: it names the workspace before anything reads the config.
import "./support/scenario-app.js";
import { type ChildProcess, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { LAUNCHER_STOP_MESSAGE } from "../../src/host/config/index.js";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
	type Answered,
	queuedTurn,
	threadOf,
} from "../../src/transport/tool-clients/__fixtures__/admission.js";
import {
	connectDatabase,
	freePair,
	LIMITS,
	prisma,
	storePorts,
} from "../../src/transport/tool-clients/__fixtures__/outside-apps.js";
import { pl } from "../../src/transport/tool-clients/__fixtures__/owner.js";
import { ToolClientsService } from "../../src/transport/tool-clients/tool-clients.service.js";
import { completed, promptsWith } from "./support/outside-turns.js";
import { eventually } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 240_000 });

const API = fileURLToPath(new URL("./support/outside-api.mjs", import.meta.url));
const processes: ChildProcess[] = [];
/** The ports the started app opens for outside apps, never the one it serves on. */
let outside = { local: 0, https: 0 };
const app = { clientId: "", signInId: randomUUID() };

beforeAll(async () => {
	// The api package's `test` script builds dist first, so this forks the current build.
	if (!existsSync(new URL("../../dist/src/bootstrap/main.js", import.meta.url)))
		throw new Error("the api is not built: run tsc -p tsconfig.build.json");
	await connectDatabase();
	outside = await freePair();
	await storePorts(outside);
	const value = JSON.stringify({
		harness: "claude-code",
		ownAdapter: { "claude-code": true },
		threadTitles: { enabled: false },
	});
	await prisma.setting.create({
		data: { key: "HARNESS", value, type: "json", category: "ai" },
	});
	// On before the first start, whose boot records which sign-ins ended: with no record, the next
	// start signs every app out and cancels what it queued.
	await prisma.setting.create({
		data: { key: "preview.connected-apps", value: "true", type: "boolean", category: "previews" },
	});
}, 60_000);

afterAll(async () => {
	for (const child of processes) {
		if (gone(child)) continue;
		const exited = once(child, "exit");
		if (child.connected) child.send(LAUNCHER_STOP_MESSAGE);
		const force = setTimeout(() => child.kill("SIGKILL"), 15_000);
		await exited;
		clearTimeout(force);
	}
	await prisma.$disconnect();
	await pl.dispose();
}, 60_000);

const gone = (child: ChildProcess) =>
	child.exitCode !== null || child.signalCode !== null;

/** PrismaLens in a process of its own on the test's home, once it answers. */
async function launch() {
	let { local: port } = await freePair();
	while (port === outside.local || port === outside.https)
		({ local: port } = await freePair());
	const child = fork(API, [], {
		env: { ...process.env, PRISMALENS_PORT: String(port) },
		stdio: ["ignore", "ignore", "pipe", "ipc"],
	});
	processes.push(child);
	let stderr = "";
	child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
		stderr += chunk;
	});
	await eventually(
		async () => {
			if (gone(child)) throw new Error(`the API exited: ${stderr}`);
			return fetch(`http://127.0.0.1:${port}/health`).then(
				(r) => r.status,
				() => 0,
			);
		},
		(status) => status === 200,
		"the API to answer",
		90_000,
	).catch((e: Error) => {
		throw new Error(`${e.message}\n${stderr}`);
	});
	let calls = 0;
	const ask = <T>(op: "drain" | "start" | "send", ...args: unknown[]) =>
		new Promise<T>((resolve, reject) => {
			const n = calls++;
			const answered = (m: { n: number; value: T; error?: string }) => {
				if (m.n !== n) return;
				child.off("message", answered);
				if (m.error) reject(new Error(m.error));
				else resolve(m.value);
			};
			child.on("message", answered);
			child.send({ n, op, args });
		});
	return {
		child,
		drain: () => ask<void>("drain"),
		start: (text: string, requestId: string) =>
			ask<Answered>("start", app, { projectId: null, text }, requestId),
		send: (threadId: string, text: string, requestId: string) =>
			ask<Answered>("send", app, { threadId, text }, requestId),
	};
}

it("reach the agent exactly once after the next start, and the same requests made again answer the same threads", async () => {
	const [start, send] = [randomUUID(), randomUUID()];
	const first = await launch();
	// After the first start: it ends every sign-in from before its own record of ended ones.
	const { id } = await new ToolClientsService(prisma).connect({
		id: null,
		claimedName: "Helper",
		kind: "other",
		address: "local",
		limits: LIMITS,
		signInId: app.signInId,
	});
	app.clientId = id;
	const resting = threadOf(await first.start("kill-resting", randomUUID()));
	await completed(resting);
	await first.drain();
	const started = threadOf(await first.start("kill-start", start));
	threadOf(await first.send(resting, "kill-send", send));
	expect((await queuedTurn(started))?.chat?.text).toBe("kill-start");
	expect((await queuedTurn(resting))?.resume?.text).toBe("kill-send");

	const exited = once(first.child, "exit");
	first.child.kill("SIGKILL");
	expect(await exited).toEqual([null, "SIGKILL"]);
	expect(promptsWith("kill-start")).toEqual([]);
	expect(promptsWith("kill-send")).toEqual([]);

	const second = await launch();
	await completed(started);
	await completed(resting);
	expect(await second.start("kill-start", start)).toEqual({
		state: "started",
		threadId: started,
		replayed: true,
	});
	expect(await second.send(resting, "kill-send", send)).toEqual({
		state: "started",
		threadId: resting,
		replayed: true,
	});
	expect([await queuedTurn(started), await queuedTurn(resting)]).toEqual([
		null,
		null,
	]);
	expect(promptsWith("kill-start")).toHaveLength(1);
	expect(promptsWith("kill-send")).toHaveLength(1);
});
