// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { homePaths, openHome } from "../../host/config/index.js";
import type { AgentCompat } from "@prismalens/wire/config/agent-compat";
import { HARNESS_IDS, HARNESS_REGISTRY, type HarnessId } from "@prismalens/wire/config/harness";
import { type LaunchCopies, resolveOnPath, shippedAdapter } from "../../host/config/harness-selection.js";
import { HarnessesResponseSchema } from "@prismalens/wire/schemas";
import { CheckNotIsolatedError, PRISMALENS_OWN_SECRETS } from "../engine/index.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import {
	envVarStates,
	HarnessService,
	HarnessSettingsError,
	storedUseDefault,
} from "./harness.service.js";
import { requireReadyHarness } from "./ready-harness.js";
import type { AgentInstallService } from "./agent-install.service.js";
import type { AgentUpdatesService } from "./agent-updates.service.js";
import { HarnessModelsService } from "./harness-models.service.js";
import type { HarnessProbeService } from "./harness-probe.service.js";

const mockPrismaService = {
	agentInstance: { findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn().mockResolvedValue(null) },
	setting: {
		findUnique: vi.fn(),
		upsert: vi.fn(),
	},
	$transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(mockPrismaService),
};


const isolatedId = "caaaaaaaaaaaaaaaaaaaaaaaa";
const isolatedRow = { id: isolatedId, harness: "codex", label: "Isolated", createdAt: new Date("2026-01-01T00:00:00Z") };

function publishingProbe(models: HarnessModelsService, externalKey?: string) {
	return vi.fn(async (id: HarnessId, runtime?: { env: Record<string, string> }, _guard?: unknown, _seq?: number, opts?: { key?: string; requireIsolation?: boolean }) => {
		const key = opts?.key ?? id;
		const isolated = key === isolatedId;
		const expectedHome = isolated ? join(homePaths().agentInstance(isolatedId), "home") : undefined;
		const passes = opts?.requireIsolation === true && runtime?.env.CODEX_HOME === expectedHome && runtime?.env.OPENAI_API_KEY === (isolated ? undefined : externalKey);
		const detail = passes ? (isolated ? "isolated answer" : "external answer") : "wrong probe input";
		const outcome = passes ? "answers-acp" as const : "failed-to-start" as const;
		models.rememberCheck(key, { outcome, detail, servedModel: null, effort: null, images: false });
		return { id, outcome, detail, hard: false };
	});
}

async function instanceChecks(svc: HarnessService) {
	const status = await svc.getStatus();
	return {
		external: status.harnesses.find((row) => row.id === "codex")?.checked?.detail,
		isolated: status.instances.find((row) => row.id === isolatedId)?.checked?.detail,
	};
}

const BINS = mkdtempSync(join(tmpdir(), "harness-bins-"));
/** A PATH with no binary on it. */
const EMPTY_PATH = join(BINS, "empty");
mkdirSync(EMPTY_PATH);

/** The folder holding only this binary, made once: a disk write inside a test can stall past its limit. */
const binDirs = new Map<string, string>();
function binDir(bin: string): string {
	const made = binDirs.get(bin);
	if (made) return made;
	const dir = join(BINS, bin);
	mkdirSync(dir);
	const file = join(dir, bin);
	writeFileSync(file, "#!/bin/sh\nexit 0\n");
	chmodSync(file, 0o755);
	// Windows finds a binary on PATH only by a PATHEXT extension (#937).
	if (process.platform === "win32") writeFileSync(`${file}.cmd`, "@exit /b 0\r\n");
	binDirs.set(bin, dir);
	return dir;
}
for (const { binary, companionBinary } of Object.values(HARNESS_REGISTRY))
	for (const bin of [binary, companionBinary]) if (bin) binDir(bin);

/** A PATH containing exactly the named binaries (registry `binary` values, not ids); the folders are shared, so never change one. */
function pathWith(...binaries: string[]): string {
	return binaries.map(binDir).join(delimiter);
}

function service(): HarnessService {
	// biome-ignore lint/suspicious/noExplicitAny: structural test double for PrismaService
	return new HarnessService(mockPrismaService as any);
}

function settingRow(value: unknown) {
	return { key: "HARNESS", value: JSON.stringify(value), type: "json" };
}

