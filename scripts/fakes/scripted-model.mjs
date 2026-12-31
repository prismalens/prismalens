#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The scripted model every agent's model calls go to: aimock serving the fixtures under
// scripts/fakes/scenarios/, with the agent's own tool names filled in (#914).
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	LLMock,
	normalizeResponse,
	validateFixtures,
} from "@copilotkit/aimock";

export const SCENARIOS_DIR = join(
	dirname(fileURLToPath(import.meta.url)),
	"scenarios",
);
/** The only key aimock accepts; a run without it is a run that is not signed in. */
export const SCRIPTED_KEY = "scripted";

const readJson = (/** @type {string} */ file) =>
	JSON.parse(readFileSync(join(SCENARIOS_DIR, file), "utf8"));

/** @returns {Record<string, import("./scripted-model.d.mts").AgentTools>} */
export const agentTools = () => readJson("agents.json").agents;

/** @returns {import("./scripted-model.d.mts").Row[]} */
export function matrixRows() {
	return readdirSync(join(SCENARIOS_DIR, "rows"))
		.filter((f) => f.endsWith(".json"))
		.sort()
		.map((f) => readJson(join("rows", f)));
}

/** `$gw:<tool>` names PrismaLens's own tool however the agent named it. */
const GW = "$gw:";
/** @param {unknown} name */
const gwName = (name) =>
	typeof name === "string" && name.startsWith(GW)
		? name.slice(GW.length)
		: null;
/** @param {string} tool */
const endsWith = (tool) => new RegExp(`(^|[^a-z0-9])${tool}$`);
/** PrismaLens's server is `prismalens` (`prismalens-<random>` before #1101); agents carry it in the name or a namespace. */
const PL_SERVER = /(^|[^a-z0-9])prismalens([-_][a-z2-7]{10})?($|[^a-z0-9-])/;
/** @param {{ function: { name: string }, namespace?: string }} t */
const isPrismaLens = (t) =>
	PL_SERVER.test(t.function.name) || PL_SERVER.test(t.namespace ?? "");
/**
 * @param {import("@copilotkit/aimock").ChatCompletionRequest} req
 * @param {string} tool
 */
const gwTool = (req, tool) => {
	const named = (req.tools ?? []).filter((t) =>
		endsWith(tool).test(t.function.name),
	);
	return named.find(isPrismaLens) ?? named[0];
};
/**
 * The name of the tool the request's trailing tool result answers, or "".
 * @param {import("@copilotkit/aimock").ChatCompletionRequest} req
 */
const answeredTool = (req) => {
	const last = req.messages.at(-1);
	if (last?.role !== "tool") return "";
	for (const m of req.messages)
		for (const c of m.tool_calls ?? [])
			if (c.id === last.tool_call_id) return c.function.name;
	return "";
};
/**
 * The text of the tool result the request ends with, or "".
 * @param {import("@copilotkit/aimock").ChatCompletionRequest} req
 */
const lastResult = (req) => {
	const last = req.messages.at(-1);
	return last?.role === "tool" ? textOf(last) : "";
};
/** @param {import("@copilotkit/aimock").ChatMessage} m */
const textOf = (m) =>
	typeof m.content === "string"
		? m.content
		: (m.content ?? []).map((p) => ("text" in p ? p.text : "")).join("\n");

/**
 * One file entry with this agent's names in it: `$shell` and `$command` from the tool map,
 * `$ask` as the arguments that make the agent ask first,
 * `$gw:<tool>` as whatever name the agent gave PrismaLens's tool.
 * @param {import("@copilotkit/aimock").FixtureFileEntry} entry
 * @param {import("./scripted-model.d.mts").AgentTools} tools
 * @param {boolean} mainLoop answer only the requests that offer the agent's shell tool
 * @returns {import("@copilotkit/aimock").Fixture}
 */
