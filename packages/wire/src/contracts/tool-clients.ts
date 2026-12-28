// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Apps outside PrismaLens that a person connected over MCP: the list, a sign-in's answer, limits,
 * and what each app did. The owner's alone, except `signIn`.
 */

import { z } from "zod";
import { HARNESS_IDS } from "../config/harness.js";
import { lazySchema } from "../lazy-schema.js";
import { AccessLevelSchema } from "../schemas/settings.js";
import { oc } from "./access.js";

/** The app as it calls itself, or as we started it. A claim, used for its picture and setup text. */
export const ToolClientKindSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum([...HARNESS_IDS, "other"]),
);
export type ToolClientKind = z.infer<typeof ToolClientKindSchema>;

export const ToolClientAddressSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["local", "https"]),
);

export const ToolClientLimitsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** `view`: list, read, wait. `work`: also start, send, stop, organize. */
		scope: z.enum(["view", "work"]),
		/** The highest level it may start or steer a thread at. */
		level: AccessLevelSchema,
		/** Project ids. Null: every project, and threads with none. Empty: no project. */
		projects: z.array(z.string()).nullable(),
	}),
);
export type ToolClientLimits = z.infer<typeof ToolClientLimitsSchema>;

export const ToolClientOffReasonSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum([
		"disconnected",
		/** 30 days without a call. */
		"unused",
		/** A used sign-in token came back, so it may have been copied. */
		"token_reused",
		/** The file of disconnects could not be read at start, so every app is off. */
		"reset",
	]),
);

export const ToolClientSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		/** The person's name for it; at first the app's own claim, cleaned, 40 characters at most. */
		name: z.string(),
		kind: ToolClientKindSchema,
		state: z.enum(["connected", "off"]),
		offReason: ToolClientOffReasonSchema.nullable(),
		offAt: z.string().nullable(),
		limits: ToolClientLimitsSchema,
		/** Which of ours it signed in through: what `setup` is asked for to connect it again. */
		address: ToolClientAddressSchema,
		/** That address, such as `localhost:6474`. Never a claim about a place. */
		through: z.string(),
		allowedAt: z.string(),
		/** Null: connected, but it has made no call yet. */
		lastUsedAt: z.string().nullable(),
		/** Turns it set off that run now. Can differ from the threads it started. */
		running: z.number().int().nonnegative(),
	}),
);
export type ToolClient = z.infer<typeof ToolClientSchema>;

/** A sign-in that waits. Lives 5 minutes; one that ended leaves the list. */
export const ToolClientRequestSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		name: z.string(),
		kind: ToolClientKindSchema,
		/** `allowed`: answered, the app has not collected its sign-in yet. */
		state: z.enum(["asking", "allowed"]),
		/** The row it takes over when the same app was here before. */
		clientId: z.string().nullable(),
		/** Its old limits, or the starting ones. */
		limits: ToolClientLimitsSchema,
		through: z.string(),
		/** The host its answer goes to, such as `localhost`. */
		returnsTo: z.string(),
		/** The page is open in a browser that isn't the owner's: Allow here needs its code. */
		needsCode: z.boolean(),
		/** Another connected app has this name. */
		nameInUse: z.boolean(),
		askedAt: z.string(),
		expiresAt: z.string(),
	}),
);
export type ToolClientRequest = z.infer<typeof ToolClientRequestSchema>;

const DoorSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** `none`: not set up. `port_taken`: another program holds the port. */
		state: z.enum(["open", "none", "port_taken"]),
		url: z.string().nullable(),
	}),
);

export const ToolClientListSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		clients: z.array(ToolClientSchema),
		requests: z.array(ToolClientRequestSchema),
		/** What a new app starts with. */
		startLimits: ToolClientLimitsSchema,
		addresses: z.object({ local: DoorSchema, https: DoorSchema }),
	}),
);
export type ToolClientList = z.infer<typeof ToolClientListSchema>;

export const ToolClientEventSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		at: z.string(),
		by: z.enum(["app", "person", "prismalens"]),
		what: z.enum([
			"connected",
			"disconnected",
			"limits_changed",
			"read",
			"started",
			"sent",
			"stopped",
			"organized",
			/** The app asked for something and was told no; `reason` says why. */
			"denied",
		]),
		/** Null: no thread was meant, or it is deleted. */
		thread: z.object({ id: z.string(), title: z.string() }).nullable(),
		/** Reads of one thread, and equal denials, are one row an hour with a count. */
		count: z.number().int().positive(),
		/** For `denied` the refusal, for `disconnected` the off reason. */
		reason: z.string().nullable(),
	}),
);
export type ToolClientEvent = z.infer<typeof ToolClientEventSchema>;