describe("HarnessService", () => {
	const originalPath = process.env.PATH;
	const originalPin = process.env.PRISMALENS_HARNESS;

	beforeEach(() => {
		vi.clearAllMocks();
		mockPrismaService.setting.findUnique.mockResolvedValue(null);
		mockPrismaService.setting.upsert.mockResolvedValue(undefined);
		process.env.PRISMALENS_HARNESS = undefined;
		delete process.env.PRISMALENS_HARNESS;
		// Nothing on PATH unless a test puts it there.
		process.env.PATH = EMPTY_PATH;
	});

	afterEach(() => {
		process.env.PATH = originalPath;
		if (originalPin === undefined) delete process.env.PRISMALENS_HARNESS;
		else process.env.PRISMALENS_HARNESS = originalPin;
	});

	describe("getSettings", () => {
		it("defaults to auto when nothing is persisted", async () => {
			await expect(service().getSettings()).resolves.toEqual({
				harness: "auto",
			});
		});

		it("returns the persisted pin and models", async () => {
			mockPrismaService.setting.findUnique.mockResolvedValue(
				settingRow({ harness: "opencode", models: { opencode: "synthetic/model-a" } }),
			);
			await expect(service().getSettings()).resolves.toEqual({
				harness: "opencode",
				models: { opencode: "synthetic/model-a" },
			});
		});

		it("falls back to auto, and every agent to Ask always, when the stored value is not JSON", async () => {
			mockPrismaService.setting.findUnique.mockResolvedValue({
				key: "HARNESS",
				value: "{not json",
				type: "json",
			});
			await expect(service().getSettings()).resolves.toEqual({
				harness: "auto",
				accessLevels: {
					opencode: "supervised",
					"claude-code": "supervised",
					codex: "supervised",
					cursor: "supervised",
					copilot: "supervised",
					grok: "supervised",
					antigravity: "supervised",
					local: "supervised",
				},
			});
		});

		it("falls back to auto when the stored id is not in the registry", async () => {
			mockPrismaService.setting.findUnique.mockResolvedValue(
				settingRow({ harness: "not-a-harness" }),
			);
			await expect(service().getSettings()).resolves.toEqual({
				harness: "auto",
			});
		});

		it("drops a stored agentModes and run modes, and reads a level this build does not know as Ask always (#673 w21)", async () => {
			mockPrismaService.setting.findUnique.mockResolvedValue(
				settingRow({
					harness: "auto",
					agentModes: { "claude-code": "plan", codex: "agent" },
					accessLevels: { codex: "auto", opencode: "yolo" },
					runModes: { "claude-code": "plan" },
				}),
			);
			await expect(service().getSettings()).resolves.toEqual({
				harness: "auto",
				accessLevels: { codex: "auto", opencode: "supervised" },
			});
		});

		it("reads a stored level of any other type as Ask always, and null as no level", async () => {
			mockPrismaService.setting.findUnique.mockResolvedValue(
				settingRow({
					harness: "auto",
					accessLevels: { codex: { level: "supervised" }, opencode: 3, grok: "", "claude-code": null, cursor: "auto" },
				}),
			);
			await expect(service().getSettings()).resolves.toEqual({
				harness: "auto",
				accessLevels: { codex: "supervised", opencode: "supervised", grok: "supervised", cursor: "auto" },
			});
		});

		it.each([["full-access"], [["auto"]], [1]])("reads every agent as Ask always when the stored levels are %j, not a map", async (accessLevels) => {
			mockPrismaService.setting.findUnique.mockResolvedValue(settingRow({ harness: "auto", accessLevels }));
			await expect(service().getSettings()).resolves.toEqual({
				harness: "auto",
				accessLevels: {
					opencode: "supervised",
					"claude-code": "supervised",
					codex: "supervised",
					cursor: "supervised",
					copilot: "supervised",
					grok: "supervised",
					antigravity: "supervised",
					local: "supervised",
				},
			});
		});
	});

	describe("updateSettings", () => {
		it("keeps every agent at Ask always when a save replaces a value that could not be read", async () => {
			mockPrismaService.setting.findUnique.mockResolvedValue({ key: "HARNESS", value: "{not json", type: "json" });
			await service().updateSettings({ harness: "codex" });
			expect(JSON.parse(mockPrismaService.setting.upsert.mock.calls[0][0].create.value)).toEqual({
				harness: "codex",
				accessLevels: {
					opencode: "supervised",
					"claude-code": "supervised",
					codex: "supervised",
					cursor: "supervised",
					copilot: "supervised",
					grok: "supervised",
					antigravity: "supervised",
					local: "supervised",
				},
			});
		});

		it("merges the patch over what is stored and upserts it", async () => {
			mockPrismaService.setting.findUnique.mockResolvedValue(
				settingRow({ harness: "opencode", models: { opencode: "synthetic/model-a" } }),
			);

			const next = await service().updateSettings({ harness: "codex" });

			expect(next).toEqual({ harness: "codex", models: { opencode: "synthetic/model-a" } });
			const call = mockPrismaService.setting.upsert.mock.calls[0][0];
			expect(call.where).toEqual({ key: "HARNESS" });
			expect(JSON.parse(call.create.value)).toEqual({
				harness: "codex",
				models: { opencode: "synthetic/model-a" },
			});
			expect(call.create.category).toBe("ai");
		});

		it("merges models per harness, and null clears one (#639)", async () => {
			mockPrismaService.setting.findUnique.mockResolvedValue(
				settingRow({ harness: "opencode", models: { opencode: "synthetic/model-a", codex: "synthetic/stale" } }),
			);

			await expect(
				service().updateSettings({ models: { "claude-code": "synthetic/model-b", codex: null } }),
			).resolves.toEqual({
				harness: "opencode",
				models: { opencode: "synthetic/model-a", "claude-code": "synthetic/model-b" },
			});
		});

		it("merges levels per harness, null going back to the default, and drops a stored allowWriteLevels (#673 w21)", async () => {
			mockPrismaService.setting.findUnique.mockResolvedValue(
				settingRow({ harness: "auto", accessLevels: { codex: "auto", opencode: "full-access" }, allowWriteLevels: true }),
			);
			await expect(
				service().updateSettings({ accessLevels: { "claude-code": "auto-edits", opencode: null } }),
			).resolves.toEqual({ harness: "auto", accessLevels: { codex: "auto", "claude-code": "auto-edits" } });
		});

		it("keeps starred models across agents, replacing the list and dropping duplicates and unknown agents (R4.2)", async () => {
			mockPrismaService.setting.findUnique.mockResolvedValue(
				settingRow({
					harness: "opencode",
					favourites: [{ harness: "opencode", model: "old/one" }],
				}),
			);

			await expect(
				service().updateSettings({
					favourites: [
						{ harness: "opencode", model: "anthropic/claude-sonnet-5-5" },
						{ harness: "codex", model: "gpt-5.6" },
						{ harness: "opencode", model: "anthropic/claude-sonnet-5-5" },
						// biome-ignore lint/suspicious/noExplicitAny: a stored row from a future build
						{ harness: "nope" as any, model: "x" },
					],
				}),
			).resolves.toEqual({
				harness: "opencode",
				favourites: [
					{ harness: "opencode", model: "anthropic/claude-sonnet-5-5" },
					{ harness: "codex", model: "gpt-5.6" },
				],
			});
			// A patch without favourites keeps the stored list.
			mockPrismaService.setting.findUnique.mockResolvedValue(
				settingRow({ harness: "opencode", favourites: [{ harness: "codex", model: "gpt-5.6" }] }),
			);
			await expect(service().updateSettings({ harness: "codex" })).resolves.toEqual({
				harness: "codex",
				favourites: [{ harness: "codex", model: "gpt-5.6" }],
			});
		});

		it("drops the old shared `model` key and anything that is not a registry id", async () => {
			mockPrismaService.setting.findUnique.mockResolvedValue(
				settingRow({ harness: "opencode", model: "synthetic/old", models: { nope: "x", opencode: " " } }),
			);
			await expect(service().getSettings()).resolves.toEqual({ harness: "opencode" });
		});
	});

	describe("customModels per harness (#673 w57)", () => {
		it("keeps a custom model's name and known labels, and a bare id as a string (#1180)", async () => {
			mockPrismaService.setting.findUnique.mockResolvedValue(
				settingRow({
					harness: "auto",
					customModels: {
						opencode: [
							"local/a",
							{ id: " local/b ", name: " Gateway B ", labels: ["fast", "telepathy"] },
							{ id: "local/c", name: "  " },
							{ id: "local/a", name: "dupe" },
							{ name: "no id" },
						],
					},
				}),
			);
			await expect(service().getSettings()).resolves.toEqual({
				harness: "auto",
				customModels: {
					opencode: [
						"local/a",
						{ id: "local/b", name: "Gateway B", labels: ["fast"] },
						"local/c",
					],
				},
			});
		});

		it("getSettings cleans customModels: trims, deduplicates, drops empty lists and unknown harness ids", async () => {
			mockPrismaService.setting.findUnique.mockResolvedValue(
				settingRow({
					harness: "auto",
					customModels: {
						"claude-code": ["  gw-1  ", "gw-1", "  gw-2  "],
						opencode: ["   ", ""],
						"unknown-agent": ["x-1"],
					} as Record<string, string[]>,
				}),
			);

			await expect(service().getSettings()).resolves.toEqual({
				harness: "auto",
				customModels: {
					"claude-code": ["gw-1", "gw-2"],
				},
			});
		});

		it("updateSettings patch replaces that harness's list and null clears it", async () => {
			mockPrismaService.setting.findUnique.mockResolvedValue(
				settingRow({
					harness: "auto",
					customModels: {
						"claude-code": ["old-1"],
						opencode: ["open-1"],
					},
				}),
			);

			const result = await service().updateSettings({
				customModels: {
					"claude-code": ["new-1", "new-2"],
					opencode: null,
				},
			});

			expect(result.customModels).toEqual({
				"claude-code": ["new-1", "new-2"],
			});
		});

		it("null clears the only customModels list leaving customModels unset", async () => {
			mockPrismaService.setting.findUnique.mockResolvedValue(
				settingRow({
					harness: "auto",
					customModels: {
						"claude-code": ["old-1"],
					},
				}),
			);

			const result = await service().updateSettings({
				customModels: {
					"claude-code": null,
				},
			});

			expect(result.customModels).toBeUndefined();
		});
	});

	describe("a model stored for a harness that cannot take one (#639 rec 4)", () => {
		it("makes the selection not runnable, with the reason", async () => {
			process.env.PATH = pathWith("copilot");
			mockPrismaService.setting.findUnique.mockResolvedValue(
				settingRow({ harness: "copilot", models: { copilot: "synthetic/model-a" } }),
			);
			await expect(service().resolveSelection()).resolves.toMatchObject({
				runnable: false,
				failure: "model-unsupported",
				harness: "copilot",
				pinnedBy: "settings",
				reason: expect.stringMatching(/picks its own model/),
			});
		});

		it("never lets another harness's model block the run", async () => {
			process.env.PATH = pathWith("copilot");
			mockPrismaService.setting.findUnique.mockResolvedValue(
				settingRow({ harness: "copilot", models: { opencode: "synthetic/model-a" } }),
			);
			await expect(service().resolveSelection()).resolves.toMatchObject({ runnable: true, harness: "copilot" });
		});

		it("runs a harness that takes a model with one set", async () => {
			process.env.PATH = pathWith("opencode");
			mockPrismaService.setting.findUnique.mockResolvedValue(
				settingRow({ harness: "opencode", models: { opencode: "synthetic/model-a" } }),
			);
			await expect(service().resolveSelection()).resolves.toMatchObject({ runnable: true, harness: "opencode" });
		});
	});

	describe("resolveSelection precedence", () => {
		it("lets PRISMALENS_HARNESS win over the persisted pin", async () => {
			process.env.PATH = pathWith("codex-acp", "codex");
			process.env.PRISMALENS_HARNESS = "codex";
			mockPrismaService.setting.findUnique.mockResolvedValue(
				settingRow({ harness: "opencode" }),
			);

			const selection = await service().resolveSelection();

			expect(selection).toMatchObject({ runnable: true, harness: "codex" });
		});

		it("uses the persisted pin when no env pin is set", async () => {
			process.env.PATH = pathWith("codex-acp", "codex");
			mockPrismaService.setting.findUnique.mockResolvedValue(
				settingRow({ harness: "codex" }),
			);

			// `auto: false` proves the persisted pin chose it, not detection.
			await expect(service().resolveSelection()).resolves.toMatchObject({
				runnable: true,
				harness: "codex",
				auto: false,
			});
		});

		it("auto-detects the row on PATH when nothing is pinned", async () => {
			process.env.PATH = pathWith("opencode");

			await expect(service().resolveSelection()).resolves.toMatchObject({
				runnable: true,
				harness: "opencode",
				auto: true,
			});
		});

		it("refuses when nothing is on PATH", async () => {
			await expect(service().resolveSelection()).resolves.toMatchObject({
				runnable: false,
				failure: "no-harness",
			});
		});

		it("takes the run's own agent over the persisted pin (#673 w52)", async () => {
			process.env.PATH = pathWith("codex-acp", "codex", "opencode");
			mockPrismaService.setting.findUnique.mockResolvedValue(
				settingRow({ harness: "opencode" }),
			);
			await expect(
				service().resolveSelection({ harness: "codex" }),
			).resolves.toEqual({ runnable: true, harness: "codex", auto: false });
		});

		it("refuses the run's own agent by name when it is not on PATH", async () => {
			process.env.PATH = pathWith("opencode");
			mockPrismaService.setting.findUnique.mockResolvedValue(
				settingRow({ harness: "opencode" }),
			);
			await expect(
				service().resolveSelection({ harness: "codex" }),
			).resolves.toMatchObject({
				runnable: false,
				failure: "pinned-harness-missing",
				harness: "codex",
				reason: expect.stringMatching(/^Codex is not on this machine/),
			});
		});

		it("keeps PRISMALENS_HARNESS over a run asking for another agent", async () => {
			process.env.PATH = pathWith("codex-acp", "codex", "opencode");
			process.env.PRISMALENS_HARNESS = "opencode";
			mockPrismaService.setting.findUnique.mockResolvedValue(null);
			await expect(
				service().resolveSelection({ harness: "codex" }),
			).resolves.toMatchObject({
				runnable: false,
				failure: "env-pinned-other",
				harness: "codex",
				pinnedBy: "env",
			});
			await expect(
				service().resolveSelection({ harness: "opencode" }),
			).resolves.toMatchObject({ runnable: true, harness: "opencode" });
		});

		it("checks the run's own model, not the stored one", async () => {
			process.env.PATH = pathWith("copilot");
			mockPrismaService.setting.findUnique.mockResolvedValue(
				settingRow({ harness: "copilot", models: { copilot: "synthetic/model-a" } }),
			);
			await expect(
				service().resolveSelection({ model: null }),
			).resolves.toMatchObject({ runnable: true, harness: "copilot" });
			await expect(
				service().resolveSelection({ harness: "copilot", model: "x/y" }),
			).resolves.toMatchObject({ runnable: false, failure: "model-unsupported" });
		});
	});

	describe("getStatus", () => {
		it("returns all agent ids when the home tmp path is a file", async () => {
			const home = mkdtempSync(join(tmpdir(), "harness-status-home-"));
			try {
				openHome(home);
				writeFileSync(join(home, "tmp"), "occupied");
				vi.stubEnv("PRISMALENS_HOME", home);
				const status = await service().getStatus();
				expect(status.harnesses.map((h) => h.id)).toEqual([
					"opencode", "claude-code", "codex", "cursor", "antigravity", "copilot", "grok", "local",
				]);
			} finally {
				vi.unstubAllEnvs();
				rmSync(home, { recursive: true, force: true });
			}
		});

		it("carries each installed agent's update, sign-out and account lines from AgentUpdatesService (#1180)", async () => {
			process.env.PATH = pathWith("opencode");
			const updates = {
				releases: vi.fn(async () => ({})),
				commandsFor: vi.fn(async (id: string) => ({
					update: { command: `${id} upgrade` },
					newerRelease: "2.5.0",
					signOut: { command: `${id} auth logout` },
					switchAccount: null,
				})),
			} as unknown as AgentUpdatesService;
			const svc = new HarnessService(
				mockPrismaService as unknown as PrismaService,
				new HarnessModelsService(),
				{} as HarnessProbeService,
				undefined,
				updates,
			);
			const status = await svc.getStatus();
			const row = (id: string) => status.harnesses.find((h) => h.id === id);
			expect(row("opencode")).toMatchObject({
				update: { command: "opencode upgrade" },
				newerRelease: "2.5.0",
				signOut: { command: "opencode auth logout" },
				switchAccount: null,
			});
			expect(row("codex")?.update).toBeUndefined();
		});

		it("reports every registry row alongside the verdict", async () => {
			process.env.PATH = pathWith("opencode");

			const status = await service().getStatus();

			expect(status.harnesses.map((h) => h.id)).toEqual(HARNESS_IDS);
			expect(status.harnesses.find((h) => h.id === "opencode")?.installed).toBe(
				true,
			);
			expect(status.selection).toEqual({
				runnable: true,
				harness: "opencode",
				pinned: false,
				pinnedBy: null,
				blockedReason: null,
			});
		});

		it("reads each Codex home's own localDefault for the external login and the isolated instance", async () => {
			const external = mkdtempSync(join(tmpdir(), "codex-external-"));
			const isolated = join(homePaths().agentInstance(isolatedId), "home");
			const externalFile = join(external, "config.toml");
			const isolatedFile = join(isolated, "config.toml");
			mkdirSync(isolated, { recursive: true });
			writeFileSync(externalFile, 'sandbox_mode = "danger-full-access"\n');
			writeFileSync(isolatedFile, 'sandbox_mode = "read-only"\n');
			vi.stubEnv("CODEX_HOME", external);
			mockPrismaService.agentInstance.findMany.mockResolvedValue([isolatedRow]);
			try {
				const status = await service().getStatus();

				expect(status.harnesses.find((h) => h.id === "codex")?.localDefault).toEqual({
					permission: { level: "full-access", file: externalFile, value: "danger-full-access" },
				});
				expect(status.instances.find((i) => i.id === isolatedId)?.localDefault).toEqual({
					permission: { level: "supervised", file: isolatedFile, value: "read-only" },
				});
			} finally {
				mockPrismaService.agentInstance.findMany.mockResolvedValue([]);
				vi.unstubAllEnvs();
				rmSync(external, { recursive: true, force: true });
				rmSync(homePaths().agentInstance(isolatedId), { recursive: true, force: true });
			}
		});

		describe("an isolated instance's own offered models", () => {
			const ready = {
				outcome: "answers-acp" as const,
				detail: "answers ACP",
				servedModel: null,
				effort: null,
				images: false,
			};
			function withLogins(offers: { external?: { id: string; name: string }[]; isolated?: { id: string; name: string }[] }) {
				const models = new HarnessModelsService();
				models.rememberCheck("codex", ready);
				models.rememberCheck(isolatedId, ready);
				models.remember("codex", offers.external);
				models.remember(isolatedId, offers.isolated);
				mockPrismaService.agentInstance.findMany.mockResolvedValue([isolatedRow]);
				process.env.PATH = pathWith("codex-acp", "codex");
				return new HarnessService(mockPrismaService as unknown as PrismaService, models, {} as HarnessProbeService);
			}
			const entryIdsAndNames = (models: { entries: { id: string; name: string }[] } | undefined) =>
				models?.entries.map(({ id, name }) => ({ id, name }));

			afterEach(() => {
				mockPrismaService.agentInstance.findMany.mockResolvedValue([]);
			});

			it("lists each login's own offered model ids and names, with no served or starred model to borrow", async () => {
				const svc = withLogins({
					external: [{ id: "external-model-1", name: "External One" }],
					isolated: [
						{ id: "isolated-model-1", name: "Isolated One" },
						{ id: "isolated-model-2", name: "Isolated Two" },
					],
				});

				const status = HarnessesResponseSchema.parse(await svc.getStatus());
				const external = status.harnesses.find((h) => h.id === "codex");
				const isolated = status.instances.find((i) => i.id === isolatedId);

				expect(external?.checked?.servedModel).toBeNull();
				expect(isolated?.checked?.servedModel).toBeNull();
				expect(external?.models.source).toBe("harness");
				expect(entryIdsAndNames(external?.models)).toEqual([{ id: "external-model-1", name: "External One" }]);
				expect(isolated?.models?.source).toBe("harness");
				expect(entryIdsAndNames(isolated?.models)).toEqual([
					{ id: "isolated-model-1", name: "Isolated One" },
					{ id: "isolated-model-2", name: "Isolated Two" },
				]);
			});

			it("omits models on an instance whose check has offered none yet", async () => {
				const svc = withLogins({ external: [{ id: "external-model-1", name: "External One" }] });

				const status = HarnessesResponseSchema.parse(await svc.getStatus());
				const isolated = status.instances.find((i) => i.id === isolatedId);

				expect(isolated).toBeDefined();
				expect(isolated).not.toHaveProperty("models");
			});
		});

		it("localDefault injected reader reaches HarnessStatus (#673 w21)", async () => {
			const s = service();
			const stubDefault = {
				permission: {
					level: "supervised" as const,
					file: "/path/to/settings.json",
					value: "default",
				},
			};
			s.localDefaultOf = vi.fn().mockReturnValue(stubDefault);

			const status = await s.getStatus();

			expect(s.localDefaultOf).toHaveBeenCalledWith("opencode", expect.any(Object));
			const row = status.harnesses.find((h) => h.id === "opencode");
			expect(row?.localDefault).toEqual(stubDefault);
		});

		it("marks an auto-detected selection as not pinned", async () => {
			process.env.PATH = pathWith("opencode");
			const status = await service().getStatus();
			expect(status.selection.pinned).toBe(false);
		});

		it("marks an env-pinned selection as pinned", async () => {
			process.env.PATH = pathWith("opencode");
			process.env.PRISMALENS_HARNESS = "opencode";

			const status = await service().getStatus();

			expect(status.selection).toMatchObject({
				runnable: true,
				harness: "opencode",
				pinned: true,
			});
		});

		it("reports a bare machine as unrunnable and un-pinned, with a reason", async () => {
			const status = await service().getStatus();

			expect(status.selection.runnable).toBe(false);
			expect(status.selection.pinned).toBe(false);
			expect(status.selection.harness).toBeNull();
			expect(status.selection.blockedReason).toMatch(/No coding agent/i);
			expect(status.harnesses.every((h) => !h.installed)).toBe(true);
		});

		it("reports a pin that names a missing binary as pinned, not as a bare machine", async () => {
			process.env.PRISMALENS_HARNESS = "opencode";

			const status = await service().getStatus();

			expect(status.selection).toMatchObject({
				runnable: false,
				harness: "opencode",
				pinned: true,
			});
			expect(status.selection.blockedReason).toMatch(/not installed/i);
		});

		it("reports an unknown env pin as pinned with the known ids in the reason", async () => {
			process.env.PRISMALENS_HARNESS = "not-a-harness";

			const status = await service().getStatus();

			expect(status.selection).toMatchObject({
				runnable: false,
				pinned: true,
			});
			expect(status.selection.blockedReason).toBe(
				`PRISMALENS_HARNESS="not-a-harness" is not a known harness (${HARNESS_IDS.join(", ")})`,
			);
		});
	});
});

