// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { STATUS_CODES } from "node:http";
import type { ErrorRequestHandler, RequestHandler } from "express";
import { Logger } from "../../host/logger/index.js";
import { HttpError } from "../../shared/utils/http-error.js";
import { databaseErrorOf } from "../../store/errors.js";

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

/** The database is closed, after a transaction it could not end or because PrismaLens is stopping: the request may be sent again. */
function databaseFault(error: unknown): HttpError | null {
	if (databaseErrorOf(error)?.reason !== "unavailable") return null;
	return new HttpError(503, {
		statusCode: 503,
		message:
			"PrismaLens cannot reach its database just now. Try again in a moment.",
	});
}

export const answerError: ErrorRequestHandler = (error, _req, res, _next) => {
	const requested = requestFault(error);
	const fault = requested ?? databaseFault(error);
	if (!requested) {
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
