// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { visit } from "../steps/product";

/**
 * L3 exact reopen through a real crash (#1334 L3-06): the stack's API is killed mid-turn, as a
 * crash does, so the agent tree it started is left running. On boot PrismaLens proves that tree
 * gone, killing it, before it reopens the same session; the thread finishes once, under its own id.
 */

// A second crash within 2 minutes of a boot that resumed runs is a boot loop, which resumes nothing.
test.describe.configure({ retries: 0 });

const sim = () => join(process.env.PRISMALENS_E2E_WORKSPACE_DIR ?? "", "sim");

/** Kills and restarts this stack's API through the foreground sim (scripts/sim/sim.mjs). */
async function crashApi(
	page: Page,
): Promise<{ oldPid: number; newPid: number }> {
	const done = join(sim(), "restart-done");
	rmSync(done, { force: true });
	writeFileSync(join(sim(), "restart-request"), "");
	await expect.poll(() => existsSync(done), { timeout: 120_000 }).toBe(true);
	const pids = JSON.parse(readFileSync(done, "utf8"));
	expect(pids.error).toBeUndefined();
	await expect
		.poll(async () =>
			(await page.request.get("/health").catch(() => null))?.status(),
		)
		.toBe(200);
	return pids;
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

interface Event {
	kind: string;
	result?: { toolCallId?: string };
	via?: { restart?: unknown };
	how?: string;
	cause?: string;
}

async function eventsOf(page: Page, id: string): Promise<Event[]> {
	const res = await page.request.get(
		`/api/investigations/${id}/events?limit=200`,
	);
	expect(res.status(), await res.text()).toBe(200);
	return ((await res.json()) as { events: Event[] }).events;
}

test("a thread a crash cut off reopens its session once the old agent is gone, and finishes under its own id", async ({
	page,
	unique,
}) => {
	test.setTimeout(240_000);
	const started = await page.request.post("/api/threads", {
		data: {
			text: `${unique("Drain the stuck queue")} fake-session:live-resume`,
			subject: { kind: "none" },
		},
	});
	expect(started.status(), await started.text()).toBe(200);
	const { investigationId: id } = (await started.json()) as {
		investigationId: string;
	};
	await expect
		.poll(
			async () =>
				(await eventsOf(page, id)).some(
					(e) =>
						e.kind === "tool_result" && e.result?.toolCallId === "toolu_live",
				),
			{ timeout: 60_000 },
		)
		.toBe(true);
	const receipt = join(
		process.env.PRISMALENS_E2E_WORKSPACE_DIR ?? "",
		"runs",
		id,
		"harness.pid",
	);
	const agent = (JSON.parse(readFileSync(receipt, "utf8")) as { pid: number })
		.pid;

	const { oldPid, newPid } = await crashApi(page);
	expect(newPid).not.toBe(oldPid);
	expect(alive(oldPid)).toBe(false);

	// Recovery waits 30 s for the alert catch-up (restart-recovery.ts), then reopens the session.
	await expect
		.poll(
			async () => {
				const run = (await (
					await page.request.get(`/api/investigations/${id}`)
				).json()) as { status: string; error: string | null };
				return { status: run.status, error: run.error };
			},
			{ timeout: 120_000, intervals: [1_000] },
		)
		.toEqual({ status: "completed", error: null });
	expect(alive(agent)).toBe(false);
	const events = await eventsOf(page, id);
	expect(
		events.filter((e) => e.kind === "operator_message" && e.via?.restart),
	).toHaveLength(1);
	// The same session, reopened: never a fresh one seeded with a summary.
	expect(
		events.flatMap((e) =>
			(e.kind === "session_opened" || e.kind === "operator_message") && e.how
				? [`${e.cause}:${e.how}`]
				: [],
		),
	).toEqual(["first:new", "restart:load"]);
	await visit(page, `/threads/${id}`);
	await expect(page.getByTestId("transcript-restart")).toHaveCount(1);
});
