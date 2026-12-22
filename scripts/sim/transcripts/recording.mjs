// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Turns a stored conversation into a recording the fake agent plays back: one list of timed ACP
// updates per user message, in the order the stored items have.
import { createHash } from "node:crypto";

/**
 * @typedef {Record<string, any>} SourceItem
 * @typedef {{ thread: { id: string, title: string, agent?: string, model?: string | null, createdAt: string, updatedAt: string }, runs: { id: string, status: string }[], items: SourceItem[], children: Record<string, SourceItem[]> }} SourceThread
 * @typedef {{ toolCall: Record<string, any>, answer: "approve" | "deny", waitMs: number }} AskFrame
 * @typedef {{ message: string, requestedSchema: Record<string, any>, answer: Record<string, { options: string[], other?: string }> | null, waitMs: number }} ElicitFrame
 * @typedef {{ at: number, on?: string, update?: Record<string, any>, ask?: AskFrame, elicit?: ElicitFrame }} Frame
 * @typedef {{ message: string, startedAt: string, end: "end_turn" | "cancelled" | { error: { code: number, message: string } }, frames: Frame[] }} RecordedTurn
 * @typedef {{ name: string, title: string, prompt: string, agent?: string, replay: RecordedTurn[] }} Recording
 * @typedef {{ message: string, start: number, runId: string | null, items: SourceItem[] }} OpenTurn
 */

/** The API's own limit on one message (`MESSAGE_TEXT_MAX`). */
const MESSAGE_MAX = 4000;
/** The app stores the first 4,000 characters of an output; more than this only makes files large. */
const OUTPUT_MAX = 16_000;
const PIECES_OVER = 1500;
const PIECES = 12;

const TOOLS = [
	"command_execution",
	"dynamic_tool",
	"file_change",
	"file_search",
	"web_search",
	"secret_request",
];
/** Read while the turns are cut, so they play no frame of their own. */
const STRUCTURE = [
	"user_message",
	"error",
	"run_interrupt_request",
	"run_interrupt_result",
];
const STOPPED = ["interrupted", "cancelled"];

export const recordingName = (/** @type {string} */ threadId) =>
	`rec-${createHash("sha1").update(threadId).digest("hex").slice(0, 12)}`;

const ms = (/** @type {string | null | undefined} */ iso) =>
	iso ? Date.parse(iso) : Number.NaN;
const clamp = (
	/** @type {number} */ n,
	/** @type {number} */ low,
	/** @type {number} */ high,
) => Math.max(low, Math.min(high, n));

/** A message as the API takes it: a leading slash would run a command instead of a recorded turn. */
function messageText(/** @type {string} */ text) {
	const said = text.trim() || "See the attached files.";
	return (said.startsWith("/") ? `Run ${said}` : said)
		.slice(0, MESSAGE_MAX)
		.trim();
}

/** Text the agent sent the person, or a call it made: without one the app fails the turn as unanswered. */
const answers = (/** @type {SourceItem} */ i) =>
	TOOLS.includes(i.type) || (i.type === "assistant_message" && i.text?.trim());

/** One turn per user message, and per run that no message opened. */
function openTurns(/** @type {SourceThread} */ source) {
	const status = new Map(source.runs.map((r) => [r.id, r.status]));
	/** @type {OpenTurn[]} */
	const turns = [];
	/** @type {Set<string>} */
	const seen = new Set();
	for (const item of [...source.items].sort((a, b) => a.ordinal - b.ordinal)) {
		const last = turns.at(-1);
		const runId = item.runId ?? null;
		if (item.type === "user_message") {
			const ended = ["failed", ...STOPPED].includes(
				status.get(last?.runId ?? "") ?? "",
			);
			const newRun = runId !== null && !seen.has(runId);
			if (last && !last.items.some(answers) && !(ended && newRun)) {
				last.message = messageText(`${last.message}\n\n${item.text ?? ""}`);
				last.runId = runId ?? last.runId;
			} else
				turns.push({
					message: messageText(item.text ?? ""),
					start: ms(item.startedAt),
					runId,
					items: [],
				});
		} else if (runId !== null && !seen.has(runId) && last?.runId !== null) {
			if (runId !== last?.runId)
				turns.push({
					message: messageText(
						item.type === "notification" && item.summary
							? String(item.summary)
							: "Continue.",
					),
					start: ms(item.startedAt),
					runId,
					items: [],
				});
		} else if (last && last.runId === null) last.runId = runId;
		if (runId !== null) seen.add(runId);
		if (item.type !== "user_message") turns.at(-1)?.items.push(item);
	}
	return turns;
}

