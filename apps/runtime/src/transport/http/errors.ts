// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { HttpException, NotFoundException } from "@nestjs/common";
import type { ErrorRequestHandler, RequestHandler } from "express";
import { Logger } from "../../host/logger/index.js";
import { oneLine } from "../../shared/utils/orpc-errors.js";

const logger = new Logger({ context: "ExceptionsHandler" });

/** A path no route has, or a route's path under another method. */
export const noRoute: RequestHandler = (req) => {
	throw new NotFoundException(`Cannot ${req.method} ${req.originalUrl}`);
};

export const answerError: ErrorRequestHandler = (error, _req, res, _next) => {
	if (!(error instanceof HttpException)) {
		const thrown = error instanceof Error ? error : new Error(String(error));
		logger.error(oneLine(thrown), thrown);
	}
	if (res.headersSent) {
		res.end();
		return;
	}
	if (!(error instanceof HttpException)) {
		res.status(500).json({ statusCode: 500, message: "Internal server error" });
		return;
	}
	const body = error.getResponse();
	res
		.status(error.getStatus())
		.json(
			typeof body === "string"
				? { statusCode: error.getStatus(), message: body }
				: body,
		);
};
