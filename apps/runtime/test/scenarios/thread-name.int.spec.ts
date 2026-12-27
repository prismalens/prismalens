// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A new thread's title, written by its agent's shipped naming model, through the real app. */
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { HarnessModelsService as Models } from "../../src/agents/harness/harness-models.service.js";
import type { ThreadNamerService as Namer } from "../../src/agents/harness/thread-namer.service.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 });

const pl = new ScenarioApp();
const asked: { agent: string; model?: string; prompt: string }[] = [];
let remember: Models["remember"];

beforeAll(async () => {
	await pl.boot();
	const { HarnessModelsService } = await import("../../src/agents/harness/harness-models.service.js");
	const { ThreadNamerService } = await import("../../src/agents/harness/thread-namer.service.js");
	const models = pl.resolve<Models>(HarnessModelsService) as Models;
	remember = models.remember.bind(models);
	// The boot's own check of the fake agent never replaces the lists these tests offer.
	models.remember = () => {};
	const namer = pl.resolve<Namer>(ThreadNamerService) as Namer;
	namer.name = async (agent, { model, prompt }) => {
		asked.push({ agent, model, prompt });
		return { text: "Checkout fails on retry", model: model ?? null };
	};
}, 180_000);

afterAll(async () => {
	await pl.dispose();
});

async function titleAfter(offered: string[], until: (title: string | null) => boolean) {
	remember(
		"claude-code",
		offered.map((id) => ({ id, name: id })),
	);
	asked.length = 0;
	const { threadId } = await pl.api<{ threadId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: "why does checkout fail twice?", harness: "claude-code" },
	});
	await eventually(
		() => pl.thread(threadId),
		(t) => t.status === "completed",
		"the first turn ends",
		30_000,
	);
	return eventually(
		async () => (await pl.api<{ title: string | null }>(threadPath(threadId))).title,
		until,
		"the title settles",
		10_000,
	);
}

describe("a new thread's title", () => {
	it("is written by the agent's naming model from the first message", async () => {
		expect(await titleAfter(["default", "haiku"], (t) => t === "Checkout fails on retry")).toBe("Checkout fails on retry");
		expect(asked.map((a) => [a.agent, a.model])).toEqual([["claude-code", "haiku"]]);
		expect(asked[0]?.prompt).toContain("why does checkout fail twice?");
	});

	it("stays the instant one when the agent offers no naming model", async () => {
		expect(await titleAfter(["default", "opus"], (t) => t !== null)).not.toBe("Checkout fails on retry");
		expect(asked).toEqual([]);
	});
});
