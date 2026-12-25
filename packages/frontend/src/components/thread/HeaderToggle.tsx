// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ReactNode } from "react";
import { Hint } from "@/components/shared/Hint";
import { cn } from "@/lib/utils";

/** A header toggle in its fixed slot: there from the first paint, so nothing pops in. */
export function HeaderToggle({
	label,
	keys,
	pressed,
	disabled = false,
	onToggle,
	icon,
	testId,
	controls,
}: {
	label: string;
	keys?: string[];
	pressed: boolean;
	disabled?: boolean;
	onToggle: () => void;
	icon: ReactNode;
	testId: string;
	controls?: string;
}) {
	return (
		<Hint label={label} keys={keys}>
			{/* aria-disabled, not disabled: an inert toggle still shows its hint saying why. */}
			<button
				type="button"
				aria-label={label}
				aria-expanded={pressed}
				aria-controls={controls || undefined}
				aria-disabled={disabled || undefined}
				onClick={disabled ? undefined : onToggle}
				className={cn(
					"flex size-7 shrink-0 items-center justify-center rounded-control transition-colors duration-(--dur-instant)",
					disabled ? "cursor-default opacity-50" : "hover:bg-surface-3",
					pressed
						? "bg-surface-3 text-text-1"
						: "bg-surface-2 text-text-2 calm:bg-transparent calm:hover:bg-surface-3",
				)}
				data-testid={testId}
			>
				{icon}
			</button>
		</Hint>
	);
}
