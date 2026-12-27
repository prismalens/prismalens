// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUNDLED_MODEL_CATALOGUE } from "@prismalens/wire/config/harness";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { configStamp } from "./agent-config.js";
import {
	ChecksSnapshotSchema,
	HarnessModelsService,
	OPERATOR_CATALOGUE_FILE,
} from "./harness-models.service.js";

describe("HarnessModelsService (#639)", () => {
	let dir: string;
	let service: HarnessModelsService;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pl-models-"));
		service = new HarnessModelsService();
		service.workspaceDir = () => dir;
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	const dropIn = (value: unknown) =>
		writeFileSync(
			join(dir, OPERATOR_CATALOGUE_FILE),
			typeof value === "string" ? value : JSON.stringify(value),
		);

	it("uses the bundled catalogue when no drop-in exists", () => {
		expect(service.catalogue()).toBe(BUNDLED_MODEL_CATALOGUE);
		expect(service.modelsFor("opencode").source).toBe("catalogue");
	});

	it("a newer drop-in wins; an older or broken one keeps the bundled catalogue", () => {
		const newer = {
			version: 1,
			updatedAt: "2999-01-01T00:00:00Z",
			harnesses: { opencode: { models: [{ id: "x/synthetic", name: "Synthetic", status: "current" }] } },
		};
		dropIn(newer);
		expect(service.modelsFor("opencode").entries.map((m) => m.id)).toEqual(["x/synthetic"]);
		dropIn({ ...newer, updatedAt: "2000-01-01T00:00:00Z" });
		expect(service.catalogue()).toBe(BUNDLED_MODEL_CATALOGUE);
		dropIn("{ not json");
		expect(service.catalogue()).toBe(BUNDLED_MODEL_CATALOGUE);
	});

	it("is unknown, from the bundled catalogue, until a check reads the agent's list", () => {
		const models = service.modelsFor("opencode");
		expect(models.source).toBe("catalogue");
		expect(models.state).toBe("unknown");
	});

	it("the harness's own list wins once a check saw one, confirmed", () => {
		service.remember("opencode", [{ id: "x/offered", name: "Offered" }]);
		const models = service.modelsFor("opencode");
		expect(models.source).toBe("harness");
		expect(models.state).toBe("confirmed");
		// A model the snapshot lacks takes the provider its id routes through as its maker (#1101).
		expect(models.entries).toEqual([{ id: "x/offered", name: "Offered", status: null, training: false, maker: "x" }]);
	});

	it("marks the entry of the agent's list that the catalogue names for thread names", () => {
		dropIn({
			version: 1,
			updatedAt: "2999-01-01T00:00:00Z",
			harnesses: { "claude-code": { naming: ["claude-tiny-2"], models: [] } },
		});
		service.remember("claude-code", [{ id: "default", name: "Default" }, { id: "tiny", name: "Tiny" }]);
		expect(service.modelsFor("claude-code").entries.map((m) => [m.id, m.naming])).toEqual([
			["default", undefined],
			["tiny", true],
		]);
	});

	it("names OpenCode's threads with the shipped picks it lists, in their order, and with no other free model", () => {
		const named = (...ids: string[]) => {
			service.remember("opencode", ids.map((id) => ({ id, name: id })));
			return service.modelsFor("opencode").entries.filter((m) => m.naming).map((m) => m.id);
		};
		expect(named("opencode/big-pickle", "opencode/hy4-flash-free", "opencode/deepseek-v4.1-flash-free")).toEqual(["opencode/deepseek-v4.1-flash-free"]);
		expect(named("opencode/big-pickle", "opencode/hy4-flash-free")).toEqual(["opencode/hy4-flash-free"]);
		expect(named("opencode/big-pickle")).toEqual([]);
	});

	it("an agent that lists no models is empty, never the bundled catalogue", () => {
		service.remember("opencode", [{ id: "x/offered", name: "Offered" }]);
		service.remember("opencode", []);
		const models = service.modelsFor("opencode");
		expect(models.source).toBe("harness");
		expect(models.state).toBe("empty");
		expect(models.entries).toEqual([]);
	});

	it("a list the check could not read keeps the last one", () => {
		service.remember("opencode", [{ id: "x/offered", name: "Offered" }]);
		service.remember("opencode", undefined);
		expect(service.modelsFor("opencode").entries.map((m) => m.id)).toEqual(["x/offered"]);
	});

	it("marks the agent's list stale once one of its config files changes, and only then", async () => {
		const file = join(dir, "settings.json");
		writeFileSync(file, "{}");
		service.remember("claude-code", [{ id: "sonnet", name: "Sonnet" }], await configStamp([file]));
		expect(await service.configChanged("claude-code", [file])).toBe(false);
		expect(service.modelsFor("claude-code").state).toBe("confirmed");
		writeFileSync(file, JSON.stringify({ env: { ANTHROPIC_DEFAULT_SONNET_MODEL: "gemma4" } }));
		expect(await service.configChanged("claude-code", [file])).toBe(true);
		const models = service.modelsFor("claude-code");
		expect(models.source).toBe("harness");
		expect(models.state).toBe("stale");
		expect(models.entries.map((m) => m.id)).toEqual(["sonnet"]);
		expect(await service.configChanged("claude-code", [file])).toBe(false);
	});

	it("answers only the models read under the config in force, for a harness and for an instance", async () => {
		const options = (effort: string) => ({
			options: [
				{
					id: "effort",
					category: "thought_level",
					type: "select" as const,
					value: effort,
					choices: [{ id: effort, name: effort }],
				},
			],
		});
		const facts = (id: string) => ({ efforts: [{ id, name: id, default: true }], fast: null });
		for (const id of ["claude-code", "work-login"]) {
			service.rememberOptions(id, { a: options("low"), b: options("high") } as never, { config: "one" } as never);
			expect(service.factsOf(id, "claude-code")).toEqual({ a: facts("low"), b: facts("high") });
			service.rememberConfig(id, "two");
			expect(service.factsOf(id, "claude-code")).toBeUndefined();
			service.rememberOptions(id, { a: options("max") } as never, { config: "two" } as never);
			expect(service.factsOf(id, "claude-code")).toEqual({ a: facts("max") });
		}
	});

	it("saves no stale list, so a build that cannot read the mark never dispatches from it", async () => {
		const file = join(dir, "settings.json");
		writeFileSync(file, "{}");
		service.remember("claude-code", [{ id: "sonnet", name: "Sonnet" }], await configStamp([file]));
		service.rememberCheck("claude-code", { servedModel: null } as never);
		writeFileSync(file, "{ }");
		await service.configChanged("claude-code", [file]);
		const back = new HarnessModelsService();
		const saved = service.snapshot();
		expect(saved.agents["claude-code"]?.offered).toBeNull();
		back.restore(saved, () => "");
		expect(back.modelsFor("claude-code").state).toBe("unknown");
	});

	it("keeps the endpoint note on a saved list through the snapshot schema", () => {
		const note = "Codex's model provider lab did not answer http://h/v1/models (HTTP 503), so these models may not be served there.";
		service.remember("codex", [{ id: "gemma", name: "gemma" }], undefined, note);
		service.rememberCheck("codex", { servedModel: null } as never);
		const saved = service.snapshot();
		const offered = ChecksSnapshotSchema.shape.agents.valueType.shape.offered.parse(
			JSON.parse(JSON.stringify(saved.agents.codex?.offered)),
		);
		const back = new HarnessModelsService();
		back.restore({ ...saved, agents: { codex: { ...saved.agents.codex!, offered } } }, () => "");
		expect(back.modelsFor("codex")).toMatchObject({ source: "harness", note });
	});

	it("keeps a list a probe published while the config files were being read", async () => {
		const file = join(dir, "settings.json");
		writeFileSync(file, "{}");
		service.remember("claude-code", [{ id: "old", name: "Old" }], "stale");
		const fresh = await configStamp([file]);
		const changed = service.configChanged("claude-code", [file]);
		service.remember("claude-code", [{ id: "new", name: "New" }], fresh);
		expect(await changed).toBe(false);
		expect(service.modelsFor("claude-code").entries.map((m) => m.id)).toEqual(["new"]);
	});

	it("says why a list may be unserved: the endpoint's note on the agent's list, a signed-out check on the catalogue", () => {
		const note = "Codex's model provider lab did not answer http://h/v1/models (HTTP 503), so these models may not be served there.";
		service.rememberCheck("codex", { outcome: "sign-in-needed" } as never);
		expect(service.modelsFor("codex")).toMatchObject({
			source: "catalogue",
			note: "Codex is signed out, so it listed no models; these are bundled suggestions.",
		});
		service.remember("codex", [{ id: "gemma", name: "gemma" }], undefined, note);
		expect(service.modelsFor("codex")).toMatchObject({ source: "harness", note });
	});

	it("says nothing was checked until a check answers, then what the harness reported (R4.2, R4.3)", () => {
		expect(service.checked("codex")).toBeNull();
		service.rememberCheck("codex", {
			outcome: "answers-acp",
			detail: "Codex answers ACP",
			servedModel: "gpt-5.6",
			effort: { id: "reasoning_effort", values: ["low", "medium", "high"], default: "medium" },
			images: true,
		});
		expect(service.checked("codex")).toMatchObject({
			servedModel: "gpt-5.6",
			effort: { default: "medium" },
			images: true,
		});
		expect(service.checked("opencode")).toBeNull();
	});

	it("preserves legacy and training independently for catalogue and offered models", () => {
		dropIn({ version: 1, updatedAt: "2999-01-01T00:00:00Z", harnesses: { opencode: { models: [
			{ id: "x/old", name: "Old", status: "legacy", training: true },
			{ id: "x/free", name: "Free", status: "current" },
		] } } });
		expect(service.modelsFor("opencode").entries).toEqual([
			{ id: "x/old", name: "Old", status: "legacy", training: true, maker: null },
			{ id: "x/free", name: "Free", status: "current", training: false, maker: null },
		]);
		service.remember("opencode", [
			{ id: "x/old", name: "Offered" }, { id: "x/free", name: "Free" },
		]);
		expect(service.modelsFor("opencode").entries).toEqual([
			{ id: "x/old", name: "Offered", status: "legacy", training: true, maker: "x" },
			{ id: "x/free", name: "Free", status: "current", training: false, maker: "x" },
		]);
	});
});
