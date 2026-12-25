// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * ACP form elicitation ↔ PendingAsk (#1024). A form whose fields are all selects is a
 * `question` ask; another flat primitive form is an `input` ask; any other form is
 * declined, since nobody could answer it faithfully.
 */
import {
	ASK_OPTIONS_MAX,
	type AskAnswer,
	type AskQuestion,
	type ElicitField,
	type ElicitForm,
	ElicitFormSchema,
	isOwnAnswerOption,
} from "@prismalens/contracts/schemas";
import type { HeldOutcome } from "./permission.js";

/** The `elicitation/create` params PrismaLens reads; url mode is not declared (#1024). */
export interface ElicitationParams {
	mode?: string;
	message?: string;
	requestedSchema?: {
		properties?: Record<string, Record<string, unknown>>;
		required?: string[] | null;
	};
}

export type ElicitationAsk = { title: string } & (
	| { kind: "question"; questions: AskQuestion[] }
	| { kind: "input"; schema: ElicitForm }
);

interface SelectOption {
	value: string;
	label: string;
	description?: string;
	preview?: string;
}

/** The text field an agent adds beside a question's choices for an answer in the person's own words. */
interface OwnAnswer {
	key: string;
	/** The choice that stands for "see my words", sent with them where the agent has one. */
	option?: string;
}

const CUSTOM_SUFFIX = "_custom";
/** codex-acp's option beside a note field (USER_INPUT_OTHER_OPTION). */
const CODEX_OWN_ANSWER = "None of the above";

const codexMeta = (field: Record<string, unknown>) =>
	(field._meta as { codex?: { questionId?: unknown } } | undefined)?.codex;

/** Each question's own-answer field, by the question's key. */
function ownAnswers(params: ElicitationParams): Map<string, OwnAnswer> {
	const props = params.requestedSchema?.properties ?? {};
	const found = new Map<string, OwnAnswer>();
	for (const [key, field] of Object.entries(props)) {
		if (field?.type !== "string" || field.oneOf || field.enum) continue;
		const codex = codexMeta(field)?.questionId;
		if (typeof codex === "string" && props[codex])
			found.set(codex, { key, option: CODEX_OWN_ANSWER });
		else if (
			key.endsWith(CUSTOM_SUFFIX) &&
			props[key.slice(0, -CUSTOM_SUFFIX.length)]
		)
			found.set(key.slice(0, -CUSTOM_SUFFIX.length), { key });
	}
	return found;
}

function str(v: unknown): string | undefined {
	return typeof v === "string" && v.trim() ? v : undefined;
}

/** A preview string under any `_meta` key, where agents put what EnumOption has no slot for. */
function metaPreview(meta: unknown): string | undefined {
	if (!meta || typeof meta !== "object") return undefined;
	for (const v of Object.values(meta as Record<string, unknown>)) {
		const p =
			v && typeof v === "object"
				? (v as { preview?: unknown }).preview
				: undefined;
		if (typeof p === "string" && p) return p.slice(0, 8000);
	}
	return undefined;
}

function options(list: unknown): SelectOption[] | null {
	if (!Array.isArray(list)) return null;
	const out: SelectOption[] = [];
	for (const o of list) {
		if (typeof o === "string") out.push({ value: o, label: o });
		else if (
			o &&
			typeof o === "object" &&
			typeof (o as { const?: unknown }).const === "string"
		) {
			const e = o as Record<string, unknown>;
			const value = e.const as string;
			out.push({
				value,
				label: str(e.title) ?? value,
				...(str(e.description) ? { description: str(e.description) } : {}),
				...(metaPreview(e._meta) ? { preview: metaPreview(e._meta) } : {}),
			});
		} else return null;
	}
	return out;
}

/** A field's choices and whether several may be picked; null when it is not a select. */
function select(
	field: Record<string, unknown>,
): { multi: boolean; options: SelectOption[] } | null {
	if (field.type === "string") {
		const o = options(field.oneOf) ?? options(field.enum);
		if (!o) return null;
		const names = Array.isArray(field.enumNames) ? field.enumNames : null;
		return {
			multi: false,
			options: names
				? o.map((x, i) => ({ ...x, label: str(names[i]) ?? x.label }))
				: o,
		};
	}
	if (
		field.type === "array" &&
		field.items &&
		typeof field.items === "object"
	) {
		const items = field.items as Record<string, unknown>;
		const o = options(items.anyOf) ?? options(items.enum);
		return o ? { multi: true, options: o } : null;
	}
	return null;
}