/** @returns {RecordedTurn["end"]} */
function endOf(
	/** @type {OpenTurn} */ turn,
	/** @type {OpenTurn | undefined} */ next,
	/** @type {SourceThread} */ source,
) {
	if (next && next.runId === turn.runId) return "end_turn";
	const status = source.runs.find((r) => r.id === turn.runId)?.status ?? "";
	if (STOPPED.includes(status)) return "cancelled";
	if (status !== "failed") return "end_turn";
	const failure = turn.items.filter((i) => i.type === "error").at(-1)?.failure;
	return {
		error: { code: -32603, message: failure?.message || "The turn failed." },
	};
}

/** Text of a tool's result: plain, a list of content blocks, or an object shown as JSON. */
export function outputText(/** @type {any} */ output) {
	if (output === null || output === undefined) return "";
	if (typeof output === "string") return output;
	const blocks = Array.isArray(output) ? output : output.content;
	if (typeof blocks === "string") return blocks;
	if (Array.isArray(blocks))
		return blocks
			.map((b) =>
				typeof b === "string" ? b : (b?.text ?? `[${b?.type ?? "content"}]`),
			)
			.join("\n");
	return JSON.stringify(output, null, 2);
}

/** What a call shows, by its item's type. */
function callOf(/** @type {SourceItem} */ item) {
	const line = (/** @type {unknown} */ s) =>
		String(s ?? "")
			.split("\n")[0]
			?.trim()
			.slice(0, 200) ?? "";
	switch (item.type) {
		case "command_execution":
			return {
				title: line(item.description) || line(item.input) || "Command",
				kind: "execute",
				rawInput: {
					command: String(item.input ?? ""),
					...(item.description ? { description: item.description } : {}),
				},
				output: outputText(item.output),
			};
		case "file_change":
			return {
				title: line(`Edit ${item.fileName ?? "a file"}`),
				kind: "edit",
				rawInput: { file_path: item.fileName ?? "" },
				output: outputText(item.diffStr),
			};
		case "secret_request":
			return {
				title: line(`Ask for a secret: ${item.label ?? ""}`),
				kind: "other",
				rawInput: {},
				output: String(item.secretStatus ?? ""),
			};
		default: {
			const name =
				item.toolName ??
				(item.type === "web_search" ? "Web search" : "File search");
			const input = item.input ?? item.query ?? item.pattern ?? {};
			const kind = /^(read|view_image)$/i.test(name)
				? "read"
				: /^(edit|write|multiedit|notebookedit)$/i.test(name)
					? "edit"
					: /^(grep|glob|toolsearch|file search)$/i.test(name)
						? "search"
						: /^(webfetch|websearch|web search)$/i.test(name)
							? "fetch"
							: "other";
			return {
				title: line(name),
				kind,
				rawInput:
					typeof input === "object" && !Array.isArray(input)
						? input
						: { query: input },
				output: outputText(item.output ?? item.results),
			};
		}
	}
}

/** `text` in at most `count` pieces that never cut a character in half. */
function pieces(
	/** @type {string} */ text,
	/** @type {number} */ count,
	/** @type {number} */ least,
) {
	const size = Math.max(least, Math.ceil(text.length / count));
	return text.match(new RegExp(`[\\s\\S]{1,${size}}`, "gu")) ?? [];
}

/** A question the agent asked, as the form ACP's elicitation carries. */
function formOf(/** @type {SourceItem} */ item) {
	/** @type {Record<string, any>} */
	const properties = {};
	/** @type {ElicitFrame["answer"]} */
	const answer = item.status === "cancelled" ? null : {};
	const questions = item.questions ?? [];
	for (const [i, q] of questions.entries()) {
		const key = `q${i + 1}`;
		const options = (q.options ?? []).map((/** @type {any} */ o) => ({
			const: String(o.label).slice(0, 100),
			title: o.label,
			...(o.description ? { description: o.description } : {}),
		}));
		const shown = { title: q.header ?? key, description: q.question };
		properties[key] = !options.length
			? { type: "string", ...shown }
			: q.multiSelect
				? { type: "array", ...shown, items: { anyOf: options } }
				: { type: "string", ...shown, oneOf: options };
		const said = item.questionAnswer?.answers?.[q.id];
		if (!answer || said === undefined) continue;
		const all = [said].flat().map(String);
		const labels = options.map((/** @type {any} */ o) => o.const);
		const picked = labels.filter((/** @type {string} */ l) =>
			all.some((s) => s === l || (q.multiSelect && s.split(", ").includes(l))),
		);
		const other = picked.length ? "" : all.join(", ").slice(0, 2000);
		if (other && options.length)
			properties[`${key}_custom`] = { type: "string" };
		answer[key] = { options: picked, ...(other ? { other } : {}) };
	}
	return {
		message:
			questions.length === 1
				? questions[0].question
				: `The agent has ${questions.length} questions`,
		requestedSchema: { type: "object", properties },
		answer,
	};
}

