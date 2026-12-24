// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// OpenCode 1.x says nothing over ACP while its provider refuses it: the wait shows only on its
// own server's event stream.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CanonicalEvent } from "@prismalens/contracts/schemas";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type RunInvestigationOptions, runInvestigation } from "./investigate.js";

const FAKE = fileURLToPath(
	new URL("../../../../../scripts/fakes/fake-acp-agent.mjs", import.meta.url),
);

const dirs: string[] = [];
function tmp(name: string): string {
	const d = mkdtempSync(join(tmpdir(), `pl-${name}-`));
	dirs.push(d);
	return d;
}
afterEach(() => {
	for (const d of dirs.splice(0))
		rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const WAIT_S = 4363;

const freeLimit = {
	type: "retry",
	attempt: 1,
	message: "Free usage exceeded, subscribe to Go",
	action: {
		reason: "free_tier_limit",
		provider: "opencode",
		title: "Free limit reached",
		message: "Subscribe to OpenCode Go to keep going.",
		label: "subscribe",
		link: "https://opencode.ai/go",
	},
};
const planLimit = {
	...freeLimit,
	message: "Your plan is used up",
	action: { ...freeLimit.action, reason: "account_rate_limit" },
};
const overloaded = { type: "retry", attempt: 1, message: "Provider is overloaded" };

const status = (of: Record<string, unknown>, retryInMs: number) => [
	{ sessionStatus: { type: "busy" } },
	{ delayMs: 200 },
	{ sessionStatus: { ...of, retryInMs } },
];
/** What 1.19.6 does after a cancel: a usage_update, then `end_turn` with nothing used. */
const endsAfterCancel = [
	{ waitForCancel: true, keepGoing: true },
	{ update: { sessionUpdate: "usage_update", used: 0, size: 200_000 } },
	{ respond: { usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } } },
];
const answersLater = [{ delayMs: 1_500 }, { say: "The pool is saturated." }];

async function run(
	steps: unknown[],
	extra: Partial<RunInvestigationOptions> = {},
) {
	const dir = tmp("script");
	const script = join(dir, "script.json");
	writeFileSync(script, JSON.stringify({ commands: false, turns: [steps] }));
	const runDir = tmp("run");
	const events: CanonicalEvent[] = [];
	const started = Date.now();
	for await (const event of runInvestigation({
		runId: "11111111-1111-4111-8111-111111111111",
		context: { mode: "project-chat", thread: { subject: "none" } },
		harness: "opencode",
		descriptor: {
			binary: process.execPath,
			acpArgs: () => [FAKE, "--session", script, "--state-dir", dir, "--as", "opencode"],
		},
		cwd: tmp("clone"),
		runDir,
		env: { ...process.env },
		initTimeoutMs: 10_000,
		promptTimeoutMs: 8_000,
		...extra,
	}))
		events.push(event);
	const cancels = readFileSync(join(runDir, "transcript.jsonl"), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as { d: string; m: string })
		.filter((l) => l.d === "out")
		.filter((l) => (JSON.parse(l.m) as { method?: string }).method === "session/cancel");
	return {
		elapsedMs: Date.now() - started,
		cancels: cancels.length,
		errors: events.flatMap((e) =>
			e.kind === "error"
				? [
						{
							message: e.message,
							mode: e.failure?.mode ?? null,
							retryAfterSeconds: e.failure?.retryAfterSeconds ?? null,
							retryAt: e.failure?.retryAt ?? null,
							raw: e.failure?.raw ?? null,
						},
					]
				: [],
		),
		said: events.flatMap((e) => (e.kind === "agent_step" && e.text ? [e.text] : [])),
	};
}

/** One error in this mode, its wait within 10 s under what the agent reported. */
function expectOneStop(
	errors: Awaited<ReturnType<typeof run>>["errors"],
	mode: string,
	waitS: number,
) {
	expect(errors.map((e) => e.mode)).toEqual([mode]);
	expect(errors[0]?.retryAfterSeconds).toBeGreaterThanOrEqual(waitS - 10);
	// Rounded up, and the fake agent is another process whose clock may read a millisecond ahead.
	expect(errors[0]?.retryAfterSeconds).toBeLessThanOrEqual(waitS + 1);
	const left = Date.parse(errors[0]?.retryAt ?? "") - Date.now();
	expect(left).toBeGreaterThan((waitS - 15) * 1000);
	expect(left).toBeLessThanOrEqual((waitS + 1) * 1000);
}

describe("OpenCode waiting on its provider", () => {
	it.each([
		["a used-up free tier", freeLimit, WAIT_S],
		["a used-up plan", planLimit, WAIT_S],
		["a wait just over 5 minutes", freeLimit, 305],
	])("ends the turn at once on %s: one usage_limit error with the wait, one cancel", async (_case, of, waitS) => {
		const got = await run([...status(of, waitS * 1000), ...endsAfterCancel]);
		expectOneStop(got.errors, "usage_limit", waitS);
		expect(got.cancels).toBe(1);
		expect(got.elapsedMs).toBeLessThan(6_000);
	}, 30_000);

	it("says nothing of a missing answer when the cancelled turn ends end_turn", async () => {
		const got = await run([...status(freeLimit, WAIT_S * 1000), ...endsAfterCancel]);
		expect(got.errors.map((e) => e.mode)).toEqual(["usage_limit"]);
		expect(got.errors.filter((e) => e.message.includes("without an answer"))).toEqual([]);
	}, 30_000);

	it("ends with the same error when the agent never answers the cancel, and counts the folder as still being written", async () => {
		const afterTurn = vi.fn(async (_turnId: number, _safeToWrite: boolean) => undefined);
		const phases: string[] = [];
		const got = await run(
			[...status(freeLimit, WAIT_S * 1000), { delayMs: 600_000 }],
			{
				promptTimeoutMs: 20_000,
				afterTurn,
				onTurn: async (phase) => {
					phases.push(phase);
				},
			},
		);
		expect(afterTurn.mock.calls.map(([, safeToWrite]) => safeToWrite)).toEqual([false]);
		expect(phases).toEqual(["start"]);
		expectOneStop(got.errors, "usage_limit", WAIT_S);
		expect(got.cancels).toBe(1);
		// CANCEL_GRACE_MS is 10 s.
		expect(got.elapsedMs).toBeLessThan(15_000);
	}, 40_000);

	it("keeps the usage limit and its wait when the agent exits on the cancel", async () => {
		const got = await run([
			...status(freeLimit, WAIT_S * 1000),
			{ waitForCancel: true, keepGoing: true },
			{ exit: 1 },
		]);
		expectOneStop(got.errors, "usage_limit", WAIT_S);
	}, 30_000);

	it("hides a secret that crosses the 500-character cut of the agent's own words", async () => {
		const secret = "sk-test-0123456789abcdef";
		const message = `${"x".repeat(490)} ${secret} is over its limit`;
		const got = await run(
			[...status({ ...freeLimit, message }, WAIT_S * 1000), ...endsAfterCancel],
			{ secrets: [secret] },
		);
		expect(got.errors.map((e) => e.raw)).toEqual([`${"x".repeat(490)} [redacted]`.slice(0, 500)]);
	}, 30_000);

	it("ends a long overload wait as overloaded, not as a usage limit", async () => {
		const got = await run([...status(overloaded, WAIT_S * 1000), ...endsAfterCancel]);
		expectOneStop(got.errors, "overloaded", WAIT_S);
		expect(got.cancels).toBe(1);
		expect(got.elapsedMs).toBeLessThan(6_000);
	}, 30_000);

	it.each([
		["4 minutes", 240_000],
		["just under 5 minutes", 295_000],
	])("lets the turn go on through a wait of %s", async (_case, retryInMs) => {
		const got = await run([...status(freeLimit, retryInMs), ...answersLater]);
		expect(got.errors).toEqual([]);
		expect(got.cancels).toBe(0);
		expect(got.said).toEqual(["The pool is saturated."]);
	}, 30_000);

	it("takes no notice of another session's wait", async () => {
		const got = await run([
			...status({ ...freeLimit, sessionID: "ses_sub_agent" }, WAIT_S * 1000),
			...answersLater,
		]);
		expect(got.errors).toEqual([]);
		expect(got.cancels).toBe(0);
		expect(got.said).toEqual(["The pool is saturated."]);
	}, 30_000);

	it("reads the person's Stop as a stop while the agent waits", async () => {
		const stop = new AbortController();
		const timer = setTimeout(() => stop.abort(), 2_000);
		const got = await run([...status(freeLimit, 240_000), ...endsAfterCancel], {
			signal: stop.signal,
		});
		clearTimeout(timer);
		expect(got.errors).toEqual([
			{ message: "investigation cancelled", mode: null, retryAfterSeconds: null, retryAt: null, raw: null },
		]);
	}, 30_000);
});
