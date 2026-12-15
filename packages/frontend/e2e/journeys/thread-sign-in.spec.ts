// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { join } from "node:path";
import { expect } from "@playwright/test";
import { setFakeOpenError } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { test } from "../steps/fixtures";

test("an expired login offers Sign in and Resume continues the same thread once", async ({
	page,
	agents,
}) => {
	agents.install(["opencode"], "echo");
	const checked = await page.request.post("/api/settings/harness/check", {
		data: { id: "opencode" },
	});
	expect(checked.ok(), await checked.text()).toBe(true);
	const selected = await page.request.patch("/api/settings/harness", {
		data: { harness: "opencode" },
	});
	expect(selected.ok(), await selected.text()).toBe(true);
	const home = process.env.PRISMALENS_E2E_WORKSPACE_DIR;
	if (!home) throw new Error("The journey needs its own stack workspace");
	const state = join(home, "fake-agent-state");
	const started = await page.request.post("/api/threads", {
		data: {
			subject: { kind: "none" },
			text: "Remember PL-MARK-alpha fake-session:echo",
		},
	});
	expect(started.status(), await started.text()).toBe(200);
	const { investigationId: id } = await started.json();
	const path = `/api/threads/${id}`;
	const detail = async () => {
		const row = await (await page.request.get(path)).json();
		return {
			status: row.status,
			liveTurn: row.liveTurn,
			cut: row.cut,
			harness: row.harness,
		};
	};
	await expect.poll(detail, { timeout: 30_000 }).toMatchObject({
		status: "completed",
		liveTurn: null,
		harness: "opencode",
	});
	setFakeOpenError({ code: -32000, message: "Your login has expired" }, state);
	try {
		const message = await page.request.post(`${path}/messages`, {
			data: { text: "PL-RECALL check" },
		});
		expect(message.ok(), await message.text()).toBe(true);
		await expect.poll(detail, { timeout: 15_000 }).toMatchObject({
			cut: { cause: "sign_in" },
		});
		await page.goto(`/threads/${id}`);
		const login = page.getByTestId("interrupted-dock-sign-in");
		await expect(login).toHaveText("Sign in");
		await login.click();
		await expect(
			page
				.getByTestId("terminal-panel")
				.or(page.getByTestId("sign-in-command")),
		).toBeVisible();
	} finally {
		setFakeOpenError(null, state);
	}
	await page.getByTestId("interrupted-dock-resume").click();
	await expect
		.poll(detail, { timeout: 30_000 })
		.toMatchObject({ status: "completed", liveTurn: null, cut: null });
	await expect(page).toHaveURL(new RegExp(`/threads/${id}$`));
	await expect(
		page
			.getByTestId("transcript-prose")
			.filter({ hasText: "recall:PL-MARK-alpha" }),
	).toHaveCount(1);
});
