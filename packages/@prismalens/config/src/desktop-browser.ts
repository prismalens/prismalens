// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Browser tabs the desktop app's window holds for its own backend (#1411), over the
 * launcher's IPC. Each message also carries `kind: DESKTOP_BROWSER` from this package.
 */
import { z } from "zod";
import { lazySchema } from "./lazy-schema.js";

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

const tab = z.string().min(1).max(40);

/** The desktop's half: what its window holds, and what the person does there. */
export const DesktopBrowserEventSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("type", [
		/** `window`: the main window can hold a new tab now. */
		z.object({ type: z.literal("ready"), window: z.boolean() }),
		z.object({ type: z.literal("attached"), tab }),
		/** The tab is gone: its window reloaded or closed, its page crashed, or it was closed. */
		z.object({ type: z.literal("detached"), tab }),
		z.object({ type: z.literal("cdp"), tab, data: z.string() }),
		z.object({
			type: z.literal("page"),
			tab,
			url: z.string(),
			title: z.string(),
			loading: z.boolean(),
			guest: BrowserGuestSchema,
		}),
		/** The person clicked or typed in the page: the desktop already stopped the agent's input. */
		z.object({ type: z.literal("human-input"), tab }),
		/** The page opened a window, which opens as a tab of the same thread. */
		z.object({ type: z.literal("popup"), tab, url: z.string() }),
		/** Answers the `clear` with the same id. */
		z.object({ type: z.literal("cleared"), id: z.number(), ok: z.boolean() }),
	]),
);
export type DesktopBrowserEvent = z.infer<typeof DesktopBrowserEventSchema>;

/** The backend's half. */
export const DesktopBrowserCommandSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("type", [
		/** Asks for `ready`; sent once the backend listens. */
		z.object({ type: z.literal("hello") }),
		z.object({ type: z.literal("open"), tab, owner: BrowserOwnerSchema }),
		z.object({ type: z.literal("close"), tab }),
		z.object({ type: z.literal("cdp"), tab, data: z.string() }),
		z.object({ type: z.literal("owner"), tab, owner: BrowserOwnerSchema }),
		/** An agent's turn is using the tab: it keeps painting, and closing the window hides it. */
		z.object({ type: z.literal("in-use"), tab, inUse: z.boolean() }),
		/** The person's own navigation, which the agent's connection is refused. */
		z.object({ type: z.literal("navigate"), tab, to: z.string() }),
		/** The person's input from a viewer that only sees frames. */
		z.object({ type: z.literal("input"), tab, input: BrowserInputSchema }),
		z.object({ type: z.literal("clear"), id: z.number() }),
	]),
);
export type DesktopBrowserCommand = z.infer<typeof DesktopBrowserCommandSchema>;