describe("HarnessService.modeName (#673 w21)", () => {
	it("names a mode as the agent's last check listed it, else by its id", () => {
		const models = new HarnessModelsService();
		models.rememberCheck("claude-code", {
			outcome: "answers-acp",
			detail: "answers ACP",
			servedModel: null,
			effort: null,
			modes: [{ id: "default", name: "Manual" }],
			images: false,
		});
		const svc = new HarnessService(mockPrismaService as unknown as PrismaService, models, {} as HarnessProbeService);
		expect(svc.modeName("claude-code", "default")).toBe("Manual");
		expect(svc.modeName("claude-code", "plan")).toBe("plan");
		expect(svc.modeName("codex", "read-only")).toBe("read-only");
		expect(svc.modeName("claude-code", null)).toBeNull();
	});
});

describe("HarnessService.ensureReady (#673 w9)", () => {
	type Outcome = "answers-acp" | "sign-in-needed";
	function withProbe(outcomes: Outcome[]) {
		const models = new HarnessModelsService();
		const check = vi.fn(async (id: "codex") => {
			const outcome = outcomes.shift() ?? "answers-acp";
			const detail =
				outcome === "answers-acp"
					? "answers ACP"
					: "sign in needed (API Key, ChatGPT)";
			models.rememberCheck(id, {
				outcome,
				detail,
				servedModel: null,
				effort: null,
				images: false,
			});
			return { id, outcome, detail, hard: false as const };
		});
		const svc = new HarnessService(
			mockPrismaService as unknown as PrismaService,
			models,
			{ check } as unknown as HarnessProbeService,
		);
		return { svc, check };
	}

	it("refuses with the agent's name and the check's words", async () => {
		const { svc } = withProbe(["sign-in-needed"]);
		expect(await svc.ensureReady("codex")).toEqual({
			ready: false,
			reason: "Codex: sign in needed (API Key, ChatGPT)",
		});
	});

	it("reuses a remembered ready check instead of probing again", async () => {
		const { svc, check } = withProbe(["answers-acp"]);
		expect(await svc.ensureReady("codex")).toEqual({ ready: true });
		expect(await svc.ensureReady("codex")).toEqual({ ready: true });
		expect(check).toHaveBeenCalledTimes(1);
	});

	it("checks again after a not-ready answer, so signing in takes effect on the next run", async () => {
		const { svc, check } = withProbe(["sign-in-needed", "answers-acp"]);
		expect((await svc.ensureReady("codex")).ready).toBe(false);
		expect(await svc.ensureReady("codex")).toEqual({ ready: true });
		expect(check).toHaveBeenCalledTimes(2);
	});

	it("two callers at once share one probe", async () => {
		const { svc, check } = withProbe(["answers-acp"]);
		const [a, b] = await Promise.all([
			svc.ensureReady("codex"),
			svc.ensureReady("codex"),
		]);
		expect(a).toEqual({ ready: true });
		expect(b).toEqual({ ready: true });
		expect(check).toHaveBeenCalledTimes(1);
	});

	it("readiness starts no other probe when the isolated check it joined is refused", async () => {
		let refuse!: (error: Error) => void;
		const refused = new Promise<never>((_, reject) => {
			refuse = reject;
		});
		const check = vi.fn().mockReturnValue(refused);
		const models = new HarnessModelsService();
		const svc = new HarnessService(
			mockPrismaService as unknown as PrismaService,
			models,
			{ check } as unknown as HarnessProbeService,
		);

		const sweep = svc
			.check("codex", { requireIsolation: true })
			.catch((error: unknown) => error);
		await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(1));
		// Let readiness read the remembered result and the probe's runtime before releasing the sweep.
		const reads = vi.spyOn(models, "checked");
		const ready = svc.ensureReady("codex");
		await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(2));

		const warn = vi.spyOn(svc["logger"], "warn").mockImplementationOnce(() => {});
		const refusal = new CheckNotIsolatedError("codex", "cannot isolate");
		refuse(refusal);
		expect(await sweep).toBe(refusal);
		expect(await ready).toEqual({
			ready: false,
			reason: "Codex: the readiness check did not run",
		});
		expect(warn).toHaveBeenCalledExactlyOnceWith(
			"Readiness check for codex failed: cannot isolate",
		);
		expect(check).toHaveBeenCalledTimes(1);
		expect(check.mock.calls[0]?.[4]).toEqual({
			requireIsolation: true,
			configPaths: [expect.stringMatching(/config\.toml$/)],
			key: "codex",
		});
	});
});

describe("envVarStates (#907)", () => {
	it("lists the agent's keys, then stored extras; stored wins, then the host, else unset", () => {
		const vars = envVarStates("codex", ["OPENAI_API_KEY", "ZED"], { CODEX_API_KEY: "a", OPENAI_API_KEY: "b" });
		expect(vars).toEqual([
			{ name: "CODEX_API_KEY", state: "env", inEnv: false },
			{ name: "OPENAI_API_KEY", state: "set", inEnv: true },
			{ name: "ZED", state: "set", inEnv: false },
		]);
		expect(envVarStates("codex", [], {})).toEqual([
			{ name: "CODEX_API_KEY", state: "unset", inEnv: false },
			{ name: "OPENAI_API_KEY", state: "unset", inEnv: false },
		]);
	});

	it("marks a stored key inEnv only while the host has it too (#911)", () => {
		const of = (host: NodeJS.ProcessEnv) =>
			envVarStates("codex", ["OPENAI_API_KEY"], host).find((v) => v.name === "OPENAI_API_KEY")?.inEnv;
		expect(of({ OPENAI_API_KEY: "b" })).toBe(true);
		expect(of({})).toBe(false);
		// A stored name the agent doesn't take from the host overrides nothing.
		expect(envVarStates("codex", ["ZED"], { ZED: "z" }).find((v) => v.name === "ZED")?.inEnv).toBe(false);
	});

	it("never reads a host name the agent doesn't take as From environment", () => {
		expect(envVarStates("codex", [], { ANTHROPIC_API_KEY: "x" }).map((v) => v.name)).not.toContain("ANTHROPIC_API_KEY");
	});
});

