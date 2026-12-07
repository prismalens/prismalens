// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserStreamEvent } from "@prismalens/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../../core/prisma/prisma.service.js";
import { type LaunchFailure, launchEngine } from "./browser-engine.js";
import { BrowserHostService } from "./browser-host.service.js";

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
	const failures: LaunchFailure[] = [];
	const probe = await launchEngine(probeDir, failures, 45_000);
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
}, 150_000);

afterAll(async () => {
	await service?.onModuleDestroy();
	if (profileDir) rmSync(profileDir, { recursive: true, force: true, maxRetries: 5 });
	if (site) await new Promise((r) => site.close(r));
}, 30_000);

describe("BrowserHostService.resize", () => {
	it("resizes the page viewport, reports it on watch's first frame, restarts active screencast, and applies remembered size to later tabs (skipped when no Chromium engine is installed)", async (ctx) => {
		if (skipReason) {
			ctx.skip(skipReason);
			return;
		}

		let phase = "open the first tab";
		ctx.onTestFailed(() => console.error(`Browser resize stopped at: ${phase}`));
		const tab1 = await service.openByUser("th-resize", base);
		phase = "resize before watching";
		await service.resize("th-resize", tab1.id, { width: 640, height: 480 });

		const ac1 = new AbortController();
		const stream1 = service.watch("th-resize", tab1.id, ac1.signal);
		try {
			phase = "read the first frame at 640 × 480";
			const firstFrame = await nextEvent(
				stream1,
				(e) => e.kind === "frame",
			);
			expect(firstFrame).toMatchObject({
				kind: "frame",
				width: 640,
				height: 480,
			});

			// Resizing while casting restarts the screencast at the new size.
			phase = "resize while watching";
			await service.resize("th-resize", tab1.id, { width: 500, height: 360 });
			phase = "reload after resize";
			await service.navigateByUser("th-resize", tab1.id, "reload");
			phase = "read the post-resize frame at 500 × 360";
			const resizedFrame = await nextEvent(
				stream1,
				(e) => e.kind === "frame" && e.width === 500 && e.height === 360,
			);
			expect(resizedFrame).toMatchObject({
				kind: "frame",
				width: 500,
				height: 360,
			});
		} finally {
			ac1.abort();
			phase = "close the first stream";
			await stream1.return?.(undefined);
		}

		// A later tab in the same thread starts at the remembered size.
		phase = "open a later tab";
		const tab2 = await service.openByUser("th-resize", base);
		const ac2 = new AbortController();
		const stream2 = service.watch("th-resize", tab2.id, ac2.signal);
		try {
			phase = "read the later tab's first frame";
			const tab2Frame = await nextEvent(stream2, (e) => e.kind === "frame");
			expect(tab2Frame).toMatchObject({
				kind: "frame",
				width: 500,
				height: 360,
			});
		} finally {
			ac2.abort();
			phase = "close the later stream";
			await stream2.return?.(undefined);
		}
	});
});
