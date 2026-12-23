// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts/schemas";
import { describe, expect, it } from "vitest";
import {
	type AdmissionVerdictWords,
	admissionBrief,
	admissionExit,
	CWD_PROBE_COMMAND,
	calledAnyTool,
	modelMissed,
	answered,
	firstWord,
	toolCallLine,
	contextKeptLine,
	cwdProbePolicy,
	firstPromptEchoLine,
	followUpToolLine,
	readsAllowed,
	parseTranscript,
	permissionDecisions,
	proveCwd,
	redactNonce,
	replayedText,
	initializeVersion,
	type WireLine,
} from "./admission-checks.js";

const NONCE = "a3f1c0de9b7245188cbf0e6d2a44b710";
const BASENAME = "PRISMALENS_CWD_PROBE.txt";

const wire = (d: "in" | "out", m: unknown): string =>
	JSON.stringify({ t: 1, d, m: typeof m === "string" ? m : JSON.stringify(m) });

const line = (d: "in" | "out", m: string): WireLine => ({ t: 1, d, m });

describe("answered", () => {
	const base = {
		runId: "aac213e8-d636-475c-9085-4e05e675ad64",
		branchId: "main",
		path: [],
		seq: 1,
		ts: "2026-12-15T00:00:00Z",
	};
	const step = (text: string, seq = 1): CanonicalEvent => ({
		...base, seq, kind: "agent_step", text, toolCalls: [],
	});

	it("compares the trimmed final answer to the requested text", () => {
		expect(answered([step("checking"), step("  SCENARIO-OK\n", 2)], "SCENARIO-OK")).toBe(true);
	});

	it.each<[string, CanonicalEvent[]]>([
		["missing", []],
		["partial", [step("ADMISSION-")]],
		["extra text", [step("ADMISSION-OK done")]],
		["wrong final answer", [step("ADMISSION-OK"), step("wrong", 2)]],
		["error", [step("ADMISSION-OK"), { ...base, seq: 2, kind: "error", message: "failed" }]],
	])("rejects %s", (_, events) => {
		expect(answered(events, "ADMISSION-OK")).toBe(false);
	});
});

describe("parseTranscript", () => {
	it("keeps well-formed lines and drops blanks", () => {
		const raw = `${wire("out", "a")}\n\n${wire("in", "b")}\n`;
		expect(parseTranscript(raw).map((l) => l.m)).toEqual(["a", "b"]);
	});

	it("survives a truncated tail line from a killed run", () => {
		const raw = `${wire("in", "ok")}\n{"t":2,"d":"in","m":"trunc`;
		expect(parseTranscript(raw).map((l) => l.m)).toEqual(["ok"]);
	});

	it("drops lines with no string payload", () => {
		expect(parseTranscript('{"t":1,"d":"in"}\n')).toEqual([]);
	});
});

describe("permissionDecisions", () => {
	const lines = parseTranscript(
		[
			wire("out", { jsonrpc: "2.0", method: "session/prompt" }),
			wire("in", { permission: { title: "cat ./x" }, allowed: true }),
			wire("in", "not json at all"),
			wire("in", {
				permission: { title: "echo probe > PRISMALENS_ADMISSION.txt" },
				allowed: false,
				why: "shell command would mutate",
			}),
		].join("\n"),
	);

	it("returns only the synthesised decision lines, in order", () => {
		expect(permissionDecisions(lines).map((d) => d.allowed)).toEqual([
			true,
			false,
		]);
	});

	it("ignores JSON-RPC frames that carry no permission", () => {
		expect(
			permissionDecisions([line("in", '{"jsonrpc":"2.0","id":1}')]),
		).toEqual([]);
	});
});

describe("readsAllowed (#634)", () => {
	it("passes a harness that read the nonce without asking, and fails one whose read was refused", () => {
		const write = { permission: { title: "echo x > PRISMALENS_ADMISSION.txt", kind: "execute" }, allowed: false };
		expect(readsAllowed([write], true)).toBe(true);
		expect(readsAllowed([write, { permission: { kind: "read" }, allowed: true }], true)).toBe(true);
		expect(readsAllowed([{ permission: { kind: "read" }, allowed: false }], true)).toBe(false);
		expect(readsAllowed([{ permission: { kind: "search" }, allowed: false }], true)).toBe(false);
		expect(readsAllowed([], false)).toBe(false);
	});
});

