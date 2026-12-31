// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** A short name from the text's first line. */
export function nameFrom(text: string): string {
	const line = (text.trim().split("\n")[0] ?? "").trim();
	return line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line;
}

/** Fills itself from the message until something is typed; from then on it is the person's, emptied too. */
export function NameField({
	name,
	message,
	onName,
}: {
	/** Null: nobody typed one. */
	name: string | null;
	message: string;
	onName: (name: string) => void;
}) {
	const id = useId();
	const own = nameFrom(message);
	return (
		<div className="grid gap-1.5">
			<Label htmlFor={id}>Name</Label>
			{/* The room at the end is for a button that writes the name again. */}
			<Input
				id={id}
				maxLength={120}
				className="pr-9 max-sm:h-11 max-sm:pr-12"
				value={name ?? own}
				onChange={(e) => onName(e.target.value)}
				placeholder={own}
				data-testid="schedule-name"
			/>
		</div>
	);
}
