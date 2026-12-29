// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { expect, type Page } from "@playwright/test";
import type { CanonicalEvent } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { test } from "../steps/fixtures";
import {
	hideQueryDevtools,
	installStreamDouble,
	serveThreadContext,
	serveThreadWindow,
	WINDOW_GEN,
} from "./live-stream-fixtures";
import {
	installRenderCost,
	readRenderCost,
	resetRenderCost,
} from "./render-cost-probe";
import { settled } from "./settled";

const A = "d0111111-1111-4111-8111-111111111111";
const B = "d0222222-2222-4222-8222-222222222222";
const C = "d0333333-3333-4333-8333-333333333333";
const STREAMING = [A, B, C];
const T0 = Date.now() - 10 * 60_000;

declare global {
	interface Window {
		__changes: { send(m: Record<string, unknown>): void };
	}
}

/** `pairs` steps from step `from`: a tool call with some prose, then its result. */
function work(id: string, pairs: number, from = 1): CanonicalEvent[] {
	return Array.from({ length: pairs }, (_, i) => from + i).flatMap((n) => {
		const base = (seq: number) => ({
			runId: id,
			branchId: "main",
			path: [] as string[],
			seq,
			ts: new Date(T0 + seq * 500).toISOString(),
			label: null,
		});
		const toolCallId = `${id.slice(0, 8)}-call-${n}`;
		return [
			{
				kind: "agent_step",
				...base(n * 2 - 1),
				text: n % 4 === 0 ? `Step ${n}: the **p99** moved.` : "",
				toolCalls: [
					{
						toolCallId,
						name: "bash",
						args: { command: `grep -n timeout svc-${n}.log` },
					},
				],
			},
			{
				kind: "tool_result",
				...base(n * 2),
				result: {
					toolCallId,
					name: "bash",
					toolCategory: "logs",
					ok: true,
					source: `grep -n timeout svc-${n}.log`,
					preview: `line ${n}: pool exhausted after 30s`,
				},
			},
		] as CanonicalEvent[];
	});
}

const SEEDED = 40;
const lastStep = (page: Page) =>
	page.getByTestId("transcript").getByText(`Step ${SEEDED}: the`);

async function serve(page: Page, running: readonly string[]) {
	const at = new Date(T0).toISOString();
	const others = Array.from(
		{ length: 22 },
		(_, i) => `e0000000-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`,
	);
	const record = (id: string) => ({
		id,
		title: `Synthetic thread ${id.slice(0, 8)}${id.slice(-2)}`,
		subject: "none",
		scheduleId: null,
		repositoryId: null,
		status: running.includes(id) ? "running" : "completed",
		liveTurn: running.includes(id) ? "answer" : null,
		resumable: !running.includes(id),
		accessLevel: null,
		harness: null,
		model: null,
		effort: null,
		summary: null,
		error: null,
		awaitingApprovalAt: null,
		origin: "local",
		schemaVersion: 1,
		createdAt: at,
		startedAt: at,
		updatedAt: at,
		completedAt: running.includes(id) ? null : at,
	});
	const row = (id: string) => ({
		...record(id),
		section: running.includes(id) ? "working" : "active",
		lastActivityAt: at,
		lastVisitedAt: at,
		settledAt: null,
		unseen: false,
		latestText: "Reading the logs",
		projectName: null,
		titleSetBy: null,
		serviceName: null,
		state: {
			status: running.includes(id) ? "working" : "done",
			reason: "",
			since: at,
		},
	});
	const rows = [...STREAMING, ...others].map(row);
	await page.route(
		(url) => url.pathname === "/api/threads/feed",
		(route) =>
			route.fulfill({
				json: {
					units: rows.map((r) => ({ section: r.section, threads: [r] })),
					nextCursor: null,
					counts: {
						needs: 0,
						working: running.length,
						active: rows.length - running.length,
						settled: 0,
					},
				},
			}),
	);
	for (const id of STREAMING) {
		const path = `/api${threadPath(id)}`;
		await page.route(
			(url) => url.pathname === path,
			(route) => route.fulfill({ json: record(id) }),
		);
		await page.route(
			(url) => url.pathname === `${path}/status`,
			(route) => route.fulfill({ json: { thread: record(id), job: null } }),
		);
		await serveThreadWindow(page, id, () => work(id, SEEDED));
		await serveThreadContext(page, id, () => ({
			title: record(id).title,
			cwd: "/work",
			repos: [],
		}));
	}
	// The change stream is a fetch, so the page's own copy of `fetch` answers it.
	await page.addInitScript(() => {
		const real = window.fetch.bind(window);
		let out: ReadableStreamDefaultController<Uint8Array> | null = null;
		let seq = 0;
		const text = new TextEncoder();
		window.__changes = {
			send(m) {
				if (!out) throw new Error("the page opened no change stream");
				out.enqueue(
					text.encode(
						`event: message\ndata: ${JSON.stringify({ topics: [], ...m, cursor: `probe.${++seq}` })}\n\n`,
					),
				);
			},
		};
		window.fetch = async (input, init) => {
			const url = input instanceof Request ? input.url : String(input);
			if (!url.includes("/live/changes")) return real(input, init);
			return new Response(
				new ReadableStream<Uint8Array>({
					start(c) {
						out = c;
					},
				}),
				{ headers: { "content-type": "text/event-stream" } },
			);
		};
	});
}

