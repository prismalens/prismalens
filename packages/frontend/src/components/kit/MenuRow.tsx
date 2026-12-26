// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { isMac, keyText, type MenuItemEntry } from "./menu-entries";

/** A binding as `aria-keyshortcuts` names it. */
export const ariaKeys = (keys?: string) =>
	keys ? keys.replaceAll("Mod", isMac() ? "Meta" : "Control") : undefined;

/** What a row shows, in a menu or in a list on the page: icon, name, live state, then its keys or why it is off. */
export function MenuRow({
	entry: e,
	testId,
	wrap = false,
}: {
	entry: MenuItemEntry;
	testId: string;
	/** The row grows with a long name, never cuts it. */
	wrap?: boolean;
}) {
	return (
		<>
			{e.mark}
			{e.icon && (
				<e.icon
					aria-hidden
					className={cn(
						"size-3.5 shrink-0 stroke-[1.75]",
						e.danger ? "text-danger" : "text-text-3",
					)}
				/>
			)}
			<span
				className={cn(
					"min-w-0 flex-1",
					wrap
						? "break-words"
						: "truncate pointer-coarse:whitespace-normal pointer-coarse:break-words",
				)}
			>
				{e.label}
			</span>
			{e.note && !e.disabled && (
				<span className="shrink-0 text-meta tabular-nums">{e.note}</span>
			)}
			{e.disabled && e.why ? (
				<span
					className="min-w-0 max-w-[55%] shrink truncate text-meta text-text-3"
					data-testid={`${testId}-why`}
				>
					{e.why}
				</span>
			) : (
				e.keys && (
					<kbd
						aria-hidden
						className="shrink-0 font-sans text-meta text-text-3 touch-only:hidden"
						data-testid={`${testId}-keys`}
					>
						{keyText(e.keys)}
					</kbd>
				)
			)}
			{e.checked && (
				<Check aria-label="On" className="size-3.5 shrink-0 text-text-2" />
			)}
		</>
	);
}
