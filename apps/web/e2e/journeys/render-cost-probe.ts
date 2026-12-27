// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Page } from "@playwright/test";

/** One part of the page, counted over the commits since the last reset. */
export interface AreaCost {
	/** Commits in which one of the part's components rendered, and those that moved nothing in it. */
	commits: number;
	idle: number;
	/** Component renders, and the milliseconds spent in them. */
	renders: number;
	ms: number;
}

export interface RenderCost {
	commits: number;
	/** Commits after which no node on the page had changed. */
	still: number;
	areas: Record<string, AreaCost>;
	/** The state a render began from, commonest first. */
	causes: [string, number][];
}

/** The component a part of the page is drawn by, nearest first. */
const AREAS: Record<string, string> = {
	ThreadPage: "ThreadPage",
	ThreadView: "ThreadPage",
	LiveThreadProvider: "Thread stream",
	Composer: "Composer",
	ComposerStandIn: "Composer",
	LiveTranscript: "Transcript",
	Transcript: "Transcript",
	TranscriptRow: "Transcript rows",
	TranscriptRail: "Rail",
	ThreadPanel: "Panel",
	DetailsBox: "Details box",
	BoxStandIn: "Details box",
	ThreadList: "Sidebar list",
	NeedsBadge: "Sidebar badge",
	ListRowView: "Sidebar rows",
	PanelShell: "Shell",
};

declare global {
	interface Window {
		__renderCost?: { reset(): void; read(): RenderCost; commits: number };
	}
}

/**
 * Reads React's own commits through the hook its developer tools use, so the app holds no
 * measuring code. A development build only: a production one times nothing.
 */
export async function installRenderCost(page: Page): Promise<void> {
	await page.addInitScript((areas) => {
		interface Hook {
			memoizedState: unknown;
			queue: unknown;
			next: Hook | null;
		}
		interface Fiber {
			tag: number;
			flags: number;
			type: unknown;
			actualDuration?: number;
			alternate: Fiber | null;
			child: Fiber | null;
			sibling: Fiber | null;
			return: Fiber | null;
			memoizedState: unknown;
		}
		const FUNCTIONS = new Set([0, 11, 15]);
		const nameOf = (f: Fiber): string => {
			const t = f.type as {
				displayName?: string;
				name?: string;
				render?: { name?: string };
			} | null;
			return t?.displayName || t?.name || t?.render?.name || "anonymous";
		};
		const zero = () => ({ commits: 0, idle: 0, renders: 0, ms: 0 });
		let areaCosts: Record<string, ReturnType<typeof zero>> = {};
		let causes: Record<string, number> = {};
		const costOf = (area: string) => {
			areaCosts[area] ??= zero();
			return areaCosts[area];
		};
		let still = 0;

		const areaOfNode = (node: Node): string => {
			let at: Node | null = node;
			while (at) {
				const key = Object.keys(at).find((k) => k.startsWith("__reactFiber$"));
				if (key) {
					let f = (at as unknown as Record<string, Fiber | null>)[key] ?? null;
					while (f) {
						const area = FUNCTIONS.has(f.tag) && areas[nameOf(f)];
						if (area) return area;
						f = f.return;
					}
					return "Other";
				}
				at = at.parentNode;
			}
			return "Other";
		};
		const say = (v: unknown): string => {
			if (Array.isArray(v)) return `list(${v.length > 1 ? "n" : v.length})`;
			if (v && typeof v === "object")
				return `{${Object.keys(v).slice(0, 4).join(",")}}`;
			return typeof v;
		};
		/** The changed state hooks of a component that rendered by itself. */
		const why = (f: Fiber): string => {
			let now = f.memoizedState as Hook | null;
			let was = f.alternate?.memoizedState as Hook | null | undefined;
			let n = 0;
			const out: string[] = [];
			while (now && was && typeof now === "object" && "next" in now) {
				if (now.queue && !Object.is(now.memoizedState, was.memoizedState))
					out.push(`#${n} ${say(now.memoizedState)}`);
				now = now.next;
				was = was.next;
				n++;
			}
			return out.length ? out.join(" + ") : "context or no change";
		};

		// Changes no commit made are drained here, so none counts for the next commit.
		const seen = new MutationObserver(() => {});
		const watch = () =>
			seen.observe(document.documentElement, {
				subtree: true,
				childList: true,
				attributes: true,
				characterData: true,
			});
		if (document.documentElement) watch();
		else document.addEventListener("DOMContentLoaded", watch);

		const onCommit = (_id: number, root: { current: Fiber }) => {
			const moved = new Set(
				seen.takeRecords().map((r) => areaOfNode(r.target)),
			);
			const here = new Set<string>();
			const visit = (f: Fiber, area: string, parentRendered: boolean) => {
				const was = f.alternate;
				const fn = FUNCTIONS.has(f.tag);
				const own = (fn && areas[nameOf(f)]) || area;
				const rendered = fn && (!was || (f.flags & 1) === 1);
				let spent = f.actualDuration ?? 0;
				if (!was || f.child !== was.child)
					for (let c = f.child; c; c = c.sibling) {
						spent -= c.actualDuration ?? 0;
						visit(c, own, fn ? rendered : parentRendered);
					}
				const cost = costOf(own);
				if (rendered) {
					here.add(own);
					cost.renders++;
					cost.ms += Math.max(0, spent);
					if (was && !parentRendered) {
						const cause = `${nameOf(f)} ${why(f)}`;
						causes[cause] = (causes[cause] ?? 0) + 1;
					}
				}
			};
			visit(root.current, "Other", false);
			api.commits++;
			if (!moved.size) still++;
			for (const area of here) {
				const cost = costOf(area);
				cost.commits++;
				if (!moved.has(area)) cost.idle++;
			}
		};
		const api = {
			commits: 0,
			reset() {
				areaCosts = {};
				causes = {};
				still = 0;
				api.commits = 0;
			},
			read: () => ({
				commits: api.commits,
				still,
				areas: Object.fromEntries(
					Object.entries(areaCosts)
						.filter(([, c]) => c.renders)
						.map(([k, c]) => [k, { ...c, ms: Math.round(c.ms) }]),
				),
				causes: Object.entries(causes)
					.sort((a, b) => b[1] - a[1])
					.slice(0, 14) as [string, number][],
			}),
		};
		window.__renderCost = api;
		let ids = 0;
		Object.defineProperty(window, "__REACT_DEVTOOLS_GLOBAL_HOOK__", {
			configurable: true,
			value: {
				renderers: new Map(),
				supportsFiber: true,
				isDisabled: false,
				inject: () => ++ids,
				checkDCE() {},
				onCommitFiberRoot: onCommit,
				onPostCommitFiberRoot() {},
				onCommitFiberUnmount() {},
				onScheduleFiberRoot() {},
			},
		});
	}, AREAS);
}

export const resetRenderCost = (page: Page) =>
	page.evaluate(() => window.__renderCost?.reset());

export async function readRenderCost(page: Page): Promise<RenderCost> {
	const cost = await page.evaluate(() => window.__renderCost?.read());
	if (!cost) throw new Error("the render counter was not installed");
	return cost;
}