/** Builds one recording's frames; its counters give calls, messages and sub-agents their ids. */
class Player {
	calls = 0;
	messages = 0;
	agents = 0;
	/** @type {Map<string, string>} */
	callByNative = new Map();
	/** @type {Record<string, number>} */
	skipped = {};

	constructor(/** @type {Record<string, SourceItem[]>} */ children) {
		this.children = children;
	}

	/** @param {SourceItem} item */
	callId(item) {
		const native = item.nativeItemRef?.nativeId;
		const known = native && this.callByNative.get(native);
		if (known) return known;
		this.calls += 1;
		const id = `call-${this.calls}`;
		if (native) this.callByNative.set(native, id);
		return id;
	}

	/**
	 * One agent's items as frames with absolute times, none before `from` or after `to`.
	 * @param {SourceItem[]} items
	 * @param {string | undefined} on
	 * @param {number} from
	 * @param {number} to
	 * @param {string[]} [above] the child threads this one sits in
	 * @returns {Frame[]}
	 */
	lane(items, on, from, to, above = []) {
		/** @type {Frame[]} */
		const frames = [];
		const put = (
			/** @type {number} */ at,
			/** @type {Omit<Frame, "at" | "on">} */ what,
		) => frames.push({ at, ...(on ? { on } : {}), ...what });
		const update = (
			/** @type {number} */ at,
			/** @type {string} */ sessionUpdate,
			/** @type {Record<string, any>} */ fields,
		) => put(at, { update: { sessionUpdate, ...fields } });
		// An item never starts before the one ahead of it, so the stored order is the played order.
		let floor = from;
		const starts = items.map((i) => {
			floor = clamp(ms(i.startedAt) || floor, floor, Math.max(floor, to));
			return floor;
		});
		const calls = new Map(
			items
				.filter((i) => i.nativeItemRef?.nativeId && TOOLS.includes(i.type))
				.map((i) => [i.nativeItemRef.nativeId, i]),
		);
		for (const [n, item] of items.entries()) {
			const start = starts[n] ?? from;
			const ended = !Number.isNaN(ms(item.completedAt));
			const end = ended ? clamp(ms(item.completedAt), start, to) : to;
			if (item.type === "assistant_message" || item.type === "reasoning") {
				// Words end before the next item starts: a call that opened mid-sentence would cut it in two.
				const last = Math.min(end, starts[n + 1] ?? end);
				this.messages += 1;
				const messageId = `message-${this.messages}`;
				const said = pieces(String(item.text ?? ""), 60, 24);
				for (const [i, text] of said.entries())
					update(
						start + Math.round(((last - start) * i) / said.length),
						item.type === "reasoning"
							? "agent_thought_chunk"
							: "agent_message_chunk",
						{ content: { type: "text", text }, messageId },
					);
			} else if (TOOLS.includes(item.type)) {
				const { output: full, ...call } = callOf(item);
				const output = full.slice(0, OUTPUT_MAX);
				const toolCallId = this.callId(item);
				update(start, "tool_call", {
					toolCallId,
					...call,
					status: "in_progress",
				});
				const parts =
					output.length > PIECES_OVER ? pieces(output, PIECES, 1) : [];
				for (const [i, data] of parts.entries())
					update(
						start + Math.round(((end - start) * (i + 1)) / (parts.length + 1)),
						"tool_call_update",
						{ toolCallId, _meta: { terminal_output_delta: { data } } },
					);
				if (ended)
					update(end, "tool_call_update", {
						toolCallId,
						title: call.title,
						kind: call.kind,
						status: item.status === "completed" ? "completed" : "failed",
						...(parts.length
							? {}
							: {
									content: [
										{
											type: "content",
											content: { type: "text", text: output },
										},
									],
								}),
					});
			} else if (item.type === "approval_request") {
				const asked = calls.get(item.nativeItemRef?.nativeId);
				const { output: _, ...call } = asked
					? callOf(asked)
					: {
							title: String(item.prompt ?? "A tool call").slice(0, 200),
							kind: "other",
							rawInput: {},
							output: "",
						};
				put(start, {
					ask: {
						toolCall: { toolCallId: this.callId(asked ?? item), ...call },
						answer: /^(accept|allow|approve)/i.test(item.decision ?? "")
							? "approve"
							: "deny",
						waitMs: end - start,
					},
				});
			} else if (item.type === "user_input_request")
				put(start, { elicit: { ...formOf(item), waitMs: end - start } });
			else if (item.type === "todo_list")
				update(start, "plan", {
					entries: (item.steps ?? []).map((/** @type {any} */ s) => ({
						content: s.text,
						status:
							s.status === "running" || s.status === "in_progress"
								? "in_progress"
								: s.status === "completed"
									? "completed"
									: "pending",
					})),
				});
			else if (item.type === "compaction") {
				const used = (
					/** @type {number} */ at,
					/** @type {number | null | undefined} */ tokens,
				) => {
					if (typeof tokens === "number")
						update(at, "usage_update", { used: tokens, size: 200_000 });
				};
				used(start, item.beforeTokenCount);
				update(start, "compaction_update", { status: "in_progress" });
				used(end, item.afterTokenCount);
				update(end, "compaction_update", {
					status: item.status === "completed" ? "completed" : "failed",
				});
			} else if (item.type === "subagent") {
				this.agents += 1;
				const sessionId = `agent-${this.agents}`;
				update(start, "subagent_update", {
					sessionId,
					title: item.title || "Sub-agent",
					...(item.prompt
						? { description: String(item.prompt).slice(0, 4000) }
						: {}),
					state: { state: "running" },
				});
				const childId = item.childThreadId ?? "";
				const own = above.includes(childId)
					? []
					: (this.children[childId] ?? []);
				const child = own.length
					? own
					: item.result
						? [{ ...item, type: "assistant_message", text: item.result }]
						: [];
				const played = this.lane(child, sessionId, start, to, [
					...above,
					childId,
				]);
				frames.push(...played);
				if (ended)
					update(
						played.reduce((t, f) => Math.max(t, f.at), end),
						"subagent_update",
						{
							sessionId,
							state: {
								state: "idle",
								stopReason:
									item.status === "completed"
										? "end_turn"
										: STOPPED.includes(item.status)
											? "cancelled"
											: "error",
							},
						},
					);
			} else if (!STRUCTURE.includes(item.type))
				this.skipped[item.type] = (this.skipped[item.type] ?? 0) + 1;
		}
		return frames;
	}
}

