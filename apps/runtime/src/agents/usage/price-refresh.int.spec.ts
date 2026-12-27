// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The daily models.dev read, on a real database with the download faked. */
import {
	BUNDLED_MODEL_CATALOGUE,
	type ModelCatalogue,
} from "@prismalens/wire/config/harness";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveMigrationsDir, runMigrations } from "../../store/migrator/index.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import { listPriceAt, readPriceList, storePriceList, withPrices } from "./price-list.js";
import { PriceRefreshService } from "./price-refresh.service.js";

vi.setConfig({ testTimeout: 20_000 });

const DAY = 24 * 60 * 60_000;
const RELEASE = Date.parse(BUNDLED_MODEL_CATALOGUE.updatedAt);
let prisma: PrismaService;
const download = vi.fn<typeof fetch>();

beforeAll(async () => {
	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	prisma = new PrismaService();
	await prisma.$connect();
});
afterAll(async () => {
	await prisma?.$disconnect();
});
beforeEach(async () => {
	await prisma.setting.deleteMany({ where: { key: "MODEL_PRICES" } });
	vi.stubEnv("PRISMALENS_UPDATE_CHECK", "");
	vi.stubEnv("DO_NOT_TRACK", "");
	vi.stubGlobal("fetch", download);
	vi.useFakeTimers({ toFake: ["Date"], now: RELEASE + 3 * DAY });
	download.mockReset();
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

const answers = (input: number) =>
	download.mockImplementationOnce(async () =>
		Response.json({ openai: { models: { "new-model": { cost: { input, output: 9 } } } } }),
	);
const refresh = () => new PriceRefreshService(prisma).refresh();
const priceNow = async () =>
	listPriceAt(await readPriceList(prisma), "codex", "new-model", new Date(Date.now()))?.input ?? null;
const readAt = async () => (await readPriceList(prisma)).readAt;

describe("PriceRefreshService", () => {
	it("reads a list over a day old once, and uses what it read", async () => {
		answers(4);
		await refresh();
		await refresh();

		expect(await priceNow()).toBe(4);
		expect(await readAt()).toBe(new Date(RELEASE + 3 * DAY).toISOString());
		expect(download.mock.calls.map(([url, init]) => [url, Object.keys(init ?? {})])).toEqual([
			["https://models.dev/api.json", ["signal"]],
		]);
	});

	it("downloads nothing while the list is a day old or less, or while update checks are off", async () => {
		vi.setSystemTime(RELEASE + DAY);
		await refresh();
		vi.setSystemTime(RELEASE + 3 * DAY);
		vi.stubEnv("PRISMALENS_UPDATE_CHECK", "off");
		await refresh();

		expect(download).toHaveBeenCalledTimes(0);
	});

	it("keeps the last good list when the download fails, is refused, is broken or holds no price", async () => {
		answers(4);
		await refresh();
		const good = await readPriceList(prisma);
		vi.setSystemTime(RELEASE + 6 * DAY);
		download.mockRejectedValueOnce(new TypeError("fetch failed"));
		download.mockResolvedValueOnce(new Response("busy", { status: 503 }));
		download.mockResolvedValueOnce(new Response("<html>", { status: 200 }));
		download.mockResolvedValueOnce(Response.json({ openai: { models: {} } }));
		for (let i = 0; i < 4; i++) await refresh();

		expect(download).toHaveBeenCalledTimes(5);
		expect(await readPriceList(prisma)).toEqual(good);
	});

	it("a newer release's prices win over the stored ones, and an older release's do not", async () => {
		const release = (day: number, input: number): ModelCatalogue => ({
			version: 1,
			updatedAt: new Date(RELEASE + day * DAY).toISOString(),
			harnesses: {
				codex: {
					models: [{ id: "new-model", name: "N", status: "current", price: { input, output: 9 } }],
				},
			},
		});
		const now = new Date(RELEASE + 9 * DAY);
		answers(4);
		await refresh();

		const older = await readPriceList(prisma, release(1, 2));
		const newer = await readPriceList(prisma, release(5, 6));
		expect(listPriceAt(older, "codex", "new-model", now)?.input).toBe(4);
		expect(listPriceAt(newer, "codex", "new-model", now)?.input).toBe(6);
		expect(listPriceAt(newer, "codex", "new-model", new Date(RELEASE + 4 * DAY))?.input).toBe(4);
	});

	it("falls back to the release's list when the stored one is lost or damaged", async () => {
		const release = await readPriceList(prisma);
		expect(release.readAt).toBe(BUNDLED_MODEL_CATALOGUE.updatedAt);

		await storePriceList(prisma, withPrices(release, { codex: { x: { input: 1, output: 1 } } }, new Date(Date.now()).toISOString()));
		await prisma.setting.update({ where: { key: "MODEL_PRICES" }, data: { value: '{"readAt":' } });
		expect(await readPriceList(prisma)).toEqual(release);
		await prisma.setting.update({ where: { key: "MODEL_PRICES" }, data: { value: '{"readAt":1}' } });
		expect(await readPriceList(prisma)).toEqual(release);
	});
});
