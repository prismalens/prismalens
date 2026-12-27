// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as z from "zod/mini";
import type { MarkId } from "@/components/kit/marks";
import type { StatusKind } from "@/components/kit/Status";
import type { ConditionId } from "../registry.gen";

/** Schema parts the kinds share; zod/mini keeps the entry chunk small. */
export const fn = z.custom<(...args: never[]) => unknown>(
	(v) => typeof v === "function",
	"must be a function",
);
export const text = z.string().check(z.minLength(1));
/** A Lucide icon component (an object), or a function of the object that picks one. */
export const icon = z.custom<object>(
	(v) => (typeof v === "object" && v !== null) || typeof v === "function",
	"must be an icon",
);
/** `object.name`, e.g. `thread.archive`. */
export const dottedId = z
	.string()
	.check(
		z.regex(/^[a-z][a-zA-Z0-9]*(?:\.[a-zA-Z0-9-]+)+$/, "must read object.name"),
	);
export const plainId = z
	.string()
	.check(
		z.regex(
			/^[a-z][a-zA-Z0-9]*(?:[.-][a-zA-Z0-9]+)*$/,
			"must be lower-case words joined by . or -",
		),
	);
export const states = z.catchall(
	z.object({ default: text, phone: text }),
	text,
);
export const ymd = z
	.string()
	.check(z.regex(/^\d{4}-\d{2}-\d{2}$/, "must be YYYY-MM-DD"));
/** Who asked for an entry: a date, their words and where they said them. */
export const said = z.object({ date: ymd, quote: text, where: text });
export { z };

/**
 * What a screen part shows and why, read by `registry inspect`: the query or contract it reads,
 * the status words and marks it shows, why it exists, and the tests that assert it. Each kind
 * lists the refs of `words` as literals: the manifest reads them from source.
 */
export const facts = {
	data: z.optional(z.array(text)),
	words: z.optional(
		z.object({
			status: z.optional(z.array(text)),
			marks: z.optional(z.array(text)),
			conditions: z.optional(z.array(text)),
		}),
	),
	why: z.optional(z.object({ line: text, issue: z.number() })),
	tests: z.optional(z.array(text)),
};

/** The ways a person reaches a part of a screen; every part answers all six. */
export const WAYS = [
	"hover",
	"press",
	"menu",
	"drag",
	"keys",
	"touch",
] as const;
export type Way = (typeof WAYS)[number];

/**
 * One part of a screen, answered before it is built: why it is there, the gallery case that draws
 * each of its states, and what each way of reaching it does. "Nothing" is an answer with its reason.
 */
export interface Part {
	why: string;
	states: Readonly<Record<string, string>>;
	reach: Readonly<Record<Way, string>>;
}
export const parts = z.record(
	text,
	z.object({
		why: text,
		states: z.record(text, text),
		reach: z.object({
			hover: text,
			press: text,
			menu: text,
			drag: text,
			keys: text,
			touch: text,
		}),
	}),
);

/** The fact fields' types: `data` is `<contract>.<procedure>` or `src/<module>#<export>`. */
export interface ScreenFacts {
	data?: readonly string[];
	words?: {
		status?: readonly StatusKind[];
		marks?: readonly MarkId[];
		conditions?: readonly ConditionId[];
	};
	why?: { line: string; issue: number };
	tests?: readonly string[];
}
