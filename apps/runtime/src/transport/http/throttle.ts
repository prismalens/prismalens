// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Request, RequestHandler } from "express";
import {
	ipKeyGenerator,
	type RateLimitInfo,
	rateLimit,
} from "express-rate-limit";
import * as clock from "../../host/clock.js";
import { HttpError } from "../../shared/utils/http-error.js";
import type { ThrottleRule } from "./route.js";

const WINDOWS = [
	{ name: "short", ttl: 1000, limit: 10 },
	{ name: "medium", ttl: 60_000, limit: 60 },
] as const;

/** An IPv6 client counts by its /64 network: one machine holds many addresses in it. */
const client = (ip: string | undefined) => ipKeyGenerator(ip ?? "", 64);

/**
 * Writes only: reads are what the UI does on every navigation. Keyed by method and path, so a run
 * of harness probes cannot lock the owner out of resetting the data.
 */
export const writes: ThrottleRule = (req) =>
	req.method === "GET" || req.method === "HEAD"
		? null
		: `${req.method} ${req.path} ${client(req.ip)}`;

/** The owner's own keys, paste and scroll on a tab: a typist sends one per key (#1411). */
const TAB_INPUT = /\/browser\/[^/]+\/input$/;

export const browserWrites: ThrottleRule = (req, window) =>
	TAB_INPUT.test(req.path) ? null : writes(req, window);

/** Reads sent as POST so they carry an Origin; the install screen polls its status. */
const AGENT_READS = /\/agents\/(managed\/(program|status)|updates\/list)\/?$/i;

export const agentWrites: ThrottleRule = (req, window) =>
	AGENT_READS.test(req.path) ? null : writes(req, window);

/** A thread's stream counts its minute per thread, so many open threads don't share one. */
export const threadStreams: ThrottleRule = (req, window) =>
	window === "medium"
		? `thread-stream ${client(req.ip)} ${req.params.id}`
		: `thread-stream ${client(req.ip)}`;

const inSeconds = (at: Date | undefined) =>
	Math.ceil(((at?.getTime() ?? 0) - clock.now()) / 1000);

/** What counts the requests under `rule` in each window, and names the window's state in its headers. */
export function throttle(
	rule: ThrottleRule,
	windows: readonly { name: string; ttl: number; limit: number }[] = WINDOWS,
): RequestHandler[] {
	const counted = (req: Request) =>
		(req as Request & { rateLimit?: RateLimitInfo }).rateLimit;
	return windows.flatMap(({ name, ttl, limit }): RequestHandler[] => [
		rateLimit({
			windowMs: ttl,
			limit,
			legacyHeaders: false,
			skip: (req) => rule(req, name) === null,
			keyGenerator: (req) => rule(req, name) ?? "",
			// Its checks are about reading the client's address, which the rule does.
			validate: false,
			handler: (req, res, next) => {
				res.setHeader(
					`Retry-After-${name}`,
					inSeconds(counted(req)?.resetTime),
				);
				next(
					new HttpError(429, {
						statusCode: 429,
						message: "ThrottlerException: Too Many Requests",
					}),
				);
			},
		}),
		(req, res, next) => {
			const hit = counted(req);
			if (hit) {
				res.setHeader(`X-RateLimit-Limit-${name}`, hit.limit);
				res.setHeader(`X-RateLimit-Remaining-${name}`, hit.remaining);
				res.setHeader(`X-RateLimit-Reset-${name}`, inSeconds(hit.resetTime));
			}
			next();
		},
	]);
}
