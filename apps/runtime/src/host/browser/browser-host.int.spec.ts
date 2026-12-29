// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { BrowserStreamEvent } from "@prismalens/wire";
import { Logger } from "../logger/index.js";
import type { CDPSession, Page, PageScreenshotOptions } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it, type TestContext, vi } from "vitest";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import * as browserEngine from "./browser-engine.js";
import { jpegSize } from "./browser-frame.js";
import { BrowserHostService } from "./browser-host.service.js";
import { startService, stopService } from "../../../test/support/running.js";

vi.setConfig({ testTimeout: 30_000 });

let site: Server;
let base = "";
let profileDir = "";
let service: BrowserHostService;
let skipReason: string | null = null;

async function nextEvent(
	iter: AsyncIterator<BrowserStreamEvent>,
	predicate: (e: BrowserStreamEvent) => boolean,
): Promise<BrowserStreamEvent> {
	for (;;) {
		const step = await iter.next();
		if (step.done) throw new Error("stream ended before matching event");
		if (predicate(step.value)) return step.value;
	}
}

beforeAll(async () => {
	const probeDir = mkdtempSync(join(tmpdir(), "pl-browser-probe-"));
	const failures: browserEngine.LaunchFailure[] = [];
	const probe = await browserEngine.launchEngine(probeDir, failures, 45_000);
	await probe?.context.close();
	rmSync(probeDir, { recursive: true, force: true, maxRetries: 5 });
	if (!probe) {
		skipReason = `no browser engine on this machine: ${failures.map((f) => `${f.name}: ${f.message}`).join("; ")}`;
		return;
	}

	site = createServer((_req, res) => {
		res
			.writeHead(200, { "content-type": "text/html" })
			.end(
				"<!doctype html><title>Resize</title><body style='margin:0;height:100vh;background:#123456'><h1>Hi</h1></body>",
			);
	});
	await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
	base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;

	profileDir = mkdtempSync(join(tmpdir(), "pl-browser-resize-"));
	const prisma = {
		setting: { findUnique: async () => null },
	} as unknown as PrismaService;
	service = new BrowserHostService(prisma, profileDir);
	await startService(service);
}, 150_000);

afterAll(async () => {
	if (service) await stopService(service);
	if (profileDir) rmSync(profileDir, { recursive: true, force: true, maxRetries: 5 });
	if (site) await new Promise((r) => site.close(r));
}, 30_000);

