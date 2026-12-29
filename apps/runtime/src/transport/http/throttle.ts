// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { normalizeIp, ThrottlerStorageService } from "@nestjs/throttler";
import type { RequestHandler } from "express";
import { HttpError } from "../../shared/utils/http-error.js";
import type { ThrottleRule } from "./route.js";

const WINDOWS = [
	{ name: "short", ttl: 1000, limit: 10 },
	{ name: "medium", ttl: 60_000, limit: 60 },
] as const;

/** An IPv6 client counts by its /64 network: one machine holds many addresses in it. */
const client = (ip: string | undefined) => normalizeIp(ip ?? "");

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

/** A thread's stream counts its minute per thread, so many open threads don't share one. */
export const threadStreams: ThrottleRule = (req, window) =>
	window === "medium"
		? `thread-stream ${client(req.ip)} ${req.params.id}`
		: `thread-stream ${client(req.ip)}`;

/** One store for every route of an app. */
export function createThrottle(
	storage = new ThrottlerStorageService(),
	windows: readonly { name: string; ttl: number; limit: number }[] = WINDOWS,
): (rule: ThrottleRule) => RequestHandler {
	return (rule) => async (req, res, next) => {
		for (const { name, ttl, limit } of windows) {
			const key = rule(req, name);
			if (key === null) break;
			const hit = await storage.increment(
				`${name} ${key}`,
				ttl,
				limit,
				ttl,
				name,
			);
			if (hit.isBlocked) {
				res.setHeader(`Retry-After-${name}`, hit.timeToBlockExpire);
				throw new HttpError(429, {
					statusCode: 429,
					message: "ThrottlerException: Too Many Requests",
				});
			}
			res.setHeader(`X-RateLimit-Limit-${name}`, limit);
			res.setHeader(
				`X-RateLimit-Remaining-${name}`,
				Math.max(0, limit - hit.totalHits),
			);
			res.setHeader(`X-RateLimit-Reset-${name}`, hit.timeToExpire);
		}
		next();
	};
}