describe("HarnessService agent runtime settings (#907)", () => {
	const originalPath = process.env.PATH;
	const originalBase = process.env.ANTHROPIC_BASE_URL;
	let store: Record<string, { key: string; value: string; type: string }>;
	const credentials = {
		encryptToBase64: (v: unknown) => `enc:${Buffer.from(JSON.stringify(v)).toString("base64")}`,
		decryptFromBase64: (c: string) => JSON.parse(Buffer.from(c.slice(4), "base64").toString()),
	};
	type Row = { value: string; type: string };

	function runtimeService(
		check = vi.fn(async () => ({})),
		/** Holds a read after it has taken its row, as a slow database answer does. */
		hold?: (key: string) => Promise<void> | undefined,
	) {
		const models = new HarnessModelsService();
		const forget = vi.spyOn(models, "forget");
		const prisma = {
			agentInstance: { findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn().mockResolvedValue(null) },
			setting: {
				findUnique: vi.fn(async ({ where }: { where: { key: string } }) => {
					const row = store[where.key] ?? null;
					await hold?.(where.key);
					return row;
				}),
				upsert: vi.fn(async ({ where, create, update }: { where: { key: string }; create: Row; update: Row }) => {
					const prev = store[where.key];
					store[where.key] = prev ? { ...prev, ...update } : { ...create, key: where.key };
				}),
			},
			// Rolls the store back when the callback throws, as a real transaction would.
			$transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
				const before = { ...store };
				try {
					return await fn(prisma);
				} catch (err) {
					store = before;
					throw err;
				}
			}),
		};
		const svc = new HarnessService(
			prisma as unknown as PrismaService,
			models,
			{ check } as unknown as HarnessProbeService,
			credentials as never,
		);
		return { svc, models, forget, check, prisma };
	}

	beforeEach(() => {
		store = {};
		process.env.PATH = EMPTY_PATH;
		delete process.env.ANTHROPIC_BASE_URL;
		delete process.env.PRISMALENS_HARNESS;
	});
	afterAll(() => {
		process.env.PATH = originalPath;
		if (originalBase === undefined) delete process.env.ANTHROPIC_BASE_URL;
		else process.env.ANTHROPIC_BASE_URL = originalBase;
	});

	it("round-trips every new field, and reads env names but never values", async () => {
		const { svc } = runtimeService();
		const bin = join(pathWith("claude"), "claude");
		const dir = mkdtempSync(join(tmpdir(), "claude-work-"));
		const node = join(pathWith("node-agent"), "node-agent");
		const saved = await svc.updateSettings({
			hiddenModels: { "claude-code": ["opus"] },
			modelOrder: { "claude-code": ["sonnet", "opus"] },
			binaryPaths: { "claude-code": bin },
			configDirs: { "claude-code": dir },
			localAgent: { command: node, args: ["--acp"] },
			env: { "claude-code": { ANTHROPIC_BASE_URL: "https://b.example" } },
		});
		expect(saved).toMatchObject({
			hiddenModels: { "claude-code": ["opus"] },
			modelOrder: { "claude-code": ["sonnet", "opus"] },
			binaryPaths: { "claude-code": bin },
			configDirs: { "claude-code": dir },
			localAgent: { command: node, args: ["--acp"] },
			envNames: { "claude-code": ["ANTHROPIC_BASE_URL"] },
		});
		expect(JSON.stringify(await svc.getSettings())).not.toContain("b.example");
		expect(store.HARNESS_ENV?.type).toBe("encrypted");
		expect(store.HARNESS_ENV?.value).not.toContain("b.example");
		expect(store.HARNESS_ENV?.value).toContain("enc:");

		const { svc: failing } = runtimeService();
		const write = failing["prisma"].setting.upsert as ReturnType<typeof vi.fn>;
		write.mockImplementation(async ({ where }: { where: { key: string } }) => {
			if (where.key === "HARNESS") throw new Error("disk full");
			store[where.key] = { key: where.key, value: "partial", type: "encrypted" };
		});
		const envBefore = store.HARNESS_ENV;
		await expect(
			failing.updateSettings({ models: { "claude-code": "opus" }, env: { "claude-code": { ANTHROPIC_MODEL: "x" } } }),
		).rejects.toThrow("disk full");
		expect(store.HARNESS_ENV).toEqual(envBefore);

		const cleared = await svc.updateSettings({
			hiddenModels: { "claude-code": null },
			binaryPaths: { "claude-code": null },
			localAgent: null,
			env: { "claude-code": { ANTHROPIC_BASE_URL: null } },
		});
		expect(cleared.hiddenModels).toBeUndefined();
		expect(cleared.binaryPaths).toBeUndefined();
		expect(cleared.localAgent).toBeUndefined();
		expect(cleared.envNames).toBeUndefined();
	});

	const refusals: [string, Record<string, unknown>, string, string, boolean][] = [
		["a paired device", { binaryPaths: { codex: "/usr/bin/codex" } }, "FORBIDDEN", "Only the owner can change what an agent runs.", false],
		["strict mode from a paired device", { strictEnv: false }, "FORBIDDEN", "Only the owner can change what an agent runs.", false],
		["resume after a restart from a paired device", { resumeAfterRestart: false }, "FORBIDDEN", "Only the owner can change what an agent runs.", false],
		["useDefaults from a paired device", { useDefaults: { delegate: { harness: "codex", model: "gpt-5" } } }, "FORBIDDEN", "Only the owner can change what an agent runs.", false],
		["a relative path", { binaryPaths: { codex: "bin/codex" } }, "BAD_REQUEST", "Use a full path, like /usr/local/bin/claude.", true],
		["a bare name not on PATH", { localAgent: { command: "nowhere-on-path", args: [] } }, "BAD_REQUEST", "Use a full path, like /usr/local/bin/claude.", true],
		["a config dir on an agent with none", { configDirs: { opencode: "/tmp" } }, "BAD_REQUEST", "OpenCode has no config directory setting.", true],
		["a name PrismaLens sets", { env: { "claude-code": { CLAUDE_CODE_EXECUTABLE: "x" } } }, "BAD_REQUEST", "Claude Code runs get CLAUDE_CODE_EXECUTABLE from PrismaLens; it can't be set here.", true],
		["a PRISMALENS_ name", { env: { codex: { PRISMALENS_SECRET: "x" } } }, "BAD_REQUEST", "Codex runs get PRISMALENS_SECRET from PrismaLens; it can't be set here.", true],
		["the config-dir key", { env: { "claude-code": { CLAUDE_CONFIG_DIR: "/x" } } }, "BAD_REQUEST", "Set CLAUDE_CONFIG_DIR with Config directory above.", true],
		["a plain-http gateway", { env: { "claude-code": { ANTHROPIC_BASE_URL: "http://gw.example" } } }, "BAD_REQUEST", "ANTHROPIC_BASE_URL must be https unless it points at this machine: http://gw.example", true],
	];
	it.each(refusals)("refuses %s", async (_, patch, code, message, host) => {
		const { svc } = runtimeService();
		await expect(svc.updateSettings(patch, { host })).rejects.toMatchObject({ code, message });
		expect(store.HARNESS_ENV).toBeUndefined();
	});

	it("restores a removed local agent whose program is gone, though a save of it is refused", async () => {
		const { svc } = runtimeService();
		const dir = pathWith("my-agent");
		const localAgent = { command: join(dir, "my-agent"), args: ["--acp"] };
		await svc.updateSettings({ localAgent });
		const removed = await svc.updateSettings({ localAgent: null });
		expect(removed.localAgent).toBeUndefined();
		rmSync(dir, { recursive: true, force: true });
		await expect(svc.updateSettings({ localAgent })).rejects.toMatchObject({ message: `No program at ${localAgent.command}.` });

		const restored = await svc.restoreLocalAgent(removed.undo as string);

		expect(restored.localAgent).toEqual(localAgent);
		expect((await svc.getSettings()).localAgent).toEqual(localAgent);
		await expect(svc.restoreLocalAgent(removed.undo as string)).rejects.toMatchObject({
			code: "UNDO_ENDED",
			status: 409,
			message: "It was removed too long ago to undo. Add it again.",
		});
	});

	it("refuses to restore a local agent over one set up since, and restores once that one is removed", async () => {
		const { svc } = runtimeService();
		const localAgent = { command: join(pathWith("old-agent"), "old-agent"), args: [] };
		const newer = { command: join(pathWith("new-agent"), "new-agent"), args: [] };
		await svc.updateSettings({ localAgent });
		const { undo } = await svc.updateSettings({ localAgent: null });
		await svc.updateSettings({ localAgent: newer });

		await expect(svc.restoreLocalAgent(undo as string)).rejects.toMatchObject({
			code: "CONFLICT",
			message: "A local agent was set up since. Remove it first.",
		});
		expect((await svc.getSettings()).localAgent).toEqual(newer);

		await svc.updateSettings({ localAgent: null });
		expect((await svc.restoreLocalAgent(undo as string)).localAgent).toEqual(localAgent);
	});

	it("offers no undo for a save that removed no local agent", async () => {
		const { svc } = runtimeService();
		expect((await svc.updateSettings({ localAgent: null })).undo).toBeUndefined();
		expect((await svc.updateSettings({ strictEnv: true })).undo).toBeUndefined();
	});

	it("refuses a missing program and a missing folder by path", async () => {
		const { svc } = runtimeService();
		const gone = join(mkdtempSync(join(tmpdir(), "gone-")), "claude");
		await expect(svc.updateSettings({ binaryPaths: { "claude-code": gone } })).rejects.toMatchObject({
			message: `No program at ${gone}.`,
		});
		await expect(svc.updateSettings({ configDirs: { codex: gone } })).rejects.toMatchObject({
			message: `No folder at ${gone}.`,
		});
	});

	it("refuses an empty value, which would override the host's (#911)", async () => {
		const { svc } = runtimeService();
		await expect(svc.updateSettings({ env: { codex: { OPENAI_API_KEY: "" } } })).rejects.toMatchObject({
			message: "OPENAI_API_KEY needs a value. Remove clears it.",
		});
	});

	it("takes a 51st variable", async () => {
		const { svc } = runtimeService();
		const rows = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`V${i}`, "x"]));
		const saved = await svc.updateSettings({ env: { codex: rows } });
		const stored = saved.envNames?.codex;
		expect(stored).toEqual(Object.keys(rows).sort());
	});

	it("holds the config folder and Environment rows; the host's own env reaches the run through the floor (#916)", async () => {
		process.env.ANTHROPIC_BASE_URL = "https://a.example";
		const { svc } = runtimeService();
		const dir = mkdtempSync(join(tmpdir(), "claude-work-"));
		expect((await svc.runtimeFor("claude-code")).env.ANTHROPIC_BASE_URL).toBeUndefined();
		expect((await svc.runtimeFor("claude-code")).note).toBeNull();
		await svc.updateSettings({
			configDirs: { "claude-code": dir },
			env: { "claude-code": { ANTHROPIC_BASE_URL: "https://b.example" } },
		});
		const runtime = await svc.runtimeFor("claude-code");
		expect(runtime.env).toMatchObject({ ANTHROPIC_BASE_URL: "https://b.example", CLAUDE_CONFIG_DIR: dir });
		expect(runtime.note).toEqual({ binaryPath: null, configDir: dir, envNames: ["ANTHROPIC_BASE_URL"], args: [] });
		expect((await svc.runtimeFor("codex")).env.ANTHROPIC_BASE_URL).toBeUndefined();
	});

	it("counts every telemetry source token among its own secrets (#817)", () => {
		expect(PRISMALENS_OWN_SECRETS.names).toEqual(
			expect.arrayContaining(["PROMETHEUS_TOKEN", "ALERTMANAGER_TOKEN", "LOKI_TOKEN"]),
		);
	});

	it("resume after a restart is on by default, stored only when turned off (#981)", async () => {
		const { svc } = runtimeService();
		expect(await svc.resumeAfterRestart()).toBe(true);
		await svc.updateSettings({ resumeAfterRestart: false });
		expect(JSON.parse(store.HARNESS?.value ?? "{}").resumeAfterRestart).toBe(false);
		expect(await svc.resumeAfterRestart()).toBe(false);
		await svc.updateSettings({ strictEnv: true });
		expect(await svc.resumeAfterRestart()).toBe(false);
		await svc.updateSettings({ resumeAfterRestart: true });
		expect(JSON.parse(store.HARNESS?.value ?? "{}").resumeAfterRestart).toBeUndefined();
		expect(await svc.resumeAfterRestart()).toBe(true);
	});

	it("stores runs-at-once, merges a per-agent cap, and null resets the total or removes one agent", async () => {
		const { svc } = runtimeService();
		expect((await svc.getSettings()).concurrency).toBeUndefined();
		const saved = await svc.updateSettings({
			concurrency: { total: 8, perAgent: { "claude-code": 2 } },
		});
		expect(saved.concurrency).toEqual({ total: 8, perAgent: { "claude-code": 2 } });
		expect((await svc.getSettings()).concurrency).toEqual({ total: 8, perAgent: { "claude-code": 2 } });
		const merged = await svc.updateSettings({ concurrency: { perAgent: { codex: 3 } } });
		expect(merged.concurrency).toEqual({
			total: 8,
			perAgent: { "claude-code": 2, codex: 3 },
		});
		const dropped = await svc.updateSettings({
			concurrency: { perAgent: { "claude-code": null } },
		});
		expect(dropped.concurrency).toEqual({ total: 8, perAgent: { codex: 3 } });
		const reset = await svc.updateSettings({ concurrency: { total: null } });
		expect(reset.concurrency).toEqual({ perAgent: { codex: 3 } });
		expect((await svc.getSettings()).concurrency).toEqual({ perAgent: { codex: 3 } });
	});

	it("the session rows keep their defaults unstored, persist a change, and survive other patches (#1024)", async () => {
		const { svc } = runtimeService();
		const stored = () => JSON.parse(store.HARNESS?.value ?? "{}");
		await svc.updateSettings({ strictEnv: true });
		expect(stored()).not.toHaveProperty("coldResume");
		expect(stored()).not.toHaveProperty("resumeAfterLimit");
		await svc.updateSettings({ coldResume: "compact", coldResumeTokens: 80_000, resumeAfterLimit: false, compactIdle: true });
		expect(await svc.getSettings()).toMatchObject({
			coldResume: "compact",
			coldResumeTokens: 80_000,
			resumeAfterLimit: false,
			compactIdle: true,
		});
		await svc.updateSettings({ strictEnv: false });
		expect(stored()).toMatchObject({ coldResume: "compact", coldResumeTokens: 80_000, resumeAfterLimit: false, compactIdle: true });
		await svc.updateSettings({ coldResume: "ask", coldResumeTokens: 50_000, resumeAfterLimit: true, compactIdle: false });
		for (const key of ["coldResume", "coldResumeTokens", "resumeAfterLimit", "compactIdle"])
			expect(stored()).not.toHaveProperty(key);
	});

	it("strict mode is off by default, saved with the other settings, and gives every agent the allowlist floor (#817)", async () => {
		const { svc } = runtimeService();
		expect((await svc.getSettings()).strictEnv).toBeUndefined();
		expect((await svc.runtimeFor("codex")).policy?.floor).toMatchObject({ mode: "inherit-minus-own-secrets" });
		await svc.updateSettings({ strictEnv: true });
		expect(JSON.parse(store.HARNESS?.value ?? "{}").strictEnv).toBe(true);
		expect((await svc.getSettings()).strictEnv).toBe(true);
		expect((await svc.runtimeFor("codex")).policy?.floor).toEqual({ mode: "allowlist" });
		await svc.updateSettings({ strictEnv: false });
		expect((await svc.getSettings()).strictEnv).toBeUndefined();
	});

	it("an unsafe host gateway fails only that agent, and a saved https one fixes it (#911)", async () => {
		process.env.ANTHROPIC_BASE_URL = "http://gateway.example";
		const { svc } = runtimeService();
		const ids = (await svc.getStatus()).harnesses.map((h) => h.id);
		expect(ids).toEqual(expect.arrayContaining(["claude-code", "codex"]));
		await expect(svc.runtimeFor("claude-code")).rejects.toThrow(
			new Error(
				"ANTHROPIC_BASE_URL must be https unless it points at this machine: http://gateway.example",
			),
		);
		expect((await svc.runtimeFor("codex")).env).toEqual({});
		await svc.updateSettings({ env: { "claude-code": { ANTHROPIC_BASE_URL: "https://ok.example" } } });
		expect((await svc.runtimeFor("claude-code")).env.ANTHROPIC_BASE_URL).toBe("https://ok.example");
	});

	it("names each variable Not set, From environment or Key set; a saved value wins over the host's", async () => {
		process.env.ANTHROPIC_BASE_URL = "https://host.example";
		const { svc } = runtimeService();
		const varsOf = async () => (await svc.getStatus()).harnesses.find((h) => h.id === "claude-code")?.envVars ?? [];
		const before = await varsOf();
		expect(before).toContainEqual({ name: "ANTHROPIC_BASE_URL", state: "env", inEnv: false });
		expect(before).toContainEqual({ name: "ANTHROPIC_AUTH_TOKEN", state: "unset", inEnv: false });

		await svc.updateSettings({
			env: { "claude-code": { ANTHROPIC_BASE_URL: "https://mine.example", MY_EXTRA: "x" } },
		});
		const vars = await varsOf();
		expect(vars).toContainEqual({ name: "ANTHROPIC_BASE_URL", state: "set", inEnv: true });
		expect(vars).toContainEqual({ name: "MY_EXTRA", state: "set", inEnv: false });
		const status = JSON.stringify(await svc.getStatus());
		expect(status).not.toContain("mine.example");
		expect(status).not.toContain("host.example");
		expect((await svc.runtimeFor("claude-code")).env.ANTHROPIC_BASE_URL).toBe("https://mine.example");
	});

	it("an isolated Claude Code instance reports the host's ANTHROPIC_MODEL as envModel, the external one its stored override", async () => {
		const hostModel = "host-model-B";
		const storedModel = "stored-model-C";
		const claudeInstanceId = "cbbbbbbbbbbbbbbbbbbbbbbbb";
		const originalModel = process.env.ANTHROPIC_MODEL;
		process.env.ANTHROPIC_MODEL = hostModel;
		process.env.PATH = pathWith("claude-agent-acp", "claude");
		const { svc, models, prisma } = runtimeService();
		models.rememberCheck("claude-code", { outcome: "answers-acp", detail: "answers ACP", servedModel: null, effort: null, images: false });
		models.rememberCheck(claudeInstanceId, { outcome: "answers-acp", detail: "answers ACP", servedModel: null, effort: null, images: false });
		prisma.agentInstance.findMany.mockResolvedValue([
			{ id: claudeInstanceId, harness: "claude-code", label: "Isolated Claude", createdAt: new Date("2026-01-01T00:00:00Z") },
		] as never);
		try {
			await svc.updateSettings({ env: { "claude-code": { ANTHROPIC_MODEL: storedModel } } });

			const status = HarnessesResponseSchema.parse(await svc.getStatus());
			const external = status.harnesses.find((h) => h.id === "claude-code");
			const isolated = status.instances.find((i) => i.id === claudeInstanceId);

			expect(external?.envModel).toEqual({ key: "ANTHROPIC_MODEL", model: storedModel });
			expect(isolated).toHaveProperty("envModel", { key: "ANTHROPIC_MODEL", model: hostModel });
		} finally {
			if (originalModel === undefined) delete process.env.ANTHROPIC_MODEL;
			else process.env.ANTHROPIC_MODEL = originalModel;
		}
	});

	it("forgets the agent's check after a runtime save, then checks it isolated with the new runtime", async () => {
		process.env.PATH = pathWith("codex");
		const fixture = runtimeService();
		const { svc, models, forget, prisma } = fixture;
		prisma.agentInstance.findMany.mockResolvedValue([isolatedRow] as never);
		prisma.agentInstance.findUnique.mockResolvedValue(isolatedRow as never);
		fixture.check.mockImplementation(publishingProbe(models, "sk-1") as never);
		models.rememberCheck("codex", { outcome: "answers-acp", detail: "old answer", servedModel: null, effort: null, images: false });
		await svc.updateSettings({ env: { codex: { OPENAI_API_KEY: "sk-1" } } });
		expect((await svc.runtimeFor("codex")).env.OPENAI_API_KEY).toBe("sk-1");
		expect(forget).toHaveBeenCalledWith("codex");
		await vi.waitFor(async () => expect((await instanceChecks(svc)).external).toBe("external answer"));
		await svc.backgroundCheck("codex", isolatedId);
		expect(await instanceChecks(svc)).toEqual({ external: "external answer", isolated: "isolated answer" });
		await svc.updateSettings({ hiddenModels: { codex: ["gpt-5"] } });
		expect(forget).toHaveBeenCalledTimes(1);
	});

	it("marks runnable only what starts and whose last check answered", async () => {
		process.env.PATH = pathWith("opencode", "copilot");
		const { svc, models } = runtimeService();
		models.rememberCheck("copilot", { outcome: "sign-in-needed", detail: "sign in needed", servedModel: null, effort: null, images: false });
		const rows = Object.fromEntries((await svc.getStatus()).harnesses.map((h) => [h.id, h.runnable]));
		expect(rows).toMatchObject({ opencode: true, copilot: false, codex: false, local: false });
	});

	it("auto never picks an agent whose check failed; a pin to it still holds", async () => {
		process.env.PATH = pathWith("opencode", "copilot");
		const { svc, models } = runtimeService();
		models.rememberCheck("opencode", { outcome: "failed-to-start", detail: "failed to start", servedModel: null, effort: null, images: false });
		expect(await svc.resolveSelection()).toMatchObject({ runnable: true, harness: "copilot" });
		await svc.updateSettings({ harness: "opencode" });
		expect(await svc.resolveSelection()).toMatchObject({ runnable: true, harness: "opencode" });
	});

	it("a binary path that stops existing reads as not on this machine", async () => {
		const { svc } = runtimeService();
		const own = join(mkdtempSync(join(tmpdir(), "codex-own-")), "codex");
		writeFileSync(own, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
		await svc.updateSettings({ binaryPaths: { codex: own } });
		rmSync(own);
		expect(await svc.resolveSelection({ harness: "codex" })).toMatchObject({
			runnable: false,
			reason: expect.stringContaining("Codex is not on this machine"),
		});
	});

	it("saves the delegate model and clears it on reset", async () => {
		const { svc } = runtimeService();
		await svc.updateSettings({
			useDefaults: {
				delegate: { harness: "codex", model: "gpt-5" },
			},
		});

		const settings = await svc.getSettings();
		expect(settings.useDefaults).toEqual({
			delegate: { harness: "codex", model: "gpt-5" },
		});

		const mockPrisma = {
			setting: {
				findUnique: vi.fn(async () => ({
					key: "HARNESS",
					value: store.HARNESS?.value ?? "{}",
				})),
			},
		};
		const delegateDefault = await storedUseDefault(mockPrisma as never, "delegate");
		expect(delegateDefault).toEqual({ harness: "codex", model: "gpt-5" });

		await svc.updateSettings({
			useDefaults: {
				delegate: null,
			},
		});

		const afterClear = await svc.getSettings();
		expect(afterClear.useDefaults).toBeUndefined();

		const delegateAfterClear = await storedUseDefault(
			{
				setting: {
					findUnique: vi.fn(async () => ({
						key: "HARNESS",
						value: store.HARNESS?.value ?? "{}",
					})),
				},
			} as never,
			"delegate",
		);
		expect(delegateAfterClear).toBeUndefined();
	});

	it("threadTitles patch round-trips through updateSettings/getSettings, null clears it, and junk stored JSON reads as no block", async () => {
		const { svc } = runtimeService();
		await svc.updateSettings({
			threadTitles: {
				enabled: true,
				maxLength: 60,
				style: "verb-first",
				models: { "claude-code": "claude-3-5-haiku-20241022" },
			},
		});

		const settings = await svc.getSettings();
		expect(settings.threadTitles).toEqual({
			enabled: true,
			maxLength: 60,
			style: "verb-first",
			models: { "claude-code": "claude-3-5-haiku-20241022" },
		});

		await svc.updateSettings({
			threadTitles: null,
		});

		const afterClear = await svc.getSettings();
		expect(afterClear.threadTitles).toBeUndefined();

		store.HARNESS = {
			key: "HARNESS",
			value: JSON.stringify({ harness: "auto", threadTitles: "junk-value" }),
			type: "json",
		};
		const afterJunk = await svc.getSettings();
		expect(afterJunk.threadTitles).toBeUndefined();
	});

	it("resolveSelection refuses an off agent unless PRISMALENS_HARNESS names it (#1171)", async () => {
		const { svc } = runtimeService();
		store.HARNESS = {
			key: "HARNESS",
			value: JSON.stringify({ harness: "codex", off: ["codex"] }),
			type: "json",
		};
		const pinnedRes = await svc.resolveSelection();
		expect(pinnedRes).toEqual({
			runnable: false,
			failure: "agent-off",
			reason: "Codex is off. Turn it on in Settings → Agents.",
			harness: "codex",
			pinnedBy: "settings",
		});

		store.HARNESS = {
			key: "HARNESS",
			value: JSON.stringify({ harness: "auto", off: ["codex"] }),
			type: "json",
		};
		const requestedRes = await svc.resolveSelection({ harness: "codex" });
		expect(requestedRes).toEqual({
			runnable: false,
			failure: "agent-off",
			reason: "Codex is off. Turn it on in Settings → Agents.",
			harness: "codex",
		});

		process.env.PRISMALENS_HARNESS = "codex";
		process.env.PATH = pathWith("codex");
		const envRes = await svc.resolveSelection();
		expect(envRes.runnable).toBe(true);
		if (envRes.runnable) {
			expect(envRes.harness).toBe("codex");
		}
	});

	it("updateSettings off:true resets stored harness to auto, and off:false triggers an isolated check (#1171)", async () => {
		process.env.PATH = pathWith("codex");
		const fixture = runtimeService();
		const { svc, models, prisma } = fixture;
		prisma.agentInstance.findMany.mockResolvedValue([isolatedRow] as never);
		prisma.agentInstance.findUnique.mockResolvedValue(isolatedRow as never);
		fixture.check.mockImplementation(publishingProbe(models) as never);
		await svc.updateSettings({ harness: "codex" });
		expect((await svc.getSettings()).harness).toBe("codex");

		const updated = await svc.updateSettings({ off: { codex: true } });
		expect(updated.harness).toBe("auto");
		expect(updated.off).toEqual(["codex"]);

		await svc.updateSettings({ off: { codex: false } });
		await vi.waitFor(async () => expect((await instanceChecks(svc)).external).toBe("external answer"));
		await svc.backgroundCheck("codex", isolatedId);
		expect(await instanceChecks(svc)).toEqual({ external: "external answer", isolated: "isolated answer" });
	});

	it("ensureReady refuses an off agent unless env names it (#1171)", async () => {
		const { svc, models } = runtimeService();
		models.rememberCheck("codex", {
			outcome: "answers-acp",
			detail: "answers ACP",
			effort: null,
			servedModel: null,
			images: false,
		});
		await svc.updateSettings({ off: { codex: true } });
		const res = await svc.ensureReady("codex");
		expect(res).toEqual({
			ready: false,
			reason: "Codex is off. Turn it on in Settings → Agents.",
		});

		process.env.PRISMALENS_HARNESS = "codex";
		process.env.PATH = pathWith("codex");
		const withEnv = await svc.ensureReady("codex");
		expect(withEnv.ready).toBe(true);
	});

	it("ensureReady does not report ready for an agent turned off while its probe ran, unless env names it (#1171)", async () => {
		const answer = {
			outcome: "answers-acp" as const,
			detail: "answers ACP",
			effort: null,
			servedModel: null,
			images: false,
		};
		const gate = () => {
			let release!: () => void;
			const held = new Promise<void>((r) => {
				release = r;
			});
			return { held, release };
		};
		const turnedOffDuring = async (pinned: boolean) => {
			// Each case starts with Codex on, so the pinned case also sees it turned off mid-probe.
			store = {};
			const { held, release } = gate();
			// biome-ignore lint/style/useConst: the check closes over the service made below
			let models!: HarnessModelsService;
			const check = vi.fn(async () => {
				await held;
				models.rememberCheck("codex", answer);
				return {};
			});
			const made = runtimeService(check);
			models = made.models;
			if (pinned) process.env.PRISMALENS_HARNESS = "codex";
			const ready = made.svc.ensureReady("codex");
			await vi.waitFor(() => expect(check).toHaveBeenCalled());
			expect((await made.svc.getSettings()).off ?? []).not.toContain("codex");
			await made.svc.updateSettings({ off: { codex: true } });
			expect((await made.svc.getSettings()).off).toContain("codex");
			release();
			return ready;
		};
		expect(await turnedOffDuring(false)).toEqual({
			ready: false,
			reason: "Codex is off. Turn it on in Settings → Agents.",
		});
		expect(await turnedOffDuring(true)).toEqual({ ready: true });
	});

	it("a settings read that finishes after a write cannot change the key a probe is compared with (#1171)", async () => {
		let release!: () => void;
		const held = new Promise<void>((r) => {
			release = r;
		});
		let first = true;
		const { svc } = runtimeService(undefined, (key) => {
			if (key !== "HARNESS_ENV" || !first) return undefined;
			first = false;
			return held;
		});
		const keyOf = () =>
			(svc as unknown as { runtimeKey: (id: string) => string }).runtimeKey("codex");
		// A read begun under the old state, still waiting on its database answer.
		const late = svc.getSettings();
		await svc.updateSettings({ strictEnv: true });
		const committed = keyOf();
		release();
		await late;
		expect(keyOf()).toBe(committed);
	});

	it("signIn is null when stored env names contain any loginEnvKey in any case (#1171)", async () => {
		const { svc } = runtimeService();
		for (const name of ["codex_home", "Codex_Home", "CODEX_HOME"]) {
			store.HARNESS_ENV = {
				key: "HARNESS_ENV",
				value: JSON.stringify({ codex: { [name]: "encrypted" } }),
				type: "encrypted",
			};
			const status = await svc.getStatus();
			const codex = status.harnesses.find((h) => h.id === "codex");
			expect(codex?.signIn).toBeNull();
		}
		delete store.HARNESS_ENV;
		const statusClean = await svc.getStatus();
		const codexClean = statusClean.harnesses.find((h) => h.id === "codex");
		expect(codexClean?.signIn).not.toBeNull();
	});

	it("getStatus reports added, off, runnable, and versionVsTested (#1171)", async () => {
		const { svc, models } = runtimeService();
		process.env.PATH = pathWith("claude");
		await svc.updateSettings({
			added: { opencode: true },
			off: { "claude-code": true },
		});
		models.rememberCheck("claude-code", {
			outcome: "answers-acp",
			detail: "answers ACP",
			version: "1.0.0",
			effort: null,
			servedModel: null,
			images: false,
		});

		const status = await svc.getStatus();
		const opencode = status.harnesses.find((h) => h.id === "opencode");
		expect(opencode?.added).toBe(true);
		expect(opencode?.off).toBe(false);

		const claude = status.harnesses.find((h) => h.id === "claude-code");
		expect(claude?.off).toBe(true);
		expect(claude?.runnable).toBe(false);
		expect(claude?.versionVsTested).not.toBeNull();
	});

	it("restore keeps an entry whose runtime key matches and drops one that differs (#1171)", async () => {
		const { svc, models } = runtimeService();
		const runtimeKey = svc["runtimeKey"]("claude-code");
		const snapshot = {
			v: 1,
			agents: {
				"claude-code": {
					check: {
						at: "2026-11-17T00:00:00.000Z",
						outcome: "answers-acp",
						detail: "answers ACP",
						version: "1.0.0",
						companionVersion: null,
						servedModel: null,
						modes: null,
						efforts: null,
						effort: null,
						images: false,
						sandbox: null,
						protocol: null,
						account: null,
						lastTry: null,
					},
					runtime: runtimeKey,
					offered: null,
				},
				codex: {
					check: {
						at: "2026-11-17T00:00:00.000Z",
						outcome: "answers-acp",
						detail: "answers ACP",
						version: "1.0.0",
						companionVersion: null,
						servedModel: null,
						modes: null,
						efforts: null,
						effort: null,
						images: false,
						sandbox: null,
						protocol: null,
						account: null,
						lastTry: null,
					},
					runtime: "different-stale-runtime-key",
					offered: null,
				},
			},
		};
		store.HARNESS_CHECKS = {
			key: "HARNESS_CHECKS",
			value: JSON.stringify(snapshot),
			type: "json",
		};
		await svc["restoreChecks"]();
		expect(models.checked("claude-code")?.detail).toBe("answers ACP");
		expect(models.checked("codex")).toBeNull();

		store.HARNESS_CHECKS = {
			key: "HARNESS_CHECKS",
			value: "{not-json",
			type: "json",
		};
		models.forget("claude-code");
		await expect(svc["restoreChecks"]()).resolves.toBeUndefined();
		expect(models.checked("claude-code")).toBeNull();
	});

	it("a stop waits for the checks being saved, and a check that ends after it is neither saved nor warned about", async () => {
		let probes = 0;
		const { svc, prisma } = runtimeService(
			vi.fn(async () => {
				if (++probes === 1) return {};
				throw new Error("the database is closed");
			}),
		);
		const warn = vi.spyOn(svc["logger"], "warn");
		const saved: string[] = [];
		let finish = () => {};
		prisma.setting.upsert.mockImplementation(async ({ where }: { where: { key: string } }) => {
			await new Promise<void>((done) => {
				finish = done;
			});
			saved.push(where.key);
		});
		const saving = svc["persistChecks"]();
		await vi.waitFor(() => expect(prisma.setting.upsert).toHaveBeenCalledTimes(1));

		let stopped = false;
		const stop = svc.onApplicationShutdown().then(() => {
			stopped = true;
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(stopped).toBe(false);
		finish();
		await Promise.all([saving, stop]);
		expect(saved).toEqual(["HARNESS_CHECKS"]);

		await svc["checkOnce"]("codex");
		await svc["checkOnce"]("codex");
		expect(probes).toBe(2);
		expect(prisma.setting.upsert).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls).toEqual([]);
	});

	describe("kept model options in HARNESS_CHECKS", () => {
		const check = {
			at: "2026-11-17T00:00:00.000Z",
			outcome: "answers-acp",
			detail: "answers ACP",
			version: "1.0.0",
			companionVersion: null,
			servedModel: null,
			modes: null,
			efforts: null,
			effort: null,
			images: false,
			sandbox: null,
			protocol: null,
			account: null,
			lastTry: null,
		};
		const entry = {
			options: [{ id: "fast", name: "Fast", type: "boolean", value: true }],
			at: "2026-11-17T00:00:00.000Z",
			version: "1.0.0",
			companionVersion: null,
			confirmed: true,
		};
		const seed = (snapshot: object) => {
			store.HARNESS_CHECKS = { key: "HARNESS_CHECKS", value: JSON.stringify({ v: 1, ...snapshot }), type: "json" };
		};

		it("loads a snapshot saved before model options, keeping its check without a warning", async () => {
			const { svc, models } = runtimeService();
			const warn = vi.spyOn(svc["logger"], "warn");
			seed({ agents: { codex: { check, runtime: svc["runtimeKey"]("codex"), offered: null } } });
			await svc["restoreChecks"]();
			expect(models.checked("codex")?.detail).toBe("answers ACP");
			expect(warn.mock.calls).toEqual([]);
		});

		it.each([
			["matches", true],
			["differs", false],
		])("restores options whose check's runtime %s as confirmed %s", async (match, confirmed) => {
			const { svc, models } = runtimeService();
			const runtime = match === "matches" ? svc["runtimeKey"]("codex") : "stale-runtime-key";
			seed({ agents: { codex: { check, runtime, offered: null } }, modelOptions: { codex: { "m-a": entry } } });
			await svc["restoreChecks"]();
			expect(models.modelOptions("codex", "m-a")).toEqual({ ...entry, confirmed });
		});

		it("drops the options of a login that no longer exists", async () => {
			const { svc, models } = runtimeService();
			seed({
				agents: { codex: { check, runtime: svc["runtimeKey"]("codex"), offered: null } },
				modelOptions: { codex: { "m-a": entry }, [isolatedId]: { "m-a": entry } },
			});
			await svc["restoreChecks"]();
			expect(models.modelOptions("codex", "m-a")).toEqual(entry);
			expect(models.modelOptions(isolatedId, "m-a")).toBeNull();
		});

		it("unconfirms an agent's options, deleting none, when Settings change what it runs", async () => {
			const { svc, models } = runtimeService();
			seed({
				agents: { codex: { check, runtime: svc["runtimeKey"]("codex"), offered: null } },
				modelOptions: { codex: { "m-a": entry, "m-b": entry } },
			});
			await svc["restoreChecks"]();
			expect(models.modelOptions("codex", "m-a")).toEqual(entry);
			await svc.updateSettings({ env: { codex: { OPENAI_API_KEY: "sk-1" } } });
			expect(models.modelOptions("codex", "m-a")).toEqual({ ...entry, confirmed: false });
			expect(models.modelOptions("codex", "m-b")).toEqual({ ...entry, confirmed: false });
		});
	});
});

