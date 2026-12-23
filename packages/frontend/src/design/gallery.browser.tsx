// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { BrowserTab, PendingAsk } from "@prismalens/contracts";
import { SurfaceMore } from "@/components/kit/Surface";
import { AskDock } from "@/components/thread/composer/AskDock";
import {
	BrowserEmpty,
	LiveView,
} from "@/components/thread/panel/HostBrowserPane";
import { PaneUnavailable } from "@/components/thread/panel/PaneBodies";
import type { GallerySection } from "./gallery";
import { fixtureId } from "./gallery";

const noop = () => {};
const box = "flex min-w-0 flex-col gap-2 rounded-pool bg-surface-1 p-2";
const frameBox =
	"flex h-[420px] min-w-0 flex-col gap-2 rounded-pool bg-surface-1 p-2";

const TAB: BrowserTab = {
	id: fixtureId("t1"),
	threadId: "t-browser",
	url: "https://grafana.example.com/d/checkout?from=now-1h",
	title: "Checkout latency",
	loading: false,
	owner: "agent",
	generation: 0,
	lastAction: 'Clicked "Save note"',
	busy: true,
};

const PAGE = [
	'<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800" font-family="sans-serif">',
	'<rect width="1280" height="800" fill="#f7f7f8"/><rect width="1280" height="64" fill="#1f2430"/>',
	'<text x="32" y="40" fill="#fff" font-size="22">Checkout latency</text>',
	'<rect x="32" y="96" width="1216" height="320" rx="8" fill="#fff" stroke="#e3e3e8"/>',
	'<polyline fill="none" stroke="#3b82f6" stroke-width="4" points="60,380 200,360 340,370 480,300 620,220 760,160 900,170 1040,150 1200,140"/>',
	'<text x="56" y="132" fill="#555" font-size="18">p99, ms</text>',
	'<text x="64" y="452" fill="#333" font-size="18">Note</text>',
	'<rect x="120" y="430" width="420" height="36" rx="6" fill="#fff" stroke="#c9c9d1"/>',
	'<text x="132" y="454" fill="#333" font-size="16">Rolled back checkout to v412</text>',
	'<rect x="64" y="480" width="150" height="40" rx="6" fill="#3b82f6"/>',
	'<text x="100" y="506" fill="#fff" font-size="16">Save note</text>',
	"</svg>",
].join("");

/** A page drawn in SVG, standing in for a screencast frame. */
const FRAME = {
	src: `data:image/svg+xml;utf8,${encodeURIComponent(PAGE)}`,
	width: 1280,
	height: 800,
};

/** Under Supervised, a script asks as a shell command does: the agent's own ask, answered by the level (#1061). */
const SCRIPT_ASK: PendingAsk = {
	askId: "6f1c2a8e-0b7d-4c55-9a51-3d2f8e4b7c10",
	threadId: "t-browser",
	kind: "permission",
	requiresHost: false,
	source: { kind: "agent" },
	title: "mcp__prismalens__pl_browser_run_script",
	openedAt: "2026-11-12T10:00:00.000Z",
	permission: {
		toolKind: "other",
		input: JSON.stringify(
			{
				script:
					"() => [...document.querySelectorAll('.panel-title')].map((e) => e.textContent)",
			},
			null,
			1,
		),
		options: [
			{ optionId: "allow", name: "Allow once", kind: "allow_once" },
			{ optionId: "deny", name: "Deny", kind: "reject_once" },
		],
		server: "prismalens",
	},
};

/** The host browser's states (#1061): who drives, the host-only view, and a script's ask. */
export const browserGallery: GallerySection[] = [
	{
		id: "browser-empty",
		title: "The browser with no pages: what the agent does here, and yours",
		render: () => (
			<div className={box}>
				<BrowserEmpty />
			</div>
		),
	},
	{
		id: "browser-tab-menu",
		title:
			"A browser tab's menu: take control, reload, copy, open outside, close",
		render: () => (
			<div className="flex h-[300px] justify-start">
				<SurfaceMore
					id="browser.tab"
					ctx={{
						url: TAB.url,
						reload: noop,
						close: noop,
						control: noop,
						facts: { is: { hasUrl: true, agent: true } },
					}}
					open
					align="start"
				/>
			</div>
		),
	},
	{
		id: "browser",
		title:
			"Browser pane: the agent acting, between actions, the user in control, what a tab says of its sign-ins, no engine, a page loading, and a script's ask",
		render: () => (
			<div className="grid max-w-[1040px] gap-3 md:grid-cols-2">
				<div className={frameBox} data-testid="gallery-browser-agent">
					<LiveView
						tab={TAB}
						frame={FRAME}
						flash={{ x: 64, y: 480, width: 150, height: 40 }}
						onControl={noop}
						onInput={noop}
					/>
				</div>
				<div className={frameBox} data-testid="gallery-browser-idle">
					<LiveView
						tab={{
							...TAB,
							busy: false,
							lastAction: "Went to grafana.example.com/d/checkout",
						}}
						frame={FRAME}
						flash={null}
						onControl={noop}
						onInput={noop}
					/>
				</div>
				<div className={frameBox} data-testid="gallery-browser-human">
					<LiveView
						tab={{ ...TAB, owner: "human", busy: false, generation: 1 }}
						frame={FRAME}
						flash={null}
						onControl={noop}
						onInput={noop}
					/>
				</div>
				<div className={frameBox} data-testid="gallery-browser-temporary">
					<LiveView
						tab={{
							...TAB,
							owner: "human",
							busy: false,
							guest: {
								slot: "g1",
								temporary: "locked",
								refused: null,
								login: false,
							},
						}}
						frame={FRAME}
						flash={null}
						onControl={noop}
						onInput={noop}
					/>
				</div>
				<div className={frameBox} data-testid="gallery-browser-own-sign-ins">
					<LiveView
						tab={{ ...TAB, busy: false, ownSignIns: true }}
						frame={FRAME}
						flash={null}
						onControl={noop}
						onInput={noop}
					/>
				</div>
				<div className={box}>
					<PaneUnavailable
						title="Only the host can watch"
						why="The browser may be signed in to your accounts, so its pages show only on the computer running PrismaLens."
						testId="gallery-browser-host-only"
					/>
				</div>
				<div className={box} data-kit-state="browser-no-engine">
					<PaneUnavailable
						title="No browser engine found"
						why="PrismaLens drives Chromium, Chrome or Edge on this computer, and found none. Install one, for example with npx playwright-core install chromium, then open this pane again."
						testId="gallery-browser-missing"
					/>
				</div>
				<div className={frameBox} data-kit-state="browser-loading-page">
					<LiveView
						tab={{ ...TAB, loading: true, busy: false, lastAction: null }}
						frame={null}
						flash={null}
						onControl={noop}
						onInput={noop}
					/>
				</div>
				<div className={box} data-testid="gallery-browser-script-ask">
					<AskDock
						asks={[SCRIPT_ASK]}
						threadId="t-browser"
						agent="Claude Code"
					/>
				</div>
			</div>
		),
	},
];
