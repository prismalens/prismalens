// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { BadRequestException } from "@nestjs/common";
import { z } from "zod";

/** A thread id in a path. */
export function uuid(value: unknown): string {
	if (!z.guid().safeParse(value).success)
		throw new BadRequestException("Validation failed (uuid is expected)");
	return value as string;
}
