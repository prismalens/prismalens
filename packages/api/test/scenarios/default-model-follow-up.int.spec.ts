// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// A follow-up that picks the agent's default (`model: null`) on a thread that ran a named
// model reopens the session on the default, named by id, or is refused.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CanonicalEvent } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	installFakeAgent,
	loadSession,
} from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, type Investigation, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 }); // two short fake turns and a reopen; 6x a 10 s run (#1154)

const STEP_MS = 30_000;
const DEFAULT = "claude-sonnet-5-5";
const NAMED = "claude-opus-5-5";

const pl = new ScenarioApp();

/** The agent every session runs: `current` is the model a new one has selected. */
function installAgent(current: string | undefined): void {
	const script = loadSession("session-boundaries") as unknown as {
		configOptions: { id: string; currentValue?: string }[];
	};
	for (const option of script.configOptions)
		if (option.id === "model") option.currentValue = current;
	const file = join(pl.workspace, `default-${current ?? "none"}.json`);
	writeFileSync(file, JSON.stringify(script));
	installFakeAgent(join(pl.workspace, "harness-bin"), {
		session: file,
		stateDir: pl.fakeState,
	});
}

beforeAll(async () => {
	installAgent(DEFAULT);
	await pl.boot();
	// Titles off: the thread namer opens its own session beside turn 1 (#1435).
	await pl.api("/settings/harness", {
		method: "PATCH",
		body: { harness: "claude-code", threadTitles: { enabled: false } },
	});
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

type Thread = Investigation & { model?: string | null; liveTurn?: string | null };
type Opened = Extract<CanonicalEvent, { kind: "session_opened" }>;

const thread = (id: string) => pl.api<Thread>(threadPath(id));
const settled = (t: Thread) =>
	!["pending", "running"].includes(t.status) && !t.liveTurn;
const eventsOf = async (id: string) =>
	(await pl.api<{ events: CanonicalEvent[] }>(`${threadPath(id)}/events?limit=200`)).events;
const openings = async (id: string) =>
	(await eventsOf(id)).filter((e): e is Opened => e.kind === "session_opened");

function lines<T>(name: string): T[] {
	const file = join(pl.fakeState, name);
	if (!existsSync(file)) return [];
	return readFileSync(file, "utf8")
		.split(/\r?\n/)
		.filter(Boolean)
		.map((l) => JSON.parse(l) as T);
}
const opens = () => lines<{ method: string; sessionId: string }>("opens.jsonl");
const modelsSent = (sessionId: string) =>
	lines<{ sessionId: string; configId: string; value: string }>("config.jsonl")
		.filter((c) => c.sessionId === sessionId && c.configId === "model")
		.map((c) => c.value);

/** A finished thread whose agent ran the named model. */
async function namedThread(): Promise<{ id: string; sessionId: string }> {
	const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
		method: "POST",
		body: {
			subject: { kind: "none" },
			text: "hello",
			harness: "claude-code",
			model: NAMED,
		},
	});
	const first = await eventually(() => thread(id), settled, "turn 1", STEP_MS);
	expect(first.status).toBe("completed");
	expect(first.model).toBe(NAMED);
	const sessionId = first.acpSessionId as string;
	expect(modelsSent(sessionId)).toEqual([NAMED]);
	return { id, sessionId };
}

const pickDefault = (id: string) =>
	pl.fetchAs("POST", `${threadPath(id)}/messages`, { text: "and now?", model: null });

async function checks() {
	const { HarnessModelsService } = await import(
		"../../src/core/harness/harness-models.service.js"
	);
	const service = pl.resolve<InstanceType<typeof HarnessModelsService>>(HarnessModelsService);
	if (!service) throw new Error("no HarnessModelsService");
	return service;
}

describe("a follow-up that picks the agent's default after a named model", () => {
	it.each([
		{ check: "a remembered check", forget: false },
		{ check: "no remembered check", forget: true },
	])(
		"with $check, reopens the same session and sets it to the default by id",
		async ({ forget }) => {
			const { id, sessionId } = await namedThread();
			const opensBefore = opens().length;
			if (forget) (await checks()).forget("claude-code");

			expect((await pickDefault(id)).status).toBe(202);
			await eventually(
				async () => ({ t: await thread(id), n: (await openings(id)).length }),
				(r) => settled(r.t) && r.n === 2,
				"the follow-up",
				STEP_MS,
			);

			// A forgotten check is run again, which opens a session of its own.
			const reopened = opens()
				.slice(opensBefore)
				.filter((o) => o.method !== "session/new")
				.map(({ method, sessionId }) => ({ method, sessionId }));
			expect(reopened).toEqual([{ method: "session/load", sessionId }]);
			expect(modelsSent(sessionId)).toEqual([NAMED, DEFAULT]);
			const opened = (await openings(id)).at(-1);
			expect(opened).toMatchObject({ how: "load", model: DEFAULT });
			expect((await thread(id)).model).toBe(DEFAULT);
		},
	);

	it("refuses with 409 when the agent's check names no default, queuing nothing and keeping the model", async () => {
		const { id, sessionId } = await namedThread();
		const before = await eventsOf(id);
		const opensBefore = opens().length;
		// Both ways a default could be read: a check run now, and the one remembered.
		installAgent(undefined);
		const models = await checks();
		const remembered = models.checked("claude-code");
		if (!remembered) throw new Error("no remembered check to alter");
		models.rememberCheck("claude-code", { ...remembered, servedModel: null });

		const res = await pickDefault(id);
		const body = (await res.json()) as { message?: string };
		expect({ status: res.status, message: body.message }).toEqual({
			status: 409,
			message: `Claude Code does not say which model is its default, so this thread would stay on ${NAMED}. Pick a model, or start fresh.`,
		});

		const after = await thread(id);
		expect(after.status).toBe("completed");
		expect(after.model).toBe(NAMED);
		expect(await eventsOf(id)).toEqual(before);
		expect(opens().slice(opensBefore).filter((o) => o.method !== "session/new")).toEqual([]);
		expect(modelsSent(sessionId)).toEqual([NAMED]);
	});
});
