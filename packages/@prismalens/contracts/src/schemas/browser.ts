// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The host browser (#1061): one persistent profile per host, tabs owned by a
 * thread, driven by the agent through `pl_browser_*` and watched in the pane.
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { QueryBooleanSchema } from "./common.js";

export const BROWSER_TABS_PER_THREAD = 8;
export const BROWSER_TABS_PER_HOST = 32;

/** Who acts on a tab now; a takeover bumps `generation`, so the agent's stale refs fail. */
export const BrowserOwnerSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["agent", "human"]),
);
export type BrowserOwner = z.infer<typeof BrowserOwnerSchema>;

/** What a tab in the desktop window says beside its page (#1411). */
export const BrowserGuestSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Why this tab's sign-ins end with the app, or null when they are kept. */
		temporary: z.enum(["locked", "unavailable"]).nullable(),
		/** The address of a navigation the page was refused. */
		refused: z.string().nullable(),
		/** The page asked for the browser's login box, which is never answered (#977). */
		login: z.boolean(),
	}),
);
export type BrowserGuest = z.infer<typeof BrowserGuestSchema>;

export const BrowserTabSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		threadId: z.string(),
		url: z.string(),
		title: z.string(),
		loading: z.boolean(),
		owner: BrowserOwnerSchema,
		generation: z.number().int().nonnegative(),
		/** The agent's last action on this tab, e.g. `Clicked "Save"`; null before its first. */
		lastAction: z.string().nullable(),
		/** An agent action runs now. */
		busy: z.boolean(),
		/** Set while the desktop app's window holds this tab as the live page in `slot`; absent, it is streamed as frames. */
		guest: BrowserGuestSchema.extend({ slot: z.string() }).optional(),
		/** A streamed tab beside the desktop app: its sign-ins are not the app window's. */
		ownSignIns: z.boolean().optional(),
	}),
);
export type BrowserTab = z.infer<typeof BrowserTabSchema>;

/** `missing`: no Chromium, Chrome or Edge on the host; `off`: the host switch is off. */
export const BrowserEngineStateSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["ready", "running", "missing", "off"]),
);
export type BrowserEngineState = z.infer<typeof BrowserEngineStateSchema>;

export const BrowserStatusSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		engine: BrowserEngineStateSchema,
		/** The engine in use or found, e.g. "Microsoft Edge". */
		engineName: z.string().nullable(),
		/** Only the owner's device clicks, types or takes control; others watch. */
		canDrive: z.boolean(),
		tabs: z.array(BrowserTabSchema),
		/** The tab the agent works in; its tools act here unless they name another. */
		agentTab: z.string().nullable(),
		/** The agent has a tab open; said on every device, which may not see the tabs themselves. */
		agentOpen: z.boolean().optional(),
		/** The last ask to show a tab: a window already on this thread opens its pane when `serial` grows. */
		show: z
			.object({ tab: z.string(), serial: z.number().int().positive() })
			.nullish(),
	}),
);
export type BrowserStatus = z.infer<typeof BrowserStatusSchema>;

export const BrowserSettingsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Settings → Agent → "Agents can use the browser"; on by default. */
		agentBrowser: z.boolean(),
		/**
		 * Where a link in a thread opens in the desktop app: `system`, the person's own browser,
		 * except pages this computer serves; `thread`, the thread's browser.
		 */
		links: z.enum(["system", "thread"]).default("system"),
	}),
);
/** A change to some of the settings; what it leaves out keeps its value. */
export const BrowserSettingsChangeSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		agentBrowser: z.boolean().optional(),
		links: z.enum(["system", "thread"]).optional(),
	}),
);
export type BrowserSettingsChange = z.infer<typeof BrowserSettingsChangeSchema>;
export type BrowserSettings = z.infer<typeof BrowserSettingsSchema>;
export const BROWSER_SETTINGS_DEFAULTS: BrowserSettings = {
	agentBrowser: true,
	links: "system",
};

const BoxSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		x: z.number(),
		y: z.number(),
		width: z.number(),
		height: z.number(),
	}),
);

/** One message on a tab's stream: a JPEG frame, the tab's new state, or an element the agent acts on. */
export const BrowserStreamEventSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("kind", [
		z.object({
			kind: z.literal("frame"),
			/** Base64 JPEG, in CSS pixels of `width` x `height`. */
			data: z.string(),
			width: z.number(),
			height: z.number(),
		}),
		z.object({ kind: z.literal("tab"), tab: BrowserTabSchema }),
		z.object({ kind: z.literal("closed") }),
		z.object({ kind: z.literal("flash"), box: BoxSchema }),
	]),
);
export type BrowserStreamEvent = z.infer<typeof BrowserStreamEventSchema>;

/** The user's own input on the frame, in the frame's CSS pixels. Owner only. */
export const BrowserInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("kind", [
		z.object({
			kind: z.literal("click"),
			x: z.number().min(0).max(10_000),
			y: z.number().min(0).max(10_000),
			clicks: z.number().int().min(1).max(3).default(1),
		}),
		z.object({
			kind: z.literal("wheel"),
			x: z.number().min(0).max(10_000),
			y: z.number().min(0).max(10_000),
			dx: z.number().min(-10_000).max(10_000),
			dy: z.number().min(-10_000).max(10_000),
		}),
		z.object({ kind: z.literal("key"), key: z.string().min(1).max(40) }),
		z.object({ kind: z.literal("text"), text: z.string().min(1).max(2_000) }),
	]),
);
export type BrowserInput = z.infer<typeof BrowserInputSchema>;

export const BrowserThreadSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ id: z.string().min(1) }),
);
export const BrowserTabRefSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().min(1),
		tab: z.string().min(1),
	}),
);
/** `frames: false`: only the tab's state and what the agent does, for a window that holds the page itself. */
export const BrowserWatchInputSchema = /* @__PURE__ */ lazySchema(() =>
	BrowserTabRefSchema.extend({ frames: QueryBooleanSchema.optional() }),
);

export const BrowserOpenInputSchema = /* @__PURE__ */ lazySchema(() =>
	BrowserThreadSchema.extend({
		url: z.string().trim().min(1).max(4_000),
	}),
);
export const BrowserNavigateInputSchema = /* @__PURE__ */ lazySchema(() =>
	BrowserTabRefSchema.extend({
		to: z.union([
			z.enum(["back", "forward", "reload"]),
			z.string().trim().min(1).max(4_000),
		]),
	}),
);
export const BrowserInputRequestSchema = /* @__PURE__ */ lazySchema(() =>
	BrowserTabRefSchema.extend({
		input: BrowserInputSchema,
	}),
);
/** The viewport sizes a pane may ask for, in CSS pixels; the client clamps to these. */
export const BROWSER_VIEWPORT_LIMITS = {
	width: { min: 200, max: 4_096 },
	height: { min: 150, max: 4_096 },
} as const;

/** The pane's size in CSS pixels: the tab's viewport follows it, so the page fills the pane. */
export const BrowserResizeInputSchema = /* @__PURE__ */ lazySchema(() =>
	BrowserTabRefSchema.extend({
		width: z
			.number()
			.int()
			.min(BROWSER_VIEWPORT_LIMITS.width.min)
			.max(BROWSER_VIEWPORT_LIMITS.width.max),
		height: z
			.number()
			.int()
			.min(BROWSER_VIEWPORT_LIMITS.height.min)
			.max(BROWSER_VIEWPORT_LIMITS.height.max),
	}),
);
export const BrowserControlInputSchema = /* @__PURE__ */ lazySchema(() =>
	BrowserTabRefSchema.extend({
		to: BrowserOwnerSchema,
	}),
);
