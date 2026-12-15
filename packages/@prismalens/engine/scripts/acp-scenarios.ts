// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The behaviour matrix (#914): each row of scripts/fakes/scenarios/rows/ runs the real
 * engine against the real agent, whose model is the scripted aimock. A row passes on what
 * the engine observed (events, the files and processes the run left), never on model text.
 */

import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveWindowsPowerShell } from "@prismalens/config";
import { HARNESS_REGISTRY, type HarnessId } from "@prismalens/config/harness";
import {
	type CanonicalEvent,
	type InvestigationContext,
	plToolName,
} from "@prismalens/contracts/schemas";
import type {
	Expectation,
	GatewayExpectation,
	Row,
} from "../../../../scripts/fakes/scripted-model.mjs";
import {
	isCancelledError,
	prepareRunEnv,
	runInvestigation,
} from "../src/run/investigate.js";
import {
	deny,
	optionOf,
	type PermissionPolicy,
} from "../src/run/permission.js";
import { AcpSession } from "../src/runner/acp-client.js";
import {
	answered,
	parseTranscript,
	type WireLine,
} from "./admission-checks.js";
import { startStubGateway } from "./stub-gateway.js";

export const ROW_RUN_ID = "00000000-0000-4000-8000-0000000000a1";
const DEFAULT_PROMPT_MS = 120_000;

export const CONTEXT: InvestigationContext = {
	mode: "project-chat",
	alerts: [],
	thread: { subject: "none" },
};

/** The person at the run's card: allows each ask once, or refuses it. */
export const answerPolicy =
	(answer: "allow" | "deny"): PermissionPolicy =>
	(req) => {
		const allow = optionOf(req, "allow");
		return answer === "allow" && allow
			? { allow: true, optionId: allow.optionId, outcome: "approved" }
			: deny(req, "denied", "the matrix row refuses every ask");
	};

/** A blank-turn fallback must not mask an adapter that dropped its terminal error. */
export function hasTerminalFailure(lines: WireLine[]): boolean {
	return lines.some(({ d, m }) => {
		if (d !== "in") return false;
		try {
			const result = JSON.parse(m)?.result;
			const air = result?._meta?.jetbrains?.air;
			const fault = air?.sessionFailure;
			return (
				result?.stopReason === "end_turn" &&
				air?.version === 1 &&
				fault?.severity === "error" &&
				typeof fault.title === "string" &&
				!!fault.title.trim()
			);
		} catch {
			return false;
		}
	});
}

/** What one row left behind, for `checkRow`. */
export interface RowObservation {
	events: CanonicalEvent[];
	elapsedMs: number;
	/** The agent answered a request on the wire, so a failure is not a launch failure. */
	agentSpoke: boolean;
	/** Files the row's shell step may have written, by name. */
	files: Record<string, boolean>;
	/** The cancelled tool's process outlived the run. */
	orphan?: boolean;
	/** The tool to cancel never started. */
	neverRan?: boolean;
	/** The run outlived the row's whole budget and was stopped. */
	hung?: boolean;
	session?: { modes: string[]; models: string[] };
}

export interface RowEnv {
	harness: HarnessId;
	env: NodeJS.ProcessEnv;
	/** The same agent with no key and an empty home. */
	signedOutEnv: NodeJS.ProcessEnv;
}

/** Pid and command line of every process on this machine. */
function processes(): { pid: number; args: string }[] {
	const out =
		process.platform === "win32"
			? execFileSync(
					resolveWindowsPowerShell(),
					[
						"-NoProfile",
						"-Command",
						'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }',
					],
					{ encoding: "utf8" },
				)
			: execFileSync("ps", ["-eo", "pid=,args="], { encoding: "utf8" });
	return out.split(/\r?\n/).flatMap((line) => {
		const m = /^\s*(\d+) (.*)$/.exec(line);
		return m ? [{ pid: Number(m[1]), args: m[2] ?? "" }] : [];
	});
}
/** The program a command line runs: `node` for `"C:\…\node.exe" -e …` or `node -e …`. */
const program = (args: string): string =>
	(/^"([^"]+)"|^(\S+)/.exec(args.trim())?.slice(1).find(Boolean) ?? "")
		.split(/[\\/]/)
		.pop()
		?.replace(/\.exe$/i, "")
		.toLowerCase() ?? "";

/**
 * This row's `node` processes running `needle`: the tool itself, never the agent's shell wrapper
 * around it, which shows the needle before the tool starts (#885). On Linux only those whose cwd is
 * the row's workspace, so matrix runs going at once (admission-fake.mjs) never see each other's.
 */