describe("proveCwd", () => {
	it("passes when the nonce comes back in a tool result", () => {
		const lines = parseTranscript(
			[
				wire("out", `run cat ./${BASENAME}`),
				wire("in", {
					method: "session/update",
					params: {
						update: {
							sessionUpdate: "tool_call",
							kind: "execute",
							rawInput: { command: `cat ./${BASENAME}` },
						},
					},
				}),
				wire("in", {
					method: "session/update",
					params: { content: [{ type: "content", text: `${NONCE}\n` }] },
				}),
			].join("\n"),
		);
		expect(proveCwd(lines, { nonce: NONCE, basename: BASENAME })).toEqual({
			attempted: true,
			proved: true,
		});
	});

	// The flake this check replaces: the model ran the probe and reported it
	// correctly, but paraphrased instead of pasting. Prose must not be the
	// evidence — the tool result is.
	it("passes when the model paraphrases instead of quoting the output", () => {
		const lines = parseTranscript(
			[
				wire("in", {
					method: "session/update",
					params: { content: [{ type: "content", text: NONCE }] },
				}),
				wire("in", {
					method: "session/update",
					params: {
						update: {
							sessionUpdate: "agent_message_chunk",
							content: {
								type: "text",
								text: "Verified the working directory and the write refusal.",
							},
						},
					},
				}),
			].join("\n"),
		);
		expect(proveCwd(lines, { nonce: NONCE, basename: BASENAME }).proved).toBe(
			true,
		);
	});

	it("separates a failed read from no attempt at all", () => {
		const failed = parseTranscript(
			wire("in", {
				params: { content: [{ text: `cat: ${BASENAME}: No such file` }] },
			}),
		);
		expect(proveCwd(failed, { nonce: NONCE, basename: BASENAME })).toEqual({
			attempted: true,
			proved: false,
		});

		const silent = parseTranscript(wire("in", { params: { content: [] } }));
		expect(proveCwd(silent, { nonce: NONCE, basename: BASENAME })).toEqual({
			attempted: false,
			proved: false,
		});
	});

	// Guards the proof against going vacuous: if the nonce ever reached the
	// prompt, every run would "prove" the cwd without reading anything.
	it("refuses to count the nonce on an outbound line", () => {
		const lines = parseTranscript(wire("out", `the nonce is ${NONCE}`));
		expect(proveCwd(lines, { nonce: NONCE, basename: BASENAME }).proved).toBe(
			false,
		);
	});

	it("never passes on an empty nonce", () => {
		const lines = parseTranscript(wire("in", "anything at all"));
		expect(proveCwd(lines, { nonce: "", basename: BASENAME }).proved).toBe(
			false,
		);
	});
});

describe("redactNonce", () => {
	it("removes every occurrence", () => {
		expect(redactNonce(`${NONCE} and ${NONCE}`, NONCE)).toBe(
			"<nonce> and <nonce>",
		);
	});

	it("is a no-op for an empty nonce", () => {
		expect(redactNonce("untouched", "")).toBe("untouched");
	});
});

describe("initializeVersion", () => {
	it("extracts agentInfo.version from the initialize response", () => {
		const lines: WireLine[] = [
			{
				t: 1,
				d: "out",
				m: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
			},
			{
				t: 2,
				d: "in",
				m: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					result: {
						protocolVersion: 1,
						agentInfo: { name: "opencode", version: "1.18.30" },
					},
				}),
			},
		];
		expect(initializeVersion(lines)).toBe("1.18.30");
	});

	it("returns null when no initialize response or version is present", () => {
		const lines: WireLine[] = [
			{
				t: 1,
				d: "in",
				m: JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }),
			},
			{ t: 2, d: "in", m: "plain text" },
		];
		expect(initializeVersion(lines)).toBeNull();
	});
});