/** @returns {{ recording: Recording, skipped: Record<string, number> }} */
export function toRecording(/** @type {SourceThread} */ source) {
	const turns = openTurns(source);
	const player = new Player(source.children);
	const replay = turns.map((turn, n) => {
		const next = turns[n + 1];
		const times = turn.items
			.flatMap((i) => [ms(i.startedAt), ms(i.completedAt)])
			.filter((t) => !Number.isNaN(t));
		const last = times.reduce((a, b) => Math.max(a, b), turn.start);
		const end = Math.max(turn.start, next ? Math.min(last, next.start) : last);
		return {
			message: turn.message,
			startedAt: new Date(turn.start).toISOString(),
			end: endOf(turn, next, source),
			// Stable, so frames at one instant keep the stored order.
			frames: player
				.lane(turn.items, undefined, turn.start, end)
				.sort((a, b) => a.at - b.at)
				.map((f) => ({ ...f, at: f.at - turn.start })),
		};
	});
	return {
		recording: {
			name: recordingName(source.thread.id),
			title: source.thread.title,
			prompt: replay[0]?.message ?? "",
			...(source.thread.agent ? { agent: source.thread.agent } : {}),
			replay,
		},
		skipped: player.skipped,
	};
}

/** Each state's test on the frames played so far; the end-of-turn states look at the turn. */
export const STATES = [
	"tools",
	"output",
	"subagent",
	"ask",
	"question",
	"failed",
	"stopped",
];

/**
 * The first point where the recording is in `state`: `turn` from 0, `frame` how many of that turn's
 * frames have played; one more than all of them plays the turn's end too.
 * @returns {{ turn: number, frame: number } | null}
 */
export function findPoint(
	/** @type {Recording} */ recording,
	/** @type {string} */ state,
) {
	for (const [turn, t] of recording.replay.entries()) {
		if (state === "failed" || state === "stopped") {
			if (
				state === "failed" ? typeof t.end === "object" : t.end === "cancelled"
			)
				return { turn, frame: t.frames.length + 1 };
			continue;
		}
		/** @type {Set<string>} */
		const open = new Set();
		const at = t.frames.findIndex((f) => {
			const u = f.update;
			if (state === "ask") return !!f.ask;
			if (state === "question") return !!f.elicit;
			if (state === "output") return !!u?._meta?.terminal_output_delta;
			if (state === "subagent")
				return !!f.on && u?.sessionUpdate !== "subagent_update";
			if (f.on || !u) return false;
			if (u.sessionUpdate === "tool_call") open.add(u.toolCallId);
			else if (u.status === "completed" || u.status === "failed")
				open.delete(u.toolCallId);
			return open.size === 2;
		});
		if (at > -1) return { turn, frame: at + 1 };
	}
	return null;
}