/** What an app is told when a call is refused; the same words appear as `reason` in its record. */
export const TOOL_CLIENT_REFUSALS = [
	"off",
	"inside_agent",
	"view_only",
	"above_level",
	"some_projects",
	"not_found",
	"limit_reached",
	"too_many_calls",
	"not_settleable",
] as const;

export const StopResultSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		thread: z.object({ id: z.string(), title: z.string() }),
		result: z.enum(["stopped", "not_stopped"]),
		/** What will still start it again: a timer, a pull request it watches, a command that finishes. */
		wakes: z.array(z.enum(["timer", "pull_request", "command", "thread"])),
	}),
);

const IdSchema = /* @__PURE__ */ lazySchema(() => z.object({ id: z.string() }));
const PageInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		cursor: z.string().optional(),
		limit: z.coerce.number().int().min(1).max(100).default(30),
	}),
);

const NO_CLIENT = { message: "This app is no longer in the list" };
const NO_REQUEST = { message: "This request ended. Start again from the app" };
const OWNER = {
	preview: "connected-apps",
	access: "owner",
	refusal: "Only the owner manages connected apps.",
} as const;

/** The owner's half, reads included. */
const manageContract = {
	list: oc
		.route({
			method: "GET",
			path: "/tool-clients",
			summary: "Connected apps and waiting sign-ins",
			tags: ["tool-clients"],
		})
		.meta(OWNER)
		.input(z.object({}))
		.output(ToolClientListSchema),

	get: oc
		.route({
			method: "GET",
			path: "/tool-clients/apps/{id}",
			summary: "One connected app",
			tags: ["tool-clients"],
		})
		.meta(OWNER)
		.input(IdSchema)
		.output(ToolClientSchema)
		.errors({ NOT_FOUND: NO_CLIENT }),

	/** Newest first, 90 days or the last 5,000 rows. Never holds what a message said. */
	activity: oc
		.route({
			method: "GET",
			path: "/tool-clients/apps/{id}/activity",
			summary: "What the app did, and what it was refused",
			tags: ["tool-clients"],
		})
		.meta(OWNER)
		.input(PageInputSchema)
		.output(
			z.object({
				events: z.array(ToolClientEventSchema),
				next: z.string().nullable(),
			}),
		)
		.errors({ NOT_FOUND: NO_CLIENT }),

	/** Saves at once and holds for the app's next call. Works on an app that is off. */
	update: oc
		.route({
			method: "PATCH",
			path: "/tool-clients/apps/{id}",
			summary: "Rename an app or change its limits",
			tags: ["tool-clients"],
		})
		.meta(OWNER)
		.input(
			z
				.object({
					id: z.string(),
					name: z.string().trim().min(1).max(40).optional(),
					limits: ToolClientLimitsSchema.optional(),
				})
				.refine((v) => v.name !== undefined || v.limits !== undefined),
		)
		.output(ToolClientSchema)
		.errors({
			NOT_FOUND: NO_CLIENT,
			UNPROCESSABLE_CONTENT: { message: "One of these projects is gone" },
		}),

	allow: oc
		.route({
			method: "POST",
			path: "/tool-clients/requests/{id}/allow",
			summary: "Allow a sign-in with these limits",
			tags: ["tool-clients"],
		})
		.meta(OWNER)
		.input(
			z.object({
				id: z.string(),
				limits: ToolClientLimitsSchema,
				code: z
					.string()
					.regex(/^\d{6}$/)
					.optional(),
			}),
		)
		.output(ToolClientRequestSchema)
		.errors({
			/** It lapsed, was answered elsewhere, the app gave up, or the code was wrong five times. */
			NOT_FOUND: NO_REQUEST,
			PRECONDITION_FAILED: {
				data: /* @__PURE__ */ lazySchema(() =>
					z.object({
						reason: z.enum(["code_needed", "code_wrong"]),
						triesLeft: z.number().int().positive(),
					}),
				),
				message: "Enter the code shown on the sign-in page",
			},
			UNPROCESSABLE_CONTENT: { message: "One of these projects is gone" },
		}),

	/** Final: the app is told at once. No Undo; it can sign in again. */
	refuse: oc
		.route({
			method: "POST",
			path: "/tool-clients/requests/{id}/refuse",
			summary: "Refuse a sign-in",
			tags: ["tool-clients"],
		})
		.meta(OWNER)
		.input(IdSchema)
		.output(z.object({ refused: z.literal(true) }))
		.errors({ NOT_FOUND: NO_REQUEST }),

	/**
	 * Off first, then each running turn is stopped, 10 s at most.
	 * Safe to repeat: an app that is already off answers the same way.
	 */
	disconnect: oc
		.route({
			method: "POST",
			path: "/tool-clients/apps/{id}/disconnect",
			summary: "Disconnect an app, and stop what it runs if asked",
			tags: ["tool-clients"],
		})
		.meta(OWNER)
		.input(z.object({ id: z.string(), stopRunning: z.boolean() }))
		.output(
			z.object({
				client: ToolClientSchema,
				/** One per running thread when `stopRunning`, else empty. */
				threads: z.array(StopResultSchema),
			}),
		)
		.errors({ NOT_FOUND: NO_CLIENT }),

	/** Hides an app that is off; false brings it back. Its threads keep its name. */
	setRemoved: oc
		.route({
			method: "POST",
			path: "/tool-clients/apps/{id}/removed",
			summary: "Take an app that is off out of the list, or bring it back",
			tags: ["tool-clients"],
		})
		.meta(OWNER)
		.input(z.object({ id: z.string(), removed: z.boolean() }))
		.output(z.object({ removed: z.boolean() }))
		.errors({
			NOT_FOUND: NO_CLIENT,
			CONFLICT: { message: "Disconnect this app first" },
		}),

	setup: oc
		.route({
			method: "GET",
			path: "/tool-clients/setup",
			summary: "What to add in an app that PrismaLens can't reach",
			tags: ["tool-clients"],
		})
		.meta(OWNER)
		.input(
			z.object({
				kind: ToolClientKindSchema,
				address: ToolClientAddressSchema,
			}),
		)
		.output(
			z.object({
				/** The address alone, for any app. */
				url: z.string(),
				/** All a new app has to run, a line for each command. Null for `other`. */
				add: z.string().nullable(),
				/** For an app that was added before: Connect again. Null for `other`. */
				signIn: z.string().nullable(),
			}),
		)
		.errors({
			PRECONDITION_FAILED: { message: "There is no HTTPS address yet" },
		}),
};

