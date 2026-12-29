// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The whole app with outside apps on and the scripted agent taking turns, on the real clock. */
// First, and bare so it stays first: it names the workspace before anything reads the config.
import "./scenario-app.js";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { threadPath } from "@prismalens/wire/thread-paths";
import { expect, vi } from "vitest";
import { prisma } from "../../../src/transport/tool-clients/__fixtures__/outside-apps.js";
import {
	attach,
	bootOwnerApp,
	pl,
} from "../../../src/transport/tool-clients/__fixtures__/owner.js";
import { eventually, type Thread } from "./scenario-app.js";

const STEP = 40_000;

export async function bootWithAgent(): Promise<void> {
	await bootOwnerApp();
	vi.useRealTimers();
	// Titles off: the thread namer would prompt the agent beside the first turn.
	await pl.api("/settings/harness", {
		method: "PATCH",
		body: { harness: "claude-code", threadTitles: { enabled: false } },
	});
	await dispatching(true);
}

/** Off: an admitted turn stays queued and no agent takes it. */
export async function dispatching(on: boolean): Promise<void> {
	const gate = await pl.admission();
	if (on) gate.restore();
	else gate.drain();
}

/** Every prompt holding `words` the agent ever received, oldest first. */
export function promptsWith(words: string): string[] {
	const log = join(pl.fakeState, "prompts.jsonl");
	if (!existsSync(log)) return [];
	return readFileSync(log, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) =>
			(JSON.parse(l) as { prompt: { text?: string }[] }).prompt
				.map((b) => b.text ?? "")
				.join(""),
		)
		.filter((p) => p.includes(words));
}

export const row = (id: string) =>
	prisma.thread.findUniqueOrThrow({ where: { id } });

/** The thread once its turn has ended, whichever way. */
export const ended = (id: string) =>
	eventually(
		() => row(id),
		(r) => !["pending", "running"].includes(r.status) && r.liveTurn === null,
		`the turn of ${id} to end`,
		STEP,
	);

/** The thread once its turn has completed and the turn's job is closed. */
export async function completed(id: string): Promise<void> {
	const done = await ended(id);
	expect([done.status, done.error]).toEqual(["completed", null]);
	// The run writes the thread's end before it returns, and only then is its job closed.
	await eventually(
		() => prisma.job.findUnique({ where: { threadId: id } }),
		(job) => job?.status !== "running",
		`the job of ${id} to close`,
		STEP,
	);
}

/** Until the agent has the prompt holding `words` and has run the tool it stops after. */
export const heldAtTool = (id: string, words: string) =>
	eventually(
		async () => ({
			taken: promptsWith(words).length,
			tools: await prisma.threadEvent.count({
				where: { threadId: id, event: { contains: "toolu_live" } },
			}),
		}),
		(r) => r.taken > 0 && r.tools > 1,
		`${id} to reach its held step`,
		STEP,
	);

/** A thread of the person's own whose first turn has ended. */
export async function personsThread(text: string): Promise<string> {
	const id = await pl.startChat(text, "auto");
	await completed(id);
	return id;
}

export const say = (id: string, text: string) =>
	pl.fetchAs("POST", `${threadPath(id)}/messages`, { text });

export const threadView = (id: string) =>
	pl.api<Thread & { cut?: { turnId: string } | null }>(threadPath(id));

/** Stops PrismaLens with whatever runs cut off, and starts it again: with dispatch paused, or handing out work as a normal start does. */
export async function restart({ pauseDispatch = true } = {}): Promise<void> {
	// It ran long enough not to read as a boot loop.
	await pl.ranSince(new Date(Date.now() - 10 * 60_000));
	await pl.stop();
	await pl.boot({ pauseDispatch });
	await attach();
}
