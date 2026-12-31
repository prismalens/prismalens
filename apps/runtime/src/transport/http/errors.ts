// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { STATUS_CODES } from "node:http";
import type { ErrorRequestHandler, RequestHandler } from "express";
import { Logger } from "../../host/logger/index.js";
import { HttpError } from "../../shared/utils/http-error.js";

const logger = new Logger({ context: "ExceptionsHandler" });

/** A path no route has, or a route's path under another method. */
export const noRoute: RequestHandler = (req) => {
	throw new HttpError(404, `Cannot ${req.method} ${req.originalUrl}`);
};

/** What Express and its middleware throw about a request, such as a path that can't be decoded. */
function requestFault(error: unknown): HttpError | null {
	if (error instanceof HttpError) return error;
	if (!(error instanceof Error)) return null;
	const { status, statusCode, expose } = error as Error & {
		status?: unknown;
		statusCode?: unknown;
		expose?: unknown;
	};
	if (error instanceof URIError && status === 400)
		return new HttpError(400, error.message);
	if (
		typeof expose !== "boolean" ||
		typeof statusCode !== "number" ||
		status !== statusCode ||
		statusCode >= 500
	)
		return null;
	const message = expose ? error.message : STATUS_CODES[statusCode];
	return new HttpError(statusCode, {
		statusCode,
		message: message ?? "Internal server error",
	});
}

export const answerError: ErrorRequestHandler = (error, _req, res, _next) => {
	const fault = requestFault(error);
	if (!fault) {
		const thrown = error instanceof Error ? error : new Error(String(error));
		logger.error(thrown.message, thrown);
	}
	if (res.headersSent) {
		res.end();
		return;
	}
	if (!fault) {
		res.status(500).json({ statusCode: 500, message: "Internal server error" });
		return;
	}
	res.status(fault.status).json(fault.body);
};
