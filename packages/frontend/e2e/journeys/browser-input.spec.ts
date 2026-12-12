// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread/panel/browser

import { expect, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { test } from "../steps/fixtures";
import { hideQueryDevtools, installStreamDouble } from "./live-stream-fixtures";

/**
 * The browser pane while an agent drives it (#1061), on a served thread: the live frame,
 * who has control with the agent's last action, Take control and Hand back. With DESIGN_SHOTS
 * set it also writes the states to DESIGN_SHOTS_DIR (default design-shots/matrix).
 */
const ID = "b10c0000-0000-4000-8000-000000000001";
const URL_ = "https://grafana.example.com/d/checkout?from=now-1h";

const PAGE = `<!doctype html><html><body style="margin:0;font-family:sans-serif;background:#f7f7f8">
<div style="height:64px;background:#1f2430;color:#fff;font-size:22px;padding:20px 32px;box-sizing:border-box">Checkout latency</div>
<div style="margin:24px 32px;height:300px;background:#fff;border:1px solid #e3e3e8;border-radius:8px;position:relative">
<svg width="1200" height="300"><polyline fill="none" stroke="#3b82f6" stroke-width="4" points="20,260 160,240 300,250 440,180 580,100 720,40 860,50 1000,30 1180,20"/></svg></div>
<form style="margin:0 32px"><label style="font-size:18px">Note <input value="Rolled back checkout to v412" style="width:420px;font-size:16px;padding:6px"></label>
<div style="margin-top:12px"><button style="background:#3b82f6;color:#fff;border:0;border-radius:6px;font-size:16px;padding:10px 24px">Save note</button></div></form>
</body></html>`;

let generation = 0;
const tab = (owner: "agent" | "human") => ({
	id: "t1",
	threadId: ID,
	url: URL_,
	title: "Checkout latency",
	loading: false,
	owner,
	generation,
	lastAction: 'Clicked "Save note"',
	busy: false,
});

/** A real frame: the page above rendered by the test's own browser, as the screencast sends it. */
async function frameOf(page: Page): Promise<string> {
	const other = await page.context().newPage();
	await other.setViewportSize({ width: 1280, height: 800 });
	await other.setContent(PAGE);
	const jpeg = await other.screenshot({ type: "jpeg", quality: 70 });
	await other.close();
	return jpeg.toString("base64");
}

async function serve(page: Page, frame: string) {
	generation = 0;
	const now = new Date().toISOString();
	const row = {
		id: ID,
		incidentId: null,
		serviceId: null,
		scheduleId: null,
		repositoryId: null,
		subject: "none",
		status: "running",
		kind: "chat",
		title: "Why did checkout slow down?",
		accessLevel: "supervised",
		harness: null,
		model: null,
		effort: null,
		hasReport: false,
		startedAt: now,
		completedAt: null,
		summary: null,
		rootCause: null,
		rootCauseCategory: null,
		report: null,
		error: null,
		liveTurn: null,
		workspace: null,
		resumable: true,
		resumeBlockedReason: null,
		continuable: false,
		createdAt: now,
		updatedAt: now,
	};
	const base = { runId: ID, branchId: "main", path: [], ts: now };
	const events = [
		{
			...base,
			seq: 1,
			kind: "operator_message",
			text: "Why did checkout slow down? Check the Grafana dashboard.",
			mode: "queue",
			delivered: true,
		},
		{
			...base,
			seq: 2,
			kind: "agent_step",
			text: "I'll open the checkout dashboard and note the rollback.",
			toolCalls: [],
		},
	];
	const json = (body: unknown) => ({
		status: 200,
		contentType: "application/json",
		body: JSON.stringify(body),
	});
	await page.route(
		(u) => u.pathname === `/api${threadPath(ID)}`,
		(r) => r.fulfill(json(row)),
	);
	await page.route(
		(u) => u.pathname === `/api${threadPath(ID)}/status`,
		(r) => r.fulfill(json({ investigation: row, job: null })),
	);
	await page.route(
		(u) => u.pathname === `/api${threadPath(ID)}/events`,
		(r) => r.fulfill(json({ events, nextCursor: null })),
	);
	let owner: "agent" | "human" = "agent";
	const controls: unknown[] = [];
	await page.route(
		(u) => u.pathname === `/api/threads/${ID}/browser`,
		(r) =>
			r.fulfill(
				json({
					engine: "running",
					engineName: "Microsoft Edge",
					canDrive: true,
					tabs: [tab(owner)],
					agentTab: "t1",
				}),
			),
	);
	await page.route(
		(u) => u.pathname === `/api/threads/${ID}/browser/t1/stream`,
		(r) =>
			r.fulfill({
				status: 200,
				contentType: "text/event-stream",
				body: [
					{
						kind: "tab",
						tab: tab(owner),
					},
					{ kind: "frame", data: frame, width: 1280, height: 800 },
					{ kind: "flash", box: { x: 32, y: 446, width: 130, height: 40 } },
				]
					.map((e) => `event: message\ndata: ${JSON.stringify(e)}\n\n`)
					.join(""),
			}),
	);
	await page.route(
		(u) => u.pathname === `/api/threads/${ID}/browser/t1/control`,
		(r) => {
			const body = r.request().postDataJSON() as { to: "agent" | "human" };
			controls.push(body);
			owner = body.to;
			generation++;
			return r.fulfill(json(tab(owner)));
		},
	);
	return controls;
}

async function openBrowser(page: Page) {
	await hideQueryDevtools(page);
	await installStreamDouble(page);
	await serve(page, await frameOf(page));
	await page.setViewportSize({ width: 1600, height: 900 });
	await page.goto(`/threads/${ID}?panel=new`);
	await page.getByTestId("new-tab-open-browser").click();
	await page.getByTestId("browser-take-control").click();
	await expect(page.getByTestId("browser-control-strip")).toHaveAttribute(
		"data-owner",
		"human",
	);
	await expect(page.getByTestId("thread-composer")).toBeVisible();
	await page.getByTestId("browser-frame").focus();
}

const inputPath = `/api/threads/${ID}/browser/t1/input`;
const ok = {
	status: 200,
	contentType: "application/json",
	body: '{"ok":true}',
};

test("typing ab keeps focus in the frame and the composer empty while requests wait for the preceding response", async ({
	page,
}) => {
	const inputs: unknown[] = [];
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route(
		(u) => u.pathname === inputPath,
		async (route) => {
			inputs.push(route.request().postDataJSON());
			if (inputs.length === 1) await held;
			await route.fulfill(ok);
		},
	);
	await openBrowser(page);
	const firstReceived = page.waitForRequest(
		(request) => new URL(request.url()).pathname === inputPath,
	);
	await page.keyboard.type("ab");
	await firstReceived;
	await page.waitForTimeout(250);
	try {
		expect(inputs).toEqual([{ input: { kind: "text", text: "a" } }]);
	} finally {
		release();
	}
	await expect
		.poll(() => inputs)
		.toEqual([
			{ input: { kind: "text", text: "a" } },
			{ input: { kind: "text", text: "b" } },
		]);
	await expect(page.getByTestId("browser-frame")).toBeFocused();
	await expect(page.getByTestId("composer-input")).toHaveText("");
});

test("pasting long text sends consecutive text chunks that reconstruct the clipboard", async ({
	page,
}) => {
	const inputs: { input: { kind: string; text: string } }[] = [];
	await page.route(
		(u) => u.pathname === inputPath,
		async (route) => {
			inputs.push(route.request().postDataJSON());
			await route.fulfill(ok);
		},
	);
	await openBrowser(page);
	const text = "a".repeat(2000) + "b".repeat(2000) + "end";
	await page.getByTestId("browser-frame").evaluate((el, value) => {
		const clipboardData = new DataTransfer();
		clipboardData.setData("text/plain", value);
		el.dispatchEvent(
			new ClipboardEvent("paste", {
				bubbles: true,
				cancelable: true,
				clipboardData,
			}),
		);
	}, text);
	await expect
		.poll(() => inputs.map((item) => item.input.text).join(""))
		.toBe(text);
	expect(inputs.map((item) => item.input.kind)).toEqual(
		inputs.map(() => "text"),
	);
	expect(inputs.map((item) => item.input.text.length <= 2000)).toEqual(
		inputs.map(() => true),
	);
});

test("modified keys and plain navigation keys reach the page as key input", async ({
	page,
}) => {
	const inputs: unknown[] = [];
	await page.route(
		(u) => u.pathname === inputPath,
		async (route) => {
			inputs.push(route.request().postDataJSON());
			await route.fulfill(ok);
		},
	);
	await openBrowser(page);
	await page.keyboard.press("Shift+Tab");
	await page.keyboard.press("Shift+ArrowLeft");
	await page.keyboard.press("Control+a");
	await page.keyboard.press("Control+z");
	await page.keyboard.press("Control+Backspace");
	await page.keyboard.press("Enter");
	await expect
		.poll(() => inputs)
		.toEqual([
			{ input: { kind: "key", key: "Shift+Tab" } },
			{ input: { kind: "key", key: "Shift+ArrowLeft" } },
			{ input: { kind: "key", key: "ControlOrMeta+a" } },
			{ input: { kind: "key", key: "ControlOrMeta+z" } },
			{ input: { kind: "key", key: "ControlOrMeta+Backspace" } },
			{ input: { kind: "key", key: "Enter" } },
		]);
});
