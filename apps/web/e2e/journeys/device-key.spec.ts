// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:settings @area:thread/composer

import { devices, expect } from "@playwright/test";
import { DEVICE_KEY_HEADER } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { test } from "../steps/fixtures";
import { visit } from "../steps/product";

test("a phone that pairs answers an ask, sends a message with a file and keeps a draft it leaves, each with its own key", async ({
	page,
	browser,
	baseURL,
	unique,
	release,
}) => {
	const title = unique("Paired phone");
	const started = await page.request.post("/api/threads", {
		data: {
			text: `${title} fake-session:ask-while-reading`,
			subject: { kind: "none" },
			accessLevel: "supervised",
		},
	});
	expect(started.status(), await started.text()).toBe(200);
	const { threadId: id } = (await started.json()) as { threadId: string };
	const link = await page.request.post("/api/pairing/links", {
		data: { origin: baseURL, canStartRuns: true },
	});
	expect(link.status(), await link.text()).toBe(200);
	const { url } = (await link.json()) as { url: string };

	const context = await browser.newContext({
		...devices["Pixel 7"],
		storageState: { cookies: [], origins: [] },
		baseURL,
	});
	const written: string[] = [];
	const keyless: string[] = [];
	context.on("request", (r) => {
		const { pathname } = new URL(r.url());
		if (r.method() === "GET" || !pathname.startsWith("/api/")) return;
		if (pathname === "/api/pairing/redeem") return;
		written.push(`${r.method()} ${pathname}`);
		if (!r.headers()[DEVICE_KEY_HEADER])
			keyless.push(`${r.method()} ${pathname}`);
	});
	const phone = await context.newPage();
	await phone.goto(`/pair${new URL(url).hash}`);
	await expect(phone).toHaveURL(/\/new$/, { timeout: 30_000 });

	await visit(phone, threadPath(id));
	release(title);
	const ask = phone.getByTestId("ask-dock");
	await expect(ask).toContainText("make release");
	await phone.getByTestId("ask-dock-allow").click();
	await expect(ask).toHaveCount(0);
	const status = async () => {
		const res = await page.request.get(`/api${threadPath(id)}`);
		return ((await res.json()) as { status: string }).status;
	};
	await expect.poll(status, { timeout: 30_000 }).toBe("completed");

	const box = phone.getByTestId("composer-input");
	await phone.getByTestId("composer-file-input").setInputFiles({
		name: "latency.txt",
		mimeType: "text/plain",
		buffer: Buffer.from("p99 4s"),
	});
	await expect(box.getByTestId("composer-file")).toContainText("latency.txt");
	await box.press("End");
	await box.pressSequentially("Read this");
	const messages = `/api${threadPath(id)}/messages`;
	const sent = phone.waitForResponse(
		(r) =>
			r.request().method() === "POST" && new URL(r.url()).pathname === messages,
	);
	await phone.getByTestId("composer-send").click();
	expect((await sent).status()).toBe(202);
	const mine = phone
		.getByTestId("transcript-operator")
		.filter({ hasText: "Read this" });
	await expect(mine).toContainText("latency.txt");

	// Left at once: the page's own closing save carries it, not the one that waits for a pause.
	await box.fill("Half a thought");
	await phone.goto("about:blank");
	const scope = encodeURIComponent(`thread:${id}`);
	await expect
		.poll(async () => (await page.request.get(`/api/drafts/${scope}`)).text())
		.toContain("Half a thought");

	// The browser may not report a closing page's request, so the server shows that save had the key:
	// the same device's save without one is refused.
	const bare = await context.request.put(`/api/drafts/${scope}`, {
		data: { doc: null, baseRev: 0, generation: 0 },
	});
	expect(bare.status()).toBe(403);
	expect(await bare.json()).toMatchObject({ data: { reason: "device-key" } });

	expect(written).toContain(`POST ${messages}`);
	expect(keyless).toEqual([]);
	await context.close();
});
