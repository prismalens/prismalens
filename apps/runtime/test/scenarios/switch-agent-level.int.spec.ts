// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, HandoffPreview, SessionOpening } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setFakeCapability } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 90_000 });

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

const ended = (id: string) =>
	eventually(
		() => pl.api<{ status: string; accessLevel: string | null }>(threadPath(id)),
		(t) => t.status === "completed",
		"the turn to end",
		30_000,
	);

/** The level change each of the thread's turns opened with, in order; null where it kept its level. */
const changes = async (id: string): Promise<SessionOpening["level"][]> =>
	(await pl.api<{ events: CanonicalEvent[] }>(`${threadPath(id)}/events?limit=200`)).events.flatMap((e) =>
		e.kind === "session_opened" ? [e.level] : [],
	);

describe("Walk: a thread moves to another agent", () => {
	it.each([
		// OpenCode has no reviewer, so it offers no Auto: a new thread's level stands in.
		["auto", "supervised", "supervised", { was: "auto", is: "supervised" }],
		["auto", "auto", "auto-edits", { was: "auto", is: "auto-edits" }],
		["auto-edits", "supervised", "auto-edits", undefined],
	])("Given a thread at %s and new OpenCode threads at %s, Then it goes on at %s", async (before, fresh, after, level) => {
		await pl.api("/settings/harness", { method: "PATCH", body: { accessLevels: { opencode: fresh } } });
		const { threadId: id } = await pl.api<{ threadId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: "Look at the pool", harness: "claude-code", accessLevel: before },
		});
		await ended(id);

		const preview = await pl.api<HandoffPreview>(`${threadPath(id)}/handoff?harness=opencode`);
		expect(preview.accessLevel).toBe(after);

		await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text: "Go on", harness: "opencode" } });
		await eventually(() => changes(id), (all) => all.length === 2, "the second session", 30_000);
		expect((await ended(id)).accessLevel).toBe(after);
		expect(await changes(id)).toEqual([undefined, level]);
	});

	it("Given the other agent never starts, Then the thread keeps its agent and level, and its next turn runs at them", async () => {
		await pl.api("/settings/harness", { method: "PATCH", body: { accessLevels: { opencode: "full-access" } } });
		const { threadId: id } = await pl.api<{ threadId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: "Look at the pool", harness: "claude-code", accessLevel: "auto" },
		});
		await ended(id);
		type Shown = { error: string | null; harness: string; accessLevel: string | null; agentMode: string | null };
		const shown = async () => {
			const { harness, accessLevel, agentMode } = await pl.api<Shown>(threadPath(id));
			return { harness, accessLevel, agentMode };
		};
		const before = await shown();
		expect(before).toEqual({ harness: "claude-code", accessLevel: "auto", agentMode: "auto" });

		setFakeCapability("exitOnEveryOpen", true, pl.fakeState);
		try {
			await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text: "Go on", harness: "opencode" } });
			await eventually(() => pl.api<Shown>(threadPath(id)), (t) => !!t.error?.includes("OpenCode exited"), "the switch to be given up", 60_000);
		} finally {
			setFakeCapability("exitOnEveryOpen", false, pl.fakeState);
		}
		expect(await shown()).toEqual(before);

		await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text: "Carry on here", harness: "claude-code" } });
		await ended(id);
		expect(await shown()).toEqual(before);
	});
});
