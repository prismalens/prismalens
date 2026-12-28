// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface PageHeaderProps {
	title: ReactNode;
	/** The area's parts as tabs in the title's place; the title stays for assistive tech. */
	tabs?: ReactNode;
	children?: ReactNode;
	/** The screen's one primary, if any. */
	primary?: ReactNode;
	className?: string;
}

/**
 * PageHeader's row without the layout toggles: what an eager pending page draws, so the route
 * tree, and with it the first paint, never loads the toggles (entry-budget.json).
 */
export function PageHeaderFrame({
	title,
	children,
	primary,
	tabs,
	className,
	end,
}: PageHeaderProps & { end?: ReactNode }) {
	return (
		<header
			className={cn(
				"flex min-h-(--header-h) shrink-0 flex-wrap items-center gap-x-3 gap-y-2 bg-surface-1 py-1.5 pr-3 pl-4",
				className,
			)}
			data-testid="page-header"
			data-title-row
		>
			<h1 className={tabs ? "sr-only" : "mr-1 text-title"}>{title}</h1>
			{tabs}
			{children}
			<span className="flex-1" />
			{primary}
			{end}
		</header>
	);
}
