// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A project's sign: its logo, its letter, an icon, an emoji or a picture, on one of eight quiet tones. */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";

/** In this order everywhere: a stored tone is an index into it. */
export const SIGN_TONES = [
	"Rose",
	"Orchid",
	"Violet",
	"Indigo",
	"Steel",
	"Lagoon",
	"Moss",
	"Clay",
] as const;

export const SIGN_ICONS = [
	"wallet",
	"bag",
	"rocket",
	"database",
	"server",
	"cloud",
	"bot",
	"package",
	"flask",
	"palette",
	"bug",
	"heart",
	"music",
	"game",
] as const;
export const SignIconSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(SIGN_ICONS),
);
export type SignIcon = z.infer<typeof SignIconSchema>;

export const SignToneSchema = /* @__PURE__ */ lazySchema(() =>
	z
		.number()
		.int()
		.min(0)
		.max(SIGN_TONES.length - 1),
);

/** One drawn character that is an emoji, a flag or a keycap; anything longer or plain text is none. */
export function isOneEmoji(text: string): boolean {
	return (
		[...new Intl.Segmenter().segment(text)].length === 1 &&
		/\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|\u20e3/u.test(text)
	);
}

const EmojiSchema = z.string().max(40).refine(isOneEmoji, "Pick one emoji.");

/** The browser shrinks a picture to a small square before it is sent, so this is generous. */
export const SIGN_PICTURE_MAX = 64 * 1024;

/** What a person chose. A tone left out stays as it was. */
export const SignChoiceSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("kind", [
		z.object({ kind: z.literal("logo") }),
		z.object({ kind: z.literal("letter"), tone: SignToneSchema.optional() }),
		z.object({
			kind: z.literal("icon"),
			icon: SignIconSchema,
			tone: SignToneSchema.optional(),
		}),
		z.object({ kind: z.literal("emoji"), emoji: EmojiSchema }),
		z.object({
			kind: z.literal("picture"),
			/** A `data:` URL of a PNG, JPEG or WebP. */
			picture: z.string().max(Math.ceil(SIGN_PICTURE_MAX / 3) * 4 + 64),
		}),
	]),
);
export type SignChoice = z.infer<typeof SignChoiceSchema>;

export const SIGN_KINDS = [
	"logo",
	"letter",
	"icon",
	"emoji",
	"picture",
] as const;

/** The sign as every screen draws it; the image of a logo or picture is the project's `iconUrl`. */
export const ProjectSignSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		kind: z.enum(SIGN_KINDS),
		tone: SignToneSchema,
		icon: SignIconSchema.optional(),
		emoji: z.string().optional(),
		/** The logo found for it, chosen or not. */
		foundLogo: z.string().optional(),
	}),
);
export type ProjectSign = z.infer<typeof ProjectSignSchema>;

/** The tone a new project takes: its name's own, else the next one the fewest projects have. */
export function signToneFor(
	name: string,
	used: readonly number[] = [],
): number {
	let hash = 2166136261;
	for (const c of name)
		hash = Math.imul(hash ^ (c.codePointAt(0) ?? 0), 16777619);
	const own = (hash >>> 0) % SIGN_TONES.length;
	const count = SIGN_TONES.map((_, t) => used.filter((u) => u === t).length);
	const fewest = Math.min(...count);
	// Three steps on, so the next free tone is not the neighbour that looks alike.
	for (let i = 0; i < SIGN_TONES.length; i++) {
		const tone = (own + i * 3) % SIGN_TONES.length;
		if (count[tone] === fewest) return tone;
	}
	return own;
}
