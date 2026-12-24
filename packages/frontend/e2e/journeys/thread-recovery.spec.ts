// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import {
	INVESTIGATION_ID,
	installStreamDouble,
	serveChat,
	serveThreadContext,
} from "./live-stream-fixtures";

const url = `/threads/${INVESTIGATION_ID}`;

test("Resume after restart names the interrupted turn and keeps the thread", async ({
	page,
}) => {
	const turnId = "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b";
	await serveChat(page, [], () => ({
		endReason: "interrupted",
		error: "Not resumed: Resume after a restart is off.",
		cut: { turnId, cause: "restart" },
	}));
	const sent: { path: string; body: unknown }[] = [];
	await page.route("**/api/threads/**/resume", async (route) => {
		const req = route.request();
		sent.push({ path: new URL(req.url()).pathname, body: req.postDataJSON() });
		await route.fulfill({ json: { state: "resumed" } });
	});
	await page.goto(url);
	const dock = page.getByTestId("interrupted-dock");
	await expect(dock).toContainText("Interrupted by restart");
	await expect(page.getByTestId("failed-dock-retry")).toHaveCount(0);
	const resume = dock.getByRole("button", { name: "Resume", exact: true });
	await expect(resume).toBeVisible();
	await resume.click();
	await expect
		.poll(() => sent)
		.toEqual([{ path: `/api${url}/resume`, body: { turnId } }]);
	await page.reload();
	await resume.click();
	await expect
		.poll(() => sent)
		.toEqual([
			{ path: `/api${url}/resume`, body: { turnId } },
			{ path: `/api${url}/resume`, body: { turnId } },
		]);
	await expect(page).toHaveURL(new RegExp(`${url}$`));
});

async function serveLiveChat(page: Page) {
	// The seed reuses this ID for a completed report whose stream resets the chat window.
	await installStreamDouble(page);
	await serveChat(page, [], () => ({
		status: "running",
		liveTurn: "answer",
		completedAt: null,
	}));
	await page.route("**/api/threads/statuses", (route) =>
		route.fulfill({
			json: { statuses: { [INVESTIGATION_ID]: { status: "working" } } },
		}),
	);
}

test("a live turn offers Stop without Resume or Retry", async ({ page }) => {
	await serveLiveChat(page);
	await page.goto(url);
	await expect(page.getByTestId("composer-stop")).toBeVisible();
	await expect(page.getByTestId("thread-state")).toContainText("Working");
	await expect(page.getByTestId("interrupted-dock-resume")).toHaveCount(0);
	await expect(page.getByTestId("failed-dock-retry")).toHaveCount(0);
});

test("a failed plain chat shows Blocked with the rejected API key reason and no Retry", async ({
	page,
}) => {
	const started = await page.request.post("/api/threads", {
		data: {
			subject: { kind: "none" },
			text: "What broke? fake-session:failure",
			harness: "claude-code",
		},
	});
	expect(started.status(), await started.text()).toBe(200);
	const { investigationId } = (await started.json()) as {
		investigationId: string;
	};

	await page.goto(`/threads/${investigationId}`);
	const dock = page.getByTestId("limit-dock");
	await expect(dock).toHaveAttribute("data-state", "blocked", {
		timeout: 30_000,
	});
	await expect(page.getByTestId("thread-state")).toContainText("Blocked");
	await expect(
		dock.getByRole("region", { name: "API key rejected", exact: true }),
	).toBeVisible();
	await expect(
		page.getByRole("button", { name: /^Retry( run)?$/ }),
	).toHaveCount(0);
});

