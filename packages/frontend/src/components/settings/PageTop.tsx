// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ChevronLeft } from "lucide-react";
import {
	type ComponentProps,
	createContext,
	type ReactElement,
	type ReactNode,
	useContext,
} from "react";
import { createPortal } from "react-dom";
import { Text } from "@/components/kit/Text";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * A managing page's one heading, first in its scroller, with the page's actions on its line.
 * On a phone it is the bar that stays on top and carries Back.
 */
export function PageTop({
	title,
	titleTestId,
	back,
	mark,
	help,
	className,
	children,
	...rest
}: Omit<ComponentProps<"header">, "title"> & {
	title: ReactNode;
	titleTestId?: string;
	/** The phone's way back: a link, or a button that leaves. */
	back: ReactElement;
	mark?: ReactNode;
	help?: ReactNode;
}) {
	return (
		<header
			data-testid="page-header"
			{...rest}
			data-title-row
			data-managing-top
			className={cn(
				"flex min-w-0 items-center gap-2 max-md:sticky max-md:top-0 max-md:z-10 max-md:-mx-4 max-md:mb-3 max-md:min-h-12 max-md:bg-surface-1 max-md:py-1.5 max-md:pr-3 max-md:pl-1 md:mb-6 md:pt-6",
				className,
			)}
		>
			<Button
				variant="ghost"
				size="icon-lg"
				aria-label="Back"
				// A link and a button get different sizes on a phone; one size keeps the title in place.
				className="max-md:size-12 md:hidden"
				data-testid="settings-back"
				asChild
			>
				{back}
			</Button>
			{mark}
			<h1
				// The terminal hands focus here when the button that opened it is gone.
				tabIndex={-1}
				className="flex min-w-0 text-title outline-none md:text-display"
				data-testid={titleTestId}
			>
				{typeof title === "string" ? (
					<Text overflow="truncate">{title}</Text>
				) : (
					title
				)}
			</h1>
			{help}
			<span className="ml-auto flex shrink-0 items-center gap-2">
				{children}
			</span>
		</header>
	);
}

const Slot = createContext<HTMLElement | null>(null);

/** Holds the page title's line open for a `PageActions` anywhere in the page. */
export const PageActionsSlot = Slot.Provider;

/** Puts a page's own actions on its title's line; with no page around it, they stay in place. */
export function PageActions({ children }: { children: ReactNode }) {
	const at = useContext(Slot);
	return at ? createPortal(children, at) : children;
}

export const BackMark = () => <ChevronLeft aria-hidden />;
