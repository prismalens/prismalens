// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	Link,
	type LinkComponent,
	type LinkComponentProps,
	useHydrated,
	useLocation,
	useRouter,
} from "@tanstack/react-router";
import {
	ArrowUpCircle,
	ChartColumn,
	Menu,
	MessagesSquare,
	PanelLeft,
	Search,
	SlidersHorizontal,
	SquarePen,
} from "lucide-react";
import {
	Activity,
	type ComponentProps,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { PrismaLensMark } from "@/components/icons/prismalens-mark";
import { useAbout } from "@/components/settings/use-about";
import { Hint } from "@/components/shared/Hint";
import { ConnectionWord } from "@/components/shell/ConnectionWord";
import { ListSearch } from "@/components/shell/ListSearch";
import { NeedsBadge } from "@/components/shell/NeedsBadge";
import { NewThreadIn } from "@/components/shell/NewThreadIn";
import { SearchHost, useOpenSearch } from "@/components/shell/SearchHost";
import { StripAsk } from "@/components/shell/StripAsk";
import {
	ListLoading,
	ThreadList,
	useThreadListModel,
	useWaitingCount,
} from "@/components/shell/ThreadList";
import { ThemeToggle } from "@/components/ThemeToggle";
import { Badge } from "@/components/ui/badge";
import {
	Sheet,
	SheetContent,
	SheetTitle,
	SheetTrigger,
} from "@/components/ui/sheet";
import { useBreathePhase } from "@/hooks/use-breathe-phase";
import { useFocusKeeper } from "@/hooks/use-focus-keeper";
import { useKeyboardInset } from "@/hooks/use-keyboard-inset";
import { useLayoutPrefs } from "@/hooks/use-layout-prefs";
import { PHONE, SIDEBAR_FULL } from "@/hooks/use-media-query";
import { useOperator } from "@/hooks/use-operator";
import { useAppCommand } from "@/lib/app-commands";
import { Yielding } from "@/lib/lazy";
import { useListAsked } from "@/lib/list-project";
import { managing } from "@/lib/managing";
import { GO_SHORTCUTS, goCaps } from "@/lib/places";
import { SIDEBAR_NOTICES_ID } from "@/lib/restart-notice";
import { capped, needsWords } from "@/lib/thread-list";
import { isAskStatus } from "@/lib/thread-status";
import { cn } from "@/lib/utils";

const ICON = "size-4 shrink-0 stroke-[1.5]";

const goKey = (label: string) =>
	goCaps(GO_SHORTCUTS.find((s) => s.label === label)?.keys);

/**
 * The prerendered shell is drawn at "/", so until the app hydrates the sidebar draws
 * "/" too; drawing the real route first failed hydration (React error #418).
 */
const SHELL_PATH = "/";

/** Pages drawn without the app's frame; they run no change stream either. */
export const frameless = (pathname: string) =>
	pathname.startsWith("/pair") || pathname.startsWith("/_design");

export function Sidebar() {
	// Only the path: a thread page's search (a diff file pick) must not redraw the sidebar.
	const live = useLocation({ select: (l) => l.pathname });
	const pathname = useHydrated() ? live : SHELL_PATH;
	if (frameless(pathname)) return null;
	return <Shell pathname={pathname} />;
}

/**
 * A sidebar link: a plain anchor until the app hydrates, then a router Link. A Link
 * marks the live route active on its first render, which the "/" shell never drew.
 */
const NavLink: LinkComponent<"a"> = (props) => {
	const router = useRouter();
	if (useHydrated()) return <Link {...props} />;
	const { to, search, ...anchor } = props as LinkComponentProps<"a">;
	const { href } = router.buildLocation({ to, search } as Parameters<
		typeof router.buildLocation
	>[0]);
	return <a {...(anchor as ComponentProps<"a">)} href={href} />;
};

function Shell({ pathname }: { pathname: string }) {
	const { via } = useOperator();
	// The shell is prerendered with no session, so it hydrates signed out (React error #418).
	const signedIn = useHydrated() && via !== null;
	const { sidebarHidden: hidden, toggleSidebar: toggle } = useLayoutPrefs();
	// The button pressed leaves with its side, so focus goes to the one that undoes it.
	const pressed = useRef(false);
	const toggleSidebar = useCallback(() => {
		pressed.current = !!document.activeElement?.closest(
			"[data-testid=sidebar-hide],[data-testid=sidebar-show]",
		);
		toggle();
	}, [toggle]);
	useEffect(() => {
		if (!pressed.current) return;
		pressed.current = false;
		document
			.querySelector<HTMLElement>(
				`[data-testid=sidebar-${hidden ? "show" : "hide"}]`,
			)
			?.focus({ preventScroll: true });
	}, [hidden]);
	useBreathePhase();
	const away = managing(pathname);
	useFocusKeeper();
	useFoldKey(toggleSidebar, !away);
	// At full width the list is in sight; a hidden bar comes back first, and a rail then opens its sheet.
	useListAsked(
		() => {
			if (hidden) toggle();
			return hidden;
		},
		() => !away && !onPhone() && (hidden || sidebarFull()),
	);
	return (
		<SearchHost enabled={signedIn}>
			{hidden && !away && (
				<ShowSidebar onShow={toggleSidebar} signedIn={signedIn} />
			)}
			{/* Away, the bar is out of reach and runs nothing, but keeps its folds for the way back. */}
			{!hidden && (
				<Activity mode={away ? "hidden" : "visible"}>
					<aside
						className="fixed bottom-0 left-0 top-0 z-40 hidden w-(--sidebar-w) flex-col bg-sidebar after:pointer-events-none after:absolute after:inset-y-0 after:right-0 after:w-px after:bg-hairline md:flex [[data-managing]_&]:hidden"
						data-testid="sidebar"
					>
						<MainBar
							pathname={pathname}
							signedIn={signedIn}
							onHide={toggleSidebar}
						/>
					</aside>
				</Activity>
			)}
			<PhoneStrip pathname={pathname} signedIn={signedIn} />
		</SearchHost>
	);
}

/** The labels and the list show only at full width; the rail keeps icons. */
const FULL_ONLY = "max-xl:hidden [[data-sidebar-folded]_&]:hidden";

function MainBar({
	pathname,
	signedIn,
	onHide,
}: {
	pathname: string;
	signedIn: boolean;
	onHide: () => void;
}) {
	const openSearch = useOpenSearch();
	const about = useAbout(signedIn).data;
	const nightlyBuild = about?.updateChannel?.nightlyBuild;
	return (
		<>
			<div
				data-title-row
				className="flex h-(--header-h) shrink-0 items-center gap-2.5 pr-2 pl-4 max-xl:justify-center max-xl:px-0 [[data-sidebar-folded]_&]:justify-center [[data-sidebar-folded]_&]:px-0"
			>
				{/* The mark is the way Home; there is no Home row. */}
				<Hint label="Home" side="right" skip={sidebarFull}>
					<NavLink
						to="/new"
						aria-current={pathname === "/new" ? "page" : undefined}
						className="flex min-h-8 min-w-8 items-center justify-center gap-2.5 rounded-control text-body font-semibold hover:bg-row-hover"
						data-testid="nav-home"
					>
						<PrismaLensMark className="size-[18px] shrink-0" aria-hidden />
						{/* The name keeps the visible text whole (axe label-content-name-mismatch). */}
						<span className="sr-only">Home, </span>
						<span className={FULL_ONLY}>PrismaLens</span>
						{nightlyBuild && (
							<Badge
								variant="secondary"
								className={FULL_ONLY}
								data-testid="sidebar-nightly"
							>
								Nightly
							</Badge>
						)}
					</NavLink>
				</Hint>
				<span className={cn("ml-auto", FULL_ONLY)}>
					<Hint label="Hide the sidebar" keys={["["]} side="right">
						<button
							type="button"
							onClick={onHide}
							aria-label="Hide the sidebar"
							className="flex size-8 items-center justify-center rounded-control text-text-3 transition-colors duration-(--dur-instant) hover:bg-row-hover hover:text-text-1"
							data-testid="sidebar-hide"
						>
							<PanelLeft className={ICON} />
						</button>
					</Hint>
				</span>
			</div>
			{/* Icons only: across at full width, stacked on the rail. */}
			<div className="flex gap-0.5 px-2 pb-2 max-xl:flex-col max-xl:items-center [[data-sidebar-folded]_&]:flex-col [[data-sidebar-folded]_&]:items-center">
				{/* At full width the search is the list's own; the rail has no list, so there it opens the dialog. */}
				{signedIn && (
					<div className={cn("flex min-w-0 flex-1", FULL_ONLY)}>
						<ListSearch onMore={openSearch} />
					</div>
				)}
				<Hint label="Search" keys={["Ctrl", "K"]} side="right">
					<button
						type="button"
						onClick={() => openSearch()}
						aria-label="Search"
						className={cn(
							FOOT_ICON,
							signedIn && "xl:hidden [[data-sidebar-folded]_&]:flex",
						)}
						data-testid="nav-search"
					>
						<Search className={ICON} aria-hidden />
					</button>
				</Hint>
				{signedIn ? (
					<NewThreadIn
						hint="New thread"
						keys={["Ctrl", "Shift", "O"]}
						trigger={
							<button
								type="button"
								aria-label="New thread"
								className={cn(FOOT_ICON, "shrink-0")}
								data-testid="nav-new"
							>
								<SquarePen className={ICON} aria-hidden />
							</button>
						}
					/>
				) : (
					<NavLink
						to="/new"
						aria-label="New thread"
						className={cn(FOOT_ICON, "shrink-0")}
						data-testid="nav-new"
					>
						<SquarePen className={ICON} aria-hidden />
					</NavLink>
				)}
			</div>
			<nav className="grid gap-0.5 px-2" aria-label="Areas">
				{/* The rail's door to the list; at full width the list itself shows. */}
				<div className={RAIL_ONLY}>
					<ThreadsSheet signedIn={signedIn} />
				</div>
			</nav>
			<div className="min-h-0 flex-1 overflow-y-auto pb-2">
				<div className={cn(FULL_BLOCK, "h-full")}>
					{signedIn ? <AreaList /> : <SigningIn />}
				</div>
			</div>
			{/* The restart notice lands here, beside the list, never over the page (#1101 cat 23). */}
			<div id={SIDEBAR_NOTICES_ID} className={FULL_BLOCK} />
			{signedIn && (
				<div className={FULL_BLOCK}>
					<UpdateReady />
				</div>
			)}
			<div className="flex shrink-0 flex-wrap items-center gap-0.5 px-2 py-2 max-xl:justify-center [[data-sidebar-folded]_&]:justify-center">
				<SettingsIcon update={about?.update.available === true} />
				<UsageDoor />
				<ThemeToggle />
			</div>
		</>
	);
}

/** Above the foot once a newer version is out: names it and opens About; it never interrupts (#1024). */
function UpdateReady() {
	const about = useAbout(true);
	const latest = about.data?.update.latest;
	if (!about.data?.update.available || !latest) return null;
	const can = about.data.update.install?.available;
	return (
		<Hint
			label={
				can
					? `PrismaLens ${latest} is ready. Open About to read what changed and install it.`
					: `PrismaLens ${latest} is ready. ${about.data.updateInstruction ?? "Open About for update options."}`
			}
			side="right"
		>
			<NavLink
				to="/settings"
				search={{ tab: "about" }}
				className="mx-2 flex h-8 items-center gap-2 rounded-control px-2 text-body text-text-2 transition-colors duration-(--dur-instant) hover:bg-row-hover hover:text-text-1"
				data-testid="sidebar-update-ready"
			>
				<ArrowUpCircle className={ICON} aria-hidden />
				<span>Update to {latest}</span>
			</NavLink>
		</Hint>
	);
}

/** At the foot beside Settings: opens Usage (#1101 cat 17). A chart, not the gauge the composer's Effort uses. */
function UsageDoor() {
	return (
		<Hint label="Usage: tokens, cost and limits" side="right">
			<NavLink
				to="/settings"
				search={{ tab: "usage" }}
				aria-label="Usage"
				className={FOOT_ICON}
				data-testid="nav-usage"
			>
				<ChartColumn className={ICON} aria-hidden />
			</NavLink>
		</Hint>
	);
}

/** `[` (the app.foldSidebar key, run by the shortcut runner) hides the bar or brings it back. */
function useFoldKey(toggle: () => void, enabled: boolean) {
	useAppCommand("foldSidebar", toggle, enabled);
}

/**
 * The page bar's button while the bar is hidden: it sits at the left of
 * every page bar, which tokens.css pads for it.
 */
function ShowSidebar({
	onShow,
	signedIn,
}: {
	onShow: () => void;
	signedIn: boolean;
}) {
	const waiting = useWaitingCount(signedIn);
	// Page bars pad for Show and, while something waits, the badge beside it (tokens.css).
	useEffect(() => {
		const root = document.documentElement.style;
		if (waiting) root.setProperty("--needs-badge-w", "3.5rem");
		else root.removeProperty("--needs-badge-w");
		return () => {
			root.removeProperty("--needs-badge-w");
		};
	}, [waiting]);
	return (
		<>
			<ShowButton onShow={onShow} />
			<div className="fixed top-(--frame-top) left-[calc(var(--header-h)+0.25rem)] z-40 hidden h-(--header-h) items-center md:flex">
				{signedIn && (
					<NeedsBadge testId="hidden-needs" className="h-8 px-2 text-meta" />
				)}
			</div>
		</>
	);
}

function ShowButton({ onShow }: { onShow: () => void }) {
	return (
		<Hint label="Show the sidebar" keys={["["]} side="right">
			<button
				type="button"
				onClick={onShow}
				aria-label="Show the sidebar"
				className="fixed top-(--frame-top) left-1 z-40 hidden size-(--header-h) items-center justify-center rounded-control text-text-2 transition-colors duration-(--dur-instant) hover:bg-row-hover hover:text-text-1 md:flex"
				data-testid="sidebar-show"
			>
				<PanelLeft className={ICON} />
			</button>
		</Hint>
	);
}

const DOOR =
	"relative flex h-8 items-center gap-2.5 rounded-control px-2.5 text-body text-text-2 transition-colors duration-(--dur-instant) hover:bg-row-hover hover:text-text-1 max-xl:h-12 max-xl:flex-col max-xl:justify-center max-xl:gap-1 max-xl:px-0 [[data-sidebar-folded]_&]:h-12 [[data-sidebar-folded]_&]:flex-col [[data-sidebar-folded]_&]:justify-center [[data-sidebar-folded]_&]:gap-1 [[data-sidebar-folded]_&]:px-0";
// Full width (from 1280, not folded) and the rail are CSS, so the prerendered sidebar is
// already right and hydration changes nothing (#1101 category 12).
const RAIL_ONLY = "contents xl:hidden [[data-sidebar-folded]_&]:contents";
const FULL_BLOCK = "hidden xl:block [[data-sidebar-folded]_&]:hidden";
/** At full width the door's label shows, so its hint stays shut. */
const sidebarFull = () =>
	window.matchMedia(SIDEBAR_FULL).matches &&
	!document.documentElement.hasAttribute("data-sidebar-folded");

const onPhone = () => window.matchMedia(PHONE).matches;

/** The rail's label under each icon; at full width the inline label shows instead. */
const RAIL_LABEL =
	"hidden max-w-full truncate text-meta leading-none max-xl:block [[data-sidebar-folded]_&]:block";

/** The rail's Threads: the list in a sheet, since there is no Threads page (sheet §1). */
function ThreadsSheet({ signedIn }: { signedIn: boolean }) {
	const [open, setOpen] = useState(false);
	const openSearch = useOpenSearch();
	useListAsked(
		() => setOpen(true),
		() => !onPhone() && !sidebarFull(),
	);
	const { model } = useThreadListModel({}, signedIn);
	const count = model.needsCount;
	const says = count ? `Threads: ${needsWords(model)}` : "Threads";
	return (
		<Sheet open={open} onOpenChange={setOpen}>
			<Hint label={says} side="right">
				<SheetTrigger asChild>
					<button
						type="button"
						aria-label={says}
						data-testid="nav-threads"
						className={DOOR}
					>
						<span aria-hidden className={cn(RAIL_LABEL, "order-last")}>
							Threads
						</span>
						<MessagesSquare className={ICON} />
						{/* One number for all that needs you, in the color of the most pressing. */}
						{count > 0 && (
							<span
								aria-hidden
								className={cn(
									"absolute top-0 left-1/2 ml-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-semibold text-meta text-surface-1 leading-none tabular-nums outline-2 outline-sidebar outline-solid",
									model.needs.some((n) => isAskStatus(n.info.status))
										? "bg-warn"
										: "bg-danger",
								)}
								data-testid="rail-count"
							>
								{capped(count)}
							</span>
						)}
					</button>
				</SheetTrigger>
			</Hint>
			<SheetContent
				side="left"
				className={cn("flex w-[340px] flex-col gap-0 bg-sidebar p-0", SHEET_X)}
				onClick={(e) => {
					if (leaves(e.target)) setOpen(false);
				}}
				data-testid="threads-sheet"
			>
				<SheetTitle className="flex h-(--header-h) shrink-0 items-center px-4 text-body font-semibold">
					Threads
				</SheetTitle>
				<div className="flex shrink-0 px-2 pb-2">
					<ListSearch
						onMore={(q) => {
							setOpen(false);
							openSearch(q);
						}}
					/>
				</div>
				<div className="min-h-0 flex-1 overflow-y-auto pb-2">
					<ThreadList />
				</div>
			</SheetContent>
		</Sheet>
	);
}

/** A press that opens a page closes the drawer the list stands in. */
const leaves = (at: EventTarget) =>
	at instanceof Element && !!at.closest("a,[data-go]");

/** The drawer's Close stands on its title's line. */
const SHEET_X =
	"[&>button]:top-0 [&>button]:right-1 [&>button]:h-(--header-h) [&>button]:w-10 [&>button]:-outline-offset-2 [&>button]:ring-inset";

/** The list's place while this device's sign-in is read; the prerendered shell leaves it empty. */
function SigningIn() {
	const reading = useOperator().isPending;
	return useHydrated() && reading ? <ListLoading /> : null;
}

/** Under the doors: the threads, on every page. */
function AreaList() {
	// Its rows mount in their own slice, apart from the page's (#1130).
	return (
		<Yielding>
			<ThreadList />
		</Yielding>
	);
}

/** The foot's controls are icons only; each names itself in its hint and aria-label. */
const FOOT_ICON =
	"relative flex size-8 items-center justify-center rounded-control text-text-3 transition-colors duration-(--dur-instant) hover:bg-row-hover hover:text-text-1";

/** Settings at the foot, an icon beside the theme toggle (spec §1). */
function SettingsIcon({ update }: { update: boolean }) {
	return (
		<Hint label="Settings" keys={goKey("Settings")} side="right">
			<NavLink
				to="/settings"
				aria-label={update ? "Settings, update available" : "Settings"}
				className={FOOT_ICON}
				data-testid="nav-settings"
			>
				<SlidersHorizontal className={ICON} />
				{update && (
					<span
						aria-hidden
						className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-accent outline-2 outline-sidebar outline-solid"
						data-testid="nav-settings-dot"
					/>
				)}
			</NavLink>
		</Hint>
	);
}

/**
 * The phone's bar: Menu opens the sidebar as a labelled drawer with Search
 * and Recents; the page header beside it names the page (#1020).
 */
function PhoneStrip({
	pathname,
	signedIn,
}: {
	pathname: string;
	signedIn: boolean;
}) {
	const [open, setOpen] = useState(false);
	const openSearch = useOpenSearch();
	useKeyboardInset();
	useListAsked(
		() => setOpen(true),
		() => onPhone() && !managing(pathname),
	);
	return (
		<nav
			className="sticky top-0 z-40 flex h-(--header-h) items-center gap-1 bg-canvas px-2 md:hidden"
			aria-label="Areas"
			data-testid="topbar"
		>
			<Sheet open={open} onOpenChange={setOpen}>
				<SheetTrigger asChild>
					<button
						type="button"
						aria-label="Menu"
						className="flex size-12 items-center justify-center rounded-control text-text-1 -outline-offset-2 hover:bg-row-hover focus-visible:ring-inset"
						data-testid="strip-menu"
					>
						<Menu className="size-5 shrink-0 stroke-[1.5]" aria-hidden />
					</button>
				</SheetTrigger>
				<SheetContent
					side="left"
					className={cn(
						"flex w-[min(100vw-32px,360px)] flex-col gap-0 bg-sidebar p-0",
						SHEET_X,
					)}
					onClick={(e) => {
						if (leaves(e.target)) setOpen(false);
					}}
					data-testid="phone-menu"
				>
					<SheetTitle className="flex h-(--header-h) shrink-0 items-center gap-2.5 px-4 text-body font-semibold">
						<PrismaLensMark className="size-[18px] shrink-0" aria-hidden />
						PrismaLens
					</SheetTitle>
					<div className="grid gap-0.5 px-2 pb-2">
						{signedIn && (
							<div className="mb-1 flex">
								<ListSearch
									onMore={(q) => {
										setOpen(false);
										openSearch(q);
									}}
								/>
							</div>
						)}
						<NavLink
							to="/settings"
							aria-current={pathname === "/settings" ? "page" : undefined}
							className={cn(MENU_ROW, pathname === "/settings" && MENU_ON)}
							data-testid="menu-settings"
						>
							<SlidersHorizontal className={ICON} />
							Settings
						</NavLink>
					</div>
					<div className="min-h-0 flex-1 overflow-y-auto pb-2">
						{signedIn ? <ThreadList /> : <SigningIn />}
					</div>
				</SheetContent>
			</Sheet>
			{signedIn ? (
				<ConnectionWord connected={(word) => <StripAsk>{word}</StripAsk>} />
			) : (
				<span className="flex-1" />
			)}
			{signedIn && (
				<NeedsBadge
					testId="strip-waiting"
					className="min-h-11 shrink-0 whitespace-nowrap px-2 text-meta"
				/>
			)}
			{signedIn ? (
				<NewThreadIn
					trigger={
						<button
							type="button"
							aria-label="New"
							data-testid="strip-new"
							className={STRIP_NEW}
						>
							<SquarePen className={ICON} />
						</button>
					}
				/>
			) : (
				<NavLink
					to="/new"
					aria-label="New"
					data-testid="strip-new"
					className={STRIP_NEW}
				>
					<SquarePen className={ICON} />
				</NavLink>
			)}
		</nav>
	);
}

const STRIP_NEW =
	"flex size-12 items-center justify-center rounded-control text-text-2 hover:bg-row-hover hover:text-text-1";
const MENU_ROW =
	"flex h-11 min-w-0 items-center gap-3 rounded-control px-3 text-body text-text-2 hover:bg-row-hover hover:text-text-1";
const MENU_ON = "bg-row-selected font-medium text-text-1";