test("a completed chat offers Reply without Stop", async ({ page }) => {
	await serveChat(page);
	await serveThreadContext(page, INVESTIGATION_ID, () => ({
		title: "Check the worker",
		cwd: "/work",
		repos: [],
		session: {
			how: "load",
			cause: "follow_up",
			harness: "claude-code",
			model: null,
		},
	}));
	await page.goto(url);
	await expect(page.getByTestId("thread-state")).toBeVisible();
	await expect(page.getByTestId("composer-stop")).toHaveCount(0);
	await expect(page.getByTestId("composer-input")).toHaveAttribute(
		"aria-label",
		"Reply",
	);
});
test("without a session Send names the new thread", async ({ page }) => {
	await serveChat(page, [], () => ({ resumable: false, continuable: false }));
	await page.goto(url);
	await expect(page.getByTestId("composer-send")).toHaveAccessibleName(
		"Send to a new thread",
	);
});
test("a failed chat names the failure in the dock", async ({ page }) => {
	await serveChat(page, [], () => ({
		status: "failed",
		error: "Harness died unexpectedly",
	}));
	await page.goto(url);
	await expect(page.getByTestId("failed-dock")).toContainText("Failed");
});
test("Enter queues a live message and Control+Enter sends now", async ({
	page,
}) => {
	await serveLiveChat(page);
	const sent: Record<string, unknown>[] = [];
	await page.route(
		(requestUrl) => requestUrl.pathname === `/api${url}/messages`,
		async (route) => {
			sent.push(route.request().postDataJSON() as Record<string, unknown>);
			await route.fulfill({
				status: 202,
				contentType: "application/json",
				body: JSON.stringify({ state: "queued" }),
			});
		},
	);

	await page.goto(url);
	const input = page.getByTestId("composer-input");
	await expect(input).toBeVisible({ timeout: 15_000 });
	// The one-option Message chip is gone on live runs too (ruling 17).
	await expect(input).toHaveAttribute("aria-label", "Message the agent");
	await expect(page.getByTestId("composer-mode")).toHaveCount(0);

	// Enter queues
	await input.fill("Message queued for pause");
	await input.press("Enter");
	await expect.poll(() => sent.length).toBe(1);
	expect(sent[0]).toMatchObject({
		mode: "queue",
		text: "Message queued for pause",
	});
	// Queued messages wait in the dock on the box (#820).
	await expect(page.getByTestId("composer-queued")).toBeVisible();
	await expect(page.getByTestId("composer-dock")).toBeVisible();

	// Ctrl+Enter sends now
	await input.fill("Message sent now");
	await input.press("Control+Enter");
	await expect.poll(() => sent.length).toBe(2);
	expect(sent[1]).toMatchObject({ mode: "now", text: "Message sent now" });
});

test("Session shows the checked agent's missing sandbox", async ({ page }) => {
	// The box has no such row yet, and this one must not merge without it.
	test.skip(true, "the sandbox warning comes with the details box");
	const res = await page.request.get("/api/settings/harnesses");
	expect(res.ok(), await res.text()).toBe(true);
	const body: {
		harnesses: {
			id: string;
			checked: { sandbox?: Record<string, { state: string }> } | null;
		}[];
	} = await res.json();
	const bare = body.harnesses.find((h) => {
		const modes = Object.values(h.checked?.sandbox ?? {});
		return modes.length > 0 && modes.every((m) => m.state === "none");
	});
	expect(
		bare?.id,
		"a checked agent whose sandbox is none in every mode",
	).toMatch(/^[a-z][a-z-]*$/);

	await serveChat(page, [], () => ({
		accessLevel: "supervised",
		harness: bare?.id,
	}));
	await page.goto(`${url}?panel=thread`);
	await expect(page.getByTestId("session-row-sandbox")).toHaveText(
		"No sandbox on this machine.",
	);
});

test("Session uses the recorded login's missing sandbox when the default is unchecked", async ({
	page,
}) => {
	// The box has no such row yet, and this one must not merge without it.
	test.skip(true, "the sandbox warning comes with the details box");
	const login = "11111111-2222-4333-8444-555555555555";
	await page.route("**/api/settings/harnesses", async (route) => {
		const response = await route.fetch();
		const data = await response.json();
		const agent = data.harnesses.find(
			(h: { id: string }) => h.id === "claude-code",
		);
		data.instances = [
			{
				id: login,
				harness: agent.id,
				label: "Test login",
				checked: agent.checked,
			},
		];
		agent.checked = null;
		await route.fulfill({ response, json: data });
	});
	await serveChat(page, [], () => ({
		accessLevel: "supervised",
		harness: "claude-code",
		agentInstance: login,
	}));
	await page.goto(url + "?panel=thread");
	await expect(page.getByTestId("session-row-sandbox")).toHaveText(
		"No sandbox on this machine.",
	);
});