describe("BrowserHostService.watch", () => {
	/** A service whose tabs cast nothing, with `screenshot` standing in for each page's own. */
	function stillHost(ctx: TestContext, screenshot: (real: () => Promise<Buffer>, page: Page, signal?: AbortSignal) => Promise<Buffer>) {
		const launch = browserEngine.launchEngine;
		const launchSpy = vi.spyOn(browserEngine, "launchEngine").mockImplementation(async (...args) => {
			const engine = await launch(...args);
			if (engine) {
				vi.spyOn(engine.context, "newCDPSession").mockRejectedValue(new Error("no cast"));
				const newPage = engine.context.newPage.bind(engine.context);
				vi.spyOn(engine.context, "newPage").mockImplementation(async () => {
					const page = await newPage();
					const real = page.screenshot.bind(page);
					vi.spyOn(page, "screenshot").mockImplementation((o?: PageScreenshotOptions) => screenshot(() => real(o), page, o?.signal));
					return page;
				});
			}
			return engine;
		});
		const dir = mkdtempSync(join(tmpdir(), "pl-browser-watch-"));
		const host = new BrowserHostService({ setting: { findUnique: async () => null } } as unknown as PrismaService, dir);
		void startService(host);
		ctx.onTestFinished(async () => {
			launchSpy.mockRestore();
			await stopService(host);
			rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
		}, 30_000);
		return host;
	}
	const within = <T>(ms: number, p: Promise<T>) =>
		Promise.race([p, new Promise<string>((r) => setTimeout(r, ms, "nothing came"))]);

	it("shows a still page whose cast sends nothing and whose first four captures miss their time (skipped when no Chromium engine is installed)", async (ctx) => {
		if (skipReason) {
			ctx.skip(skipReason);
			return;
		}
		let captures = 0;
		const host = stillHost(ctx, async (real) => {
			if (++captures <= 4) throw new Error("Timeout 5000ms exceeded");
			return real();
		});
		const tab = await host.openByUser("th-still", base);
		const ac = new AbortController();
		const stream = host.watch("th-still", tab.id, ac.signal);
		try {
			const frame = await within(20_000, nextEvent(stream, (e) => e.kind === "frame"));
			expect(frame).toMatchObject({ kind: "frame", width: 1280, height: 800 });
			expect(captures).toBe(5);
		} finally {
			ac.abort();
		}
	}, 60_000);

	it("ends for a viewer who leaves while the first capture is still pending, and gives it no frame (skipped when no Chromium engine is installed)", async (ctx) => {
		if (skipReason) {
			ctx.skip(skipReason);
			return;
		}
		let finish = (_: Buffer) => {};
		const pending = new Promise<Buffer>((r) => {
			finish = r;
		});
		const asked = vi.fn(() => pending);
		const host = stillHost(ctx, asked);
		const tab = await host.openByUser("th-leaving", base);
		const ac = new AbortController();
		const stream = host.watch("th-leaving", tab.id, ac.signal);
		const seen: string[] = [];
		const left = (async () => {
			for await (const e of stream) seen.push(e.kind);
			return "left";
		})();
		await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
		ac.abort();
		expect(await within(3_000, left)).toBe("left");
		finish(Buffer.from("late"));
		expect(new Set(seen)).toEqual(new Set(["tab"]));
	}, 60_000);

	it("lays the first page out at the pane's size when that size arrives during a capture, and ends on a frame of it (skipped when no Chromium engine is installed)", async (ctx) => {
		if (skipReason) {
			ctx.skip(skipReason);
			return;
		}
		const size = { width: 420, height: 700 };
		const laidOut: unknown[] = [];
		let onCapture: (page: Page) => void = () => {};
		/** Captures the page was resized under, which is what makes Chromium lose the size. */
		let resizedUnder = 0;
		const host = stillHost(ctx, async (real, page) => {
			const before = page.viewportSize()?.width;
			const shot = real();
			onCapture(page);
			await shot.catch(() => {});
			if (page.viewportSize()?.width !== before) resizedUnder++;
			return shot;
		});
		// Each delay lands the size at another point of the capture; Chromium loses it at some of them.
		for (const delay of [0, 5, 10, 20, 30, 40]) {
			const thread = `th-during-${delay}`;
			const tab = await host.openByUser(thread, base);
			let page: Page | null = null;
			let resized: Promise<void> | null = null;
			onCapture = (p) => {
				page = p;
				resized ??= new Promise((r) => setTimeout(r, delay)).then(() => host.resize(thread, tab.id, size));
			};
			const ac = new AbortController();
			const stream = host.watch(thread, tab.id, ac.signal);
			try {
				const frame = await within(20_000, nextEvent(stream, (e) => e.kind === "frame" && e.width === size.width));
				await resized;
				const width = await (page as Page | null)?.evaluate(() => document.documentElement.clientWidth);
				assert(typeof frame === "object" && frame.kind === "frame");
				laidOut.push({ delay, frame: { ...frame, data: "" }, drawn: jpegSize(frame.data), page: width });
			} finally {
				ac.abort();
				await stream.return?.(undefined);
				await host.closeByUser(thread, tab.id);
			}
		}
		expect(resizedUnder).toBe(0);
		expect(laidOut).toEqual(
			[0, 5, 10, 20, 30, 40].map((delay) => ({ delay, frame: { kind: "frame", data: "", ...size }, drawn: size, page: size.width })),
		);
	}, 90_000);

	it("an agent's screenshot behind a resize that never ends stops when its call does, when the user takes the tab, and by itself after 10 s, and is never taken late (skipped when no Chromium engine is installed)", async (ctx) => {
		if (skipReason) {
			ctx.skip(skipReason);
			return;
		}
		const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
		ctx.onTestFinished(() => {
			warn.mockRestore();
		});
		const taken = vi.fn((real: () => Promise<Buffer>) => real());
		let shown: Page | null = null;
		const host = stillHost(ctx, (real, page) => {
			shown = page;
			return taken(real);
		});
		const thread = "th-hung";
		const shoot = (signal: AbortSignal) => host.call(thread, { tool: "pl_browser_screenshot" }, signal);
		const never = new AbortController().signal;
		expect(await host.call(thread, { tool: "pl_browser_navigate", to: base }, never)).toMatchObject({ value: { tab: "t1" } });
		expect(await shoot(never)).toMatchObject({ value: { image: "attached" } });
		expect(taken).toHaveBeenCalledTimes(1);

		let settle = () => {};
		vi.spyOn(shown as unknown as Page, "setViewportSize").mockReturnValue(new Promise((r) => { settle = r; }));
		const resized = host.resize(thread, "t1", { width: 420, height: 700 });

		const ends = new AbortController();
		const stopped = shoot(ends.signal);
		await setImmediate();
		ends.abort();
		expect(await within(2_000, stopped)).toMatchObject({ failure: { error: "run_ended" } });

		const waiting = shoot(never);
		await setImmediate();
		host.control(thread, "t1", "human");
		expect(await within(2_000, waiting)).toMatchObject({ failure: { error: "disabled" } });
		host.control(thread, "t1", "agent");

		expect(warn).not.toHaveBeenCalled();
		expect(await within(13_000, shoot(never))).toMatchObject({ failure: { error: "internal" } });
		expect(warn.mock.calls).toEqual([["browser call failed: The operation was aborted due to timeout"]]);

		settle();
		await resized;
		expect(await shoot(never)).toMatchObject({ value: { image: "attached" } });
		expect(taken).toHaveBeenCalledTimes(2);
	}, 60_000);

	/** What Chromium answers when its graphics process stops during a capture. */
	const LOST = "Protocol error (Page.captureScreenshot): Unable to capture screenshot";

	it("takes a screenshot again, of the page and of one element, when the browser's graphics process stopped during it, and says so when the second is lost too (skipped when no Chromium engine is installed)", async (ctx) => {
		if (skipReason) {
			ctx.skip(skipReason);
			return;
		}
		const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
		ctx.onTestFinished(() => {
			warn.mockRestore();
		});
		let losing = 0;
		const taken = vi.fn(async (_of: "page" | "element", real: () => Promise<Buffer>) => {
			if (losing > 0) {
				losing--;
				throw new Error(LOST);
			}
			return real();
		});
		let shown: Page | null = null;
		const host = stillHost(ctx, (real, page) => {
			shown = page;
			return taken("page", real);
		});
		const thread = "th-lost";
		const never = new AbortController().signal;
		const shoot = (ref?: string) => host.call(thread, { tool: "pl_browser_screenshot", ...(ref ? { ref } : {}) }, never);
		const sizeOf = (outcome: Awaited<ReturnType<typeof shoot>>) =>
			"images" in outcome && outcome.images?.[0] ? jpegSize(outcome.images[0].data) : null;
		await host.call(thread, { tool: "pl_browser_navigate", to: base }, never);

		losing = 1;
		expect(sizeOf(await shoot())).toEqual({ width: 1280, height: 800 });
		expect(taken.mock.calls.map(([of]) => of)).toEqual(["page", "page"]);

		const page = shown as unknown as Page;
		await page.setContent('<button style="position:fixed;left:40px;top:40px;width:120px;height:60px;border:0">Go</button>');
		const seen = await host.call(thread, { tool: "pl_browser_snapshot" }, never);
		const ref = /button "Go"[^\n]*\[ref=([a-z0-9]+)\]/.exec(JSON.stringify(seen).replaceAll('\\"', '"'))?.[1];
		const byRef = page.getByRef.bind(page);
		vi.spyOn(page, "getByRef").mockImplementation((r) => {
			const element = byRef(r);
			const real = element.screenshot.bind(element);
			vi.spyOn(element, "screenshot").mockImplementation((o) => taken("element", () => real(o)));
			return element;
		});
		taken.mockClear();
		losing = 1;
		expect(sizeOf(await shoot(ref))).toEqual({ width: 120, height: 60 });
		expect(taken.mock.calls.map(([of]) => of)).toEqual(["element", "element"]);

		const gone = { failure: { error: "internal", message: `The browser could not do that: ${LOST}` } };
		taken.mockClear();
		losing = 2;
		expect(await shoot(ref)).toMatchObject(gone);
		losing = 2;
		expect(await shoot()).toMatchObject(gone);
		expect(taken.mock.calls.map(([of]) => of)).toEqual(["element", "element", "page", "page"]);
	}, 60_000);

	it("ends a screenshot's capture with its call, so the next one is not held up, and takes no second one past the time limit (skipped when no Chromium engine is installed)", async (ctx) => {
		if (skipReason) {
			ctx.skip(skipReason);
			return;
		}
		const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
		const limit = new AbortController();
		const timeout = AbortSignal.timeout.bind(AbortSignal);
		let limited = false;
		const timeouts = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => (limited ? limit.signal : timeout(ms)));
		ctx.onTestFinished(() => {
			warn.mockRestore();
			timeouts.mockRestore();
		});
		let next: "hang" | "lose at the limit" | "real" = "real";
		const taken = vi.fn(async (real: () => Promise<Buffer>, signal: AbortSignal | undefined) => {
			if (next === "hang")
				return new Promise<Buffer>((_, no) => signal?.addEventListener("abort", () => no(signal.reason), { once: true }));
			if (next === "lose at the limit") {
				limit.abort(new Error("time is up"));
				throw new Error(LOST);
			}
			return real();
		});
		const host = stillHost(ctx, (real, _page, signal) => taken(real, signal));
		const thread = "th-ended";
		const never = new AbortController().signal;
		const shoot = (signal: AbortSignal) => host.call(thread, { tool: "pl_browser_screenshot" }, signal);
		await host.call(thread, { tool: "pl_browser_navigate", to: base }, never);

		next = "hang";
		const ends = new AbortController();
		const stopped = shoot(ends.signal);
		await vi.waitFor(() => expect(taken).toHaveBeenCalledTimes(1));
		ends.abort();
		expect(await within(2_000, stopped)).toMatchObject({ failure: { error: "run_ended" } });
		next = "real";
		expect(await within(4_000, shoot(never))).toMatchObject({ value: { image: "attached" } });

		taken.mockClear();
		next = "lose at the limit";
		limited = true;
		expect(await within(2_000, shoot(never))).toMatchObject({ failure: { error: "internal" } });
		limited = false;
		next = "real";
		expect(await within(4_000, shoot(never))).toMatchObject({ value: { image: "attached" } });
		expect(taken).toHaveBeenCalledTimes(2);
	}, 60_000);

	it("says a page is loading until it lands, while a newer address replaces one still waiting, and stops when an address fails (skipped when no Chromium engine is installed)", async (ctx) => {
		if (skipReason) {
			ctx.skip(skipReason);
			return;
		}
		const host = stillHost(ctx, (real) => real());
		const held = new Map<string, () => void>();
		const slow = createServer((req, res) => {
			held.set(req.url ?? "", () => res.writeHead(200, { "content-type": "text/html" }).end("<title>Held</title>"));
		});
		await new Promise<void>((r) => slow.listen(0, "127.0.0.1", r));
		const at = `http://127.0.0.1:${(slow.address() as AddressInfo).port}`;
		const tabNow = () => host.threadTabs("th-loading")[0];
		const opened = host.openByUser("th-loading", `${at}/one`);
		const ac = new AbortController();
		const told: boolean[] = [];
		try {
			await vi.waitFor(() => expect(held.has("/one")).toBe(true), 20_000);
			const id = tabNow()?.id ?? "";
			expect(tabNow()).toMatchObject({ url: "about:blank", loading: true });
			void (async () => {
				for await (const e of host.watch("th-loading", id, ac.signal, false)) if (e.kind === "tab") told.push(e.tab.loading);
			})();

			const second = host.navigateByUser("th-loading", id, `${at}/two`);
			await vi.waitFor(() => expect(held.has("/two")).toBe(true), 5_000);
			await opened;
			expect(tabNow()).toMatchObject({ url: "about:blank", loading: true });

			held.get("/two")?.();
			expect(await second).toMatchObject({ url: `${at}/two`, loading: false });
			await vi.waitFor(() => expect([told[0], told.at(-1)]).toEqual([true, false]));

			slow.closeAllConnections();
			await new Promise((r) => slow.close(r));
			expect(await host.navigateByUser("th-loading", id, `${at}/three`)).toMatchObject({ loading: false });
		} finally {
			ac.abort();
			slow.closeAllConnections();
			slow.close();
			const id = tabNow()?.id;
			if (id) await host.closeByUser("th-loading", id);
		}
	}, 60_000);
});