export function resolveEntry(entry, tools, mainLoop) {
	const raw = /** @type {any} */ (structuredClone(entry.response));
	for (const call of raw.toolCalls ?? []) {
		if (call.name === "$shell") call.name = tools.shell;
		const args = call.arguments;
		if (args && typeof args === "object" && "$command" in args) {
			const { $command, $ask, ...rest } = args;
			call.arguments = {
				...tools.extra,
				...($ask ? tools.ask : {}),
				...rest,
				[tools.command]: $command,
			};
		}
	}
	const { match: fileMatch, response: _, ...opts } = entry;
	const {
		inConversation,
		afterTool,
		offers,
		lacks,
		resultContains,
		resultLacks,
		toolResults,
		...rest
	} = /** @type {any} */ (fileMatch);
	/** @type {import("@copilotkit/aimock").FixtureMatch} */
	const match = { ...rest };
	if (mainLoop && !match.toolName) match.toolName = tools.shell;
	/** @type {((req: import("@copilotkit/aimock").ChatCompletionRequest) => boolean)[]} */
	const tests = [];
	const offered = gwName(match.toolName);
	if (offered) {
		delete match.toolName;
		tests.push((req) => gwTool(req, offered) !== undefined);
	}
	for (const name of [offers].flat().filter(Boolean)) {
		const tool = /** @type {string} */ (gwName(name));
		tests.push((req) => gwTool(req, tool) !== undefined);
	}
	for (const name of [lacks].flat().filter(Boolean)) {
		const tool = /** @type {string} */ (gwName(name));
		tests.push((req) => gwTool(req, tool) === undefined);
	}
	// The result's text differs by agent (Codex wraps an MCP result); the tool it answers does not.
	const answered = gwName(afterTool);
	if (answered) tests.push((req) => endsWith(answered).test(answeredTool(req)));
	for (const words of [resultContains].flat().filter(Boolean))
		tests.push((req) => lastResult(req).includes(words));
	for (const words of [resultLacks].flat().filter(Boolean))
		tests.push((req) => !lastResult(req).includes(words));
	// A replayed run's step: the conversation holds exactly this many tool results.
	if (typeof toolResults === "number")
		tests.push(
			(req) =>
				req.messages.filter((m) => m.role === "tool").length === toolResults,
		);
	// `userMessage` reads only the last user message; a row's marker must also hold on its retries.
	if (typeof inConversation === "string")
		tests.push((req) =>
			req.messages.some(
				(m) => m.role === "user" && textOf(m).includes(inConversation),
			),
		);
	if (tests.length > 0) match.predicate = (req) => tests.every((t) => t(req));
	const response = normalizeResponse(raw);
	const named = (raw.toolCalls ?? []).some(
		(/** @type {{ name: string }} */ c) => gwName(c.name) !== null,
	);
	return {
		...opts,
		match,
		response: named
			? (req) => {
					const calls = /** @type {any} */ (response).toolCalls.map(
						(/** @type {any} */ c) => {
							const gw = gwName(c.name);
							const tool = gw ? gwTool(req, gw) : undefined;
							return gw
								? {
										...c,
										name: tool?.function.name ?? c.name,
										...(tool?.namespace ? { namespace: tool.namespace } : {}),
									}
								: c;
						},
					);
					return { ...response, toolCalls: calls };
				}
			: response,
	};
}

/** Reads an agent may list directly or only reach through `pl_tools_call`. */
const READS = new Set([
	"$gw:pl_thread_list",
	"$gw:pl_run_status",
	"$gw:pl_attachment_read",
]);
const VIA = "$gw:pl_tools_call";

// The read a step answers and the read it calls each take either route on their own:
// an agent can list one and not the other. Arguments and result checks stay the same.
/**
 * @param {import("@copilotkit/aimock").FixtureFileEntry} entry
 * @returns {import("@copilotkit/aimock").FixtureFileEntry[]}
 */
function readVariants(entry) {
	const match = /** @type {Record<string,unknown>} */ (entry.match);
	const called = [
		match.toolName,
		...(entry.response.toolCalls ?? []).map((c) => c.name),
	].find((n) => typeof n === "string" && READS.has(n));
	const answersRead =
		typeof match.afterTool === "string" && READS.has(match.afterTool);

	const variants = [];
	for (const viaCall of called ? [false, true] : [false])
		for (const viaAnswer of answersRead ? [false, true] : [false]) {
			const variant = structuredClone(entry);
			const when = /** @type {Record<string,unknown>} */ (variant.match);
			if (viaAnswer) when.afterTool = VIA;
			if (called) {
				const route = viaCall ? VIA : called;
				// A step after a tool still needs the agent's shell, so its route is an extra offer.
				if (match.afterTool && !match.toolName)
					when.offers = [when.offers, route].flat().filter(Boolean);
				else when.toolName = route;
			}
			for (const call of variant.response.toolCalls ?? []) {
				if (!viaCall || call.name !== called) continue;
				call.name = VIA;
				call.arguments = {
					name: called.slice(GW.length),
					arguments: call.arguments,
				};
			}
			variants.push(variant);
		}
	return variants;
}

/**
 * The fixtures one agent is served, in match order: the admission, every matrix row,
 * then the side requests (titles, classifiers, small-model calls) last.
 * @param {string} harness
 */
export function fixturesFor(harness) {
	const tools = agentTools()[harness];
	if (!tools) throw new Error(`scripted-model: no tool map for ${harness}`);
	const main = [
		...readJson("admission.json").fixtures.flatMap(readVariants),
		...matrixRows().flatMap((r) =>
			r.fixtures.some(
				(entry) => entry.match?.toolName === "$gw:pl_tools_search",
			)
				? r.fixtures
				: r.fixtures.flatMap(readVariants),
		),
		...readJson("fallback.json").fixtures,
	].map((e) => resolveEntry(e, tools, true));
	const side = readJson("side.json").fixtures.map(
		(/** @type {import("@copilotkit/aimock").FixtureFileEntry} */ e) =>
			resolveEntry(e, tools, false),
	);
	if (harness !== "codex") return [...main, ...side];
	// On Windows the pinned adapter sends review requests under the main model
	// name. Match the review envelope before nested user text can trigger a row.
	const review = side.find(
		(fixture) => fixture.match.model === "codex-auto-review",
	);
	if (!review) throw new Error("Missing scripted Codex review fixture");
	return [
		{
			match: {
				model: "scripted",
				predicate: (
					/** @type {import("@copilotkit/aimock").ChatCompletionRequest} */ req,
				) => {
					const names = new Set(req.tools?.map((t) => t.function.name));
					if (
						names.size !== 3 ||
						!["exec_command", "write_stdin", "view_image"].every((name) =>
							names.has(name),
						)
					)
						return false;
					const user = req.messages.filter((m) => m.role === "user").at(-1);
					if (!user) return false;
					const text = textOf(user);
					return (
						text.startsWith(
							"The following is the Codex agent history whose request action you are assessing.",
						) ||
						text.startsWith(
							"The following is the Codex agent history added since your last approval assessment.",
						)
					);
				},
			},
			response: review.response,
		},
		...main,
		...side,
	];
}

