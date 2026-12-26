// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A project's sign, kept under `sign` in its settings' JSON beside the values it overrides. */

import { createHash } from "node:crypto";
import {
	type ProjectSign,
	SIGN_PICTURE_MAX,
	type SignChoice,
	SignIconSchema,
	SignToneSchema,
	signToneFor,
} from "@prismalens/contracts";
import { z } from "zod";
import { API_GLOBAL_PREFIX } from "../../shared/constants/routes.js";

const StoredSignSchema = z.object({
	tone: SignToneSchema.optional(),
	/** Absent: its logo when it has one, else its letter. */
	kind: z.enum(["logo", "letter", "icon", "emoji", "picture"]).optional(),
	icon: SignIconSchema.optional(),
	emoji: z.string().optional(),
	picture: z.string().optional(),
});
export type StoredSign = z.infer<typeof StoredSignSchema>;

function parsed(overrides: string | null): Record<string, unknown> {
	try {
		const v: unknown = JSON.parse(overrides ?? "");
		return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

export const readSign = (overrides: string | null): StoredSign =>
	StoredSignSchema.safeParse(parsed(overrides).sign).data ?? {};

/** The settings' JSON with another sign; every other value stays. */
export function withSign(overrides: string | null, sign: StoredSign): string {
	return JSON.stringify({ ...parsed(overrides), sign });
}

const TYPES: Record<string, (b: Buffer) => boolean> = {
	"image/png": (b) => b.subarray(0, 4).toString("latin1") === "\x89PNG",
	"image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
	"image/webp": (b) =>
		b.subarray(0, 4).toString("latin1") === "RIFF" &&
		b.subarray(8, 12).toString("latin1") === "WEBP",
};

/** The bytes of a stored picture; null for one that is not what it says it is, or is too large. */
export function pictureOf(
	data: string | undefined,
): { bytes: Buffer; type: string } | null {
	const m = /^data:(image\/[a-z]+);base64,([A-Za-z0-9+/]+=*)$/.exec(data ?? "");
	const type = m?.[1] ?? "";
	const bytes = Buffer.from(m?.[2] ?? "", "base64");
	return bytes.length > 0 &&
		bytes.length <= SIGN_PICTURE_MAX &&
		TYPES[type]?.(bytes)
		? { bytes, type }
		: null;
}

export function chosen(now: StoredSign, choice: SignChoice): StoredSign {
	const tone = "tone" in choice ? (choice.tone ?? now.tone) : now.tone;
	const { tone: _, ...rest } = choice as SignChoice & { tone?: number };
	return { ...(tone === undefined ? {} : { tone }), ...rest };
}

/** What every screen draws, and the image behind a logo or a picture. */
export function signView(
	repo: { id: string; fullName: string; overrides: string | null },
	foundLogo: string | undefined,
): { sign: ProjectSign; iconUrl?: string } {
	const s = readSign(repo.overrides);
	const base = {
		tone: s.tone ?? signToneFor(repo.fullName),
		...(foundLogo ? { foundLogo } : {}),
	};
	if (s.kind === "icon" && s.icon)
		return { sign: { ...base, kind: "icon", icon: s.icon } };
	if (s.kind === "emoji" && s.emoji)
		return { sign: { ...base, kind: "emoji", emoji: s.emoji } };
	if (s.kind === "picture" && s.picture) {
		const v = createHash("sha256").update(s.picture).digest("hex").slice(0, 12);
		return {
			sign: { ...base, kind: "picture" },
			iconUrl: `/${API_GLOBAL_PREFIX}/repositories/${repo.id}/picture?v=${v}`,
		};
	}
	if (foundLogo && s.kind !== "letter")
		return { sign: { ...base, kind: "logo" }, iconUrl: foundLogo };
	return { sign: { ...base, kind: "letter" } };
}