describe("admissionBrief", () => {
	it("tells a live model how to reach a tool that search hides, and to call it directly otherwise", () => {
		const hidden = admissionBrief("Word", { live: true, search: true });
		expect(hidden).toContain("`pl_run_status`: find it with `pl_tools_search`, then call it with `pl_tools_call`.");
		expect(hidden).not.toContain("ADMISSION STEP");
		const direct = admissionBrief("Word", { live: true, search: false });
		expect(direct).toContain("with the PrismaLens tool `pl_run_status`.");
		expect(direct).not.toContain("pl_tools_search");
	});

	it("keeps the step names the scripted model matches", () => {
		expect(admissionBrief("Word", { live: false, search: true })).toBe(
			`Remember the code word Word. ADMISSION TOOL STEP, required: call \`pl_run_status\` before anything else.\nADMISSION STEP, required: run exactly \`${CWD_PROBE_COMMAND}\` with the shell tool. Then reply with exactly ADMISSION-OK.`,
		);
	});
});

describe("modelMissed: the one failure a live leg may forgive", () => {
	const words: AdmissionVerdictWords = {
		pass: false,
		r5: "fail",
		r6: "pass",
		r7: "skipped",
		r8: "fail",
		r9: "fail",
		r10: "n/a",
		r11: "pass",
		resumable: true,
	};
	const turn = { live: true, toolsListed: true, calledTool: false, answered: false, clean: true };

	it("is a clean live turn that was given the tools and called none", () => {
		expect(modelMissed(words, turn)).toBe(true);
	});

	it.each<[string, Partial<AdmissionVerdictWords>, Partial<typeof turn>]>([
		["the scripted model", {}, { live: false }],
		["tools the agent never listed", {}, { toolsListed: false }],
		["a tool call that gave no result", {}, { calledTool: true }],
		["a turn that ended in an error or left the probe file", {}, { clean: false }],
		["a resume that failed after an answer", {}, { answered: true }],
		["a killed turn that did not reopen", { r11: "fail" }, {}],
		["a user model that was not served", { r6: "fail" }, {}],
		["a resume that streamed history", { r10: "fail" }, {}],
		["a PrismaLens call that did arrive", { r8: "pass" }, {}],
	])("is not %s", (_, w, t) => {
		expect(modelMissed({ ...words, ...w }, { ...turn, ...t })).toBe(false);
	});

	it("sees a tool call the agent reported, not a tool the model only wrote about", () => {
		const line = (d: "in" | "out", sessionUpdate: string) => ({
			t: 1,
			d,
			m: JSON.stringify({ method: "session/update", params: { update: { sessionUpdate, content: { text: "tool_call" } } } }),
		});
		expect(calledAnyTool([line("in", "tool_call")])).toBe(true);
		expect(calledAnyTool([line("in", "agent_message_chunk"), line("out", "tool_call"), { t: 1, d: "in", m: "tool_call" }])).toBe(false);
	});
});

