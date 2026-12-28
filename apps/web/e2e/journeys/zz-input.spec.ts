// Rows 06 and 09: keystroke-to-paint, long frames and scroll frames on a live 500-event transcript.
// Same transport double as run-page-perf; only the event stream is faked.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/wire/thread-paths";
import type { CanonicalEvent } from "@prismalens/wire";
import { test } from "../steps/fixtures";
import { deliverLive, hideQueryDevtools, installStreamDouble, RUN_ID, serveChat, THREAD_ID, WINDOW_GEN } from "./live-stream-fixtures";
import { settled } from "./settled";

const SAMPLES = Number(process.env.BASELINE_SAMPLES ?? 5);
const OUT = process.env.BASELINE_OUT ?? "baseline-input";

function steps(n: number, from: number): CanonicalEvent[] {
	return Array.from({ length: n }, (_, k) => ({
		kind: "agent_step" as const,
		runId: RUN_ID,
		branchId: "main",
		path: [] as string[],
		seq: from + k,
		ts: new Date(Date.now() - 60_000 + k).toISOString(),
		label: "agent",
		text: `Step ${from + k}: the **p99** moved after \`deploy-${from + k}\`.`,
		toolCalls: [],
	}));
}

type Probe = { __keys: number[]; __loaf: number[]; __gaps: number[] };

async function install(page: Page) {
	await page.addInitScript(() => {
		const w = window as unknown as Probe;
		w.__keys = [];
		w.__loaf = [];
		w.__gaps = [];
		addEventListener(
			"keydown",
			(e) => requestAnimationFrame(() => setTimeout(() => w.__keys.push(performance.now() - e.timeStamp), 0)),
			true,
		);
		new PerformanceObserver((list) => {
			for (const e of list.getEntries()) w.__loaf.push(e.duration);
		}).observe({ type: "long-animation-frame" });
	});
}

const reset = (page: Page) =>
	page.evaluate(() => {
		const w = window as unknown as Probe;
		w.__keys = [];
		w.__loaf = [];
		w.__gaps = [];
	});

async function read(page: Page) {
	const w = await page.evaluate(() => {
		const p = window as unknown as Probe;
		return { keys: p.__keys, loaf: p.__loaf, gaps: p.__gaps };
	});
	const at = (xs: number[], q: number) => {
		const s = [...xs].sort((a, b) => a - b);
		return s.length ? Math.round((s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0) * 10) / 10 : null;
	};
	return {
		keys: w.keys.length,
		keyP50: at(w.keys, 0.5),
		keyP95: at(w.keys, 0.95),
		keyMax: at(w.keys, 1),
		longFrames: w.loaf.length,
		longFrameMs: Math.round(w.loaf.reduce((a, b) => a + b, 0)),
		longFrameMax: at(w.loaf, 1),
		scrollFrames: w.gaps.length,
		scrollGapP95: at(w.gaps, 0.95),
		scrollGapMax: at(w.gaps, 1),
	};
}

/** Queue `events` on the open stream, `everyMs` apart, without waiting for them. */
const stream = (page: Page, events: CanonicalEvent[], everyMs: number) =>
	page.evaluate(
		({ frames, path, everyMs }) => {
			frames.forEach((f, i) => setTimeout(() => window.__liveStream.emit(path, "live", f), i * everyMs));
		},
		{
			frames: events.map((event) => JSON.stringify({ gen: WINDOW_GEN, event })),
			path: `/api${threadPath(THREAD_ID)}/stream`,
			everyMs,
		},
	);

test("baseline: typing, long frames and scroll under a stream", async ({ page }) => {
	test.setTimeout(900_000);
	mkdirSync(OUT, { recursive: true });
	await hideQueryDevtools(page);
	await installStreamDouble(page);
	await install(page);
	await page.addInitScript(() => localStorage.setItem("pl.transcriptView", "full"));
	await serveChat(page, steps(500, 1), () => ({ status: "running" }));
	for (let i = 0; i < SAMPLES; i++) {
		const record = async (phase: string) =>
			appendFileSync(join(OUT, "input.jsonl"), `${JSON.stringify({ sample: i, phase, ...(await read(page)), boot: process.env.BASELINE_BOOT, at: new Date().toISOString() })}\n`);
		await page.goto(threadPath(THREAD_ID));
		const box = page.getByTestId("composer-input");
		await expect(box).toBeVisible({ timeout: 30_000 });
		await settled(page);
		// One live event first: it waits until the page has its stream open.
		await deliverLive(page, THREAD_ID, steps(1, 501)[0] as CanonicalEvent);
		await page.waitForTimeout(1000);
		const type = async () => {
			await box.fill("");
			await box.pressSequentially("the quick brown fox jumps over the lazy dog and keeps going for one hundred keys ok yes", { delay: 50 });
			await page.waitForTimeout(500);
		};
		// Positive control: a 200 ms block must show in both probes.
		await reset(page);
		await box.click();
		await page.evaluate(() => addEventListener("keydown", () => { const t = performance.now(); while (performance.now() - t < 200); }, { capture: true, once: true }));
		await page.keyboard.press("a");
		await page.waitForTimeout(800);
		const control = await read(page);
		await record("control-200ms-block");
		expect(control.keyMax).toBeGreaterThan(190);
		expect(control.longFrames).toBeGreaterThan(0);

		await reset(page);
		await type();
		await record("typing-idle");

		await reset(page);
		await stream(page, steps(60, 502), 100);
		await type();
		await record("typing-under-stream");
		// Visible progress: the last streamed step is drawn.
		await expect(page.getByText("Step 561:", { exact: false }).first()).toBeAttached({ timeout: 15_000 });

		await reset(page);
		await stream(page, steps(50, 562), 0);
		await type();
		await record("typing-after-burst-of-50");
		await expect(page.getByText("Step 611:", { exact: false }).first()).toBeAttached({ timeout: 15_000 });

		await reset(page);
		await page.evaluate(() => {
			const w = window as unknown as Probe;
			let last = performance.now();
			const tick = (now: number) => {
				w.__gaps.push(now - last);
				last = now;
				if (w.__gaps.length < 180) requestAnimationFrame(tick);
			};
			requestAnimationFrame(tick);
		});
		await page.getByTestId("transcript").first().hover();
		for (let k = 0; k < 30; k++) {
			await page.mouse.wheel(0, -600);
			await page.waitForTimeout(60);
		}
		await page.waitForTimeout(1500);
		// The wheel moved the transcript: the newest step left the screen.
		await expect(page.getByText("Step 611:", { exact: false }).first()).not.toBeInViewport();
		await record("scroll-up");
	}
});