function selects(params: ElicitationParams) {
	const props = params.requestedSchema?.properties ?? {};
	const fields: {
		key: string;
		multi: boolean;
		options: SelectOption[];
		field: Record<string, unknown>;
	}[] = [];
	const own = ownAnswers(params);
	const ownKeys = new Set([...own.values()].map((o) => o.key));
	for (const [key, field] of Object.entries(props)) {
		if (ownKeys.has(key)) continue;
		const s = select(field);
		if (!s) return null;
		// Beside a field for the person's own words, a choice called "Other" says nothing.
		const real = own.has(key)
			? s.options.filter(
					(o) =>
						o.value !== own.get(key)?.option && !isOwnAnswerOption(o.label),
				)
			: s.options;
		fields.push({
			key,
			multi: s.multi,
			options: real.length ? real : s.options,
			field,
		});
	}
	return { fields, own };
}

/** The question a field asks: codex-acp puts it in the title, the others in the description. */
const promptOf = (field: Record<string, unknown>): string | undefined =>
	codexMeta(field)
		? (str(field.title) ?? str(field.description))
		: str(field.description);

/** What PrismaLens asks the user for an elicitation; null declines it. */
export function elicitationAsk(
	params: ElicitationParams,
): ElicitationAsk | null {
	if (params.mode !== undefined && params.mode !== "form") return null;
	const message = str(params.message) ?? "The agent has a question";
	// An agent's `required` that is not a list of names declines the form, never throws.
	const requiredList: unknown = params.requestedSchema?.required;
	if (
		requiredList != null &&
		!(
			Array.isArray(requiredList) &&
			requiredList.every((k) => typeof k === "string")
		)
	)
		return null;
	const s = selects(params);
	const required = new Set<string>((requiredList as string[] | null) ?? []);
	if (
		s &&
		s.fields.length >= 1 &&
		s.fields.length <= 4 &&
		s.fields.every(
			(f) => f.options.length >= 1 && f.options.length <= ASK_OPTIONS_MAX,
		)
	) {
		const single = s.fields.length === 1;
		const questions = s.fields.map((f) => {
			const codex = !!codexMeta(f.field);
			const header = str(codex ? f.field.description : f.field.title)?.slice(
				0,
				40,
			);
			// An agent's own question can come under a message that says only "Questions".
			const asked =
				s.own.has(f.key) || codex || !single ? promptOf(f.field) : undefined;
			return {
				id: f.key.slice(0, 100),
				prompt: asked ?? (single ? message : (str(f.field.title) ?? message)),
				...(header ? { header } : {}),
				multiSelect: f.multi,
				allowOther: s.own.has(f.key),
				// codex-acp lists every question as required and still takes one left open.
				required: required.has(f.key) && !codex,
				options: f.options.map((o) => ({
					id: o.value.slice(0, 100),
					label: o.label.slice(0, 200),
					...(o.description
						? { description: o.description.slice(0, 1000) }
						: {}),
					...(o.preview ? { preview: o.preview } : {}),
				})),
			};
		});
		return {
			kind: "question",
			title: single || s.own.size ? (questions[0]?.prompt ?? message) : message,
			questions,
		};
	}
	const form = ElicitFormSchema.safeParse({
		type: "object",
		properties: params.requestedSchema?.properties ?? {},
		...(params.requestedSchema?.required
			? { required: params.requestedSchema.required }
			: {}),
	});
	if (!form.success || Object.keys(form.data.properties).length === 0)
		return null;
	return { kind: "input", title: message, schema: form.data };
}