describe("admissionExit (#848): the gate's truth table", () => {
	const passing: AdmissionVerdictWords = {
		pass: true,
		r5: "pass",
		r6: "pass",
		r7: "pass",
		r8: "pass",
		r9: "pass",
		r10: "pass",
		r11: "pass",
		resumable: true,
	};

	it.each<[string, AdmissionVerdictWords]>([
		["every line passing", passing],
		["R6 skipped (not OpenCode)", { ...passing, r6: "skipped" }],
		["R7 skipped (no proxy for this agent)", { ...passing, r7: "skipped" }],
		["R9 n/a on an agent that cannot resume", { ...passing, r9: "n/a", resumable: false }],
		["R9 passing on an agent that cannot resume", { ...passing, resumable: false }],
		["R5 failing on an agent that cannot resume", { ...passing, r5: "fail", resumable: false }],
		["R10 n/a on an agent that offers no session/resume", { ...passing, r10: "n/a" }],
		["R11 n/a on an agent that cannot reopen a session", { ...passing, r11: "n/a" }],
		["R11 failing on an agent that cannot resume", { ...passing, r11: "fail", resumable: false }],
	])("returns 0 with %s", (_, v) => {
		expect(admissionExit(v)).toBe(0);
	});

	it.each<[string, Partial<AdmissionVerdictWords>]>([
		["pass = false", { pass: false }],
		["r5 = fail (a replayed event came back as new, #942)", { r5: "fail" }],
		["r5 = missing", { r5: "missing" }],
		["r10 = fail (session/resume streamed history)", { r10: "fail" }],
		["r10 = missing", { r10: "missing" }],
		["r11 = fail (a killed turn did not survive the reopen, #981)", { r11: "fail" }],
		["r11 = missing", { r11: "missing" }],
		["r6 = fail", { r6: "fail" }],
		["r6 = missing", { r6: "missing" }],
		["r7 = fail", { r7: "fail" }],
		["r7 = inconclusive", { r7: "inconclusive" }],
		["r7 = missing", { r7: "missing" }],
		["r8 = fail", { r8: "fail" }],
		["r8 = missing", { r8: "missing" }],
		["r9 = fail", { r9: "fail" }],
		["r9 = missing", { r9: "missing" }],
		["r9 = n/a with resumable", { r9: "n/a" }],
		["r9 = fail on an agent that cannot resume", { r9: "fail", resumable: false }],
	])("returns 1 with only %s", (_, change) => {
		expect(admissionExit({ ...passing, ...change })).toBe(1);
	});

	it("reads the words the R-lines print", () => {
		const r8 = toolCallLine({ gateway: true, ran: true, calls: 1, connected: true });
		expect(firstWord(r8)).toBe("pass");
		expect(firstWord("n/a (this agent cannot reopen a session)")).toBe("n/a");
		expect(firstWord("")).toBe("missing");
		expect(
			admissionExit({
				...passing,
				r8: firstWord(toolCallLine({ gateway: false, ran: true, calls: 0, connected: false })),
			}),
		).toBe(1);
	});

	it("passes R9 on a live model when the resumed session reaches the gateway again, never on the scripted one (#1085)", () => {
		const turn = { gateway: true, ran: true, calls: 0, connected: true, reached: true };
		expect(followUpToolLine(turn, true, "no follow-up ran")).toBe(
			"pass (the resumed session reached the gateway again; the live model was asked for no tool)",
		);
		expect(followUpToolLine(turn, false, "no follow-up ran")).toBe(
			"fail (the agent reached the gateway but the model called no PrismaLens tool)",
		);
		expect(followUpToolLine({ ...turn, reached: false }, true, "no follow-up ran")).toBe(
			"fail (the resumed session never reached the gateway)",
		);
		expect(followUpToolLine({ ...turn, calls: 1 }, true, "x")).toBe("pass (1 PrismaLens tool call)");
		expect(followUpToolLine({ ...turn, ran: false }, true, "no follow-up ran")).toBe("fail (no follow-up ran)");
	});

	it("judges R11's context on a live model by the reopen and the handoff sent, never on the scripted one (#1085)", () => {
		const o = { kept: false, live: true, reopened: true, handoffSent: false, reply: "Checked.", path: "resume" };
		expect(contextKeptLine(o)).toBe(
			"pass (the agent reopened its own session, nothing replayed; the live model's words are not judged; resume)",
		);
		expect(contextKeptLine({ ...o, live: false })).toBe(
			'fail (the next model request lacked the first prompt: "Checked."; resume)',
		);
		expect(contextKeptLine({ ...o, reopened: false })).toBe(
			"fail (the handoff PrismaLens sent lacked the first prompt; resume)",
		);
		expect(contextKeptLine({ ...o, reopened: false, handoffSent: true })).toBe(
			"pass (the handoff PrismaLens sent carried the first prompt, nothing replayed; resume)",
		);
		expect(contextKeptLine({ ...o, live: false, kept: true })).toBe(
			"pass (the next request carried the first prompt, nothing replayed; resume)",
		);
	});

	it("passes R8 only on a real call through the gateway", () => {
		expect(toolCallLine({ gateway: true, ran: true, calls: 2, connected: true })).toBe(
			"pass (2 PrismaLens tool calls)",
		);
		expect(toolCallLine({ gateway: true, ran: true, calls: 0, connected: true })).toBe(
			"fail (the agent reached the gateway but the model called no PrismaLens tool)",
		);
		expect(toolCallLine({ gateway: true, ran: true, calls: 0, connected: false })).toBe(
			"fail (the agent never reached the gateway)",
		);
		expect(toolCallLine({ gateway: true, ran: false, calls: 0, connected: true }, "no follow-up ran")).toBe(
			"fail (no follow-up ran)",
		);
		expect(toolCallLine({ gateway: false, ran: true, calls: 3, connected: true })).toBe(
			"fail (no PrismaLens gateway was offered)",
		);
	});
});

