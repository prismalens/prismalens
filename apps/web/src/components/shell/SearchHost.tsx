// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useNavigate } from "@tanstack/react-router";
import { Search } from "lucide-react";
import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { DIALOG_PANEL, DIALOG_WIDTH } from "@/components/ui/dialog";
import { listenKeys } from "@/hooks/use-global-shortcuts";
import { useAppCommand } from "@/lib/app-commands";
import { lazyPart, whenIdle } from "@/lib/lazy";
import { cn } from "@/lib/utils";

export const SEARCH_PANEL = cn(
	DIALOG_PANEL,
	DIALOG_WIDTH.lg,
	"gap-0 p-0 sm:max-w-[640px]",
);

export interface SearchProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	tab?: "all" | "messages";
	/** Keys typed before the palette could take them: its first query. */
	takeTyped?: () => string;
	/** Where focus goes when Search is dismissed; a result that ran decides for itself. */
	returnTo?: () => HTMLElement | null;
	/** Runs once a window is gone, also when a new one replaces it while it closes. */
	onClosed?: () => void;
}

/** The dialog and its command list load on the first Ctrl K, not with the sidebar (#1101 category 12). */
const SearchDialog = lazyPart<SearchProps>(
	() => import("@/components/shell/SearchDialog").then((m) => m.SearchDialog),
	({ open, onOpenChange }) =>
		open &&
		createPortal(
			<>
				<div
					className="fixed inset-0 z-50 bg-scrim"
					data-float="scrim"
					aria-hidden
					onClick={() => onOpenChange(false)}
				/>
				<div className={SEARCH_PANEL} data-float="dialog">
					<div
						className="flex h-10 items-center gap-2 px-3 text-body text-text-3 shadow-[0_1px_0_var(--hairline)]"
						data-testid="thread-search-loading"
					>
						<Search className="size-3.5 shrink-0" aria-hidden />
						Search threads, messages, schedules
					</div>
				</div>
			</>,
			document.body,
		),
);

const OpenSearch = createContext<(words?: string) => void>(() => {});

/** Opens the Search palette from anywhere inside `SearchHost`, on `words` when given. */
export const useOpenSearch = () => useContext(OpenSearch);

/**
 * Holds Search and its shortcuts (Ctrl K, Ctrl Shift O for New thread) for the
 * whole shell, so they work with the sidebar hidden, on Settings and on a phone.
 */
export function SearchHost({
	enabled,
	children,
}: {
	enabled: boolean;
	children: ReactNode;
}) {
	const [open, setOpen] = useState(false);
	const [tab, setTab] = useState<"all" | "messages">("all");
	const navigate = useNavigate();
	const held = useRef<Held>({ take: () => "" });
	const stopHolding = useRef<() => boolean>(() => false);
	const from = useRef<HTMLElement | null>(null);
	const isOpen = useRef(false);
	const openSearch = (at: "all" | "messages" = "all", words = "") => {
		// Its own input has the keys already, and the page behind it can't take focus.
		if (open) return;
		setTab(at);
		stopHolding.current();
		const focused = document.activeElement;
		// Opened again while it closes, nothing has focus yet: the first opener still holds.
		if (focused !== document.body || !from.current)
			from.current = focused instanceof HTMLElement ? focused : null;
		const hold = holdKeys(() => onOpenChange(false));
		let first = words;
		held.current = {
			take: () => {
				const q = first + hold.take();
				first = "";
				return q;
			},
		};
		stopHolding.current = hold.stop;
		isOpen.current = true;
		setOpen(true);
	};
	const onOpenChange = (next: boolean) => {
		// Closed before it loaded, Search has no dialog yet to give focus back.
		if (!next && stopHolding.current()) {
			from.current?.focus();
			from.current = null;
		}
		isOpen.current = next;
		setOpen(next);
	};
	useEffect(() => () => void stopHolding.current(), []);
	useAppCommand("search", () => openSearch(), enabled);
	useAppCommand("findMessages", () => openSearch("messages"), enabled);
	// Ctrl K's first open draws the palette, not an empty dialog (#1101 category 19).
	useEffect(() => {
		if (enabled) return whenIdle(() => void SearchDialog.preload());
	}, [enabled]);
	useAppCommand("newThread", () => void navigate({ to: "/new" }), enabled);
	return (
		<OpenSearch.Provider value={(words) => openSearch("all", words)}>
			{children}
			{enabled && (
				<ThreadSearch
					open={open}
					onOpenChange={onOpenChange}
					takeTyped={() => held.current.take()}
					returnTo={() => from.current}
					onClosed={() => {
						if (!isOpen.current) from.current = null;
					}}
					tab={tab}
				/>
			)}
		</OpenSearch.Provider>
	);
}

/**
 * The palette loads on its first open, so keys typed right after Ctrl K had nowhere to go:
 * they landed in the box that had focus (and synced as its draft). An unseen field takes
 * them until the palette's input has focus; they become its first query (#1101 category 7).
 * A field, not a key listener: plain-key shortcuts already wait while a field has focus.
 */
interface Held {
	/** The keys so far, cleared as they are taken. */
	take: () => string;
	/** Ends the hold; true when the keys were still going to it. */
	stop?: () => boolean;
}

function holdKeys(onEscape: () => void): Required<Held> {
	const field = document.createElement("input");
	field.setAttribute("aria-hidden", "true");
	field.tabIndex = -1;
	field.style.cssText =
		"position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none";
	document.body.append(field);
	field.focus({ preventScroll: true });
	// Nothing holds keys for long: a palette that never loads gives the keyboard back.
	const giveUp = setTimeout(() => stop(), 15_000);
	const stop = () => {
		const holding = document.activeElement === field;
		clearTimeout(giveUp);
		// Removing a focused field blurs it, which would remove it twice and throw.
		field.removeEventListener("blur", stop);
		field.remove();
		return holding;
	};
	listenKeys(
		(e) => {
			// The window has nothing else to focus until its code loads.
			if (e.key === "Tab") e.preventDefault();
			if (e.key === "Escape" && !e.isComposing) onEscape();
		},
		{ target: field },
	);
	// The palette's input took focus: from here the keys are its own.
	field.addEventListener("blur", stop);
	const take = () => {
		const t = field.value;
		field.value = "";
		return t;
	};
	return { take, stop };
}

/** The Ctrl K palette (#1101 category 19); its window is `SearchDialog`, its body `Palette`. */
export function ThreadSearch(props: SearchProps) {
	// Asks for the code on the first open, then stays so closing can animate and return focus.
	const [asked, setAsked] = useState(props.open);
	if (props.open && !asked) setAsked(true);
	return asked && <SearchDialog {...props} />;
}
