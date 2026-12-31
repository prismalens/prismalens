// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HARNESS_REGISTRY } from "@prismalens/wire/config/harness";
import type { CanonicalEvent, LiveText } from "@prismalens/wire/schemas";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
	installFakeAgent,
	releaseRun,
} from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { conductRun } from "../../src/agents/engine/index.js";

vi.setConfig({ testTimeout: 7_000 }); // slowest test 2100 ms; 3x, rounded up to the second, at least 5 s (#1154)

const root = mkdtempSync(join(tmpdir(), "pl-streamed-text-"));
const binDir = mkdtempSync(join(root, "bin-"));
const stateDir = mkdtempSync(join(root, "state-"));
installFakeAgent(binDir, { session: "success", stateDir });
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The value the `streamed-secret` session spells in two chunks. */
const SECRET = "streamed-secret-value-1";
const FIRST = "The first paragraph is written.\n\n- one\n- two\n\n";
const WHOLE = `${FIRST}The second paragraph ends the reply.`;

/** One run through `conductRun`: what it stored, and the text frames it sent when `live`. */
function conduct(
	message: string,
	opts: { live: boolean; env?: NodeJS.ProcessEnv },
) {
	const stored: CanonicalEvent[] = [];
	const frames: LiveText[] = [];
	let ended = false;
	const done = conductRun(
		{
			runId: "11111111-1111-4111-8111-111111111111",
			context: { thread: { subject: "none" } },
			harness: "claude-code",
			descriptor: {
				...HARNESS_REGISTRY["claude-code"],
				binary: join(
					binDir,
					process.platform === "win32"
						? "claude-agent-acp.cmd"
						: "claude-agent-acp",
				),
			},
			cwd: mkdtempSync(join(root, "clone-")),
			runDir: mkdtempSync(join(root, "run-")),
			initTimeoutMs: 10_000,
			promptTimeoutMs: 10_000,
			brief: message,
			...(opts.env ? { env: opts.env } : {}),
		},
		{
			sink: () => {},
			store: {
				create: async () => {},
				append: async (event) => {
					stored.push(event);
				},
				finish: async () => {},
				fail: async () => {},
			},
			...(opts.live ? { liveText: (f: LiveText) => frames.push(f) } : {}),
		},
	).finally(() => {
		ended = true;
	});
	return { stored, frames, done, ended: () => ended };
}

const replyOf = (events: CanonicalEvent[]) =>
	events.flatMap((e) => (e.kind === "agent_step" && e.text ? [e.text] : []));
const textFrames = (frames: LiveText[]) =>
	frames.filter((f) => f.lane === "text").map((f) => f.text);

/** The stored events without what differs between any two runs: clock times, the agent's ids and the prompt's own. */
function comparable(events: CanonicalEvent[]): unknown[] {
	return JSON.parse(
		JSON.stringify(events, (key, value) =>
			key === "ts" || /sessionId$|^acpMessageId$|^inputId$/i.test(key) ? "-" : value,
		),
	);
}

describe("a reply's text while it is written", () => {
	it("Given a reply held half way, Then its first paragraph and list are sent as text before any step holds them and before the turn ends", async () => {
		const run = conduct("Held fake-session:streamed", { live: true });

		await vi.waitFor(() => expect(textFrames(run.frames).at(-1)).toBe(FIRST), {
			timeout: 10_000,
		});
		expect(replyOf(run.stored)).toEqual([]);
		expect(run.ended()).toBe(false);
		const before = run.frames.length;

		releaseRun("Held", stateDir);
		await run.done;

		expect(replyOf(run.stored)).toEqual([WHOLE]);
		// Every frame was the reply's beginning, and the last says its step took the text.
		for (const text of textFrames(run.frames)) expect(WHOLE.startsWith(text)).toBe(true);
		expect(textFrames(run.frames.slice(before)).at(-1)).toBe("");
		expect(run.frames.every((f) => f.lane === "text" || f.lane === "thought")).toBe(true);
	});

	it("Given the same reply with text frames and without, Then both runs store the same events in the same order", async () => {
		const streamed = conduct("Same fake-session:streamed", { live: true });
		await vi.waitFor(
			() => expect(textFrames(streamed.frames)).toContain(FIRST),
			{ timeout: 10_000 },
		);
		releaseRun("Same", stateDir);
		await streamed.done;
		const plain = conduct("Same fake-session:streamed", { live: false });
		await plain.done;

		expect(plain.frames).toEqual([]);
		expect(replyOf(plain.stored)).toEqual([WHOLE]);
		expect(comparable(streamed.stored)).toEqual(comparable(plain.stored));
		expect(streamed.stored.map((e) => e.seq)).toEqual(
			plain.stored.map((e) => e.seq),
		);
	});

	it("Given a secret that arrives in two chunks with a pause between, Then no frame ever shows any of it and the stored step has it redacted", async () => {
		const run = conduct("Split fake-session:streamed-secret", {
			live: true,
			env: { GH_TOKEN: SECRET },
		});
		await vi.waitFor(
			() =>
				expect(textFrames(run.frames)).toContain(
					"The token is [redacted] and on.\n\n",
				),
			{ timeout: 10_000 },
		);
		releaseRun("Split", stateDir);
		await run.done;

		const shown = textFrames(run.frames);
		// The pause let the first half go out on its own: the frame stops before it.
		expect(shown[0]).toBe("The token is ");
		for (const text of shown) expect(text).not.toContain("streamed");
		expect(replyOf(run.stored)).toEqual([
			"The token is [redacted] and on.\n\nDone.",
		]);
	});
});
