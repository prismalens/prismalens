// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HARNESS_REGISTRY } from "@prismalens/wire/config/harness";
import type { CanonicalEvent } from "@prismalens/wire/schemas";
import { afterEach, describe, expect, it } from "vitest";
import type { AcpOfferedOption } from "../runner/acp-client.js";
import { modelFactsOf } from "./harness-doctor.js";
import { runThread } from "./run-thread.js";

const FAKE = join(
	dirname(fileURLToPath(import.meta.url)),
	"__fixtures__",
	"fake-acp-harness.mjs",
);

const dirs: string[] = [];
const tmp = (name: string) => {
	const dir = mkdtempSync(join(tmpdir(), `pl-${name}-`));
	dirs.push(dir);
	return dir;
};
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

type Harness = "claude-code" | "codex";

/** One run; `sent` is the config options and prompts in wire order, the mode switch left out. */
async function run(
	harness: Harness,
	extra: Partial<Parameters<typeof runThread>[0]>,
	fake: Record<string, string>,
) {
	const runDir = tmp("run");
	const events: CanonicalEvent[] = [];
	for await (const event of runThread({
		runId: "11111111-1111-4111-8111-111111111111",
		context: { thread: { subject: "none" } },
		harness,
		descriptor: {
			...HARNESS_REGISTRY[harness],
			binary: process.execPath,
			acpArgs: () => [FAKE],
		},
		cwd: tmp("clone"),
		runDir,
		env: {
			...process.env,
			FAKE_ACP_MODE: "ok",
			FAKE_PROFILE: harness === "codex" ? "codex" : "claude",
			...fake,
		},
		initTimeoutMs: 10_000,
		promptTimeoutMs: 10_000,
		...extra,
	}))
		events.push(event);
	const sent = readFileSync(join(runDir, "transcript.jsonl"), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as { d: string; m: string })
		.filter((line) => line.d === "out")
		.map(
			(line) =>
				JSON.parse(line.m) as {
					method?: string;
					params?: { configId?: string; type?: string; value?: unknown };
				},
		)
		.flatMap(({ method, params }) => {
			if (method === "session/prompt") return ["prompt"];
			if (method !== "session/set_config_option" || params?.configId === "mode")
				return [];
			const { configId, type, value } = params ?? {};
			return [type ? { configId, type, value } : { configId, value }];
		});
	const configs = (option: string) =>
		events.flatMap((e) =>
			e.kind === "session_config" && String(e.option) === option
				? [
						{
							value: e.value,
							accepted: e.accepted,
							...("offered" in e ? { offered: e.offered } : {}),
							...("inForce" in e ? { inForce: e.inForce } : {}),
						},
					]
				: [],
		);
	return {
		sent,
		speed: configs("speed"),
		effort: configs("effort"),
		errors: events.flatMap((e) => (e.kind === "error" ? [e.message] : [])),
		last: events.at(-1)?.kind,
	};
}

/** `effort` and `speed` as a run asks for them. */
const asked = (choice: { speed?: string; effort?: string }) =>
	choice as Partial<Parameters<typeof runThread>[0]>;

/** What each adapter lists for a model with every speed. */
const CODEX_SPEED = (currentValue: string) =>
	JSON.stringify({
		id: "fast-mode",
		name: "Speed",
		category: "speed",
		type: "select",
		currentValue,
		options: [
			{ value: "off", name: "Standard" },
			{ value: "fast", name: "Fast" },
			{ value: "ultrafast", name: "Ultrafast" },
		],
	});
const CLAUDE_SPEED = (currentValue: boolean) =>
	JSON.stringify({ id: "fast", name: "Fast mode", category: "speed", type: "boolean", currentValue });

const on = (configId: string, value: boolean) => ({ configId, type: "boolean", value });
const pick = (configId: string, value: string) => ({ configId, value });

