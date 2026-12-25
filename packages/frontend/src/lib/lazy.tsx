// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	Component,
	type ComponentType,
	createContext,
	type ReactNode,
	startTransition,
	useContext,
	useDeferredValue,
	useEffect,
	useState,
} from "react";
import { isChunkUnavailable } from "@/lib/chunk-load";
import { firstContentPending, later, onFirstContent } from "@/lib/first-paint";

// A page or pane takes a chunk that could not load to its Reload; the shell around it
// (rail, shortcuts, notices) keeps its placeholder so the page stays usable (#1334 L3).
const ChunkFaultsContext = createContext(false);
export function ChunkFaults({ children }: { children: ReactNode }) {
	return (
		<ChunkFaultsContext.Provider value>{children}</ChunkFaultsContext.Provider>
	);
}

/** Where focus sits, as child indexes from `<body>`, plus what the element was. */
type FocusAt = { path: number[]; tag: string; name: string };

/** What the focused element is, beyond its place: a match on the tag alone moves focus to a stranger. */
const nameOf = (el: Element) =>
	["data-testid", "data-id", "href", "aria-label", "id"]
		.map((a) => el.getAttribute(a) ?? "")
		.join("|");

function focusAt(): FocusAt | null {
	const el = document.activeElement;
	if (!el || el === document.body) return null;
	const path: number[] = [];
	for (let n: Element = el; n !== document.body; ) {
		const up = n.parentElement;
		if (!up) return null;
		path.unshift(Array.prototype.indexOf.call(up.children, n));
		n = up;
	}
	const name = nameOf(el);
	return name.replaceAll("|", "") ? { path, tag: el.tagName, name } : null;
}

/**
 * A part swapping in for its fallback remounts what it wraps, so focus inside fell to the
 * page (a thread row while its context menu loads). The snapshot is read before the swap's
 * DOM changes; after them, the same element in the same place takes focus back.
 */
class KeepFocus extends Component<{ part: unknown; children: ReactNode }> {
	getSnapshotBeforeUpdate(prev: { part: unknown }): FocusAt | null {
		return prev.part === this.props.part ? null : focusAt();
	}
	componentDidUpdate(_: unknown, __: unknown, at: FocusAt | null) {
		const now = document.activeElement;
		if (!at || (now && now !== document.body)) return;
		let n: Element | undefined = document.body;
		for (const i of at.path) n = n?.children[i];
		if (
			n instanceof HTMLElement &&
			n.tagName === at.tag &&
			nameOf(n) === at.name
		)
			n.focus({ preventScroll: true });
	}
	render() {
		return this.props.children;
	}
}

/**
 * A component whose code loads on its first render, so a page's first paint ships only
 * what it shows (#1101 category 12, 500 KB on the slow link). The fallback holds its
 * place meanwhile; `entry-budget.json` holds each route's first-paint scripts.
 * `afterFirstContent` waits for the page's first content before it starts the load; `now`
 * swaps the part in at once, for a pane the user opened, which is the page's content.
 */
export function lazyPart<P extends object>(
	load: () => Promise<ComponentType<P>>,
	fallback: ReactNode | ((props: P) => ReactNode) = null,
	opts: {
		afterFirstContent?: boolean;
		now?: boolean;
		/** Shown when the code fails to load; `retry` loads it again. Without it, the fallback stays. */
		failed?: (retry: () => void, props: P) => ReactNode;
	} = {},
): ComponentType<P> & { preload: (now?: boolean) => Promise<unknown> } {
	let pending: Promise<ComponentType<P>> | null = null;
	let loaded: ComponentType<P> | null = null;
	let queued: { now: () => void } | null = null;
	// Loads go through the shared lane: a mount before preloads and parts after the first
	// content; `now` (a pane the user opened) skips it (#1130).
	const once = (when: "now" | "soon" | "later") => {
		if (pending) {
			if (when !== "later") queued?.now();
			return pending;
		}
		const turn = when === "now" ? null : later(load, when);
		queued = turn;
		pending = (turn ? turn.done : load()).then(
			(c) => {
				loaded = c;
				return c;
			},
			(e: unknown) => {
				// A failed load (a dropped link) tries again at the next mount.
				pending = null;
				queued = null;
				throw e;
			},
		);
		return pending;
	};
	const held = (props: P) =>
		typeof fallback === "function" ? fallback(props) : fallback;
	// The part swaps in from a transition: React renders it in slices that yield, so a
	// large part never makes one long task after the first content (#1101 category 12).
	function Lazy(props: P) {
		const [Part, setPart] = useState<ComponentType<P> | null>(() => loaded);
		const [broke, setBroke] = useState<false | { error: unknown }>(false);
		const faults = useContext(ChunkFaultsContext);
		useEffect(() => {
			// Retry clears `broke`, which runs this load again.
			if (Part || broke) return;
			let live = true;
			once(opts.now ? "now" : opts.afterFirstContent ? "later" : "soon").then(
				(c) => {
					if (!live) return;
					if (opts.now) setPart(() => c);
					else startTransition(() => setPart(() => c));
				},
				(error: unknown) => {
					if (live) setBroke({ error });
				},
			);
			return () => {
				live = false;
			};
		}, [Part, broke]);
		if (Part)
			return (
				<KeepFocus part={Part}>
					<Part {...props} />
				</KeepFocus>
			);
		if (broke && opts.failed) return opts.failed(() => setBroke(false), props);
		// Code that could not load across a restart goes to the boundary's Reload (#1334 L3).
		if (broke && faults && isChunkUnavailable(broke.error)) throw broke.error;
		return <KeepFocus part={null}>{held(props)}</KeepFocus>;
	}
	function AfterFirstContent(props: P) {
		const ready = useAfterFirstContent();
		return (
			<KeepFocus part={ready}>
				{ready ? <Lazy {...props} /> : held(props)}
			</KeepFocus>
		);
	}
	return Object.assign(opts.afterFirstContent ? AfterFirstContent : Lazy, {
		/** In the later lane; `now` for code the page draws next, or from inside a lane turn. */
		preload: (now = false) => once(now ? "now" : "later"),
	});
}

