// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { fakeEffects } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { waitForAsk } from "../bar/checks/help-L4";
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
	const res = await page.request.get(`/api${threadPath(id)}/events?limit=200`);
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
		"state",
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
					await page.request.get(`/api${threadPath(id)}`)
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

/** Resume after a restart off, so a cut turn waits for the person (Settings → Runs). */
async function withResumeOff(page: Page, body: () => Promise<void>) {
	await page.request.patch("/api/settings/harness", {
		data: { resumeAfterRestart: false },
	});
	try {
		await body();
	} finally {
		await page.request.patch("/api/settings/harness", {
			data: { resumeAfterRestart: true },
		});
	}
}

async function statusOf(page: Page, id: string) {
	const res = await page.request.post("/api/threads/statuses", {
		data: { ids: [id] },
	});
	return (
		(await res.json()) as {
			statuses: Record<
				string,
				{ status: string; turnId?: string; cause?: string }
			>;
		}
	).statuses[id];
}

interface Row {
	seq: number;
	kind: string;
	askId?: string;
	outcome?: string;
	inputId?: string;
}

async function rowsOf(page: Page, id: string): Promise<Row[]> {
	const res = await page.request.get(`/api${threadPath(id)}/events?limit=200`);
	expect(res.status(), await res.text()).toBe(200);
	return ((await res.json()) as { events: Row[] }).events;
}

async function threadAt(page: Page, text: string, access?: string) {
	const started = await page.request.post("/api/threads", {
		data: {
			text,
			subject: { kind: "none" },
			...(access ? { accessLevel: access } : {}),
		},
	});
	expect(started.status(), await started.text()).toBe(200);
	return ((await started.json()) as { investigationId: string })
		.investigationId;
}

test("a crash between output and commit leaves the committed prefix and Interrupted; Resume pressed twice continues the turn once", async ({
	page,
	unique,
}) => {
	test.setTimeout(240_000);
	await withResumeOff(page, async () => {
		const id = await threadAt(
			page,
			`${unique("Drain the stuck queue")} fake-session:live-resume`,
		);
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
		await visit(page, `/threads/${id}`);
		const before = await rowsOf(page, id);

		await crashApi(page);

		await expect
			.poll(async () => (await statusOf(page, id))?.status, { timeout: 60_000 })
			.toBe("interrupted");
		const after = await rowsOf(page, id);
		// Everything committed before the crash is there once, in order; boot adds only its own lines.
		expect(after.slice(0, before.length).map((e) => e.seq)).toEqual(
			before.map((e) => e.seq),
		);
		expect(new Set(after.map((e) => e.seq)).size).toBe(after.length);
		expect(after.slice(before.length).map((e) => e.kind)).toEqual([
			"run_interrupted",
		]);
		const { turnId, cause } = (await statusOf(page, id)) ?? {};
		expect(turnId).toMatch(/^[0-9a-f-]{36}$/);
		expect(cause).toBe("restart");
		// The open thread's own row says why on Space; a pointer opens no card there.
		await page
			.getByTestId("thread-list")
			.locator(`[data-testid="thread-row"][data-id="${id}"]`)
			.press("Space");
		await expect(page.getByTestId("peek-why")).toContainText(
			"PrismaLens restarted mid-run",
		);
		await page.keyboard.press("Escape");

		const resume = page.getByTestId("interrupted-dock-resume");
		await expect(resume).toBeVisible({ timeout: 30_000 });
		const posts: number[] = [];
		page.on("response", (r) => {
			if (
				r.request().method() === "POST" &&
				r.url().endsWith(`/api${threadPath(id)}/resume`)
			)
				posts.push(r.status());
		});
		await resume.dblclick();
		await expect.poll(() => posts, { timeout: 15_000 }).toContain(200);
		// A stale tab still holding the old turn id is refused as well.
		const stale = await page.request.post(`/api${threadPath(id)}/resume`, {
			data: { turnId },
		});
		expect(stale.status()).toBe(409);

		await expect
			.poll(
				async () =>
					(await page.request.get(`/api${threadPath(id)}`))
						.json()
						.then((r: { status: string }) => r.status),
				{
					timeout: 120_000,
					intervals: [1_000],
				},
			)
			.toBe("completed");
		expect(posts.filter((s) => s === 200)).toEqual([200]);
		const inputs = (await rowsOf(page, id)).filter(
			(e) => e.kind === "turn_input",
		);
		expect(
			inputs.length - before.filter((e) => e.kind === "turn_input").length,
		).toBe(1);
	});
});