describe("a run's speed", () => {
	it("is set after the model and before the first prompt", async () => {
		const got = await run(
			"claude-code",
			{ ...asked({ speed: "true" }), model: "vendor/b", modelSource: "operator" },
			{ FAKE_MODELS: "vendor/a,vendor/b", FAKE_SPEED_OPTION: CLAUDE_SPEED(false) },
		);
		expect(got).toMatchObject({ errors: [], last: "branch_done" });
		expect(got.sent).toEqual([pick("model", "vendor/b"), on("fast", true), "prompt"]);
		expect(got.speed).toEqual([{ value: "true", accepted: true }]);
	});

	it.each(["fast", "ultrafast"])("is sent to Codex as its own %s choice", async (speed) => {
		const got = await run("codex", asked({ speed }), { FAKE_SPEED_OPTION: CODEX_SPEED("off") });
		expect(got).toMatchObject({ errors: [], last: "branch_done" });
		expect(got.sent).toEqual([pick("fast-mode", speed), "prompt"]);
		expect(got.speed).toEqual([{ value: speed, accepted: true }]);
	});

	it.each([
		["claude-code", "false", CLAUDE_SPEED(true), on("fast", false)],
		["codex", "off", CODEX_SPEED("ultrafast"), pick("fast-mode", "off")],
	] as const)("is set back to %s's %s when the session holds another", async (harness, speed, option, sent) => {
		const got = await run(harness, asked({ speed }), { FAKE_SPEED_OPTION: option });
		expect(got).toMatchObject({ errors: [], last: "branch_done" });
		expect(got.sent).toEqual([sent, "prompt"]);
		expect(got.speed).toEqual([{ value: speed, accepted: true }]);
	});

	it("is recorded, and not sent, when the session already holds it", async () => {
		const got = await run("codex", asked({ speed: "fast" }), { FAKE_SPEED_OPTION: CODEX_SPEED("fast") });
		expect(got).toMatchObject({ errors: [], last: "branch_done" });
		expect(got.sent).toEqual(["prompt"]);
		expect(got.speed).toEqual([{ value: "fast", accepted: true }]);
	});

	it.each([
		["the model lists no speed", {}, {}],
		["the model doesn't list that one", { FAKE_SPEED_OPTION: CLAUDE_SPEED(false) }, { inForce: "Off" }],
	])("is recorded as not offered beside the one in force, and not sent, when %s", async (_, fake, now) => {
		const got = await run("claude-code", asked({ speed: "fast" }), fake);
		expect(got).toMatchObject({ errors: [], last: "branch_done" });
		expect(got.sent).toEqual(["prompt"]);
		expect(got.speed).toEqual([{ value: "fast", accepted: false, offered: false, ...now }]);
	});

	it("is recorded as refused, and never ends the run, when the agent keeps its own", async () => {
		const got = await run("codex", asked({ speed: "fast" }), {
			FAKE_SPEED_OPTION: CODEX_SPEED("off"),
			FAKE_REFUSE_SET: "1",
		});
		expect(got).toMatchObject({ errors: [], last: "branch_done" });
		expect(got.sent).toEqual([pick("fast-mode", "fast"), "prompt"]);
		expect(got.speed).toEqual([{ value: "fast", accepted: false }]);
	});

	it("is left as the session has it when the run asks for none", async () => {
		const got = await run("codex", {}, { FAKE_SPEED_OPTION: CODEX_SPEED("fast") });
		expect(got).toMatchObject({ errors: [], last: "branch_done", speed: [] });
		expect(got.sent).toEqual(["prompt"]);
	});
});

const LEVELS = "medium,high,xhigh";

describe("a run's effort", () => {
	it("sends the level alone, and never an option the agent lists beside it", async () => {
		const got = await run("claude-code", asked({ effort: "high" }), {
			FAKE_EFFORTS: LEVELS,
			FAKE_BOOLEAN_OPTION: "ultracode=true",
		});
		expect(got).toMatchObject({ errors: [], last: "branch_done" });
		expect(got.sent).toEqual([pick("reasoning_effort", "high"), "prompt"]);
		expect(got.effort).toEqual([{ value: "high", accepted: true }]);
	});

	it.each([
		[
			"a level the model doesn't list",
			{ FAKE_EFFORTS: LEVELS, FAKE_BOOLEAN_OPTION: "ultracode" },
			{ inForce: "medium" },
		],
		["a model that lists no levels", {}, {}],
	])("sends none, and records it as not offered beside the level in force, for %s", async (_, fake, now) => {
		const got = await run("claude-code", asked({ effort: "ultra" }), fake);
		expect(got).toMatchObject({ errors: [], last: "branch_done" });
		expect(got.sent).toEqual(["prompt"]);
		expect(got.effort).toEqual([
			{ value: "ultra", accepted: false, offered: false, ...now },
		]);
	});

	it("ends the run, before any prompt, when the agent refuses a level it lists", async () => {
		const got = await run("claude-code", asked({ effort: "high" }), {
			FAKE_EFFORTS: LEVELS,
			FAKE_REFUSE_SET: "1",
		});
		expect(got.errors).toEqual([
			"Claude Code would not take high effort; it offered medium, high, xhigh",
		]);
		expect(got.effort).toEqual([{ value: "high", accepted: false }]);
		expect(got.sent).not.toContain("prompt");
	});
});

const effortOption = (values: string[], value: string): AcpOfferedOption => ({
	id: "effort",
	name: "Effort",
	category: "thought_level",
	type: "select",
	value,
	choices: values.map((id) => ({ id, name: id.toUpperCase() })),
});
const flag = (id: string, value: boolean): AcpOfferedOption => ({
	id,
	name: id,
	type: "boolean",
	value,
});
const level = (id: string, isDefault = false) => ({
	id,
	name: id.toUpperCase(),
	default: isDefault,
});

describe("modelFactsOf", () => {
	it("lists an agent's own efforts and speeds by their categories, with what is in force", () => {
		const speed: AcpOfferedOption = {
			id: "anything",
			name: "Speed",
			category: "speed",
			type: "select",
			value: "ultrafast",
			choices: [
				{ id: "off", name: "Standard" },
				{ id: "ultrafast", name: "Ultrafast", description: "Uses more of your plan" },
			],
		};
		const options = [effortOption(["xhigh", "ultra"], "xhigh"), flag("ultracode", true), speed];
		expect(modelFactsOf(options)).toEqual({
			efforts: [level("xhigh", true), level("ultra")],
			speed: { name: "Speed", value: "ultrafast", choices: speed.choices },
		});
	});

	it("reads an on/off speed as the choices Off and On", () => {
		expect(modelFactsOf([{ ...flag("fast", true), name: "Fast mode", category: "speed" }])).toEqual({
			efforts: null,
			speed: {
				name: "Fast mode",
				value: "true",
				choices: [
					{ id: "false", name: "Off" },
					{ id: "true", name: "On" },
				],
			},
		});
	});

	it("answers null for both with no option of either category, whatever its id", () => {
		expect(modelFactsOf([flag("fast", true)])).toEqual({ efforts: null, speed: null });
	});
});
