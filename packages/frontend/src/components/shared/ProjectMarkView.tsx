// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** No data hooks here: the sidebar's first paint draws it, and the settings hooks pull zod (entry-budget.json). */
import type { ProjectSign, SignIcon } from "@prismalens/contracts";
import {
	Bot,
	Bug,
	Cloud,
	Database,
	FlaskConical,
	Gamepad2,
	Heart,
	type LucideIcon,
	Music,
	Package,
	Palette,
	Rocket,
	Server,
	ShoppingBag,
	Wallet,
} from "lucide-react";
import { type CSSProperties, useState } from "react";
import { cn } from "@/lib/utils";

/** Each size: the tile with its letter, an icon on it, an emoji on it. */
const SIZE = {
	row: ["size-3.5 rounded-[4px] text-[9px]", "size-2.5", "text-[10px]"],
	page: ["size-4 rounded-[4px] text-[10px]", "size-3", "text-[11px]"],
	title: ["size-5 rounded-[5px] text-[11px]", "size-3.5", "text-[13px]"],
	md: ["size-6 rounded-[6px] text-meta", "size-4", "text-[15px]"],
	lg: ["size-8 rounded-control text-body", "size-4.5", "text-[20px]"],
	xl: ["size-9 rounded-[9px] text-title", "size-5", "text-[22px]"],
	hero: [
		"size-12 rounded-[12px] text-[22px] max-md:size-8 max-md:rounded-control max-md:text-title",
		"size-6 max-md:size-4.5",
		"text-[30px] max-md:text-[20px]",
	],
} as const;

export const SIGN_ICON: Record<SignIcon, LucideIcon> = {
	wallet: Wallet,
	bag: ShoppingBag,
	rocket: Rocket,
	database: Database,
	server: Server,
	cloud: Cloud,
	bot: Bot,
	package: Package,
	flask: FlaskConical,
	palette: Palette,
	bug: Bug,
	heart: Heart,
	music: Music,
	game: Gamepad2,
};

/** The hue behind each stored tone; `SIGN_TONES` in the contracts names them in this order. */
const HUES = [350, 330, 283, 266, 236, 210, 122, 48];
export const toneStyle = (tone: number) =>
	({ "--sign-h": HUES[tone] ?? HUES[0] }) as CSSProperties;

/** The letter a project's monogram shows: the first of its last path part. */
export function monogramOf(name: string): string {
	const last = name.split(/[\\/]/).filter(Boolean).pop() ?? name;
	// The first character that is not punctuation, so `.github` reads G.
	const letter =
		Array.from(last).find(
			(c) => c.toLowerCase() !== c.toUpperCase() || /\d/.test(c),
		) ?? "?";
	return letter.toUpperCase();
}

export type MarkProps = {
	name: string;
	iconUrl?: string | null;
	/** What was chosen for it; without one it is its logo, else its letter on a plain tile. */
	sign?: ProjectSign | null;
	size?: keyof typeof SIZE;
	/** Its folder can't be reached. A logo is never faded. */
	dim?: boolean;
	className?: string;
};

/** The mark with the setting already read: a list reads it once, not per row. */
export function ProjectMarkView({
	name,
	iconUrl,
	sign,
	size = "md",
	dim = false,
	className,
	images,
}: MarkProps & { images: boolean }) {
	const [failed, setFailed] = useState<string | null>(null);
	// A picture the person chose is theirs, so "Images from the git host" doesn't hide it.
	const show =
		(images || sign?.kind === "picture") && !!iconUrl && failed !== iconUrl;
	const [tile, glyph, emoji] = SIZE[size];
	const box = cn(
		"flex shrink-0 select-none items-center justify-center overflow-hidden leading-none",
		tile,
		className,
	);
	if (show)
		return (
			<img
				src={iconUrl}
				alt=""
				aria-hidden
				draggable={false}
				loading="lazy"
				referrerPolicy="no-referrer"
				className={cn(box, "bg-surface-3 object-cover")}
				onError={() => setFailed(iconUrl)}
				data-testid="project-mark"
				data-mark="image"
			/>
		);
	if (sign?.kind === "emoji")
		return (
			<span
				aria-hidden
				className={cn(box, "bg-surface-3", emoji)}
				data-testid="project-mark"
				data-mark="emoji"
			>
				{sign.emoji}
			</span>
		);
	const Icon = sign?.kind === "icon" && sign.icon ? SIGN_ICON[sign.icon] : null;
	return (
		<span
			aria-hidden
			className={cn(
				box,
				sign
					? "sign-tone font-semibold group-data-read/row:opacity-60"
					: "bg-surface-3 font-medium text-text-2 group-data-read/row:bg-transparent group-data-read/row:text-text-3",
				dim && "opacity-45",
			)}
			{...(sign ? { style: toneStyle(sign.tone), "data-tone": sign.tone } : {})}
			data-testid="project-mark"
			data-mark={Icon ? "icon" : "monogram"}
		>
			{Icon ? <Icon className={glyph} /> : monogramOf(name)}
		</span>
	);
}
