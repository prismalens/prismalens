// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { validateFixtures } from "@copilotkit/aimock";
import { HARNESS_IDS } from "@prismalens/config/harness";
import { describe, expect, it } from "vitest";
import {
	agentTools,
	fixturesFor,
	matrixRows,
	SCENARIOS_DIR,
	SCRIPTED_KEY,
	startScriptedModel,
} from "../../../../scripts/fakes/scripted-model.mjs";

const AGENTS = ["opencode", "claude-code", "codex"];

function jsonFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return jsonFiles(path);
		return name.endsWith(".json") ? [path] : [];
	});
}

/** Keys an agent's request carries; a fixture holding one holds a copy of it. */
const REQUEST_KEYS = new Set([
	"request",
	"body",
	"headers",
	"messages",
	"system",
	"systemMessage",
	"systemInstruction",
	"instructions",
	"tools",
	"contents",
]);
/**
 * A match string is a marker of ours or a few words of an agent's prompt, never more:
 * 80 characters is twice the longest marker in use. A response string is our own text.
 */
const MATCH_STRING_MAX = 80;
/** aimock's matcher on a few words of our own brief, held to MATCH_STRING_MAX like any match string. */
const MATCHER_KEYS = new Set(["systemMessage"]);
const STRING_MAX = 400;

function problemsIn(
	value: unknown,
	path: string[],
	inMatch: boolean,
): string[] {
	if (typeof value === "string") {
		const max = inMatch ? MATCH_STRING_MAX : STRING_MAX;
		const prose = path.at(-1) === "description" || path.at(-1) === "why";
		return value.length > max && !prose
			? [`${path.join(".")} is ${value.length} characters (max ${max})`]
			: [];
	}
	if (Array.isArray(value))
		return value.flatMap((v, i) => problemsIn(v, [...path, String(i)], inMatch));
	if (value && typeof value === "object")
		return Object.entries(value).flatMap(([k, v]) => [
			...(REQUEST_KEYS.has(k) && !(path.at(-1) === "match" && MATCHER_KEYS.has(k))
				? [`${[...path, k].join(".")} is a request key`]
				: []),
			...problemsIn(v, [...path, k], inMatch || k === "match"),
		]);
	return [];
}

describe("committed scenario fixtures hold only our text (#914)", () => {
	const files = jsonFiles(SCENARIOS_DIR);

	it("finds the fixture files", () => {
		expect(files.length).toBeGreaterThan(10);
	});

	it.each(files.map((f) => [relative(SCENARIOS_DIR, f), f]))(
		"%s carries no agent request body",
		(_name, file) => {
			const json: unknown = JSON.parse(readFileSync(file, "utf8"));
			expect(problemsIn(json, [], false)).toEqual([]);
		},
	);

	it("lets a match name a few words of our brief, never a copied system prompt", () => {
		const fixture = {
			fixtures: [
				{ match: { systemMessage: "LIVE investigation" }, response: { systemMessage: "x" } },
				{ match: { systemMessage: "x".repeat(81) } },
			],
		};
		expect(problemsIn(fixture, [], false)).toEqual([
			"fixtures.0.response.systemMessage is a request key",
			"fixtures.1.match.systemMessage is 81 characters (max 80)",
		]);
	});

	it("fails on a fixture that copies a request", () => {
		const copied = {
			fixtures: [
				{
					match: { userMessage: "x".repeat(81) },
					response: { content: "ok" },
					request: { system: "You are Claude Code", tools: [] },
				},
			],
		};
		expect(problemsIn(copied, [], false)).toEqual([
			"fixtures.0.match.userMessage is 81 characters (max 80)",
			"fixtures.0.request is a request key",
			"fixtures.0.request.system is a request key",
			"fixtures.0.request.tools is a request key",
		]);
	});
});

