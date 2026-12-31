// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The integrated terminal (#931). Only the host's own browser or desktop app,
 * holding the terminal key, gets a ticket; the socket at TERMINAL_SOCKET_PATH
 * takes the ticket once.
 */

import { z } from "zod";
import {
	TerminalAvailabilitySchema,
	TerminalClaimKeyInputSchema,
	TerminalKeyInputSchema,
	TerminalTicketSchema,
} from "../schemas/terminal.js";
import { oc } from "./access.js";

const OWNER = {
	access: "owner",
	refusal: "The terminal opens only on the host.",
} as const;

export const terminalContract = {
	/** POST /terminal/availability: whether this client may open a terminal, and why not. */
	availability: oc
		.route({
			method: "POST",
			path: "/terminal/availability",
			summary: "Whether this client can open a terminal on the host",
			tags: ["terminal"],
		})
		.meta({ access: "view" })
		.input(TerminalKeyInputSchema)
		.output(TerminalAvailabilitySchema),

	/** POST /terminal/ticket: a single-use, 30-second ticket for the socket. */
	ticket: oc
		.route({
			method: "POST",
			path: "/terminal/ticket",
			summary: "A single-use ticket to open one terminal",
			tags: ["terminal"],
		})
		.meta(OWNER)
		.input(TerminalKeyInputSchema)
		.output(TerminalTicketSchema),

	/** POST /terminal/key: an already-paired host browser trades a fresh operator link for its key. */
	claimKey: oc
		.route({
			method: "POST",
			path: "/terminal/key",
			summary:
				"Exchange an unused operator link for this device's terminal key and device key",
			tags: ["terminal"],
		})
		.meta({ ...OWNER, givesKey: true })
		.input(TerminalClaimKeyInputSchema)
		.output(z.object({ key: z.string(), deviceKey: z.string() })),
};
