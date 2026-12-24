// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import {
	eventually,
	type Investigation,
	ScenarioApp,
} from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 }); // slowest test 5811 ms; above one 30 s wait, so a stuck step names itself

const STEP_MS = 30_000;
const QUESTION = "Was anything else deployed?";

interface Run extends Investigation {
	cut?: { turnId: string; cause: string } | null;
}

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
	// A cut turn then waits for the person's Resume.
	await pl.api("/settings/harness", {
		method: "PATCH",
		body: { resumeAfterRestart: false },
	});
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

const eventsOf = async (id: string) =>
	(
		await pl.api<{ events: CanonicalEvent[] }>(
			`${threadPath(id)}/events?limit=200`,
		)
	).events;
/** Each time the conversation shows the question, and whether it reads as delivered. */
const asked = (events: CanonicalEvent[]) =>
	events.flatMap((e) =>
		e.kind === "operator_message" && e.text === QUESTION ? [e.delivered] : [],
	);
const errors = (events: CanonicalEvent[]) =>
	events.flatMap((e) => (e.kind === "error" ? [e.message] : []));

/** A thread whose first turn is answered and whose second, the question, is held mid-turn. */
async function heldFollowUp(name: string): Promise<string> {
	const id = await pl.startChat(`${name} fake-session:live-stuck`, "auto");
	releaseRun(name, pl.fakeState);
	await eventually(
		() => pl.investigation(id),
		(r) => r.status === "completed",
		"the first turn to finish",
		STEP_MS,
	);
	await pl.api(`${threadPath(id)}/messages`, {
		method: "POST",
		body: { text: QUESTION },
	});
	await eventually(
		() => eventsOf(id),
		(events) =>
			asked(events).length === 1 &&
			events.filter((e) => e.kind === "turn_input").length === 2,
		"the agent to work on the question",
		STEP_MS,
	);
	return id;
}

describe("A turn cut off by a quit", () => {
	it("Given an agent working on a message, When PrismaLens quits, starts and the person resumes, Then nothing reads as their stop and the message reads delivered, once", async () => {
		const id = await heldFollowUp("quit-hold");

		await pl.stop();
		await pl.boot();

		const cut = await pl.api<Run>(threadPath(id));
		expect(cut.cut?.cause).toBe("restart");
		const left = await eventsOf(id);
		expect(asked(left)).toEqual([true]);
		expect(errors(left)).toEqual([
			"PrismaLens stopped before the follow-up finished. Not resumed: Resume after a restart is off in Settings.",
		]);
		expect(left.filter((e) => e.kind === "run_interrupted")).toHaveLength(1);

		await pl.api(`${threadPath(id)}/resume`, {
			method: "POST",
			body: { turnId: cut.cut?.turnId },
		});
		const resumed = await eventually(
			() => eventsOf(id),
			(events) =>
				events.some((e) => e.kind === "operator_message" && e.via?.restart),
			"the turn to resume",
			STEP_MS,
		);
		expect(asked(resumed)).toEqual([true]);
		expect(errors(resumed)).toEqual(errors(left));
	});

	it("Given an agent working on a message, When the person stops it, Then the turn still records their stop, also after a restart", async () => {
		const id = await heldFollowUp("stop-hold");

		await pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
		await eventually(
			() => pl.investigation(id),
			(r) => r.status === "cancelled",
			"the turn to stop",
			STEP_MS,
		);
		await pl.stop();
		await pl.boot();

		const events = await eventsOf(id);
		expect(errors(events)).toEqual(["investigation cancelled"]);
		expect(asked(events)).toEqual([true]);
		expect(events.some((e) => e.kind === "run_interrupted")).toBe(false);
	});
});
