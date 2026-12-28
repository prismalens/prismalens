// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { NextFunction, Request, RequestHandler, Response } from "express";
import { type RateLimitInfo, rateLimit } from "express-rate-limit";
import * as clock from "../../host/clock.js";
import { HttpError } from "../../shared/utils/http-error.js";
import type { ThrottleRule } from "./route.js";

const WINDOWS = [
	{ name: "short", ttl: 1000, limit: 10 },
	{ name: "medium", ttl: 60_000, limit: 60 },
] as const;

const client = (ip: string | undefined) => ip ?? "";

/** Each request to a route anyone may call counts, by method and path. */
export const writes: ThrottleRule = (req) =>
	req.method === "GET" || req.method === "HEAD"
		? null
		: `${req.method} ${req.path} ${client(req.ip)}`;

/** A thread's stream counts its minute per thread, so many open threads don't share one. */
export const threadStreams: ThrottleRule = (req, window) =>
	window === "medium"
		? `thread-stream ${client(req.ip)} ${req.params.id}`
		: `thread-stream ${client(req.ip)}`;

const inSeconds = (at: Date | undefined) =>
	Math.max(1, Math.ceil(((at?.getTime() ?? 0) - clock.now()) / 1000));

/** What counts a route's requests in each window, and names the window's state in its headers. */
export function throttle(
	rule: ThrottleRule,
	windows: readonly { name: string; ttl: number; limit: number }[] = WINDOWS,
): RequestHandler[] {
	const counted = (req: Request) =>
		(req as Request & { rateLimit?: RateLimitInfo }).rateLimit;
	return windows.flatMap(({ name, ttl, limit }) => [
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
		(req: Request, res: Response, next: NextFunction) => {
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
