// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContext } from "playwright-core";
import { describe, expect, it, vi } from "vitest";
import { type LaunchFailure, launchEngine, launchFailure } from "./browser-engine.js";

// Slowest test ~2 s here; a real start allows 45 s for each of up to three tries (#1154, #1238).
vi.setConfig({ testTimeout: 150_000 });

async function launch(timeout: number) {
	const dir = mkdtempSync(join(tmpdir(), "pl-engine-"));
	const failures: LaunchFailure[] = [];
	const engine = await launchEngine(dir, failures, timeout);
	await engine?.context.close();
	rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	return { name: engine?.name ?? null, failures };
}

describe("launchEngine failures (#1238)", () => {
	it("Given an installed browser, When its launch runs out of time, Then its try is kept as timed out, not missing", async () => {
		const available = await launch(45_000);
		if (!available.name)
			throw new Error(
				`no browser engine on this machine: ${available.failures.map((f) => `${f.name}: ${f.message}`).join("; ")}`,
			);
		// Too short for any browser to start; 1 ms can pass before Playwright arms its timer, which then warns.
		const slow = await launch(50);
		expect(slow.name).toBeNull();
		expect(slow.failures.find((f) => f.name === available.name)).toMatchObject({
			name: available.name,
			timedOut: true,
			message: expect.stringContaining("Timeout 50ms exceeded"),
		});
	});

	it("Given a browser that is not installed, When its launch fails, Then the try reads as missing, not timed out", () => {
		const missing = launchFailure(
			"Google Chrome",
			new Error(
				"browserType.launchPersistentContext: Chromium distribution 'chrome' is not found at /opt/google/chrome/chrome\nRun \"npx playwright install chrome\"",
			),
		);
		expect(missing).toEqual({
			name: "Google Chrome",
			message:
				"browserType.launchPersistentContext: Chromium distribution 'chrome' is not found at /opt/google/chrome/chrome",
			timedOut: false,
		});
	});
});

/** A closed profile's JSON file, which must be there; the error names no content. */
function profileJson(dir: string, name: string) {
	const text = readFileSync(join(dir, name), "utf8");
	try {
		return JSON.parse(text);
	} catch {
		throw new Error(`${name} is not JSON`);
	}
}

/** How many browser accounts a closed profile holds. */
function accounts(dir: string): number {
	const signedIn = profileJson(dir, "Default/Preferences").account_info?.length ?? 0;
	const profiles: { user_name?: string }[] = Object.values(
		profileJson(dir, "Local State").profile?.info_cache ?? {},
	);
	return signedIn + profiles.filter((p) => p.user_name).length;
}

/** The fixture site's sign-in and every other cookie, counted so no failure prints a value. */
async function cookieCounts(context: BrowserContext) {
	const cookies = await context.cookies();
	const site = cookies.filter((c) => c.domain === "127.0.0.1" && c.name === "seen" && c.value === "1").length;
	return { site, others: cookies.length - site };
}

async function start(dir: string) {
	const failures: LaunchFailure[] = [];
	const engine = await launchEngine(dir, failures, 45_000);
	if (!engine) throw new Error(`no browser engine: ${failures.map((f) => f.name).join(", ")} failed`);
	return engine.context;
}

describe("launchEngine's profile", () => {
	it("Given a new profile, When the browser has run for 10 s, Then it holds no cookie and no account", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pl-engine-"));
		try {
			const context = await start(dir);
			let cookies: number;
			try {
				await new Promise((r) => setTimeout(r, 10_000));
				cookies = (await context.cookies()).length;
			} finally {
				await context.close();
			}
			expect({ cookies, accounts: accounts(dir) }).toStrictEqual({ cookies: 0, accounts: 0 });
		} finally {
			rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
		}
	});

	it("Given a site sign-in, When the browser is closed and started again, Then the sign-in is still there", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pl-engine-"));
		const site = createServer((_req, res) => {
			res.writeHead(200, { "content-type": "text/html", "set-cookie": "seen=1; Max-Age=600" }).end("<!doctype html>");
		});
		await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
		const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
		try {
			const first = await start(dir);
			try {
				await (await first.newPage()).goto(url);
				expect(await cookieCounts(first)).toStrictEqual({ site: 1, others: 0 });
			} finally {
				await first.close();
			}
			const second = await start(dir);
			try {
				expect(await cookieCounts(second)).toStrictEqual({ site: 1, others: 0 });
			} finally {
				await second.close();
			}
		} finally {
			await new Promise((r) => site.close(r));
			rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
		}
	});
});
