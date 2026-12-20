// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Browser tabs the desktop app's window holds for its own backend (#1411), over the
 * launcher's IPC. Each message also carries `kind: DESKTOP_BROWSER` from `@prismalens/config`.
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import {
	BrowserGuestSchema,
	BrowserInputSchema,
	BrowserOwnerSchema,
} from "./browser.js";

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
		z.object({ type: z.literal("cleared"), ok: z.boolean() }),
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
		z.object({ type: z.literal("clear") }),
	]),
);
export type DesktopBrowserCommand = z.infer<typeof DesktopBrowserCommandSchema>;
