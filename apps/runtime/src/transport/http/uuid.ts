// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";
import { HttpError } from "../../shared/utils/http-error.js";

/** A thread id in a path. */
export function uuid(value: unknown): string {
	if (!z.uuid().safeParse(value).success)
		throw new HttpError(400, "Validation failed (uuid is expected)");
	return value as string;
}