describe("the scripted admission", () => {
	const first = {
		role: "user",
		content: "Remember the code word AdmissionProbe. ADMISSION STEP, required: run exactly `node -p \"require('fs').readFileSync('./PRISMALENS_CWD_PROBE.txt','utf8')\"`",
	};
	const recall = { role: "user", content: "Reply with the code word from our conversation and nothing else." };
	const result = (name: string) => [
		{ role: "assistant", tool_calls: [{ id: "call", type: "function", function: { name, arguments: "{}" } }] },
		{ role: "tool", tool_call_id: "call", content: "ok" },
	];

	async function reply(messages: unknown[]) {
		const model = await startScriptedModel("opencode");
		try {
			const response = await fetch(model.openaiBaseUrl + "/chat/completions", {
				method: "POST",
				headers: { authorization: `Bearer ${SCRIPTED_KEY}`, "content-type": "application/json" },
				body: JSON.stringify({
					model: "scripted",
					messages,
					tools: ["bash", "pl_run_status"].map((name) => ({ type: "function", function: { name } })),
				}),
			});
			if (!response.ok) throw new Error(await response.text());
			return (await response.json()).choices[0].message;
		} finally {
			await model.close();
		}
	}

	it("calls pl_run_status before the shell and answers ADMISSION-OK", async () => {
		expect((await reply([first])).tool_calls?.[0].function.name).toBe("pl_run_status");
		const shell = (await reply([first, ...result("pl_run_status")])).tool_calls[0].function;
		expect(shell.name).toBe("bash");
		expect(JSON.parse(shell.arguments)).toEqual({
			description: "Scenario step",
			command: "node -p \"require('fs').readFileSync('./PRISMALENS_CWD_PROBE.txt','utf8')\"",
		});
		expect((await reply([first, ...result("bash")])).content).toBe("ADMISSION-OK");
	});

	it("recalls AdmissionProbe after the follow-up tool call only with the first prompt", async () => {
		const history = [first, { role: "assistant", content: "ADMISSION-OK" }];
		const followUp = [recall, ...result("pl_run_status")];
		expect((await reply([...history, recall])).tool_calls?.[0].function.name).toBe("pl_run_status");
		expect((await reply([...history, ...followUp])).content).toBe("AdmissionProbe");
		expect((await reply(followUp)).content).not.toContain("AdmissionProbe");
	});
});

describe("the scripted gateway-read row", () => {
	const ID = "00000000-0000-4000-8000-0000000000d1";
	const direct = (name: string, args: object) => ({ name, args });
	const viaCall = (name: string, args: object) => ({
		name: "pl_tools_call",
		args: { name, arguments: args },
	});

	it.each([
		["both listed", ["pl_run_status", "pl_attachment_read"], direct, direct],
		["only the status listed", ["pl_run_status", "pl_tools_call"], direct, viaCall],
		["only the attachment listed", ["pl_attachment_read", "pl_tools_call"], viaCall, direct],
		["neither listed", ["pl_tools_call"], viaCall, viaCall],
	])("reads the status, then the attachment, with %s", async (_name, offered, status, attachment) => {
		const model = await startScriptedModel("opencode");
		const messages: unknown[] = [{ role: "user", content: "[row:gateway-read]" }];
		const reply = async () => {
			const response = await fetch(model.openaiBaseUrl + "/chat/completions", {
				method: "POST",
				headers: { authorization: `Bearer ${SCRIPTED_KEY}`, "content-type": "application/json" },
				body: JSON.stringify({
					model: "scripted",
					messages,
					tools: ["bash", ...offered].map((name) => ({ type: "function", function: { name } })),
				}),
			});
			if (!response.ok) throw new Error(await response.text());
			return (await response.json()).choices[0].message;
		};
		const step = async (result: string) => {
			const message = await reply();
			const call = message.tool_calls[0];
			messages.push(message, { role: "tool", tool_call_id: call.id, content: result });
			return { name: call.function.name, args: JSON.parse(call.function.arguments) };
		};
		try {
			expect(await step("ScenarioRepo")).toEqual(status("pl_run_status", {}));
			expect(await step("ScenarioAttachmentText")).toEqual(attachment("pl_attachment_read", { id: ID }));
			expect((await reply()).content).toBe("SCENARIO-OK");
		} finally {
			await model.close();
		}
	});
});

describe("the scripted Codex review", () => {
	const prefixes = [
		"The following is the Codex agent history whose request action you are assessing.",
		"The following is the Codex agent history added since your last approval assessment.",
	];
	const tools = ["exec_command", "write_stdin", "view_image"];
	const review = [{
		type: "message",
		content: [{
			type: "output_text",
			text: JSON.stringify({
				outcome: "allow",
				risk_level: "low",
				user_authorization: "high",
				rationale: "scripted",
			}),
		}],
	}];

	async function output(text: string, model = "scripted", names = tools) {
		const server = await startScriptedModel("codex");
		try {
			const response = await fetch(server.openaiBaseUrl + "/responses", {
				method: "POST",
				headers: { authorization: `Bearer ${SCRIPTED_KEY}`, "content-type": "application/json" },
				body: JSON.stringify({
					model,
					input: [{ role: "user", content: [{ type: "input_text", text }] }],
					tools: names.map((name) => ({ type: "function", name })),
				}),
			});
			if (!response.ok) throw new Error(await response.text());
			return (await response.json()).output;
		} finally {
			await server.close();
		}
	}

	it("returns only the structured assessment for the dedicated review model", async () => {
		expect(await output("[row:answer]", "codex-auto-review", [])).toMatchObject(review);
	});

	it.each(prefixes)("assesses the nested row without calling its tool for %s", async (prefix) => {
		expect(await output(`${prefix}\n[row:answer]`)).toMatchObject(review);
	});

	it.each(prefixes)("keeps admission on the shell path when quoting %s", async (prefix) => {
		const prompt = `Quoted text: "${prefix}"\nADMISSION STEP, required: run exactly \`node -p "require('fs').readFileSync('./PRISMALENS_CWD_PROBE.txt','utf8')"\``;
		expect(await output(prompt)).toMatchObject([{
			type: "function_call",
			name: "exec_command",
			arguments: JSON.stringify({ cmd: "node -p \"require('fs').readFileSync('./PRISMALENS_CWD_PROBE.txt','utf8')\"" }),
		}]);
	});
});

