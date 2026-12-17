// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The fallback title a thread carries from its first prompt, until something names it. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "../../../test/scenarios/support/scenario-app.js";

vi.setConfig({ testTimeout: 25_000 }); // slowest test 8185 ms on CI; 3x, rounded up to the second

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
	// Nothing claims a job here: no agent runs, so no title replaces the fallback.
	const { DispatchService } = await import("../../infrastructure/dispatch/dispatch.service.js");
	await pl.resolve<InstanceType<typeof DispatchService>>(DispatchService)!["dispatcher"].stop();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
}, 60_000);

const PROMPT =
	"Investigate why the checkout service returns intermittent gateway timeouts whenever traffic spikes after the nightly deploy and list every suspicious change. Then compare the pool settings. Do not change anything yet.";

const titleOfStarted = async (text: string) => {
	const res = await pl.fetchAs("POST", "/threads", { subject: { kind: "none" }, text });
	const body = (await res.json()) as { investigationId: string };
	expect(res.status).toBe(200);
	const row = await (await pl.prisma()).investigation.findUniqueOrThrow({ where: { id: body.investigationId } });
	return row.title;
};

describe("the fallback title of a long prompt", () => {
	it("is cut at a whole word and ends with an ellipsis inside the default 50 characters", async () => {
		expect(await titleOfStarted(PROMPT)).toBe("Investigate why the checkout service returns…");
	});

	it("reads the first sentence after its markdown marks are gone", async () => {
		expect(await titleOfStarted("**Fix. the retry** now")).toBe("Fix");
	});

	it.each([
		[30, "Investigate why the checkout…"],
		[80, "Investigate why the checkout service returns intermittent gateway timeouts…"],
	])("stays inside a configured length of %i, ellipsis included", async (maxLength, title) => {
		const { HarnessService } = await import("../../core/harness/harness.service.js");
		const harness = pl.resolve<InstanceType<typeof HarnessService>>(HarnessService)!;
		await harness.updateSettings({ threadTitles: { enabled: false, maxLength } });
		try {
			expect(await titleOfStarted(PROMPT)).toBe(title);
		} finally {
			await harness.updateSettings({ threadTitles: null });
		}
	});
});