/**
 * Starts aimock on loopback with one agent's fixtures.
 * @param {string} harness
 * @param {{ port?: number }} [options]
 * @returns {Promise<import("./scripted-model.d.mts").ScriptedModel>}
 */
export async function startScriptedModel(harness, options = {}) {
	const fixtures = fixturesFor(harness);
	const problems = validateFixtures(fixtures).filter(
		(p) => p.severity === "error",
	);
	if (problems.length > 0)
		throw new Error(
			`scripted-model: ${problems.map((p) => `#${p.fixtureIndex} ${p.message}`).join("; ")}`,
		);
	const mock = new LLMock({
		port: options.port ?? 0,
		host: "127.0.0.1",
		strict: true,
		enableMisbehavior: true,
		auth: { apiKeys: [SCRIPTED_KEY] },
		// Codex offers MCP tools inside a namespace; extended mode sees and answers them.
		responsesTools: "extended",
	});
	/** @type {ReturnType<typeof requestSummary>[]} */
	const seen = [];
	mock.addFixture({
		match: {
			predicate: (req) => {
				const summary = requestSummary(req);
				seen.push(summary);
				logPrompt(summary.row, req);
				return false;
			},
		},
		response: { content: "" },
	});
	mock.addFixtures(fixtures);
	const url = await mock.start();
	return {
		url,
		openaiBaseUrl: `${url}/v1`,
		journal: () => mock.getRequests(),
		requests: () => [...seen],
		resetMatchCounts: () => {
			mock.resetMatchCounts();
		},
		close: () => mock.stop(),
	};
}

/** Marker words a matrix row puts in the instructions it shares, `PLREV-<id>`. */
const PROMPT_MARK = /PLREV-[A-Z0-9]+/g;

/**
 * With PL_MATRIX_PROMPT_LOG, one line per request: its row and the `PLREV-` words in its system
 * prompt, so a row run in another process can tell which instructions the model saw (#1180).
 * @param {string | null} row
 * @param {import("@copilotkit/aimock").ChatCompletionRequest} req
 */
function logPrompt(row, req) {
	const file = process.env.PL_MATRIX_PROMPT_LOG;
	if (!file || !row) return;
	const system = req.messages
		.filter((m) => m.role === "system" || m.role === "developer")
		.map(textOf)
		.join("\n");
	const marks = [...new Set(system.match(PROMPT_MARK) ?? [])].sort();
	appendFileSync(file, `${JSON.stringify({ row, system: marks })}\n`);
}

/**
 * What a request looked like, without the agent's prompt: the tools offered, and the
 * opening of its last message. aimock's journal drops bodies over 64 KB, as most are.
 * @param {import("@copilotkit/aimock").ChatCompletionRequest} req
 */
export function requestSummary(req) {
	const last = req.messages.at(-1);
	const row = req.messages
		.filter((m) => m.role === "user")
		.map((m) => /\[row:([a-z0-9-]+)\]/.exec(textOf(m))?.[1])
		.find(Boolean);
	return {
		model: req.model,
		tools: (req.tools ?? []).map(
			(t) => `${t.namespace ? `${t.namespace}/` : ""}${t.function.name}`,
		),
		last: `${last?.role ?? "?"}: ${last ? textOf(last).slice(0, 160) : ""}`,
		row: row ?? null,
		// Tool-definition characters PrismaLens's own tools cost this request (#848).
		plDefChars: (req.tools ?? [])
			.filter(isPrismaLens)
			.reduce((n, t) => n + JSON.stringify(t).length, 0),
		searchResults: searchResults(req),
	};
}

/**
 * `pl_tools_search` results the request carries back to the model, characters by call id.
 * @param {import("@copilotkit/aimock").ChatCompletionRequest} req
 */
function searchResults(req) {
	/** @type {Record<string, number>} */
	const out = {};
	for (const m of req.messages)
		for (const c of m.tool_calls ?? [])
			if (endsWith("pl_tools_search").test(c.function.name)) {
				const result = req.messages.find(
					(r) => r.role === "tool" && r.tool_call_id === c.id,
				);
				if (result) out[c.id] = textOf(result).length;
			}
	return out;
}
