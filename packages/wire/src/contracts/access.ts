// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Who may call a route, declared beside it. The API's guard reads it, and refuses a route
 * that is not a GET and declares nothing.
 */
import { oc as base } from "@orpc/contract";
import type { PreviewId } from "../config/previews.js";

/**
 * view: any paired device. answer: any paired device, to answer what an agent asked.
 * operate: a device that can start runs. owner: the host's own session.
 */
export type RouteAccess = "view" | "answer" | "operate" | "owner";

export interface RouteMeta {
	access?: RouteAccess;
	/** What a refused device is told, when the level's own words don't fit. */
	refusal?: string;
	/** The preview it belongs to: while that is off the route answers as if it did not exist. */
	preview?: PreviewId;
	/** It gives a device its key back, so it can't ask for one; what it takes instead is its handler's check. */
	givesKey?: true;
}

/** What a paired device sends beside its token on every route above `view`. */
export const DEVICE_KEY_HEADER = "x-prismalens-device-key";
/** `data.reason` of the 403 a device without its key gets. */
export const DEVICE_KEY_REASON = "device-key";

export const oc = base.$meta<RouteMeta>({});

/** A route that works only in the host's own browser; its handler checks where the request came from. */
export const HOST_BROWSER_ONLY = {
	access: "owner",
	refusal: "This only works on the computer running PrismaLens.",
} as const satisfies RouteMeta;
