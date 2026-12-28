// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { STATUS_CODES } from "node:http";

/** A refusal with its HTTP status. `transport/http/errors.ts` answers `body` as JSON. */
export class HttpError extends Error {
	override readonly name = "HttpError";
	readonly body: object;

	/** `answer` is the message of the usual body, or the whole body. */
	constructor(
		readonly status: number,
		answer: string | object,
	) {
		const reason = STATUS_CODES[status] ?? "Error";
		const message =
			typeof answer === "object" && "message" in answer
				? answer.message
				: answer;
		super(typeof message === "string" ? message : reason);
		this.body =
			typeof answer === "string"
				? { message: answer, error: reason, statusCode: status }
				: answer;
	}
}