/** Sends `events` to thread A, each once the page has drawn the last; every tenth also tells the list. */
const stream = (
	page: Page,
	events: CanonicalEvent[],
	busy: readonly string[],
	gapMs = 0,
) =>
	page.evaluate(
		async ({ frames, path, busy, gapMs, t0 }) => {
			const rest = (ms: number) => new Promise((r) => setTimeout(r, ms));
			for (const [i, f] of frames.entries()) {
				const was = window.__renderCost?.commits ?? 0;
				window.__liveStream.emit(path, "live", f);
				const until = performance.now() + 1_000;
				while (
					(window.__renderCost?.commits ?? 0) === was &&
					performance.now() < until
				)
					await rest(4);
				await rest(gapMs);
				if (i % 10 === 9)
					window.__changes.send({
						activity: busy.map((id) => ({
							id,
							at: new Date(t0 + 700_000 + i * 1000).toISOString(),
							text: `Read part ${i}`,
						})),
					});
			}
		},
		{
			frames: events.map((event) => JSON.stringify({ gen: WINDOW_GEN, event })),
			path: `/api${threadPath(A)}/stream`,
			busy: [...busy],
			gapMs,
			t0: T0,
		},
	);

async function open(page: Page) {
	await page.goto(threadPath(A));
	await expect(lastStep(page)).toBeAttached({ timeout: 30_000 });
	await expect(page.getByTestId("composer-input")).toBeVisible();
	await expect(page.getByTestId("details-card")).toBeVisible();
	await expect
		.poll(() => page.getByTestId("thread-row").count())
		.toBeGreaterThan(20);
	await expect
		.poll(() =>
			page.evaluate(() => {
				const open = window.__liveStream.sources.some(
					(s) => s.readyState !== 2,
				);
				try {
					window.__changes.send({});
				} catch {
					return false;
				}
				return open;
			}),
		)
		.toBe(true);
	await settled(page);
	await page.waitForTimeout(1_500);
	await resetRenderCost(page);
}

/** The page's own redraws, by the name it has before and after the stream moved out of it. */
const PAGE = ["ThreadPage", "ThreadView"];

/** The stream was counted, and the page around it redrew only for the list's own updates. */
async function expectOnlyTranscript(
	page: Page,
	atLeast: number,
	pageAtMost: number,
) {
	const by = await readRenderCost(page);
	expect(by.Transcript ?? 0).toBeGreaterThanOrEqual(atLeast);
	expect(Math.max(...PAGE.map((n) => by[n] ?? 0))).toBeLessThanOrEqual(
		pageAtMost,
	);
}

test.describe("while an agent writes, only the transcript redraws", () => {
	test.skip(
		process.env.PRISMALENS_E2E_BUILT === "1",
		"A production build shortens the component names this counts by.",
	);
	test.use({ viewport: { width: 1440, height: 900 } });
	test.beforeEach(async ({ page }) => {
		await hideQueryDevtools(page);
		await installRenderCost(page, [...PAGE, "Transcript"]);
		await installStreamDouble(page);
	});

	for (const { name, running } of [
		{ name: "one thread streams 200 updates", running: [A] },
		{ name: "three threads stream, one of them open", running: STREAMING },
	])
		test(name, async ({ page }) => {
			await serve(page, running);
			await open(page);
			await stream(page, work(A, 100, SEEDED + 1), running);
			await expectOnlyTranscript(page, 100, 30);
		});

	test("a person types 100 characters while it streams", async ({ page }) => {
		await serve(page, [A]);
		await open(page);
		const box = page.getByTestId("composer-input");
		await box.click();
		await page.waitForTimeout(500);
		await resetRenderCost(page);
		const typed = "check the pool size again ".repeat(4).slice(0, 100);
		await Promise.all([
			stream(page, work(A, 25, SEEDED + 1), [A], 120),
			page.keyboard.type(typed, { delay: 60 }),
		]);
		await expect(box).toHaveText(typed.trim());
		await expectOnlyTranscript(page, 25, 10);
	});
});
