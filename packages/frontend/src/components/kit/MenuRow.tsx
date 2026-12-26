// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { isMac, keyText, type MenuItemEntry } from "./menu-entries";

/** A binding as `aria-keyshortcuts` names it. */
export const ariaKeys = (keys?: string) =>
	keys ? keys.replaceAll("Mod", isMac() ? "Meta" : "Control") : undefined;

const Why = ({ testId, text }: { testId: string; text: string }) => (
	<span
		className="shrink-0 break-words text-meta text-text-3"
		data-testid={`${testId}-why`}
	>
		{text}
	</span>
);

/** What a row shows, in a menu or in a list on the page: icon, name, live state, then its keys or why it is off. */
export function MenuRow({
	entry: e,
	testId,
}: {
	entry: MenuItemEntry;
	testId: string;
}) {
	const why = e.disabled && e.why;
	return (
		<>
			{e.icon && (
				<e.icon
					aria-hidden
					className={cn(
						"size-3.5 shrink-0 stroke-[1.75]",
						e.danger ? "text-danger" : "text-text-3",
					)}
				/>
			)}
			<span className="flex min-w-0 flex-1 flex-col">
				<span className="break-words" data-slot="name">
					{e.label}
				</span>
				{/* Under the name, so a long reason never breaks it. A run's one word stays beside it: no row grows. */}
				{why && !e.pending && <Why testId={testId} text={why} />}
			</span>
			{e.note && !e.disabled && (
				<span className="shrink-0 text-meta tabular-nums">{e.note}</span>
			)}
			{why
				? e.pending && <Why testId={testId} text={why} />
				: e.keys && (
						<kbd
							aria-hidden
							className="shrink-0 font-sans text-meta text-text-3 touch-only:hidden"
							data-testid={`${testId}-keys`}
						>
							{keyText(e.keys)}
						</kbd>
					)}
			{e.checked && (
				<Check aria-label="On" className="size-3.5 shrink-0 text-text-2" />
			)}
		</>
	);
}