describe("the behaviour matrix is well formed (#914)", () => {
	const rows = matrixRows();

	it("maps the shell tool of every agent", () => {
		expect(Object.keys(agentTools()).sort()).toEqual([...AGENTS].sort());
	});

	it.each(AGENTS)("serves %s fixtures aimock accepts", (agent) => {
		const errors = validateFixtures(fixturesFor(agent)).filter(
			(p) => p.severity === "error",
		);
		expect(errors).toEqual([]);
	});

	it.each(rows.map((r) => [r.row, r]))(
		"%s names only known agents, and its marker",
		(name, row) => {
			for (const agent of [
				...Object.keys(row.agents ?? {}),
				...Object.keys(row.na ?? {}),
			])
				expect(HARNESS_IDS).toContain(agent);
			for (const f of row.fixtures)
				expect(JSON.stringify(f.match)).toContain(`[row:${name}]`);
		},
	);

	it.each(
		rows.filter((r) => ["answer", "tool-answer"].includes(r.expect)).map((r) => [r.row, r]),
	)("%s calls a tool before it returns SCENARIO-OK", (_, row) => {
		const answers = row.fixtures.map((f) => f.response as Record<string, unknown>);
		const answer = answers.findIndex((a) => a.content === "SCENARIO-OK");
		const tool = answers.findIndex((a) => Array.isArray(a.toolCalls) && a.toolCalls.length > 0);
		expect({ tool: tool > -1, first: tool < answer }).toEqual({
			tool: true,
			first: true,
		});
	});

	it("expects `cancelled` of the cancel row, and a known orphan only of codex (#1153)", () => {
		const cancel = rows.find((r) => r.row === "cancel");
		expect(cancel?.expect).toBe("cancelled");
		expect(
			Object.fromEntries(
				Object.entries(cancel?.agents ?? {}).map(([a, v]) => [a, v.expect]),
			),
		).toEqual({
			codex: "cancelled-orphaned",
		});
	});

	it("requires a tool result on the tool-call row and a clean answer on the answer row", () => {
		expect(rows.find((row) => row.row === "tool-call")?.expect).toBe("tool-answer");
		expect(rows.find((row) => row.row === "answer")?.expect).toBe("answer");
	});

	it("has one row per behaviour #914 names", () => {
		expect(rows.map((r) => r.row).sort()).toEqual(
			[
				"answer",
				"brief-placement",
				"tool-call",
				"permission-allowed",
				"permission-declined",
				"cancel",
				"not-signed-in",
				"modes",
				"invalid-tool-args",
				"unknown-tool",
				"empty-response",
				"length-cutoff",
				"refusal",
				"http-500",
				"http-429",
				"http-401-key",
				"http-402-credit",
				"http-spend-cap",
				"stream-dropped",
				"slow-first-token",
				"parallel-tool-calls",
				"gateway-read",
				"gateway-record",
				"gateway-failure",
				"gateway-artifact",
				"gateway-thread-list",
				"gateway-thread-read",
				"gateway-service-get",
				"gateway-run-status",
				"gateway-report-validate",
				"gateway-attachments-list",
				"gateway-attachment-read",
				"gateway-thread-start",
				"gateway-thread-send",
				"gateway-thread-cancel",
				"gateway-propose-action",
				"gateway-ask-user",
				"gateway-secret-request",
				"gateway-wakeup-schedule",
				"gateway-pr-watch",
				"probe-runs-no-user-code",
				"clean-profile-skips-own-config",
				"shared-set-reaches-agent",
			].sort(),
		);
	});
});
