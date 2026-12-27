// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What a controller's method declares about its HTTP face; `app.ts` reads it. */
import type { Request, Response } from "express";

export type RouteSource =
	/** The method answers a contract procedure, or a router of them; the contract names the paths. */
	| { kind: "contract" }
	| {
			kind: "plain";
			method: "GET" | "ALL";
			path: string;
			/** Served at the site root instead of under the API's prefix. */
			root: boolean;
			args: (req: Request, res: Response) => unknown[];
	  };

/** The bucket a request counts against in the window `window`, or null when it is not limited. */
export type ThrottleRule = (req: Request, window: string) => string | null;

const SOURCE = "http:source";
const THROTTLE = "http:throttle";

const mark =
	(source: RouteSource): MethodDecorator =>
	(_target, _key, descriptor) => {
		Reflect.defineMetadata(SOURCE, source, descriptor.value as object);
	};

export const Contract = () => mark({ kind: "contract" });

export const Plain = (
	method: "GET" | "ALL",
	path: string,
	args: (req: Request, res: Response) => unknown[] = () => [],
	{ root = false } = {},
) => mark({ kind: "plain", method, path, root, args });

export const Throttled =
	(rule: ThrottleRule) =>
	(target: object, _key?: string | symbol, descriptor?: PropertyDescriptor) => {
		Reflect.defineMetadata(
			THROTTLE,
			rule,
			(descriptor?.value ?? target) as object,
		);
	};

export const sourceOf = (handler: object): RouteSource | undefined =>
	Reflect.getMetadata(SOURCE, handler);

export const throttleOf = (
	controller: object,
	handler: object,
): ThrottleRule | undefined =>
	Reflect.getMetadata(THROTTLE, handler) ??
	Reflect.getMetadata(THROTTLE, controller);