describe("BrowserHostService.resize", () => {
	it("publishes initial and resized frames without relying on CDP, preserves the resize frame when an old CDP frame arrives, and remembers the size for later tabs (skipped when no Chromium engine is installed)", async (ctx) => {
		if (skipReason) {
			ctx.skip(skipReason);
			return;
		}

		const casts: CDPSession[] = [];
		const launch = browserEngine.launchEngine;
		const launchSpy = vi.spyOn(browserEngine, "launchEngine").mockImplementation(async (...args) => {
			const engine = await launch(...args);
			if (engine) {
				const newSession = engine.context.newCDPSession.bind(engine.context);
				vi.spyOn(engine.context, "newCDPSession").mockImplementation(async (target) => {
					const session = await newSession(target);
					vi.spyOn(session, "on").mockReturnValue(session);
					vi.spyOn(session, "send");
					casts.push(session);
					return session;
				});
			}
			return engine;
		});
		ctx.onTestFinished(() => { launchSpy.mockRestore(); });
		const tab1 = await service.openByUser("th-resize", base);
		await service.resize("th-resize", tab1.id, { width: 640, height: 480 });

		const ac1 = new AbortController();
		const stream1 = service.watch("th-resize", tab1.id, ac1.signal);
		try {
			const firstFrame = await nextEvent(
				stream1,
				(e) => e.kind === "frame",
			);
			expect(firstFrame).toMatchObject({
				kind: "frame",
				width: 640,
				height: 480,
			});
			await service.resize("th-resize", tab1.id, { width: 500, height: 360 });
			expect(casts[0]?.send).toHaveBeenLastCalledWith("Page.startScreencast", {
				format: "jpeg",
				quality: 60,
				maxWidth: 500,
				maxHeight: 360,
				everyNthFrame: 1,
			});
			const cast = casts[0];
			if (!cast) throw new Error("browser did not open a CDP session");
			const onFrame = vi.mocked(cast.on).mock.calls.find(
				([event]) => String(event) === "Page.screencastFrame",
			)?.[1];
			if (!onFrame) throw new Error("browser did not subscribe to CDP frames");
			const stale = {
				method: "Page.screencastFrame",
				data: "old-frame",
				sessionId: 0,
				metadata: { deviceWidth: 640, deviceHeight: 480 },
			};
			onFrame(stale);
			expect(cast.send).toHaveBeenLastCalledWith("Page.screencastFrameAck", {
				sessionId: 0,
			});
			const resizedFrame = await Promise.race([
				nextEvent(stream1, (e) => e.kind === "frame"),
				setImmediate("resize completed without publishing a frame"),
			]);
			expect(resizedFrame).toMatchObject({
				kind: "frame",
				width: 500,
				height: 360,
			});
			assert(typeof resizedFrame === "object" && resizedFrame.kind === "frame");
			expect(
				Buffer.from(resizedFrame.data, "base64").subarray(0, 3).toString("hex"),
			).toBe("ffd8ff");
			const dimensions = await cast.send("Runtime.evaluate", {
				expression: `(async () => {
					const image = new Image();
					image.src = ${JSON.stringify(`data:image/jpeg;base64,${resizedFrame.data}`)};
					await image.decode();
					return [image.naturalWidth, image.naturalHeight];
				})()`,
				awaitPromise: true,
				returnByValue: true,
			});
			expect(dimensions.result.value).toEqual([500, 360]);
			const live = {
				...stale,
				// A frame is emitted only when its JPEG is the size it is labelled.
				data: resizedFrame.data,
				sessionId: 1,
				metadata: { deviceWidth: 500, deviceHeight: 360 },
			};
			onFrame(live);
			expect(cast.send).toHaveBeenLastCalledWith("Page.screencastFrameAck", {
				sessionId: 1,
			});
			expect(await nextEvent(stream1, (e) => e.kind === "frame")).toEqual({
				kind: "frame",
				data: resizedFrame.data,
				width: 500,
				height: 360,
			});
		} finally {
			ac1.abort();
			await stream1.return?.(undefined);
		}

		// A later tab in the same thread starts at the remembered size.
		const tab2 = await service.openByUser("th-resize", base);
		const ac2 = new AbortController();
		const stream2 = service.watch("th-resize", tab2.id, ac2.signal);
		try {
			const tab2Frame = await nextEvent(stream2, (e) => e.kind === "frame");
			expect(tab2Frame).toMatchObject({
				kind: "frame",
				width: 500,
				height: 360,
			});
		} finally {
			ac2.abort();
			await stream2.return?.(undefined);
		}
	});
});