/** Runs `fn` once the page is idle; returns a cancel for an effect's cleanup. */
export function whenIdle(fn: () => void): () => void {
	const w = globalThis as typeof globalThis & {
		requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number;
		cancelIdleCallback?: (id: number) => void;
	};
	if (w.requestIdleCallback) {
		const id = w.requestIdleCallback(fn, { timeout: 8_000 });
		return () => w.cancelIdleCallback?.(id);
	}
	const t = setTimeout(fn, 3_000);
	return () => clearTimeout(t);
}

/** True from the first time `open` is true: a lazy dialog mounts then and stays for its close. */
export function useOpenedOnce(open: boolean): boolean {
	const [opened, setOpened] = useState(open);
	if (open && !opened) setOpened(true);
	return opened || open;
}

/**
 * False until the page has painted its first content (`lib/first-paint`), then true from a
 * transition: parts the first frame does not show mount, and fetch their code, after it.
 */
export function useAfterFirstContent(): boolean {
	const [ready, setReady] = useState(() => !firstContentPending());
	useEffect(() => {
		if (ready) return;
		let live = true;
		onFirstContent(() => {
			if (live) startTransition(() => setReady(true));
		});
		return () => {
			live = false;
		};
	}, [ready]);
	return ready;
}

/**
 * False until `shown` has rendered once, then true from a transition. A part gated on it renders in
 * React's yielding slices after the page paints, not inside its first task (#1101 category 12).
 * Gate only parts whose box does not move the page: an overlay, a panel's contents.
 */
export function useAfterFirstPaint(shown = true): boolean {
	const [ready, setReady] = useState(false);
	useEffect(() => {
		if (shown) startTransition(() => setReady(true));
	}, [shown]);
	return ready;
}

/**
 * A module loaded the first time `want` is true, kept for every later use: a primitive's
 * heavy half (a dialog's Radix code) waits until one opens (#1101 category 12).
 */
export function lazyModule<M>(load: () => Promise<M>) {
	let mod: M | null = null;
	let pending: Promise<M> | null = null;
	const get = () => {
		pending ??= load().then(
			(m) => {
				mod = m;
				return m;
			},
			(e: unknown) => {
				pending = null;
				throw e;
			},
		);
		return pending;
	};
	return {
		/** Unit tests render in one pass: their setup hands the module over first. */
		prime(m: M) {
			mod = m;
		},
		/** Loads it now, and says when it can't: for a part that waits on it before it draws. */
		load: get,
		useLoaded(want: boolean): M | null {
			const [now, setNow] = useState<M | null>(() => mod);
			useEffect(() => {
				if (now || !want) return;
				let live = true;
				get().then(
					(m) => {
						if (live) setNow(m);
					},
					() => {},
				);
				return () => {
					live = false;
				};
			}, [now, want]);
			return now;
		},
	};
}

/**
 * Mounts `children` in a background render after the first pass, so a long list commits in its
 * own slice apart from the page's. Not for a route's content: query updates restart the
 * background render, which held first content past 3 s on 9 judged screens (#1130).
 */
export function Yielding({ children }: { children: ReactNode }) {
	return useDeferredValue(true, false) ? children : null;
}
