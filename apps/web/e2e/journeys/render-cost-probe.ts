// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Page } from "@playwright/test";

declare global {
	interface Window {
		/** React commits since the last reset: in all, and in which each watched component rendered. */
		__renderCost?: { commits: number; by: Record<string, number> };
	}
}

/**
 * Counts React's own commits through the hook its developer tools use, so the app holds no
 * measuring code. A production build shortens component names, so this needs a development one.
 */
export async function installRenderCost(
	page: Page,
	watched: readonly string[],
): Promise<void> {
	await page.addInitScript((watched) => {
		interface Fiber {
			flags: number;
			type: { name?: string; type?: { name?: string } } | null;
			alternate: Fiber | null;
			child: Fiber | null;
			sibling: Fiber | null;
		}
		const PERFORMED_WORK = 1;
		const cost = { commits: 0, by: {} as Record<string, number> };
		window.__renderCost = cost;
		const onCommit = (_id: number, root: { current: Fiber }) => {
			const here = new Set<string>();
			const visit = (f: Fiber) => {
				const name = f.type?.name ?? f.type?.type?.name;
				if (
					name &&
					watched.includes(name) &&
					(!f.alternate || f.flags & PERFORMED_WORK)
				)
					here.add(name);
				// A subtree React skipped keeps the same child.
				if (f.alternate && f.child === f.alternate.child) return;
				for (let c = f.child; c; c = c.sibling) visit(c);
			};
			visit(root.current);
			cost.commits++;
			for (const name of here) cost.by[name] = (cost.by[name] ?? 0) + 1;
		};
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
	}, watched);
}

export const resetRenderCost = (page: Page) =>
	page.evaluate(() => {
		if (!window.__renderCost)
			throw new Error("the render counter was not installed");
		window.__renderCost.commits = 0;
		window.__renderCost.by = {};
	});

/** The commits in which each watched component rendered. */
export const readRenderCost = (page: Page) =>
	page.evaluate(() => window.__renderCost?.by ?? {});
