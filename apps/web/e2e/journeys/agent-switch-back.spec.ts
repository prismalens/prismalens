// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { threadPath } from "@prismalens/wire/thread-paths";
import { test } from "../steps/fixtures";
import { waitForChat } from "./design-chat";

test("an agent used earlier in the thread comes back at the model, effort and speed it last had", async ({
	page,
	agents,
}, testInfo) => {
	const claude = JSON.parse(
		readFileSync(
			join(process.cwd(), "../../scripts/fakes/sessions/claude.json"),
			"utf8",
		),
	);
	claude.configOptions.push({
		id: "fast",
		name: "Fast mode",
		category: "speed",
		type: "select",
		currentValue: "off",
		options: [
			{ value: "off", name: "Standard" },
			{ value: "fast", name: "Fast" },
		],
	});
	const session = testInfo.outputPath("claude.session.json");
	writeFileSync(session, JSON.stringify(claude));
	agents.install(["claude-agent-acp", "claude"], session);
	agents.install(["codex-acp", "codex"], "codex");
	const checks = await Promise.all(
		["claude-code", "codex"].map((id) =>
			page.request.post("/api/settings/harness/check", { data: { id } }),
		),
	);
	expect(checks.map((res) => res.status())).toEqual([200, 200]);

	const started = await page.request.post("/api/threads", {
		data: {
			subject: { kind: "none" },
			text: "Look at the slow list",
			harness: "claude-code",
			model: "claude-opus-5-5",
			effort: "high",
			speed: "fast",
		},
	});
	expect(started.status(), await started.text()).toBe(200);
	const { threadId } = (await started.json()) as { threadId: string };
	const path = threadPath(threadId);
	await waitForChat(page, path, "completed");
	const moved = await page.request.post(`/api${path}/messages`, {
		data: {
			mode: "queue",
			text: "And what does Codex say?",
			harness: "codex",
			effort: "low",
		},
	});
	expect(moved.ok(), await moved.text()).toBe(true);
	await expect
		.poll(
			async () => {
				const res = await page.request.get(`/api/threads/${threadId}`);
				const { harness, status } = (await res.json()) as {
					harness: string;
					status: string;
				};
				return `${harness} ${status}`;
			},
			{ timeout: 90_000 },
		)
		.toBe("codex completed");

	await page.goto(path);
	await expect(page.getByTestId("effort-chip")).toHaveText("Low", {
		timeout: 30_000,
	});
	await expect(page.getByTestId("speed-chip")).toHaveCount(0);

	await page.getByTestId("agent-picker").click();
	await page.getByTestId("rail-claude-code").click();
	const last = page.getByRole("option", { selected: true });
	await expect(last).toContainText("Opus");
	await last.click();
	await page.keyboard.press("Escape");

	await expect(page.getByTestId("agent-picker")).toContainText("Opus");
	await expect(page.getByTestId("effort-chip")).toHaveText("High");
	await expect(page.getByTestId("speed-chip")).toHaveAccessibleName(/Fast/);
});
