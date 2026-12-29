// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Request, RequestHandler, Response } from "express";

/** Runs `handlers` in order as Express does; rejects with what one passes to `next`. */
export async function runHandlers(
	handlers: RequestHandler[],
	req: object,
	setHeader: (name: string, value: unknown) => void = () => {},
): Promise<void> {
	const res = { setHeader } as unknown as Response;
	for (const handle of handlers)
		await new Promise<void>((done, fail) => {
			Promise.resolve(
				handle(req as Request, res, (error?: unknown) =>
					error ? fail(error) : done(),
				),
			).catch(fail);
		});
}
