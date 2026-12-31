// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	BROWSER_VIEWPORT_LIMITS,
	type BrowserInput,
	type BrowserOwner,
	type BrowserTab,
} from "@prismalens/wire";
import {
	Bot,
	Camera,
	ChevronLeft,
	ChevronRight,
	Compass,
	ExternalLink,
	FileCode2,
	Hand,
	Keyboard,
	type LucideIcon,
	MousePointerClick,
	Network,
	RotateCw,
	ScanText,
	SquareTerminal,
	X,
} from "lucide-react";
import {
	type ClipboardEvent,
	type FormEvent,
	type KeyboardEvent,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { Status } from "@/components/kit/Status";
import { Surface } from "@/components/kit/Surface";
import { Tabs, tabId } from "@/components/kit/Tabs";
import { Text } from "@/components/kit/Text";
import { Hint } from "@/components/shared/Hint";
import { Ring } from "@/components/shared/Ring";
import { Loading, Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import {
	BROWSER_TEXT_MAX,
	useBrowserActions,
	useBrowserStatus,
	useBrowserStream,
} from "@/lib/api/hooks/use-browser-orpc";
import { desktopBridge, LEAVE_HINT } from "@/lib/desktop";
import { showGuest, useGuests } from "@/lib/guest-slots";
import { isMac } from "@/lib/shortcuts";
import type { BrowserTabCtx } from "./browser.actions";
import { PaneUnavailable } from "./PaneBodies";
import { onBrowserPick } from "./thread-browser";

/** Keys the frame forwards as presses; printable text goes as typed text. */
const KEYS = new Set([
	"Enter",
	"Tab",
	"Backspace",
	"Delete",
	"Escape",
	// The four arrow keys.
	...["Up", "Down", "Left", "Right"].map((d) => `Arrow${d}`),
	"Home",
	"End",
	"PageUp",
	"PageDown",
]);

/** Editing keys the page takes with Ctrl or Cmd; the rest, Tab and Escape too, stay the app's and the browser's. */
const MOD_KEYS = new Set(
	["a", "z", "y", "Backspace", "Delete", ...KEYS].filter(
		(k) => k !== "Tab" && k !== "Escape",
	),
);

/** The frame takes Tab, Escape and any remapped plain key, so its way out is fixed: Escape twice. */
const LEAVE_WITHIN_MS = 500;

/** A key on the frame as the page's input, or null when the app keeps it. */
function pageKey(e: KeyboardEvent): BrowserInput | null {
	if (e.nativeEvent.isComposing) return null;
	// AltGr (Ctrl+Alt on Windows) and a Mac's Option type characters such as @ and ø.
	const typed =
		e.key.length === 1 &&
		(e.getModifierState("AltGraph") ||
			(isMac() && e.altKey && !e.ctrlKey && !e.metaKey));
	if (typed) return { kind: "text", text: e.key };
	if (e.altKey) return null;
	const mod = e.ctrlKey || e.metaKey;
	const name = e.key.length === 1 ? e.key.toLowerCase() : e.key;
	if (mod) {
		if (!MOD_KEYS.has(name)) return null;
		const shift = e.shiftKey ? "Shift+" : "";
		return { kind: "key", key: `ControlOrMeta+${shift}${name}` };
	}
	if (KEYS.has(e.key))
		return { kind: "key", key: e.shiftKey ? `Shift+${e.key}` : e.key };
	return e.key.length === 1 ? { kind: "text", text: e.key } : null;
}

/**
 * The host browser beside a thread (#1061): the live page, its address, and who
 * drives it. The agent's tabs say so in one strip, with Take control; any click
 * or key in the frame takes control too.
 */
export function HostBrowserPane({ threadId }: { threadId: string }) {
	const status = useBrowserStatus(threadId);
	const panel = useId();
	const actions = useBrowserActions(threadId);
	const tabs = status.data?.tabs ?? [];
	const [picked, setPicked] = useState<string | null>(null);
	const agentTab = status.data?.agentTab ?? null;
	const [asked, setAsked] = useState<string | null>(null);
	useEffect(() => onBrowserPick(threadId, setAsked), [threadId]);
	// The pane follows the agent to the tab it switches to, until the user picks another.
	const [followed, setFollowed] = useState(agentTab);
	// An address being typed belongs to the tab it was started on.
	const [typing, setTyping] = useState(false);
	if (agentTab !== followed && !typing) {
		setFollowed(agentTab);
		if (agentTab) setPicked(agentTab);
	}
	if (asked && !typing) {
		setAsked(null);
		setPicked(asked);
	}
	const current =
		tabs.find((t) => t.id === picked) ?? tabs[tabs.length - 1] ?? null;
	const tabCtx = (t: BrowserTab): BrowserTabCtx => ({
		url: t.url,
		reload: () => actions.navigate.mutate({ tab: t.id, to: "reload" }),
		close: () => actions.close.mutate(t.id),
		control: (to) => actions.control.mutate({ tab: t.id, to }),
		facts: { is: { hasUrl: !!t.url, agent: t.owner === "agent" } },
	});

	if (!status.data)
		return (
			<div className="p-3">
				{/* A failed read goes back to pending while it retries, and stays failed until it answers. */}
				{status.errorUpdateCount > 0 ? (
					<Problem
						text="The browser's tabs didn't load."
						onRetry={() => void status.refetch()}
					/>
				) : (
					<Loading />
				)}
			</div>
		);
	if (!status.data.canDrive)
		return (
			<PaneUnavailable
				title="Only the host can watch"
				why="The browser may be signed in to your accounts, so its pages show only on the computer running PrismaLens."
				testId="browser-host-only"
			/>
		);
	if (status.data.engine === "missing") {
		const desktop = desktopBridge();
		return (
			<PaneUnavailable
				title="No browser engine found"
				why={
					desktop && !desktop.browser
						? "Install Chromium, Chrome or Edge on the server, then open this pane again."
						: "PrismaLens drives Chromium, Chrome or Edge on this computer, and found none. Install one, for example with npx playwright-core install chromium, then open this pane again."
				}
				testId="browser-missing"
			/>
		);
	}
	return (
		<div className="flex min-h-0 flex-1 flex-col" data-testid="host-browser">
			{tabs.length > 1 && (
				<div className="flex shrink-0 items-center px-2 pt-1">
					<Tabs
						label="Browser tabs"
						panelId={panel}
						value={current?.id ?? ""}
						onValueChange={setPicked}
						items={tabs.map((t) => ({
							value: t.id,
							label: shortTitle(t),
							testId: `browser-tab-${t.id}`,
						}))}
						wrap={(item, el) => {
							const t = tabs.find((x) => x.id === item.value);
							return t ? (
								<Surface id="browser.tab" ctx={tabCtx(t)}>
									{el}
								</Surface>
							) : (
								el
							);
						}}
					/>
				</div>
			)}
			{/* One element whatever the count: a second tab must not remount the page or a typed address. */}
			<div
				id={panel}
				{...(tabs.length > 1 && current
					? { role: "tabpanel", "aria-labelledby": tabId(panel, current.id) }
					: {})}
				className="flex min-h-0 flex-1 flex-col"
				data-testid="browser-panel"
			>
				<AddressBar
					tab={current}
					onTyping={setTyping}
					onOpen={(url) =>
						current
							? actions.navigate.mutate({ tab: current.id, to: url })
							: actions.open.mutate(url, { onSuccess: (t) => setPicked(t.id) })
					}
					onGo={(to) =>
						current && actions.navigate.mutate({ tab: current.id, to })
					}
					onClose={() => current && actions.close.mutate(current.id)}
				/>
				{current ? (
					<Live
						// One per tab: each tab's page takes the pane's size when it is shown.
						key={current.id}
						threadId={threadId}
						tab={current}
						actions={actions}
						menu={tabCtx(current)}
					/>
				) : actions.open.isPending ? (
					// The engine can take seconds to start, and has no tab to show until then.
					<p
						role="status"
						className="p-3 text-meta text-text-3"
						data-testid="browser-opening"
					>
						Loading the page
					</p>
				) : (
					<BrowserEmpty />
				)}
			</div>
		</div>
	);
}

/** What the agent's browser tools do, one mark each; the words are in the hints. */
const AGENT_CAN: { icon: LucideIcon; word: string }[] = [
	{ icon: Compass, word: "Opens pages" },
	{ icon: MousePointerClick, word: "Clicks and types" },
	{ icon: ScanText, word: "Reads the page" },
	{ icon: Camera, word: "Takes screenshots" },
	{ icon: SquareTerminal, word: "Reads the console" },
	{ icon: Network, word: "Reads network calls" },
	{ icon: FileCode2, word: "Runs scripts, as you allow" },
];

/**
 * The empty pane teaches its next step (#1101 bar 21.1): the agent drives this
 * browser with its tools, and you type an address or click a page to steer.
 */
export function BrowserEmpty() {
	return (
		<div
			className="flex flex-col gap-2.5 px-3 pt-3 text-meta text-text-2"
			data-testid="browser-empty"
		>
			<div className="flex items-center gap-2">
				<Bot aria-hidden className="size-3.5 shrink-0 text-text-3" />
				<span>The agent browses here</span>
			</div>
			<ul
				className="m-0 flex list-none flex-wrap items-center gap-1 p-0 pl-5.5"
				aria-label="What the agent can do here"
				data-testid="browser-empty-tools"
			>
				{AGENT_CAN.map(({ icon: Icon, word }) => (
					<li key={word}>
						<Hint label={word}>
							<span
								role="img"
								aria-label={word}
								className="flex size-6 items-center justify-center rounded-control bg-surface-2 text-text-3"
							>
								<Icon aria-hidden className="size-3.5" />
							</span>
						</Hint>
					</li>
				))}
			</ul>
			<div className="flex items-center gap-2">
				<Keyboard aria-hidden className="size-3.5 shrink-0 text-text-3" />
				<span>Type an address above</span>
			</div>
			<div className="flex items-center gap-2">
				<Hand aria-hidden className="size-3.5 shrink-0 text-text-3" />
				<span>Click a page to steer</span>
			</div>
		</div>
	);
}

const shortTitle = (t: BrowserTab) => {
	const text = t.title || t.url.replace(/^https?:\/\//, "") || "New tab";
	const letters = [...text];
	return letters.length > 24 ? `${letters.slice(0, 23).join("")}…` : text;
};

function AddressBar({
	tab,
	onTyping,
	onOpen,
	onGo,
	onClose,
}: {
	tab: BrowserTab | null;
	onTyping: (typing: boolean) => void;
	onOpen: (url: string) => void;
	onGo: (to: "back" | "forward" | "reload") => void;
	onClose: () => void;
}) {
	const [address, setAddress] = useState(tab?.url ?? "");
	const editing = useRef(false);
	useEffect(() => {
		if (!editing.current) setAddress(tab?.url ?? "");
	}, [tab?.url]);
	const submit = (e: FormEvent) => {
		e.preventDefault();
		editing.current = false;
		onTyping(false);
		if (address.trim()) onOpen(address.trim());
	};
	return (
		<form
			onSubmit={submit}
			className="flex shrink-0 items-center gap-1 px-2 pt-2 pb-1"
			aria-label="Address"
		>
			<Button
				type="button"
				variant="text"
				size="icon"
				aria-label="Back"
				disabled={!tab}
				onClick={() => onGo("back")}
			>
				<ChevronLeft className="size-4" />
			</Button>
			<Button
				type="button"
				variant="text"
				size="icon"
				aria-label="Forward"
				disabled={!tab}
				onClick={() => onGo("forward")}
			>
				<ChevronRight className="size-4" />
			</Button>
			<Button
				type="button"
				variant="text"
				size="icon"
				aria-label="Reload"
				disabled={!tab}
				onClick={() => onGo("reload")}
			>
				<RotateCw className="size-4" />
			</Button>
			<input
				value={address}
				onChange={(e) => {
					editing.current = true;
					onTyping(true);
					setAddress(e.target.value);
				}}
				onBlur={() => {
					editing.current = false;
					onTyping(false);
				}}
				aria-label="Address"
				placeholder="Address"
				spellCheck={false}
				className="h-7 min-w-0 flex-1 rounded-control bg-surface-2 px-2.5 font-mono text-mono text-text-1 outline-none focus-visible:shadow-[0_0_0_2px_var(--accent)]"
				data-testid="browser-address"
			/>
			<Button
				type="button"
				variant="text"
				size="icon"
				aria-label={
					desktopBridge() ? "Open in your browser" : "Open in a new tab"
				}
				disabled={!tab?.url}
				onClick={() => tab?.url && window.open(tab.url, "_blank", "noreferrer")}
			>
				<ExternalLink className="size-4" />
			</Button>
			<Button
				type="button"
				variant="text"
				size="icon"
				aria-label="Close tab"
				disabled={!tab}
				onClick={onClose}
			>
				<X className="size-4" />
			</Button>
		</form>
	);
}

function Live({
	threadId,
	tab,
	actions,
	menu,
}: {
	threadId: string;
	tab: BrowserTab;
	actions: ReturnType<typeof useBrowserActions>;
	menu: BrowserTabCtx;
}) {
	const { held, focused } = useGuests();
	const slot = tab.guest?.slot;
	// Only the window that holds the page shows it; any other watches its frames.
	const here = !!slot && held.some((g) => g.tab === slot);
	const view = useBrowserStream(threadId, tab.id, !here);
	return (
		<LiveView
			{...(here ? { slot, focused: focused === slot } : {})}
			// The stream and the status poll both report the tab; the later generation wins.
			tab={view.tab && view.tab.generation >= tab.generation ? view.tab : tab}
			frame={
				view.frame
					? {
							src: `data:image/jpeg;base64,${view.frame.data}`,
							width: view.frame.width,
							height: view.frame.height,
						}
					: null
			}
			flash={view.flash}
			onControl={(to) => actions.control.mutate({ tab: tab.id, to })}
			onInput={(i) => actions.input(tab.id, i)}
			onResize={(size) => actions.resize(tab.id, size)}
			menu={menu}
		/>
	);
}

/** What a tab must say beside its page, or null; while the page has the keys, the way out comes with it. */
function tabNotice(tab: BrowserTab, focused: boolean): string | null {
	const out = focused ? ` ${LEAVE_HINT}` : "";
	if (tab.guest?.refused)
		return `Not opened: ${tab.guest.refused}. PrismaLens opens only http and https pages here.${out}`;
	if (tab.guest?.login)
		return `This page asks for a browser login, which this panel does not answer. Open it in your browser.${out}`;
	if (focused) return LEAVE_HINT;
	if (tab.guest?.temporary)
		return `${tab.guest.temporary === "locked" ? "Profile in use elsewhere." : "Browser profile unavailable."} Sign-ins here won't be kept after you quit.`;
	return tab.ownSignIns
		? "This tab has its own sign-ins, apart from the desktop app's."
		: null;
}

/** One tab as the user sees it: who drives, and the live page or its frames; from props only, for the gallery too. */
export function LiveView({
	tab,
	frame,
	flash,
	onControl,
	onInput,
	onResize,
	menu,
	slot,
	focused = false,
}: {
	/** This window holds the page: it is drawn over this slot by `BrowserGuestLayer`. */
	slot?: string;
	/** The held page has the keys. */
	focused?: boolean;
	/** The frame area's size in CSS pixels, so the page is laid out to fill it. */
	onResize?: (size: { width: number; height: number }) => void;
	/** The tab's menu on its control strip, so one tab without a strip of tabs has it too. */
	menu?: BrowserTabCtx;
	tab: BrowserTab;
	frame: { src: string; width: number; height: number } | null;
	flash: { x: number; y: number; width: number; height: number } | null;
	onControl: (to: BrowserOwner) => void;
	onInput: (input: BrowserInput) => void;
}) {
	const live = tab;
	const view = { frame, flash };
	const actions = { input: (_tab: string, i: BrowserInput) => onInput(i) };
	const img = useRef<HTMLImageElement>(null);
	const area = useRef<HTMLDivElement>(null);
	const agent = live.owner === "agent";
	const resized = useRef(onResize);
	resized.current = onResize;
	// A drag sends one size when it settles, not one per frame; each size relays out the page.
	useEffect(() => {
		const el = area.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let last = "";
		const observer = new ResizeObserver(([e]) => {
			if (!e) return;
			const { width: w, height: h } = BROWSER_VIEWPORT_LIMITS;
			const clamp = (n: number, l: { min: number; max: number }) =>
				Math.min(l.max, Math.max(l.min, Math.floor(n)));
			const width = clamp(e.contentRect.width, w);
			const height = clamp(e.contentRect.height, h);
			clearTimeout(timer);
			timer = setTimeout(() => {
				const key = `${width}x${height}`;
				if (key === last) return;
				last = key;
				resized.current?.({ width, height });
			}, 150);
		});
		observer.observe(el);
		return () => {
			clearTimeout(timer);
			observer.disconnect();
		};
	}, []);

	/** The frame's CSS pixels under a pointer on the image, drawn contained and top-aligned. */
	const at = (clientX: number, clientY: number) => {
		const el = img.current;
		if (!el || !view.frame) return null;
		const r = el.getBoundingClientRect();
		const scale = Math.min(
			r.width / view.frame.width,
			r.height / view.frame.height,
		);
		const left = (r.width - view.frame.width * scale) / 2;
		const x = (clientX - r.left - left) / scale;
		const y = (clientY - r.top) / scale;
		// The gutter beside a frame drawn for the old size is not the page.
		if (x < 0 || y < 0 || x > view.frame.width || y > view.frame.height)
			return null;
		return { x, y };
	};
	const strip = useRef<HTMLDivElement>(null);
	useEffect(() => (slot ? showGuest(slot) : undefined), [slot]);
	useEffect(
		() =>
			slot
				? desktopBridge()?.browser?.onLeave((tab) => {
						if (tab === slot) strip.current?.querySelector("button")?.focus();
					})
				: undefined,
		[slot],
	);
	const notice = tabNotice(live, focused);
	const lastEscape = useRef(Number.NEGATIVE_INFINITY);
	const onKey = (e: KeyboardEvent) => {
		const key = pageKey(e);
		if (!key) return;
		if (key.kind === "key" && key.key === "Escape") {
			const now = Date.now();
			const leave = now - lastEscape.current <= LEAVE_WITHIN_MS;
			lastEscape.current = leave ? Number.NEGATIVE_INFINITY : now;
			if (leave) {
				e.preventDefault();
				strip.current?.querySelector("button")?.focus();
				return;
			}
		}
		actions.input(tab.id, key);
		e.preventDefault();
	};
	// Ctrl/Cmd+V is left to the browser, which fires paste here with the clipboard's text.
	const onPaste = (e: ClipboardEvent) => {
		const text = e.clipboardData.getData("text/plain");
		e.preventDefault();
		for (let at = 0; at < text.length; at += BROWSER_TEXT_MAX)
			actions.input(tab.id, {
				kind: "text",
				text: text.slice(at, at + BROWSER_TEXT_MAX),
			});
	};

	const loading = live.loading && (
		<span className="inline-flex shrink-0" data-testid="browser-loading">
			<Ring />
			<span className="sr-only">Loading the page</span>
		</span>
	);
	const controls = (
		<div
			ref={strip}
			className="mx-2 mb-1 flex shrink-0 flex-wrap items-center @sm:flex-nowrap gap-x-2 gap-y-0.5 rounded-control bg-surface-2 px-2.5 py-1.5 text-meta"
			data-testid="browser-control-strip"
			data-owner={live.owner}
		>
			{agent ? (
				<>
					<Status
						kind={live.busy ? "working" : "idle"}
						fact={null}
						word="Agent is using this tab"
						vocab="tab"
						className="shrink-0"
					/>
					{loading}
					{live.lastAction && (
						<Text
							overflow="truncate"
							className="order-last basis-full text-text-3 @sm:order-none @sm:basis-auto @sm:flex-1"
							testId="browser-last-action"
						>
							{live.lastAction}
						</Text>
					)}
					<Button
						variant="text"
						size="sm"
						className="ml-auto"
						onClick={() => onControl("human")}
						data-testid="browser-take-control"
					>
						Take control
					</Button>
				</>
			) : (
				<>
					<span className="font-medium text-text-2">You have control</span>
					{loading}
					<Button
						variant="text"
						size="sm"
						className="ml-auto"
						onClick={() => onControl("agent")}
						data-testid="browser-hand-back"
					>
						Hand back
					</Button>
				</>
			)}
		</div>
	);
	return (
		<div className="@container flex min-h-0 flex-1 flex-col">
			{menu ? (
				<Surface id="browser.tab" ctx={menu}>
					{controls}
				</Surface>
			) : (
				controls
			)}
			{/* A held page keeps the hint's room: a line appearing on focus would move the page under the press. */}
			{(notice || slot) && (
				<div className="grid shrink-0 px-3 pb-1.5 text-meta text-text-3">
					<p
						role="status"
						className="col-start-1 row-start-1 wrap-anywhere"
						data-testid="browser-notice"
					>
						{notice}
					</p>
					{slot &&
						[
							...new Set([
								LEAVE_HINT,
								tabNotice(live, false),
								tabNotice(live, true),
							]),
						].map(
							(words) =>
								words && (
									<span
										key={words}
										aria-hidden
										className="invisible col-start-1 row-start-1 wrap-anywhere"
									>
										{words}
									</span>
								),
						)}
				</div>
			)}
			{slot ? (
				<div
					style={{ anchorName: "--browser-slot" }}
					className="mx-2 mb-2 min-h-0 flex-1 rounded-surface bg-surface-2"
					data-testid="browser-slot"
				>
					{view.flash && <SlotFlash box={view.flash} />}
				</div>
			) : (
				<div
					ref={area}
					className="relative mx-2 mb-2 min-h-0 flex-1 overflow-hidden rounded-surface bg-surface-2"
				>
					{view.frame ? (
						<div
							// biome-ignore lint/a11y/noNoninteractiveTabindex: the frame takes the user's keys, as a page does.
							tabIndex={0}
							role="application"
							aria-label={`Page: ${live.title || live.url}`}
							aria-description={LEAVE_HINT}
							className="relative h-full w-full outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--accent)]"
							onKeyDown={onKey}
							onPaste={onPaste}
							data-testid="browser-frame"
						>
							<img
								ref={img}
								src={view.frame.src}
								alt=""
								draggable={false}
								className="h-full w-full select-none object-contain object-top"
								onClick={(e) => {
									const p = at(e.clientX, e.clientY);
									if (p)
										actions.input(tab.id, {
											kind: "click",
											...p,
											clicks: e.detail > 1 ? 2 : 1,
										});
								}}
								onWheel={(e) => {
									const p = at(e.clientX, e.clientY);
									if (p)
										actions.input(tab.id, {
											kind: "wheel",
											...p,
											dx: e.deltaX,
											dy: e.deltaY,
										});
								}}
							/>
							{view.flash && (
								<Flash box={view.flash} frame={view.frame} img={img.current} />
							)}
						</div>
					) : (
						<p className="p-3 text-meta text-text-3">Loading the page</p>
					)}
				</div>
			)}
		</div>
	);
}

/** The same outline over a live page, which is drawn above this pane. */
function SlotFlash({
	box,
}: {
	box: { x: number; y: number; width: number; height: number };
}) {
	return createPortal(
		<span
			aria-hidden
			className="pointer-events-none fixed rounded-control shadow-[0_0_0_2px_var(--accent)]"
			style={{
				positionAnchor: "--browser-slot",
				left: `calc(anchor(left) + ${box.x}px)`,
				top: `calc(anchor(top) + ${box.y}px)`,
				width: box.width,
				height: box.height,
			}}
			data-testid="browser-flash"
		/>,
		document.body,
	);
}

/** The element the agent acts on, outlined for a second over the scaled frame. */
function Flash({
	box,
	frame,
	img,
}: {
	box: { x: number; y: number; width: number; height: number };
	frame: { width: number; height: number };
	img: HTMLImageElement | null;
}) {
	if (!img) return null;
	// object-contain, top-aligned: the frame is scaled by the smaller ratio and centred across.
	const scale = Math.min(
		img.clientWidth / frame.width,
		img.clientHeight / frame.height,
	);
	const left = (img.clientWidth - frame.width * scale) / 2;
	return (
		<span
			aria-hidden
			className="pointer-events-none absolute rounded-control shadow-[0_0_0_2px_var(--accent)]"
			style={{
				left: left + box.x * scale,
				top: box.y * scale,
				width: box.width * scale,
				height: box.height * scale,
			}}
			data-testid="browser-flash"
		/>
	);
}