test("an ask a crash cut is closed once as restarted; after Resume the agent asks again with a new id, and one approval makes one effect", async ({
	page,
	unique,
}) => {
	test.setTimeout(240_000);
	await withResumeOff(page, async () => {
		const id = await threadAt(
			page,
			`${unique("Write the probe")} fake-session:ask-restart`,
			"supervised",
		);
		const first = await waitForAsk(page, id, 60_000);
		expect(first).toBeTruthy();
		const oldAsk = first?.ask.askId as string;

		await crashApi(page);

		await expect
			.poll(async () => (await statusOf(page, id))?.status, { timeout: 60_000 })
			.toBe("interrupted");
		const closes = (await rowsOf(page, id)).filter(
			(e) => e.kind === "permission_answer" && e.askId === oldAsk,
		);
		expect(closes.map((e) => e.outcome)).toEqual(["restarted"]);
		const approve = (askId: string) =>
			page.request.post(`/api${threadPath(id)}/asks/${askId}`, {
				data: {
					answer: { kind: "permission", decision: "approve", scope: "once" },
				},
			});
		expect((await approve(oldAsk)).status()).toBe(409);

		const { turnId } = (await statusOf(page, id)) ?? {};
		const resumed = await page.request.post(`/api${threadPath(id)}/resume`, {
			data: { turnId },
		});
		expect(resumed.status(), await resumed.text()).toBe(200);

		let fresh = "";
		await expect
			.poll(
				async () => {
					fresh =
						(await waitForAsk(page, id, 1_000).catch(() => null))?.ask.askId ??
						"";
					return fresh;
				},
				{ timeout: 120_000 },
			)
			.not.toBe("");
		expect(fresh).not.toBe(oldAsk);
		expect((await approve(fresh)).status()).toBe(200);
		expect((await approve(fresh)).status()).toBe(409);
		await expect
			.poll(
				async () =>
					(await page.request.get(`/api${threadPath(id)}`))
						.json()
						.then((r: { status: string }) => r.status),
				{
					timeout: 120_000,
					intervals: [1_000],
				},
			)
			.toBe("completed");
		const { acpSessionId } = (await (
			await page.request.get(`/api${threadPath(id)}`)
		).json()) as { acpSessionId: string };
		const effects = fakeEffects(
			join(process.env.PRISMALENS_E2E_WORKSPACE_DIR ?? "", "fake-agent-state"),
		).filter(
			(e) => e.toolCallId === "toolu_write" && e.sessionId === acpSessionId,
		);
		expect(effects).toHaveLength(1);
	});
});

test("a project thread's uncommitted files and its commit are still in its folder after a crash and Resume", async ({
	page,
	unique,
}) => {
	test.setTimeout(240_000);
	const git = (cwd: string, ...args: string[]) =>
		execFileSync(
			"git",
			["-c", "user.name=e2e", "-c", "user.email=e2e@example.com", ...args],
			{ cwd, encoding: "utf8" },
		).trimEnd();
	const source = join(
		process.env.PRISMALENS_E2E_WORKSPACE_DIR ?? "",
		`crash-work-${Date.now()}`,
		"shop",
	);
	mkdirSync(source, { recursive: true });
	for (const file of ["edited.txt", "staged.txt", "committed.txt"])
		writeFileSync(join(source, file), "v1\n");
	git(source, "init", "-q", "-b", "main");
	git(source, "add", ".");
	git(source, "commit", "-q", "-m", "init");
	await withResumeOff(page, async () => {
		const project = await page.request.post("/api/repositories/source", {
			data: { source },
		});
		expect(project.ok(), await project.text()).toBe(true);
		const started = await page.request.post("/api/threads", {
			data: {
				subject: { kind: "project", repositoryId: (await project.json()).id },
				text: `${unique("Drain the stuck queue")} fake-session:live-resume`,
				workIn: "worktree",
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
		const thread = async () =>
			(await (await page.request.get(`/api${threadPath(id)}`)).json()) as {
				status: string;
				workspace: { cwd: string };
			};
		const { cwd } = (await thread()).workspace;
		writeFileSync(join(cwd, "committed.txt"), "committed\n");
		git(cwd, "commit", "-q", "-am", "agent's commit");
		writeFileSync(join(cwd, "staged.txt"), "staged\n");
		git(cwd, "add", "staged.txt");
		writeFileSync(join(cwd, "edited.txt"), "edited\n");
		writeFileSync(join(cwd, "new.txt"), "new\n");
		const left = () => ({
			head: git(cwd, "rev-parse", "HEAD"),
			status: git(cwd, "status", "--porcelain").split("\n"),
			files: ["committed.txt", "staged.txt", "edited.txt", "new.txt"].map(
				(file) => readFileSync(join(cwd, file), "utf8"),
			),
		});
		const before = left();
		expect(before.status).toEqual([
			" M edited.txt",
			"M  staged.txt",
			"?? new.txt",
		]);

		await crashApi(page);
		await expect
			.poll(async () => (await statusOf(page, id))?.status, { timeout: 60_000 })
			.toBe("interrupted");
		const { turnId } = (await statusOf(page, id)) ?? {};
		const resumed = await page.request.post(`/api${threadPath(id)}/resume`, {
			data: { turnId },
		});
		expect(resumed.status(), await resumed.text()).toBe(200);
		await expect
			.poll(async () => (await thread()).status, {
				timeout: 120_000,
				intervals: [1_000],
			})
			.toBe("completed");

		expect((await thread()).workspace.cwd).toBe(cwd);
		expect(left()).toEqual(before);
	});
});