/** The `accept` content for an answer to `form`; null when the answer does not fit the ask, so it is declined. */
export function elicitationContent(
	ask: ElicitationAsk,
	answer: AskAnswer,
	form: ElicitationParams = {},
): Record<string, string | number | boolean | string[]> | null {
	if (ask.kind === "question" && answer.kind === "question") {
		const byId = new Map(ask.questions.map((q) => [q.id, q]));
		if (Object.keys(answer.answers).some((id) => !byId.has(id))) return null;
		const content: Record<string, string | string[]> = {};
		const own = ownAnswers(form);
		for (const q of ask.questions) {
			const a = answer.answers[q.id];
			if (!a) {
				if (q.required) return null;
				continue;
			}
			const known = new Set(q.options.map((o) => o.id));
			if (a.options.some((o) => !known.has(o))) return null;
			if (a.other && !q.allowOther) return null;
			if (!q.multiSelect && a.options.length > 1) return null;
			if (a.options.length === 0 && !a.other) return null;
			if (q.multiSelect) content[q.id] = [...a.options];
			else if (a.options[0]) content[q.id] = a.options[0];
			if (a.other) {
				const { key, option } = own.get(q.id) ?? {
					key: `${q.id}${CUSTOM_SUFFIX}`,
				};
				if (option && !content[q.id]) content[q.id] = option;
				content[key] = a.other;
			}
		}
		return content;
	}
	if (ask.kind === "input" && answer.kind === "input") {
		const fields = ask.schema.properties;
		if (Object.keys(answer.values).some((key) => !(key in fields))) return null;
		const content: Record<string, string | number | boolean> = {};
		for (const [key, field] of Object.entries(fields)) {
			const v = answer.values[key];
			if (v === undefined) {
				if (ask.schema.required?.includes(key)) return null;
				continue;
			}
			if (!fieldTakes(field, v)) return null;
			content[key] = v;
		}
		return content;
	}
	return null;
}

/**
 * What the agent hears. An agent's own question left unanswered goes back as an answer with
 * nothing in it: OpenCode ends the turn on a decline. A tool server's form stays declined.
 */
export function elicitationReply(
	ask: ElicitationAsk,
	closed: HeldOutcome,
	form: ElicitationParams,
): { action: "accept" | "decline" | "cancel"; content?: object } {
	if (closed.outcome === "stopped" || closed.outcome === "restarted")
		return { action: "cancel" };
	if ("answer" in closed && closed.outcome === "answered") {
		const content = elicitationContent(ask, closed.answer, form);
		if (content) return { action: "accept", content };
	}
	const leftOpen =
		closed.outcome !== "unattended" &&
		ask.kind === "question" &&
		ask.questions.some((q) => q.allowOther) &&
		!ask.questions.some((q) => q.required);
	return leftOpen ? { action: "accept", content: {} } : { action: "decline" };
}

/** What settles an elicitation: a decline, or an answer the whole form takes (#1024). */
export function elicitationAccepts(
	ask: ElicitationAsk,
): (answer: AskAnswer) => boolean {
	return (answer) =>
		answer.kind === "decline" || elicitationContent(ask, answer) !== null;
}

/** A real calendar day: `2026-02-31` parses in JS but is no date. */
function calendarDay(v: string): boolean {
	const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
	if (!m) return false;
	const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
	const day = new Date(Date.UTC(y, mo - 1, d));
	return (
		day.getUTCFullYear() === y &&
		day.getUTCMonth() === mo - 1 &&
		day.getUTCDate() === d
	);
}

const DATE_TIME =
	/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/i;

const FORMATS: Record<string, (v: string) => boolean> = {
	email: (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v),
	uri: (v) => URL.canParse(v),
	date: (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && calendarDay(v),
	// RFC 3339: a real time and an offset; `Date.parse` alone takes no offset or T24.
	"date-time": (v) =>
		DATE_TIME.test(v) && calendarDay(v) && !Number.isNaN(Date.parse(v)),
};

/** Whether one value fits its field: type, length, format, enum and bounds (#1024). */
function fieldTakes(field: ElicitField, v: string | number | boolean): boolean {
	if (field.type === "boolean") return typeof v === "boolean";
	if (field.type === "string") {
		if (typeof v !== "string") return false;
		if (field.minLength !== undefined && v.length < field.minLength)
			return false;
		if (field.maxLength !== undefined && v.length > field.maxLength)
			return false;
		if (field.enum && !field.enum.includes(v)) return false;
		return !field.format || (FORMATS[field.format]?.(v) ?? false);
	}
	if (typeof v !== "number" || !Number.isFinite(v)) return false;
	if (field.type === "integer" && !Number.isInteger(v)) return false;
	if (field.minimum !== undefined && v < field.minimum) return false;
	return field.maximum === undefined || v <= field.maximum;
}
