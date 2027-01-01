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

/** `fast` and `effort` as options the interface under test adds. */
const asked = (choice: { fast?: boolean; effort?: string }) =>
	choice as Partial<Parameters<typeof runThread>[0]>;

const on = (configId: string, value: boolean) => ({ configId, type: "boolean", value });
const pick = (configId: string, value: string) => ({ configId, value });

describe("a run's Fast choice", () => {
	it("switches a boolean Fast on after the model and before the first prompt", async () => {
		const got = await run(
			"claude-code",
			{ ...asked({ fast: true }), model: "vendor/b", modelSource: "operator" },
			{ FAKE_MODELS: "vendor/a,vendor/b", FAKE_BOOLEAN_OPTION: "fast" },
		);
		expect(got).toMatchObject({ errors: [], last: "branch_done" });
		expect(got.sent).toEqual([pick("model", "vendor/b"), on("fast", true), "prompt"]);
		expect(got.speed).toEqual([{ value: "fast", accepted: true }]);
	});

	it("switches an on/off select Fast on in the select form", async () => {
		const got = await run("codex", asked({ fast: true }), {
			FAKE_SWITCH_OPTION: "fast-mode=off",
		});
		expect(got).toMatchObject({ errors: [], last: "branch_done" });
		expect(got.sent).toEqual([pick("fast-mode", "on"), "prompt"]);
		expect(got.speed).toEqual([{ value: "fast", accepted: true }]);
	});

	it("answers without Fast, records it was not taken and sends nothing when the session offers none", async () => {
		const got = await run("claude-code", asked({ fast: true }), {});
		expect(got).toMatchObject({ errors: [], last: "branch_done" });
		expect(got.sent).toEqual(["prompt"]);
		expect(got.speed).toEqual([{ value: "fast", accepted: false, offered: false }]);
	});

	it("records a Fast the model offers and the agent does not take as refused, not as missing", async () => {
		const got = await run("codex", asked({ fast: true }), {
			FAKE_SWITCH_OPTION: "fast-mode=off",
			FAKE_REFUSE_SET: "1",
		});
		expect(got).toMatchObject({ errors: [], last: "branch_done" });
		expect(got.sent).toEqual([pick("fast-mode", "on"), "prompt"]);
		expect(got.speed).toEqual([{ value: "fast", accepted: false }]);
	});

	it.each([
		["claude-code", { FAKE_BOOLEAN_OPTION: "fast=true" }, on("fast", false)],
		["codex", { FAKE_SWITCH_OPTION: "fast-mode=on" }, pick("fast-mode", "off")],
	] as const)("switches %s's Fast off when it reads on and the run asks for standard", async (harness, fake, off) => {
		const got = await run(harness, asked({ fast: false }), fake);
		expect(got).toMatchObject({ errors: [], last: "branch_done" });
		expect(got.sent).toEqual([off, "prompt"]);
		expect(got.speed).toEqual([{ value: "standard", accepted: true }]);
	});

	it("records standard, and sends nothing, when Fast is offered and already off", async () => {
		const got = await run("claude-code", asked({ fast: false }), {
			FAKE_BOOLEAN_OPTION: "fast",
		});
		expect(got).toMatchObject({ errors: [], last: "branch_done" });
		expect(got.sent).toEqual(["prompt"]);
		expect(got.speed).toEqual([{ value: "standard", accepted: true }]);
	});

	it.each([
		["standard on a session with no Fast", { fast: false }, {}],
		["nothing while Fast reads on", {}, { FAKE_BOOLEAN_OPTION: "fast=true" }],
	])("sends and records no speed when the run asks for %s", async (_, choice, fake) => {
		const got = await run("claude-code", asked(choice), fake);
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

const CLAUDE_ROW = {
	fastModeOption: "fast",
};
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
	it("lists the agent's own efforts with the current one as default, adds none and reads Fast on", () => {
		const options = [
			effortOption(["high", "xhigh"], "high"),
			flag("ultracode", true),
			flag("fast", true),
		];
		expect(modelFactsOf(options, CLAUDE_ROW)).toEqual({
			efforts: [level("high", true), level("xhigh")],
			fast: true,
		});
	});

	it("keeps an agent's own ultra under the agent's name, and reads an on/off select Fast as off", () => {
		const fast: AcpOfferedOption = {
			id: "fast-mode",
			name: "Fast mode",
			type: "select",
			value: "off",
			choices: [
				{ id: "off", name: "Off" },
				{ id: "on", name: "On" },
			],
		};
		const options = [effortOption(["xhigh", "ultra"], "xhigh"), flag("ultracode", false), fast];
		expect(modelFactsOf(options, { ...CLAUDE_ROW, fastModeOption: "fast-mode" })).toEqual({
			efforts: [level("xhigh", true), level("ultra")],
			fast: false,
		});
	});

	it("answers null efforts with no effort option, and null Fast for a row that names none", () => {
		expect(modelFactsOf([flag("fast", true)], {})).toEqual({ efforts: null, fast: null });
	});
});