describe("HarnessService provider sign-in (multi-provider agents)", () => {
	const answered = (providers: string[] | null) =>
		({
			outcome: "answers-acp",
			detail: "answers ACP",
			servedModel: "google/gemini-4-neon",
			effort: null,
			images: false,
			providers,
		}) as const;

	function seeded(
		providers: string[] | null,
		listed = [
			{ id: "google/gemini-4-neon", name: "Gemini 4 Neon" },
			{ id: "opencode/beam-free", name: "Beam Free" },
		],
	) {
		const models = new HarnessModelsService();
		models.remember("opencode", listed);
		models.rememberCheck("opencode", answered(providers));
		models.rememberCheck("codex", {
			outcome: "answers-acp",
			detail: "answers ACP",
			servedModel: null,
			effort: null,
			images: false,
		});
		const svc = new HarnessService(
			mockPrismaService as unknown as PrismaService,
			models,
			{ check: vi.fn() } as unknown as HarnessProbeService,
		);
		return svc;
	}

	beforeEach(() => {
		mockPrismaService.setting.findUnique.mockResolvedValue(null);
	});

	it("starts a run on a model whose provider the agent lists no login for, warning and naming the provider", async () => {
		expect(
			await seeded(["Ollama Cloud"]).ensureReady("opencode", "google/gemini-4-neon"),
		).toEqual({
			ready: true,
			warning:
				"OpenCode is not signed in to Google. Sign in with its own CLI, then retry.",
		});
	});

	it("lets the run start when the agent lists the provider, or when it could not read its logins", async () => {
		expect(
			await seeded(["Google"]).ensureReady("opencode", "google/gemini-4-neon"),
		).toEqual({ ready: true });
		expect(
			await seeded(null).ensureReady("opencode", "google/gemini-4-neon"),
		).toEqual({ ready: true });
	});

	it("judges a null model as the agent's own default and an absent one as the model saved in Settings", async () => {
		mockPrismaService.setting.findUnique.mockResolvedValue(
			settingRow({ models: { opencode: "anthropic/claude-5" } }),
		);
		const svc = seeded(["Google"]);
		expect(await svc.ensureReady("opencode", null)).toEqual({ ready: true });
		expect(await svc.ensureReady("opencode")).toEqual({
			ready: true,
			warning:
				"OpenCode is not signed in to Anthropic. Sign in with its own CLI, then retry.",
		});
	});

	it("reports the chosen model's login as the agent's providerSignIn in the status", async () => {
		const original = process.env.PATH;
		process.env.PATH = pathWith("opencode", "codex-acp", "codex");
		const status = async (providers: string[] | null) =>
			Object.fromEntries(
				(await seeded(providers).getStatus()).harnesses
					.filter((h) => h.id === "opencode" || h.id === "codex")
					.map((h) => [h.id, h.providerSignIn]),
			);
		try {
			expect(await status([])).toEqual({
				codex: "na",
				opencode: "signed-in",
			});
			expect(await status(["Google"])).toEqual({
				codex: "na",
				opencode: "signed-in",
			});
			expect(await status(null)).toEqual({ codex: "na", opencode: "unchecked" });
		} finally {
			process.env.PATH = original;
		}
	});

	it("takes a listed model that needs no login or whose provider is signed in when its own default is not one", () => {
		expect(seeded(["Ollama Cloud"]).runModelOf("opencode")).toBe(
			"opencode/beam-free",
		);
		expect(seeded([]).runModelOf("opencode")).toBe("opencode/beam-free");
		expect(seeded([]).runModelOverride("opencode")).toBe("opencode/beam-free");
		expect(seeded(["Google"]).runModelOverride("opencode")).toBeNull();
		expect(seeded([]).runModelOverride("codex")).toBeNull();
		expect(seeded(["Google"]).runModelOf("opencode")).toBe(
			"google/gemini-4-neon",
		);
	});

	it("overrides the model from the named instance's own check, not the external login's", () => {
		const listed = [
			{ id: "google/gemini-4-neon", name: "Gemini 4 Neon" },
			{ id: "opencode/beam-free", name: "Beam Free" },
		];
		const models = new HarnessModelsService();
		models.remember("opencode", listed);
		models.rememberCheck("opencode", answered(["Google"]));
		models.remember(isolatedId, listed);
		models.rememberCheck(isolatedId, answered([]));
		const svc = new HarnessService(mockPrismaService as unknown as PrismaService, models);

		expect(svc.runModelOverride("opencode")).toBeNull();
		expect(svc.runModelOverride("opencode", null)).toBeNull();
		expect(svc.runModelOverride("opencode", isolatedId)).toBe("opencode/beam-free");
	});

	it("auto skips an agent that holds no login for its model and picks one known to be signed in", async () => {
		const original = process.env.PATH;
		process.env.PATH = pathWith("opencode", "codex-acp", "codex");
		try {
			const onlyGoogle = [{ id: "google/gemini-4-neon", name: "Gemini 4 Neon" }];
			expect(await seeded([], onlyGoogle).resolveSelection()).toMatchObject({
				runnable: true,
				harness: "codex",
				auto: true,
			});
			expect(await seeded(["Google"]).resolveSelection()).toMatchObject({
				runnable: true,
				harness: "opencode",
				auto: true,
			});
		} finally {
			process.env.PATH = original;
		}
	});
});

