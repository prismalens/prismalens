// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Which profile the guest browser gets (#1520), under a mocked `electron` and a real
 * home and lock. `prepareBrowserSession` runs before `ready`, because Electron reads
 * `sessionData` only then; `browserSession` runs after. Not shown: Electron honouring
 * the path, which `scripts/browser-isolation.mjs` proves in a real one.
 */

import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { acquireBrowserLock, homeTree, openHome } from "prismalens/host/config";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
	const state = {
		calls: [] as string[],
		ready: false,
		paths: new Map<string, string>(),
		handlers: new Map<string, Array<() => void>>(),
		fromPath: [] as string[],
		fromPartition: [] as string[],
	};
	return state;
});

vi.mock("electron", () => {
	const profile = () =>
		new Proxy(
			{},
			{
				get: (_t, key) =>
					key === "then" || typeof key === "symbol"
						? undefined
						: key === "webRequest" || key === "protocol"
							? { onBeforeSendHeaders: () => {}, handle: () => {} }
							: () => {},
			},
		);
	const listen = (event: string, cb: () => void) => {
		h.handlers.set(event, [...(h.handlers.get(event) ?? []), cb]);
	};
	return {
		app: {
			userAgentFallback:
				"Mozilla/5.0 (X11) AppleWebKit/537.36 (KHTML, like Gecko) PrismaLens/1 Chrome/140.0.0.0 Electron/45.6.1 Safari/537.36",
			isReady: () => h.ready,
			getPath: (name: string) => h.paths.get(name) ?? "",
			setPath: (name: string, value: string) => {
				h.calls.push(`setPath:${name}:${value}`);
				if (h.ready) throw new Error("setPath after ready");
				h.paths.set(name, value);
			},
			on: listen,
			once: listen,
		},
		session: {
			defaultSession: { setUserAgent: () => {} },
			fromPath: (dir: string) => {
				h.fromPath.push(dir);
				return profile();
			},
			fromPartition: (name: string) => {
				h.fromPartition.push(name);
				return profile();
			},
		},
	};
});

let scratch = "";
const saved = process.env.PRISMALENS_HOME;
const held: Array<() => void> = [];

beforeEach(() => {
	scratch = mkdtempSync(path.join(tmpdir(), "pl-browser-session-"));
	process.env.PRISMALENS_HOME = path.join(scratch, "home");
	openHome(process.env.PRISMALENS_HOME);
	Object.assign(h, { calls: [], ready: false, fromPath: [], fromPartition: [] });
	h.paths = new Map();
	h.handlers = new Map();
	vi.resetModules();
});

afterEach(() => {
	// The profile lock is an open SQLite file in the scratch home: let go before deleting it.
	for (const quit of h.handlers.get("quit") ?? []) quit();
	for (const release of held.splice(0)) release();
	if (saved === undefined) delete process.env.PRISMALENS_HOME;
	else process.env.PRISMALENS_HOME = saved;
	rmSync(scratch, { recursive: true, force: true, maxRetries: 10 });
});

const load = () => import("./browser-session.js");
const sessionData = () => path.dirname(homeTree.browserDesktop());

describe("prepareBrowserSession", () => {
	it("points sessionData at the folder holding the home's desktop profile, before ready, and returns nothing to wait for", async () => {
		const { prepareBrowserSession } = await load();
		const result = prepareBrowserSession();
		expect({
			result,
			calls: h.calls,
			sessionData: h.paths.get("sessionData"),
		}).toEqual({
			result: undefined,
			calls: [`setPath:sessionData:${sessionData()}`],
			sessionData: path.join(scratch, "home", "data", "browser", "desktop"),
		});
	});

	it.skipIf(process.platform === "win32")(
		"creates the profile folder and its parent readable by the owner alone (0700)",
		async () => {
			const { prepareBrowserSession } = await load();
			prepareBrowserSession();
			const mode = (dir: string) => statSync(dir).mode & 0o777;
			expect({
				parent: mode(sessionData()),
				profile: mode(homeTree.browserDesktop()),
			}).toEqual({ parent: 0o700, profile: 0o700 });
		},
	);

	it("leaves sessionData alone when another app holds the home's browser lock", async () => {
		const release = acquireBrowserLock(process.env.PRISMALENS_HOME as string);
		expect(typeof release).toBe("function");
		held.push(release as () => void);
		const { prepareBrowserSession } = await load();
		prepareBrowserSession();
		expect(h.calls).toEqual([]);
		expect(h.paths.has("sessionData")).toBe(false);
	});
});

describe("browserSession", () => {
	it("opens the home's profile, called permanent, once prepared", async () => {
		const { browserSession, prepareBrowserSession } = await load();
		prepareBrowserSession();
		h.ready = true;
		const opened = browserSession();
		expect({
			temporary: opened.temporary,
			fromPath: h.fromPath,
			fromPartition: h.fromPartition,
		}).toEqual({
			temporary: null,
			fromPath: [homeTree.browserDesktop()],
			fromPartition: [],
		});
		expect(browserSession()).toBe(opened);
	});

	it("keeps the lock the whole run, so a second app on the home is told it is locked", async () => {
		const { browserSession, prepareBrowserSession } = await load();
		prepareBrowserSession();
		h.ready = true;
		browserSession();
		expect(acquireBrowserLock(process.env.PRISMALENS_HOME as string)).toBeNull();
	});

	it("gives a temporary in-memory profile called locked, and opens no folder, when another app holds the lock", async () => {
		const release = acquireBrowserLock(process.env.PRISMALENS_HOME as string);
		held.push(release as () => void);
		const { browserSession, prepareBrowserSession } = await load();
		prepareBrowserSession();
		h.ready = true;
		const opened = browserSession();
		expect({
			temporary: opened.temporary,
			fromPath: h.fromPath,
			fromPartition: h.fromPartition,
		}).toEqual({
			temporary: "locked",
			fromPath: [],
			fromPartition: ["browser-temporary"],
		});
	});

	it("lets go of the lock when the app quits", async () => {
		const { browserSession, prepareBrowserSession } = await load();
		prepareBrowserSession();
		h.ready = true;
		browserSession();
		for (const quit of h.handlers.get("quit") ?? []) quit();
		const again = acquireBrowserLock(process.env.PRISMALENS_HOME as string);
		expect(typeof again).toBe("function");
		held.push(again as () => void);
	});
});