/**
 * The page an app opens. Any browser may read it, but only one that opened the request sees more
 * than `ended`; the server knows it by a cookie set on the way in.
 */
export const SignInViewSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("view", [
		/** The owner's browser: Refuse and Allow, through `manage`. No code. */
		z.object({ view: z.literal("answer"), request: ToolClientRequestSchema }),
		/** Any other browser: it can only show the code and wait. */
		z.object({
			view: z.literal("wait"),
			name: z.string(),
			kind: ToolClientKindSchema,
			code: z.string(),
			expiresAt: z.string(),
		}),
		/** Answered. Send the browser to `continueTo`; it works once and ends on the app's own page. */
		z.object({
			view: z.literal("continue"),
			name: z.string(),
			kind: ToolClientKindSchema,
			allowed: z.boolean(),
			continueTo: z.string(),
		}),
		/** The app collected its sign-in: for a tab that is still open or came back. */
		z.object({
			view: z.literal("connected"),
			name: z.string(),
			kind: ToolClientKindSchema,
		}),
		z.object({ view: z.literal("ended") }),
	]),
);
export type SignInView = z.infer<typeof SignInViewSchema>;

export const toolClientsContract = {
	manage: manageContract,

	/** Ask again every 2 seconds while `wait`, `answer` or `continue`: this browser may have no live stream. */
	signIn: oc
		.route({
			method: "GET",
			path: "/tool-clients/sign-in/{address}/{id}",
			summary: "What the sign-in page shows in this browser",
			tags: ["tool-clients"],
		})
		.meta({ preview: "connected-apps" })
		.input(z.object({ address: ToolClientAddressSchema, id: z.string() }))
		.output(SignInViewSchema),
};
