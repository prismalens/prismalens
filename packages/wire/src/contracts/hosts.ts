// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Other computers running PrismaLens that this one is paired with. The browser only ever talks
 * to this server, which relays `/hosts/{id}/…` with the key it holds; no answer here carries it.
 */
import { eventIterator } from "@orpc/contract";
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { oc } from "./access.js";
import { LiveBeatSchema, LiveChangeSchema, LiveResetSchema } from "./live.js";

/** This server's own name in the shared change stream. */
export const HOME_HOST = "home";

export const HOST_STATES = [
	/** Not asked since PrismaLens started. */
	"unknown",
	"ready",
	"unreachable",
	/** It no longer takes this computer's key: pair again. */
	"revoked",
	/** Another PrismaLens answers at its address, so the key is not sent. */
	"different",
	/** Its version speaks another API. */
	"version",
] as const;
export const HostStateSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(HOST_STATES),
);
export type HostState = z.infer<typeof HostStateSchema>;

export const PairedHostSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Its own instance id. */
		id: z.string(),
		name: z.string(),
		/** Changes each time it is paired: nothing read under the old pairing carries over. */
		epoch: z.string(),
		/** Its API root on this origin. */
		base: z.string(),
		address: z.string(),
		state: HostStateSchema,
		version: z.string(),
		/** False: this computer may view and answer there, and start nothing. */
		canStartRuns: z.boolean(),
		pairedAt: z.string(),
		lastSeenAt: z.string().nullable(),
	}),
);
export type PairedHost = z.infer<typeof PairedHostSchema>;

/** One host's part of the shared stream: its state, or what its own change stream said. */
export const HostFrameSchema = /* @__PURE__ */ lazySchema(() =>
	z.union([
		z.object({
			host: z.string(),
			epoch: z.string(),
			state: HostStateSchema,
			/** Where its stream stands, once it is up. */
			cursor: z.string().optional(),
		}),
		z.object({
			host: z.string(),
			epoch: z.string(),
			change: z.union([LiveChangeSchema, LiveResetSchema]),
		}),
	]),
);
export type HostFrame = z.infer<typeof HostFrameSchema>;

/** A host's own `GET /live/changes`, as this server reads it. */
export const HostLiveSchema = /* @__PURE__ */ lazySchema(() =>
	z.union([LiveChangeSchema, LiveResetSchema, LiveBeatSchema]),
);

const PREVIEW = "paired-hosts";
const OWNER = {
	access: "owner",
	refusal: "Only the owner connects other computers.",
	preview: PREVIEW,
} as const;
const idInput = z.object({ id: z.string() });

export const hostsContract = {
	/** GET /hosts */
	list: oc
		.route({
			method: "GET",
			path: "/hosts",
			summary: "The other computers this one is paired with",
			tags: ["hosts"],
		})
		.meta({ preview: PREVIEW })
		.output(z.array(PairedHostSchema)),

	/** GET /hosts/{id}: asks the computer itself, so it can take a few seconds. */
	check: oc
		.route({
			method: "GET",
			path: "/hosts/{id}",
			summary: "Ask a paired computer how it is and what it allows",
			tags: ["hosts"],
		})
		.meta({ preview: PREVIEW })
		.input(idInput)
		.output(PairedHostSchema),

	/** GET /hosts/changes: one stream for this server and every paired one. */
	changes: oc
		.route({
			method: "GET",
			path: "/hosts/changes",
			summary:
				"Stream which lists changed, on this computer and the paired ones",
			tags: ["hosts"],
		})
		.meta({ preview: PREVIEW })
		.input(
			z.object({
				/** The last cursor the page took from each host, by host id. */
				after: z.record(z.string(), z.string()).optional(),
			}),
		)
		.output(
			eventIterator(
				z.union([HostFrameSchema, z.object({ beat: z.literal(true) })]),
			),
		),

	/** POST /hosts */
	pair: oc
		.route({
			method: "POST",
			path: "/hosts",
			summary: "Pair with another computer, from a link made on it",
			tags: ["hosts"],
		})
		.meta(OWNER)
		.input(
			z.object({
				link: z.string().trim().min(1),
				name: z.string().trim().min(1).max(80).optional(),
			}),
		)
		.output(PairedHostSchema),

	/** PATCH /hosts/{id} */
	rename: oc
		.route({
			method: "PATCH",
			path: "/hosts/{id}",
			summary: "Rename a paired computer here",
			tags: ["hosts"],
		})
		.meta(OWNER)
		.input(idInput.extend({ name: z.string().trim().min(1).max(80) }))
		.output(PairedHostSchema),

	/** DELETE /hosts/{id}: its key is deleted here; the other computer still lists this one until revoked there. */
	remove: oc
		.route({
			method: "DELETE",
			path: "/hosts/{id}",
			summary: "Forget a paired computer and end what is open to it",
			tags: ["hosts"],
		})
		.meta(OWNER)
		.input(idInput)
		.output(z.object({ removed: z.literal(true) })),
};