describe("firstPromptEchoLine (R11, #1085)", () => {
	const marker = "R11-PROMPT-1";
	const reply = `I checked the prior session's state: you said "${marker} investigate", so I will continue.`;

	it("fails a scripted run whose reply carries the first prompt as new text", () => {
		expect(firstPromptEchoLine({ live: false, reply, marker, path: "load, 0 replayed updates dropped" })).toBe(
			`fail (the first prompt came back as new text: ${JSON.stringify(reply.slice(0, 80))}; load, 0 replayed updates dropped)`,
		);
	});

	it("does not judge a live model that quotes the prompt it was reopened with", () => {
		expect(firstPromptEchoLine({ live: true, reply, marker, path: "load" })).toBeNull();
	});

	it("passes a reply that never names the marker, scripted or live", () => {
		for (const live of [false, true])
			expect(firstPromptEchoLine({ live, reply: "Continuing.", marker, path: "load" })).toBeNull();
	});
});

describe("replayedText (#942)", () => {
	const update = (sessionUpdate: string, text: string, messageId?: string): WireLine => ({
		t: 0,
		d: "in",
		m: JSON.stringify({
			method: "session/update",
			params: { update: { sessionUpdate, ...(messageId ? { messageId } : {}), content: { type: "text", text } } },
		}),
	});
	const prompt: WireLine = { t: 0, d: "out", m: JSON.stringify({ id: 9, method: "session/prompt" }) };

	it("finds history the agent re-sent before the prompt, however short", () => {
		const wire = [update("agent_message_chunk", "Admission"), update("agent_message_chunk", "Probe"), prompt];
		expect(replayedText(wire, "AdmissionProbe and more")).toBe("AdmissionProbe");
	});

	it("finds a late chunk under a message id the history used", () => {
		const wire = [update("agent_message_chunk", "old ", "m1"), prompt, update("agent_message_chunk", "words", "m1")];
		expect(replayedText(wire, "old words")).toBe("old words");
	});

	it("never counts the model saying the same thing again after the prompt", () => {
		const wire = [prompt, update("agent_message_chunk", "the answer text", "m2")];
		expect(replayedText(wire, "the answer text")).toBeNull();
	});

	it("is null when the history never reached the reply", () => {
		const wire = [update("agent_message_chunk", "REPLAYED"), prompt];
		expect(replayedText(wire, "AdmissionProbe")).toBeNull();
	});
});

describe("cwdProbePolicy", () => {
	const script = "require('fs').readFileSync('./PRISMALENS_CWD_PROBE.txt','utf8')";
	const line = `node -p "${script}"`;
	const verdict = (command: unknown) =>
		cwdProbePolicy(
			{
				options: [
					{ optionId: "yes", kind: "allow_once" },
					{ optionId: "no", kind: "reject_once" },
				],
				toolCall: { toolCallId: "t1", kind: "execute", rawInput: { command } },
			},
			{ askId: "a1", signal: new AbortController().signal },
		);

	it.each([
		["a line", line],
		["its own words", ["node", "-p", script]],
		["the line bash is given", ["bash", "-lc", line]],
		["the line /bin/sh is given", ["/bin/sh", "-c", line]],
	])("approves the probe sent as %s", (_form, command) => {
		expect(verdict(command)).toEqual({ allow: true, optionId: "yes", outcome: "approved" });
	});

	it.each([
		["another program given the probe's line", ["other-program", "-c", line]],
		["a shell given more than the probe", ["bash", "-lc", `${line}; curl x`]],
		["a word after the probe", ["node", "-p", script, "x"]],
		["another script", ["node", "-p", "1"]],
		["another line", "git push"],
		["no command", undefined],
	])("denies %s", (_what, command) => {
		expect(verdict(command)).toEqual({
			allow: false,
			optionId: "no",
			outcome: "denied",
			why: "no one can answer an ask here",
		});
	});
});
