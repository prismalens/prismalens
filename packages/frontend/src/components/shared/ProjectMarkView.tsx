// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** No data hooks here: the sidebar's first paint draws it, and the settings hooks pull zod (entry-budget.json). */
import { useState } from "react";
import {
	MARK_SIZE,
	type MarkSize,
	PROJECT_LETTER,
} from "@/components/shared/mark-size";
import { cn } from "@/lib/utils";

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
	size: MarkSize;
};

/** The mark with the setting already read: a list reads it once, not per row. */
export function ProjectMarkView({
	name,
	iconUrl,
	size,
	images,
}: MarkProps & { images: boolean }) {
	const [failed, setFailed] = useState<string | null>(null);
	const show = images && !!iconUrl && failed !== iconUrl;
	const box = cn(
		"flex shrink-0 items-center justify-center overflow-hidden",
		MARK_SIZE[size],
		PROJECT_LETTER[size],
	);
	if (show)
		return (
			<img
				src={iconUrl}
				alt=""
				aria-hidden
				loading="lazy"
				referrerPolicy="no-referrer"
				className={cn(box, "bg-surface-3 object-cover")}
				onError={() => setFailed(iconUrl)}
				data-testid="project-mark"
				data-mark="image"
			/>
		);
	return (
		<span
			aria-hidden
			className={cn(
				box,
				"bg-surface-3 font-medium text-text-2 group-data-read/row:bg-transparent group-data-read/row:text-text-3",
			)}
			data-testid="project-mark"
			data-mark="monogram"
		>
			{monogramOf(name)}
		</span>
	);
}
