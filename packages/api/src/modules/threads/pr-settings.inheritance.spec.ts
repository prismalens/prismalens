// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * PRVIEW 1 (X9) Settings → Pull requests: the app values and the per-project overrides.
 * Seam: readThreadContextSettings(prisma) and effectivePrSettings(settings, projectId).
 */
import { describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../../core/prisma/prisma.service.js";
import {
	effectivePrSettings,
	readThreadContextSettings,
	writeThreadContextSettings,
} from "./thread-context-settings.js";

type Db = Pick<PrismaService, "setting">;

function store(initial?: string) {
	const rows = new Map<string, { value: string }>();
	if (initial !== undefined) rows.set("threads.context", { value: initial });
	const db = {
		setting: {
			findUnique: vi.fn(async ({ where }: { where: { key: string } }) => {
				const r = rows.get(where.key);
				return r ? { key: where.key, ...r } : null;
			}),
			upsert: vi.fn(
				async ({
					where,
					create,
				}: {
					where: { key: string };
					create: { value: string };
				}) => {
					rows.set(where.key, { value: create.value });
				},
			),
		},
	};
	return db as unknown as Db;
}

describe("Settings → Pull requests values (PRVIEW 1)", () => {
	it("an empty store reads Open as drafts off, Settle its thread on, links in the panel, no project overrides", async () => {
		const got = await readThreadContextSettings(store());
		expect(got.prDraft).toBe(false);
		expect(got.prSettle).toBe(true);
		expect(got.prLinks).toBe("panel");
		expect(got.prProjects).toEqual({});
	});

	it("a row from before these keys reads their defaults and keeps its own values", async () => {
		const got = await readThreadContextSettings(
			store(JSON.stringify({ prStatus: false, editor: "zed", rerunChecks: true })),
		);
		expect(got).toMatchObject({
			prStatus: false,
			editor: "zed",
			rerunChecks: true,
			prDraft: false,
			prSettle: true,
			prLinks: "panel",
			prProjects: {},
		});
	});

	it("a stored value of each key, and a project override, reads back unchanged", async () => {
		const db = store();
		const before = await readThreadContextSettings(db);
		await writeThreadContextSettings(db, {
			...before,
			prDraft: true,
			prSettle: false,
			prLinks: "browser",
			prProjects: { "proj-a": { prDraft: false }, "proj-b": { prSettle: true } },
		});
		const got = await readThreadContextSettings(db);
		expect(got.prDraft).toBe(true);
		expect(got.prSettle).toBe(false);
		expect(got.prLinks).toBe("browser");
		expect(got.prProjects).toEqual({
			"proj-a": { prDraft: false },
			"proj-b": { prSettle: true },
		});
	});

	it("a broken row, and a link target the app does not offer, read as the defaults", async () => {
		const broken = await readThreadContextSettings(store("{not json"));
		expect(broken).toMatchObject({ prDraft: false, prSettle: true, prLinks: "panel" });
		const odd = await readThreadContextSettings(store(JSON.stringify({ prLinks: "tab" })));
		expect(odd.prLinks).toBe("panel");
	});
});

describe("Settle its thread and Open as drafts inherit per project (PRVIEW 1)", () => {
	const app = { prDraft: true, prSettle: true, prProjects: {} };

	it("a project with no override reads the app value for both", () => {
		expect(effectivePrSettings(app, "proj-a")).toEqual({ prDraft: true, prSettle: true });
	});

	it("Settle its thread overrides one project without moving Open as drafts, and not the other projects", () => {
		const settings = { ...app, prProjects: { "proj-a": { prSettle: false } } };
		expect(effectivePrSettings(settings, "proj-a")).toEqual({
			prDraft: true,
			prSettle: false,
		});
		expect(effectivePrSettings(settings, "proj-b")).toEqual({
			prDraft: true,
			prSettle: true,
		});
	});

	it("Open as drafts overrides one project without moving Settle its thread", () => {
		const settings = { ...app, prProjects: { "proj-a": { prDraft: false } } };
		expect(effectivePrSettings(settings, "proj-a")).toEqual({
			prDraft: false,
			prSettle: true,
		});
	});

	it("an app value changed later reaches every project that has no override of that key", () => {
		const settings = {
			prDraft: false,
			prSettle: false,
			prProjects: { "proj-a": { prDraft: true } },
		};
		expect(effectivePrSettings(settings, "proj-a")).toEqual({
			prDraft: true,
			prSettle: false,
		});
		expect(effectivePrSettings(settings, "proj-b")).toEqual({
			prDraft: false,
			prSettle: false,
		});
	});

	it("Reset removes one override: that key follows the app again and the other override stays", () => {
		const both = { prDraft: true, prSettle: true, prProjects: { "proj-a": { prDraft: false, prSettle: false } } };
		const reset = { ...both, prProjects: { "proj-a": { prSettle: false } } };
		expect(effectivePrSettings(both, "proj-a")).toEqual({ prDraft: false, prSettle: false });
		expect(effectivePrSettings(reset, "proj-a")).toEqual({ prDraft: true, prSettle: false });
	});
});