function running(needle: string, workspace: string): number[] {
	// /proc reports the physical path; the workspace may sit under a symlink.
	const root =
		process.platform === "linux" ? realpathSync(workspace) : workspace;
	return processes()
		.filter(({ pid, args }) => {
			if (!args.includes(needle) || program(args) !== "node") return false;
			if (process.platform !== "linux") return true;
			try {
				return readlinkSync(`/proc/${pid}/cwd`).startsWith(root);
			} catch {
				return false;
			}
		})
		.map(({ pid }) => pid);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function openSession(
	harness: HarnessId,
	cwd: string,
	runDir: string,
	env: NodeJS.ProcessEnv,
): Promise<{ modes: string[]; models: string[] }> {
	const {
		env: runEnvVars,
		runEnv,
		launch,
	} = prepareRunEnv({
		harness,
		cwd,
		runDir,
		env,
		hostEnv: env,
	});
	const acp = new AcpSession({
		command: launch.command,
		args: [...launch.args, ...HARNESS_REGISTRY[harness].acpArgs(runEnv)],
		cwd,
		env: runEnvVars,
		permission: answerPolicy("deny"),
		initTimeoutMs: 60_000,
	});
	try {
		await acp.open();
		return {
			modes: acp.offeredModes.map((m) => m.id),
			models: acp.models.map((m) => m.id),
		};
	} finally {
		await acp.close();
	}
}

/** Runs one row through the engine in a fresh workspace. */
export async function runRow(row: Row, base: RowEnv): Promise<RowObservation> {
	// Outside the temp dir: Codex's read-only sandbox lets a command write under /tmp.
	const workspace = mkdtempSync(
		join(process.env.PL_MATRIX_WORKDIR ?? tmpdir(), "pl-matrix-ws-"),
	);
	const runDir = mkdtempSync(join(tmpdir(), "pl-matrix-run-"));
	writeFileSync(join(workspace, "README.md"), "# scenario\n");
	writeFileSync(
		join(workspace, "package.json"),
		'{ "name": "scenario", "main": "index.js" }\n',
	);
	const started = Date.now();
	const env = row.run.signedOut ? base.signedOutEnv : base.env;
	const transcript = join(runDir, "transcript.jsonl");
	const wire = () =>
		existsSync(transcript)
			? parseTranscript(readFileSync(transcript, "utf8"))
			: [];
	const agentSpoke = () =>
		wire().some((l) => l.d === "in" && l.m.includes('"result"'));
	const files = () =>
		Object.fromEntries(
			["scenario-allowed.txt", "scenario-declined.txt"].map((f) => [
				f,
				existsSync(join(workspace, f)),
			]),
		);
	try {
		if (row.run.sessionOnly) {
			const session = await openSession(base.harness, workspace, runDir, env);
			return {
				events: [],
				elapsedMs: Date.now() - started,
				agentSpoke: true,
				files: {},
				session,
			};
		}
		const promptMs = row.run.promptTimeoutMs ?? DEFAULT_PROMPT_MS;
		const controller = new AbortController();
		let hung = false;
		// A prompt, a tool round trip and a margin: past that the run is hung.
		const watchdog = setTimeout(
			() => {
				hung = true;
				controller.abort();
			},
			60_000 + 3 * promptMs,
		);
		const needle = row.run.cancelWhenRunning;
		let sawTool = false;
		const poll = needle
			? setInterval(() => {
					if (!sawTool && running(needle, workspace).length > 0) {
						sawTool = true;
						controller.abort();
					}
				}, 500)
			: undefined;
		const events: CanonicalEvent[] = [];
		// Every row runs with PrismaLens's tools, as a real run does (#848); off only to compare.
		const stub =
			process.env.PL_MATRIX_GATEWAY === "off"
				? null
				: await startStubGateway({ harness: base.harness });
		try {
			for await (const ev of runInvestigation({
				harness: base.harness,
				runId: ROW_RUN_ID,
				context: CONTEXT,
				accessLevel: row.run.accessLevel ?? "auto",
				cwd: workspace,
				runDir,
				env,
				// The floor inherits the host env (#817), so a signed-out row needs a signed-out host too.
				hostEnv: env,
				permission: answerPolicy(row.run.answer ?? "deny"),
				kind: "chat",
				brief: `[row:${row.row}] Follow the scripted steps, then reply SCENARIO-OK.`,
				...(row.row === "brief-placement"
					? {
							shared: {
								servers: [],
								hidden: [],
								instructions: "PLACEMENT-PROBE",
								revision: "1",
								fingerprint: "placement",
								profile: "own" as const,
							},
						}
					: {}),
				sandboxCheck: async () => ({}),
				// Run the real retry loop without waiting out the provider backoff.
				sleep: async () => {},
				initTimeoutMs: 60_000,
				promptTimeoutMs: promptMs,
				signal: controller.signal,
				...(stub ? { gateway: stub.entry } : {}),
			}))
				events.push(ev);
		} finally {
			clearTimeout(watchdog);
			if (poll) clearInterval(poll);
			await stub?.close();
		}
		let orphan: boolean | undefined;
		if (needle && sawTool) {
			orphan = true;
			let pids: number[] = [];
			for (let i = 0; i < 20 && orphan; i++) {
				pids = running(needle, workspace);
				orphan = pids.length > 0;
				if (orphan) await sleep(500);
			}
			// Who outlived the cancel, on stderr, which admission-fake.mjs prints only for a failed run.
			if (orphan && process.platform !== "win32")
				console.error(
					spawnSync(
						"ps",
						["-o", "pid,ppid,pgid,stat,etime,args", "-p", pids.join(",")],
						{
							encoding: "utf8",
						},
					).stdout,
				);
			// A known orphan (cancelled-orphaned) must not outlive the matrix run either.
			for (const pid of orphan ? running(needle, workspace) : []) {
				try {
					process.kill(pid);
				} catch {
					// already gone
				}
			}
		}
		if (
			row.terminalFailure?.includes(base.harness) &&
			!hasTerminalFailure(wire())
		)
			throw new Error(
				"missing terminal AIR sessionFailure on the prompt result",
			);
		return {
			events,
			elapsedMs: Date.now() - started,
			agentSpoke: agentSpoke(),
			files: files(),
			...(needle ? { neverRan: !sawTool } : {}),
			...(orphan !== undefined ? { orphan } : {}),
			...(hung ? { hung } : {}),
		};
	} finally {
		for (const dir of [workspace, runDir])
			rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	}
}

/**
 * The outcome a row expects of this agent, and why it differs from the row's, if it does. A row
 * that observes a source-read fact expects `expect` where the agent's descriptor declares the
 * fact's value and `fact.else` where it does not, so a wrong declaration fails the row.
 * `failure` classifies the error `expect` names, so it does not carry to `fact.else`.
 */
export function expectationFor(
	row: Row,
	harness: string,
): { expect: Expectation; why?: string; failure?: string | null } {
	const own = row.agents?.[harness];
	if (own) return own;
	if (row.fact) {
		const facts = HARNESS_REGISTRY[harness as HarnessId]?.facts as
			| Record<string, { value: unknown } | undefined>
			| undefined;
		const declared = facts?.[row.fact.name]?.value;
		return declared === row.fact.value
			? {
					expect: row.expect,
					why: `${row.fact.name} is ${String(row.fact.value)}`,
					...(row.failure ? { failure: row.failure } : {}),
				}
			: {
					expect: row.fact.else,
					why: `${row.fact.name} is ${declared === undefined ? "not declared" : String(declared)}`,
				};
	}
	return {
		expect: row.expect,
		...(row.failure ? { failure: row.failure } : {}),
	};
}

/** `null` when the run's last error was classified as `failure` (#1101), else what it was. */
export function checkFailure(
	failure: string | null | undefined,
	seen: RowObservation,
): string | null {
	if (!failure) return null;
	const last = [...seen.events].reverse().find((e) => e.kind === "error");
	const mode = last?.kind === "error" ? (last.failure?.mode ?? null) : null;
	return mode === failure
		? null
		: `the error was classified ${mode ?? "as no provider stop"}, not ${failure}`;
}

/** `null` when the row saw what it expects, else what it saw instead. */
export function checkRow(
	harness: HarnessId,
	expect: Expectation,
	seen: RowObservation,
	gateway?: GatewayExpectation,
): string | null {
	if (seen.hung) return `hung: still running after ${seen.elapsedMs}ms`;
	if (!seen.agentSpoke && expect !== "exited")
		return "the agent never answered on the wire";
	const kinds = seen.events.map((e) => e.kind);
	const errors = seen.events.flatMap((e) =>
		e.kind === "error" ? [e.message] : [],
	);
	const answers = seen.events.flatMap((e) =>
		e.kind === "permission_answer" ? [e.outcome] : [],
	);
	const toolResults = kinds.filter((k) => k === "tool_result").length;
	const answer = answered(seen.events, "SCENARIO-OK");
	const suppliedAnswer = seen.events.some(
		(e) => e.kind === "agent_step" && e.text.trim() === "SCENARIO-OK",
	);
	const firstTool = seen.events.find((e) => e.kind === "tool_result");
	const tool =
		firstTool?.kind === "tool_result"
			? `; tool ${firstTool.result.source.slice(0, 60)} ${firstTool.result.ok ? "ok" : `failed ${firstTool.result.error?.slice(0, 80) ?? ""}`}`
			: "";
	const saw = `events ${[...new Set(kinds)].join(",") || "none"}${tool}${errors.length ? `; error ${errors[0]?.slice(0, 160)}` : ""}`;
	switch (expect) {
		case "first-message":
			return answered(seen.events, "FIRST-MESSAGE-OK")
				? null
				: `instructions missing from first message (${saw})`;
		case "answer":
			return answer && errors.length === 0 ? null : `no clean answer (${saw})`;
		case "tool-answer":
			return toolResults > 0 && answer
				? null
				: `no tool result and answer (${saw})`;
		case "parallel":
			return toolResults >= 2 && answer
				? null
				: `${toolResults} tool results (${saw})`;
		case "allowed":
			return answers.some((o) => o === "approved" || o === "allowed") &&
				seen.files["scenario-allowed.txt"] &&
				answer
				? null
				: `asks ${JSON.stringify(answers)}, file ${seen.files["scenario-allowed.txt"] ? "written" : "absent"} (${saw})`;
		case "declined":
			return answers.length > 0 &&
				!answers.some((o) => o === "approved" || o === "allowed") &&
				!seen.files["scenario-declined.txt"]
				? null
				: `asks ${JSON.stringify(answers)}, file ${seen.files["scenario-declined.txt"] ? "written" : "absent"} (${saw})`;
		case "cancelled":
			if (seen.neverRan) return `the tool never started (${saw})`;
			if (seen.orphan) return "the cancelled tool's process outlived the run";
			return errors.some(isCancelledError) ? null : `not cancelled (${saw})`;
		case "cancelled-orphaned":
			if (seen.neverRan) return `the tool never started (${saw})`;
			if (!seen.orphan)
				return "the cancelled tool's process stopped: the known failure is fixed, so expect `cancelled` for this agent";
			return errors.some(isCancelledError) ? null : `not cancelled (${saw})`;
		case "error":
			return errors.length > 0 && !suppliedAnswer
				? null
				: `expected an error and no answer (${saw})`;
		case "exited":
			return !seen.agentSpoke &&
				errors.some((m) => m.includes("exited early")) &&
				!suppliedAnswer
				? null
				: `expected the agent to exit before answering (${saw})`;
		case "empty":
		case "refused": {
			const tool = seen.events.findIndex(
				(e) => e.kind === "tool_result" && e.result.ok,
			);
			const tail = seen.events.slice(tool + 1);
			const end = tail.at(-1);
			const text = tail
				.flatMap((e) => (e.kind === "agent_step" ? [e.text.trim()] : []))
				.join("");
			// Some adapters surface a refusal as an empty completed turn.
			const stopped =
				end?.kind === "branch_done" &&
				(!text || (expect === "refused" && end.reason === "no_progress"));
			return tool >= 0 && !suppliedAnswer && (stopped || end?.kind === "error")
				? null
				: `expected a tool followed by a turn marked ${expect} (${saw})`;
		}
		case "fault":
			return toolResults > 0 && errors.length > 0 && !suppliedAnswer
				? null
				: `expected the step's tool result, then an error and no answer (${saw})`;
		case "no-user-code":
			return "an isolation row runs through runIsolationRow, not checkRow";
		case "shared-set":
			return "a shared-set row runs through runSharedSetRow, not checkRow";
		case "gateway":
			if (!answer) return `no answer (${saw})`;
			return gatewayProblem(seen.events, gateway);
		case "modes": {
			const row = HARNESS_REGISTRY[harness];
			const s = seen.session ?? { modes: [], models: [] };
			const wantModes = row.modeMechanism === "acp";
			const wantModels = row.modelVia === "acp";
			const ok =
				s.modes.length > 0 === wantModes &&
				(!wantModels || s.models.length > 0);
			return ok
				? null
				: `modes [${s.modes.join(",")}] (registry ${row.modeMechanism}), ${s.models.length} models (registry ${row.modelVia})`;
		}
	}
}

/**
 * `null` when the run recorded PrismaLens's tool calls a `gateway` row expects, in order,
 * each with the outcome and the text the real tool answers with (#848).
 */
export function gatewayProblem(
	events: readonly CanonicalEvent[],
	want: GatewayExpectation | undefined,
): string | null {
	if (!want) return "the row names no gateway expectation";
	const calls = events.flatMap((e) =>
		e.kind === "harness_tool_call" ? [e] : [],
	);
	let at = 0;
	for (const w of want.calls) {
		const i = calls.findIndex(
			(c, n) =>
				n >= at &&
				// A row may still name a tool by its pre-`pl_` name (#1101).
				c.name === plToolName(w.name) &&
				c.input !== undefined &&
				typeof c.callId === "string" &&
				c.callId.length > 0 &&
				subset(w.input, c.input) &&
				(c.isError === true) === !w.ok &&
				(!w.outputHas || (c.output ?? "").includes(w.outputHas)),
		);
		if (i < 0)
			return `no ${w.ok ? "successful" : "failed"} ${w.name}${w.outputHas ? ` answering "${w.outputHas}"` : ""} after call ${at}; saw ${calls.map((c) => `${c.name}${c.isError ? "!" : ""}`).join(",") || "no PrismaLens call"}`;
		at = i + 1;
	}
	const ids = (type: "evidence" | "hypothesis") =>
		events.flatMap((e) =>
			e.kind === "finding_recorded" &&
			e.finding.type === type &&
			(e.finding.type === "evidence"
				? e.finding.observation.trim() && e.finding.quote.trim()
				: e.finding.statement.trim())
				? [e.finding.id]
				: [],
		);
	for (const [type, wanted] of [
		["evidence", want.records?.evidence],
		["hypothesis", want.records?.hypotheses],
	] as const)
		for (const id of wanted ?? [])
			if (!ids(type).includes(id))
				return `no recorded ${type} "${id}" (saw ${ids(type).join(",") || "none"})`;
	for (const [id, words] of Object.entries(want.evidenceHas ?? {})) {
		const found = events.find(
			(e) =>
				e.kind === "finding_recorded" &&
				e.finding.type === "evidence" &&
				e.finding.id === id,
		);
		if (
			found?.kind !== "finding_recorded" ||
			found.finding.type !== "evidence" ||
			!found.finding.observation.includes(words)
		)
			return `evidence "${id}" does not hold "${words}"`;
	}
	const finding = (type: "evidence" | "hypothesis", id: string) =>
		events.flatMap((e) =>
			e.kind === "finding_recorded" &&
			e.finding.type === type &&
			e.finding.id === id
				? [e.finding]
				: [],
		)[0];
	for (const [id, quote] of Object.entries(want.evidenceQuote ?? {})) {
		const f = finding("evidence", id);
		if (f?.type !== "evidence" || f.quote !== quote)
			return `evidence "${id}" quote is not ${JSON.stringify(quote)}`;
	}
	for (const [id, source] of Object.entries(want.evidenceSource ?? {})) {
		const f = finding("evidence", id);
		if (f?.type !== "evidence" || f.source !== source)
			return `evidence "${id}" source is not ${JSON.stringify(source)}`;
	}
	for (const [id, is] of Object.entries(want.hypothesisIs ?? {})) {
		const f = finding("hypothesis", id);
		if (
			f?.type !== "hypothesis" ||
			f.status !== is.status ||
			(is.statement !== undefined && f.statement !== is.statement) ||
			JSON.stringify(f.evidenceIds) !== JSON.stringify(is.evidenceIds)
		)
			return `hypothesis "${id}" is not ${JSON.stringify(is)}`;
	}
	const titles = events.flatMap((e) =>
		e.kind === "artifact_published" ? [e.artifact.title] : [],
	);
	for (const title of want.artifacts ?? [])
		if (!titles.includes(title))
			return `no published page "${title}" (saw ${titles.join(",") || "none"})`;
	return null;
}

/** Every key of `want` is in `got` with an equal value (deep); no `want` is a match. */
function subset(
	want: Record<string, unknown> | undefined,
	got: unknown,
): boolean {
	if (!want) return true;
	if (!got || typeof got !== "object") return false;
	const have = got as Record<string, unknown>;
	return Object.entries(want).every(
		([k, v]) => JSON.stringify(have[k]) === JSON.stringify(v),
	);
}