describe("HarnessService auto order for a person-started run (#1215, #1239)", () => {
	const originalPath = process.env.PATH;
	const originalPin = process.env.PRISMALENS_HARNESS;
	const answers = { outcome: "answers-acp", detail: "answers ACP", servedModel: null, effort: null, images: false } as const;
	const GOOGLE = "google/gemini-4-neon";

	/** `bins` are on PATH; each id in `answered` has a remembered passing check, every other agent was never checked. */
	function world(bins: string[], answered: HarnessId[], opencode?: { providers: string[] | null; listed?: string[] }) {
		const companions: Record<string, string> = { "codex-acp": "codex", "claude-agent-acp": "claude" };
		process.env.PATH = pathWith(...bins, ...bins.flatMap((bin) => companions[bin] ?? []));
		const models = new HarnessModelsService();
		for (const id of answered) models.rememberCheck(id, answers);
		if (opencode) {
			models.remember(
				"opencode",
				(opencode.listed ?? [GOOGLE]).map((id) => ({ id, name: id })),
			);
			models.rememberCheck("opencode", { ...answers, servedModel: GOOGLE, providers: opencode.providers });
		}
		const probe = { check: vi.fn() };
		const svc = new HarnessService(mockPrismaService as unknown as PrismaService, models, probe as unknown as HarnessProbeService);
		return { svc, models, probe };
	}

	beforeEach(() => {
		vi.clearAllMocks();
		mockPrismaService.setting.findUnique.mockResolvedValue(null);
		mockPrismaService.setting.upsert.mockResolvedValue(undefined);
		delete process.env.PRISMALENS_HARNESS;
	});

	afterEach(() => {
		process.env.PATH = originalPath;
		if (originalPin === undefined) delete process.env.PRISMALENS_HARNESS;
		else process.env.PRISMALENS_HARNESS = originalPin;
	});

	it("never-checked OpenCode, first in order, loses to checked Claude Code and Codex (the reported bug)", async () => {
		const { svc } = world(["opencode", "claude-agent-acp", "codex-acp"], ["claude-code", "codex"]);
		expect(await svc.resolveSelection({}, { personStarted: true })).toEqual({
			runnable: true,
			harness: "claude-code",
			auto: true,
		});
	});

	it("an agent whose provider login was read ranks above one whose login is unread, which ranks above never-checked", async () => {
		const unread = world(["opencode", "codex-acp"], ["codex"], { providers: null });
		expect(await unread.svc.resolveSelection({}, { personStarted: true })).toEqual({
			runnable: true,
			harness: "codex",
			auto: true,
		});
		const unreadFirst = world(["opencode", "cursor-agent"], [], { providers: null });
		expect(await unreadFirst.svc.resolveSelection({}, { personStarted: true })).toEqual({
			runnable: true,
			harness: "opencode",
			auto: true,
		});
	});

	it("a signed-out agent is the last resort: it loses to a never-checked one, and starts alone with today's warning", async () => {
		const both = world(["opencode", "cursor-agent"], [], { providers: ["Ollama Cloud"] });
		expect(await both.svc.resolveSelection({}, { personStarted: true })).toEqual({
			runnable: true,
			harness: "cursor",
			auto: true,
		});
		const alone = world(["opencode"], [], { providers: ["Ollama Cloud"] });
		expect(await requireReadyHarness(alone.svc, {})).toEqual({ harness: "opencode" });
		expect(await alone.svc.ensureReady("opencode")).toEqual({
			ready: true,
			warning: "OpenCode is not signed in to Google. Sign in with its own CLI, then retry.",
		});
	});

	it("a run no person started keeps the first runnable agent whose login is known, a person-started one takes the checked Cursor", async () => {
		const { svc } = world(["opencode", "cursor-agent"], ["cursor"]);
		expect(await svc.resolveSelection()).toEqual({ runnable: true, harness: "opencode", auto: true });
		expect(await svc.resolveSelection({}, { personStarted: true })).toEqual({
			runnable: true,
			harness: "cursor",
			auto: true,
		});
	});

	it("a pin to a signed-out agent holds for a person-started run, from PRISMALENS_HARNESS and from Settings", async () => {
		const { svc } = world(["opencode", "codex-acp"], ["codex"], { providers: ["Ollama Cloud"] });
		process.env.PRISMALENS_HARNESS = "opencode";
		expect(await svc.resolveSelection({}, { personStarted: true })).toEqual({
			runnable: true,
			harness: "opencode",
			auto: false,
			pinnedBy: "env",
		});
		delete process.env.PRISMALENS_HARNESS;
		mockPrismaService.setting.findUnique.mockResolvedValue(settingRow({ harness: "opencode" }));
		expect(await svc.resolveSelection({}, { personStarted: true })).toEqual({
			runnable: true,
			harness: "opencode",
			auto: false,
			pinnedBy: "settings",
		});
	});

	it("the Home chip's selection ranks like a person-started run", async () => {
		const { svc } = world(["opencode", "claude-agent-acp"], ["claude-code"]);
		expect((await svc.getStatus()).selection).toEqual({
			runnable: true,
			harness: "claude-code",
			pinned: false,
			pinnedBy: null,
			blockedReason: null,
		});
	});

	describe("backgroundCheck", () => {
		it("checks an installed agent isolated, as a background pass does", async () => {
			const { svc, models, probe } = world(["codex-acp"], []);
			mockPrismaService.agentInstance.findMany.mockResolvedValue([isolatedRow] as never);
			mockPrismaService.agentInstance.findUnique.mockResolvedValue(isolatedRow as never);
			probe.check.mockImplementation(publishingProbe(models));
			try {
				await svc.backgroundCheck("codex");
				expect(await instanceChecks(svc)).toEqual({ external: "external answer", isolated: undefined });
				await svc.backgroundCheck("codex", isolatedId);
				expect(await instanceChecks(svc)).toEqual({ external: "external answer", isolated: "isolated answer" });
			} finally {
				mockPrismaService.agentInstance.findMany.mockResolvedValue([]);
				mockPrismaService.agentInstance.findUnique.mockResolvedValue(null);
			}
		});

		it("refuses an agent that is off, without checking it", async () => {
			const { svc, probe } = world(["codex-acp"], []);
			mockPrismaService.setting.findUnique.mockResolvedValue(settingRow({ harness: "auto", off: ["codex"] }));
			await expect(svc.backgroundCheck("codex")).rejects.toThrow(HarnessSettingsError);
			await expect(svc.backgroundCheck("codex")).rejects.toThrow(/Codex/);
			expect(probe.check).not.toHaveBeenCalled();
		});

		it("refuses an agent whose check has no isolation, without checking it", async () => {
			const { svc, probe } = world(["cursor-agent"], []);
			await expect(svc.backgroundCheck("cursor")).rejects.toThrow(HarnessSettingsError);
			await expect(svc.backgroundCheck("cursor")).rejects.toThrow(/Cursor/);
			expect(probe.check).not.toHaveBeenCalled();
		});

		it("turns a check that could not run isolated into the same refusal", async () => {
			const { svc, probe } = world(["codex-acp"], []);
			probe.check.mockRejectedValue(new CheckNotIsolatedError("codex", "Codex cannot be checked in isolation here"));
			await expect(svc.backgroundCheck("codex")).rejects.toBeInstanceOf(HarnessSettingsError);
		});
	});
});

