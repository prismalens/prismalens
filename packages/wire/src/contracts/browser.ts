// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The host browser beside a thread (#1061): its tabs, their live frames, and the user's input. */
import { eventIterator } from "@orpc/contract";
import { z } from "zod";
import {
	BrowserControlInputSchema,
	BrowserInputRequestSchema,
	BrowserNavigateInputSchema,
	BrowserOpenInputSchema,
	BrowserResizeInputSchema,
	BrowserSettingsChangeSchema,
	BrowserSettingsSchema,
	BrowserStatusSchema,
	BrowserStreamEventSchema,
	BrowserTabRefSchema,
	BrowserTabSchema,
	BrowserThreadSchema,
	BrowserWatchInputSchema,
} from "../schemas/browser.js";
import { oc } from "./access.js";

const route = (
	method: "GET" | "POST" | "PUT" | "DELETE",
	path: `/${string}`,
	summary: string,
) => oc.route({ method, path, summary, tags: ["browser"] });

const HOST = {
	access: "owner",
	refusal: "Only the host can watch the browser.",
} as const;

export const browserContract = {
	/** GET /threads/:id/browser — the engine's state and this thread's tabs. */
	status: route("GET", "/threads/{id}/browser", "Read a thread's browser tabs")
		.input(BrowserThreadSchema)
		.output(BrowserStatusSchema),

	/** GET /threads/:id/browser/:tab/stream — frames and state, while someone watches. */
	stream: route(
		"GET",
		"/threads/{id}/browser/{tab}/stream",
		"Watch a browser tab",
	)
		.meta(HOST)
		.input(BrowserWatchInputSchema)
		.output(eventIterator(BrowserStreamEventSchema)),

	/** POST /threads/:id/browser — the user opens a tab. Owner only. */
	open: route("POST", "/threads/{id}/browser", "Open a browser tab")
		.meta(HOST)
		.input(BrowserOpenInputSchema)
		.output(BrowserTabSchema),

	/** POST /threads/:id/browser/:tab/navigate. Owner only. */
	navigate: route(
		"POST",
		"/threads/{id}/browser/{tab}/navigate",
		"Navigate a browser tab",
	)
		.meta(HOST)
		.input(BrowserNavigateInputSchema)
		.output(BrowserTabSchema),

	/** POST /threads/:id/browser/:tab/input — a click, wheel, key or text. Owner only. */
	input: route(
		"POST",
		"/threads/{id}/browser/{tab}/input",
		"Send input to a browser tab",
	)
		.meta(HOST)
		.input(BrowserInputRequestSchema)
		.output(z.object({ ok: z.boolean() })),

	/** POST /threads/:id/browser/:tab/resize — the page takes the pane's size. Owner only. */
	resize: route(
		"POST",
		"/threads/{id}/browser/{tab}/resize",
		"Resize a browser tab to its pane",
	)
		.meta(HOST)
		.input(BrowserResizeInputSchema)
		.output(z.object({ ok: z.boolean() })),

	/** POST /threads/:id/browser/:tab/control — take control, or hand it back. Owner only. */
	control: route(
		"POST",
		"/threads/{id}/browser/{tab}/control",
		"Take or hand back a browser tab",
	)
		.meta(HOST)
		.input(BrowserControlInputSchema)
		.output(BrowserTabSchema),

	/** DELETE /threads/:id/browser/:tab. Owner only. */
	close: route("DELETE", "/threads/{id}/browser/{tab}", "Close a browser tab")
		.meta(HOST)
		.input(BrowserTabRefSchema)
		.output(z.object({ closed: z.boolean() })),

	/** POST /browser/clear — sign out of everything: the profile is deleted. Owner only. */
	clear: route("POST", "/browser/clear", "Clear the browser's data")
		.meta(HOST)
		.input(z.object({}))
		.output(
			z.object({
				cleared: z.boolean(),
				/** Which browsers were signed out: the desktop app's, and this server's own. */
				browsers: z.object({ desktop: z.boolean(), web: z.boolean() }),
			}),
		),

	/** GET /browser/settings */
	getSettings: route("GET", "/browser/settings", "Read the browser settings")
		.input(z.object({}))
		.output(BrowserSettingsSchema),

	/** PUT /browser/settings. Owner only. */
	setSettings: route("PUT", "/browser/settings", "Change the browser settings")
		.meta({ access: "owner" })
		.input(BrowserSettingsChangeSchema)
		.output(BrowserSettingsSchema),
};
