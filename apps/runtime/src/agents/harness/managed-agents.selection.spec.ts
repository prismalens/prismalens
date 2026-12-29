// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Choosing the managed copy after an install, against the real settings writer (#1557).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModuleRef } from "@nestjs/core";
import { firstValueFrom } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../../host/logger/index.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { SettingsService } from "../../host/settings/settings.service.js";
import type { AgentChannels } from "./agent-channels.js";
import type { AgentInstallService } from "./agent-install.service.js";
import { HarnessModelsService } from "./harness-models.service.js";
import type { HarnessProbeService } from "./harness-probe.service.js";
import { HarnessService } from "./harness.service.js";
import { ManagedAgentsService } from "./managed-agents.service.js";

/** Settings rows in memory; every other table is empty. */
function store() {
	const rows = new Map<string, string>();
	const fail = { envRead: false, instanceList: false };
	/** Turns a failure on once the choice is committed, so only the reads after it break. */
	const after: { save?: keyof typeof fail } = {};
	const table = {
		count: async () => 0,
		deleteMany: async () => ({ count: 0 }),
		findUnique: async () => null,
		findMany: async () => [],
	};
	const tables: Record<string, unknown> = {
		setting: {
			findUnique: async ({ where }: { where: { key: string } }) => {
				if (fail.envRead && where.key === "HARNESS_ENV")
					throw new Error("metadata unreadable");
				const value = rows.get(where.key);
				return value === undefined ? null : { key: where.key, value };
			},
			upsert: async (args: {
				where: { key: string };
				update: { value: string };
			}) => {
				rows.set(args.where.key, args.update.value);
				if (args.where.key === "HARNESS" && after.save) fail[after.save] = true;
			},
			deleteMany: async () => rows.clear(),
		},
		agentInstance: {
			...table,
			findMany: async () => {
				if (fail.instanceList) throw new Error("instances unreadable");
				return [];
			},
		},
	};
	const prisma: unknown = new Proxy(tables, {
		get: (target, name: string) =>
			name === "$transaction"
				? (run: (tx: unknown) => Promise<unknown>) => run(prisma)
				: (target[name] ?? table),
	});
	const saved = () => {
		const value = rows.get("HARNESS");
		return value === undefined ? undefined : JSON.parse(value);
	};
	return { prisma: prisma as PrismaService, rows, after, saved };
}

async function setup(initial?: object) {
	const db = store();
	if (initial) db.rows.set("HARNESS", JSON.stringify(initial));
	const probe = {
		check: vi.fn(async (id: string) => ({
			id,
			outcome: "answers-acp",
			detail: "",
			hard: false,
		})),
	};
	const harness = new HarnessService(
		db.prisma,
		new HarnessModelsService(),
		probe as unknown as HarnessProbeService,
	);
	const settings = new SettingsService(db.prisma);
	let finish!: () => void;
	const installs: Pick<AgentInstallService, "install" | "phase"> = {
		install: () =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
		phase: () => "downloading",
	};
	const channels = {
		refresh: async () => true,
		newest: async () => ({
			version: "1.2.3",
			artifact: { kind: "npm", size: 123 },
		}),
	} as unknown as AgentChannels;
	const moduleRef = { get: () => settings } as unknown as ModuleRef;
	const service = new ManagedAgentsService(
		channels,
		installs as AgentInstallService,
		harness,
		moduleRef,
	);
	await service.offer("codex");
	/** Starts the download; the returned call finishes it and waits for the outcome. */
	const install = () => {
		service.start("codex", "1.2.3");
		return () => {
			const outcome = firstValueFrom(service.outcomes);
			finish();
			return outcome;
		};
	};
	return { db, harness, settings, install };
}

describe("choosing the installed copy", () => {
	const path = process.env.PATH;
	beforeEach(() => {
		process.env.PATH = mkdtempSync(join(tmpdir(), "no-agents-"));
	});
	afterEach(() => {
		vi.restoreAllMocks();
		process.env.PATH = path;
	});

	it("keeps both agent sources and the strict environment flag across overlapping writes", async () => {
		const { db, harness } = await setup();

		await Promise.all([
			harness.updateSettings({ agentSource: { codex: "managed" } }),
			harness.updateSettings({ agentSource: { opencode: "own" } }),
			harness.updateSettings({ strictEnv: true }),
		]);

		expect(db.saved()).toEqual({
			harness: "auto",
			agentSource: { codex: "managed", opencode: "own" },
			strictEnv: true,
		});
	});

	it.each([
		["own already saved", { agentSource: { codex: "own" } }],
		["nothing saved", undefined],
	])(
		"keeps an explicit own choice made during the install, with %s",
		async (_, initial) => {
			const { db, harness, install } = await setup(initial);
			const finish = install();

			await harness.updateSettings({ agentSource: { codex: "own" } });
			expect((await finish()).reason).toBe("Agent selection unchanged.");

			expect(db.saved().agentSource).toEqual({ codex: "own" });
		},
	);

	it("selects nothing when a factory reset ran during the install", async () => {
		const { db, settings, install } = await setup({
			agentSource: { codex: "own" },
		});
		const finish = install();

		await settings.factoryReset();
		expect((await finish()).reason).toBe("Agent selection unchanged.");

		expect(db.saved()).toBeUndefined();
	});

	it.each(["envRead", "instanceList"] as const)(
		"reports installed when the choice was saved and %s then fails",
		async (failure) => {
			const { db, install } = await setup();
			db.after.save = failure;
			const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});

			const outcome = await install()();

			expect(db.saved().agentSource).toEqual({ codex: "managed" });
			expect(outcome.result).toBe("installed");
			expect(outcome.reason).toBeUndefined();
			expect(warn.mock.calls).toEqual([
				["Selected codex but could not refresh agent settings."],
			]);
		},
	);
});