describe("HarnessService managed agent launch", () => {
	const originalPath = process.env.PATH;
	const originalPin = process.env.PRISMALENS_HARNESS;
	let copies: LaunchCopies;
	let entry: string;

	beforeEach(() => {
		delete process.env.PRISMALENS_HARNESS;
		process.env.PATH = EMPTY_PATH;
		entry = join(pathWith("managed-opencode"), "managed-opencode");
		copies = { opencode: { version: "1.19.4", entry, pathDirs: [], args: [] } };
	});

	afterEach(() => {
		process.env.PATH = originalPath;
		if (originalPin !== undefined) process.env.PRISMALENS_HARNESS = originalPin;
	});

	function managedService(
		check = vi.fn(),
		compat: AgentCompat = { schema: 1, components: {} },
		models = new HarnessModelsService(),
	) {
		const store: Record<string, { key: string; value: string; type: string }> = {};
		type Row = { value: string; type: string };
		const prisma = {
			agentInstance: {
				findMany: vi.fn(async () => []),
				findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
					where.id === isolatedId ? { ...isolatedRow, harness: "opencode" } : null,
				),
			},
			setting: {
				findUnique: vi.fn(async ({ where }: { where: { key: string } }) => store[where.key] ?? null),
				upsert: vi.fn(async ({ where, create, update }: { where: { key: string }; create: Row; update: Row }) => {
					const prev = store[where.key];
					store[where.key] = prev ? { ...prev, ...update } : { ...create, key: where.key };
				}),
			},
			$transaction: (fn: (tx: unknown) => Promise<unknown>): Promise<unknown> => fn(prisma),
		};
		const install = { launchCopies: vi.fn(async () => copies), compatibility: vi.fn(async () => compat) };
		return new HarnessService(
			prisma as unknown as PrismaService,
			models,
			{ check } as unknown as HarnessProbeService,
			undefined,
			undefined,
			undefined,
			install as unknown as AgentInstallService,
		);
	}

	it.each([
		{ title: "no background probe without a PATH adapter", bins: ["codex"], probed: [] },
		{ title: "one background probe with a PATH adapter", bins: ["codex", "codex-acp"], probed: ["codex"] },
	])("saves ownAdapter and starts $title", async ({ bins, probed }) => {
		copies = {};
		process.env.PATH = pathWith(...bins);
		const check = vi.fn();
		const svc = managedService(check);
		await svc.updateSettings({ ownAdapter: { codex: true } });
		// Every double resolves in microtasks, which this drains under the tier's fake timers.
		await vi.advanceTimersByTimeAsync(0);
		expect((await svc.getSettings()).ownAdapter).toStrictEqual({ codex: true });
		expect(check.mock.calls.map(([id]) => id)).toStrictEqual(probed);
	});

	it("round-trips agentSource and ownAdapter, and a null key clears only that agent", async () => {
		const svc = managedService();
		const saved = await svc.updateSettings({
			agentSource: { opencode: "own", codex: "managed" },
			ownAdapter: { codex: true, "claude-code": true },
		});
		const sources = { agentSource: { opencode: "own", codex: "managed" }, ownAdapter: { codex: true, "claude-code": true } };
		expect([saved, await svc.getSettings()].map(({ agentSource, ownAdapter }) => ({ agentSource, ownAdapter }))).toStrictEqual([sources, sources]);
		const cleared = await svc.updateSettings({
			agentSource: { opencode: null },
			ownAdapter: { codex: null },
		});
		const kept = { agentSource: { codex: "managed" }, ownAdapter: { "claude-code": true } };
		expect([cleared, await svc.getSettings()].map(({ agentSource, ownAdapter }) => ({ agentSource, ownAdapter }))).toStrictEqual([kept, kept]);
	});

	it("launches the managed copy for the default sign-in and an isolated one, with a profile only when isolated", async () => {
		const svc = managedService();
		const launch = {
			command: entry,
			env: {},
			args: [],
			shipped: false,
			source: "managed",
			version: "1.19.4",
			adapter: null,
		};
		const external = await svc.runtimeFor("opencode");
		expect(external.launch).toStrictEqual(launch);
		expect(external.env).toStrictEqual({});
		expect(external.agentInstance).toBeUndefined();
		expect(external.instanceHome).toBeUndefined();

		const isolated = await svc.runtimeFor("opencode", isolatedId);
		expect(isolated.launch).toStrictEqual(launch);
		expect(isolated.agentInstance).toBe(isolatedId);
		expect(isolated.instanceHome).toBe(join(homePaths().agentInstance(isolatedId), "home"));
	});

	it("launches the user's own path when the agent's source is own", async () => {
		const svc = managedService();
		const own = join(pathWith("my-opencode"), "my-opencode");
		await svc.updateSettings({ agentSource: { opencode: "own" }, binaryPaths: { opencode: own } });
		expect((await svc.runtimeFor("opencode")).launch).toStrictEqual({
			command: own,
			env: {},
			args: [],
			shipped: false,
			source: "own",
			version: null,
			adapter: null,
		});
	});

	it("falls back to the program on PATH and says so when the managed copy is damaged", async () => {
		copies = { opencode: null };
		process.env.PATH = pathWith("opencode");
		expect((await managedService().runtimeFor("opencode")).launch).toStrictEqual({
			command: "opencode",
			env: {},
			args: [],
			shipped: false,
			source: "own",
			version: null,
			adapter: null,
			fellBack: "managed-missing",
		});
	});

	it("runs the shipped adapter over a PATH adapter until ownAdapter opts in", async () => {
		copies = {};
		process.env.PATH = pathWith("codex", "codex-acp");
		const svc = managedService();
		const script = shippedAdapter(HARNESS_REGISTRY.codex.adapterPackage as string);
		expect((await svc.runtimeFor("codex")).launch).toMatchObject({
			command: process.execPath,
			args: [script],
			shipped: true,
			adapter: { source: "bundled" },
		});
		await svc.updateSettings({ ownAdapter: { codex: true } });
		expect((await svc.runtimeFor("codex")).launch).toMatchObject({
			command: resolve(resolveOnPath("codex-acp") as string),
			args: [],
			shipped: false,
			adapter: { source: "own", version: null },
		});
	});

	it("refuses the bundled adapter while ownAdapter is on with no adapter on PATH, and uses it once cleared", async () => {
		copies = {};
		process.env.PATH = pathWith("codex");
		const svc = managedService();
		await svc.updateSettings({ ownAdapter: { codex: true } });
		await expect(svc.runtimeFor("codex")).rejects.toThrow(/^Codex is no longer installed\.$/);
		await svc.updateSettings({ ownAdapter: { codex: null } });
		expect((await svc.runtimeFor("codex")).launch).toMatchObject({
			command: process.execPath,
			args: [shippedAdapter(HARNESS_REGISTRY.codex.adapterPackage as string)],
			shipped: true,
			adapter: { source: "bundled" },
		});
	});

	describe("rating gate", () => {
		const note = "cancel never returns";
		const refusal = `OpenCode 1.20.1 doesn't work with PrismaLens: ${note}.`;
		type Component = AgentCompat["components"];
		const compatOf = (components: Component): AgentCompat => ({ schema: 1, components });
		const openCode = (rating: "broken" | "graceful") =>
			compatOf({ opencode: { ranges: [{ range: ">=1.20.0 <1.21.0", rating, note, by: "nightly" }], withdrawn: [] } });
		const copy = (version: string, name: string) => ({ version, entry: join(pathWith(name), name), pathDirs: [], args: [] });
		const refusalOf = (run: Promise<unknown>) =>
			run.then(
				() => "started",
				(error: unknown) =>
					error instanceof HarnessSettingsError ? error.message : `not a HarnessSettingsError: ${String(error)}`,
			);
		const readinessOf = async (svc: HarnessService, id: HarnessId) =>
			(await svc.getStatus()).harnesses.find((row) => row.id === id)?.readiness;

		/** The user's own OpenCode, whose last check read `version`. */
		async function ownOpenCode(version: string) {
			const models = new HarnessModelsService();
			const svc = managedService(vi.fn(), openCode("broken"), models);
			const own = join(pathWith("my-opencode"), "my-opencode");
			await svc.updateSettings({ agentSource: { opencode: "own" }, binaryPaths: { opencode: own } });
			models.rememberCheck("opencode", {
				outcome: "answers-acp",
				detail: "answers ACP",
				version,
				servedModel: null,
				effort: null,
				images: false,
			});
			return { svc, own };
		}

		it("refuses a broken managed version, starts it once on a person's override", async () => {
			copies = { opencode: copy("1.20.1", "managed-opencode") };
			const svc = managedService(vi.fn(), openCode("broken"));
			expect(await refusalOf(svc.runtimeFor("opencode"))).toBe(refusal);
			expect((await svc.runtimeFor("opencode", undefined, { acceptRating: true })).launch).toMatchObject({
				source: "managed",
				version: "1.20.1",
			});
			expect(await refusalOf(svc.runtimeFor("opencode"))).toBe(refusal);
		});

		it("refuses OpenCode 2.6.6 on an empty manifest, even on a person's override", async () => {
			copies = { opencode: copy("2.6.6", "managed-opencode") };
			const svc = managedService();
			const fixed = "OpenCode 2.6.6 doesn't work with PrismaLens: it can't hold your permission level yet. Update it to 2.6.7 or newer with `opencode upgrade`, or use PrismaLens's copy in Settings → Agents → OpenCode.";
			expect(await refusalOf(svc.runtimeFor("opencode"))).toBe(fixed);
			expect(await refusalOf(svc.runtimeFor("opencode", undefined, { acceptRating: true }))).toBe(fixed);
		});

		it("rates the user's own version from its check, refusing it and honouring only a person's override", async () => {
			const { svc, own } = await ownOpenCode("1.20.1");
			expect(await refusalOf(svc.runtimeFor("opencode"))).toBe(refusal);
			expect((await svc.runtimeFor("opencode", undefined, { acceptRating: true })).launch).toMatchObject({
				source: "own",
				command: own,
			});
		});

		it("does not rate the user's own unbroken version by a broken managed copy that is present", async () => {
			copies = { opencode: copy("1.20.1", "managed-opencode") };
			const { svc, own } = await ownOpenCode("1.19.4");
			expect((await svc.runtimeFor("opencode")).launch).toMatchObject({
				source: "own",
				command: own,
			});
		});

		it("starts a graceful version and reports its note in readiness", async () => {
			copies = { opencode: copy("1.20.1", "managed-opencode") };
			const svc = managedService(vi.fn(), openCode("graceful"));
			expect((await svc.runtimeFor("opencode")).launch).toMatchObject({ version: "1.20.1" });
			expect((await readinessOf(svc, "opencode"))?.rating).toMatchObject({ rating: "graceful", note });
		});

		it("reports the managed binary, a null adapter and a broken rating in readiness", async () => {
			const managed = copy("1.20.1", "managed-opencode");
			copies = { opencode: managed };
			const readiness = await readinessOf(managedService(vi.fn(), openCode("broken")), "opencode");
			expect(readiness?.binary).toStrictEqual({ source: "managed", path: managed.entry, version: "1.20.1" });
			expect(readiness?.adapter).toBeNull();
			expect(readiness?.fellBack).toBeUndefined();
			expect(readiness?.rating).toMatchObject({ rating: "broken", note });
		});

		it("reports the user's own binary and checked version in readiness, not the managed copy's", async () => {
			const { svc, own } = await ownOpenCode("1.20.1");
			const readiness = await readinessOf(svc, "opencode");
			expect(readiness?.binary).toStrictEqual({ source: "own", path: own, version: "1.20.1" });
			expect(readiness?.rating).toMatchObject({ rating: "broken", note });
		});

		it("reports the fall back from a damaged managed copy in readiness", async () => {
			copies = { opencode: null };
			process.env.PATH = pathWith("opencode");
			const readiness = await readinessOf(managedService(), "opencode");
			expect(readiness?.binary).toMatchObject({ source: "own", version: null });
			expect(readiness?.fellBack).toBe("managed-missing");
			expect(readiness?.rating).toMatchObject({ rating: "supported" });
		});

		it("reports the managed adapter in readiness", async () => {
			copies = { codex: copy("0.180.0", "managed-codex"), "codex-acp": copy("1.0.0", "managed-codex-acp") };
			expect((await readinessOf(managedService(), "codex"))?.adapter).toStrictEqual({ source: "managed", version: "1.0.0", path: copies["codex-acp"]?.entry });
		});

		it("refuses a broken adapter, allowing a person's override", async () => {
			copies = { codex: copy("0.180.0", "managed-codex"), "codex-acp": copy("1.0.0", "managed-codex-acp") };
			const svc = managedService(
				vi.fn(),
				compatOf({ "codex-acp": { ranges: [{ range: "=1.0.0", rating: "broken", note, by: "nightly" }], withdrawn: [] } }),
			);
			const broken = `codex-acp 1.0.0 doesn't work with PrismaLens: ${note}.`;
			expect(await refusalOf(svc.runtimeFor("codex"))).toBe(broken);
			expect((await svc.runtimeFor("codex", undefined, { acceptRating: true })).launch).toMatchObject({
				adapter: { source: "managed", version: "1.0.0" },
			});
		});

		it.each([
			{ adapterVersion: "1.0.0", expected: "Codex 0.180.0 doesn't work with PrismaLens: requires codex-acp >=2.0.0." },
			{ adapterVersion: "2.0.0", expected: "started" },
		])("applies a CLI's `requires` to adapter $adapterVersion, naming the other component when unmet", async ({ adapterVersion, expected }) => {
			copies = { codex: copy("0.180.0", "managed-codex"), "codex-acp": copy(adapterVersion, "managed-codex-acp") };
			const svc = managedService(
				vi.fn(),
				compatOf({
					codex: {
						ranges: [{ range: "=0.180.0", rating: "supported", note, by: "nightly", requires: { "codex-acp": ">=2.0.0" } }],
						withdrawn: [],
					},
				}),
			);
			expect(await refusalOf(svc.runtimeFor("codex"))).toBe(expected);
		});
	});
});
