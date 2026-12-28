// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ErrorRequestHandler, RequestHandler } from "express";
import { Logger } from "../../host/logger/index.js";
import { HttpError } from "../../shared/utils/http-error.js";

const logger = new Logger({ context: "ExceptionsHandler" });

/** A path no route has, or a route's path under another method. */
export const noRoute: RequestHandler = (req) => {
	throw new HttpError(404, `Cannot ${req.method} ${req.originalUrl}`);
};

export const answerError: ErrorRequestHandler = (error, _req, res, _next) => {
	if (!(error instanceof HttpError)) {
		const thrown = error instanceof Error ? error : new Error(String(error));
		logger.error(thrown.message, thrown);
	}
	if (res.headersSent) {
		res.end();
		return;
	}
	if (!(error instanceof HttpError)) {
		res.status(500).json({ statusCode: 500, message: "Internal server error" });
		return;
	}
	res.status(error.status).json(error.body);
};
