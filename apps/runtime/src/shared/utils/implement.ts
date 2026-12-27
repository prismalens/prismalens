// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type AnyContractRouter,
	implement as implementContract,
} from "@orpc/server";
import type { Request } from "express";

/** What every handler reads from its context. */
export interface HttpContext {
	request: Request;
}

export const implement = <T extends AnyContractRouter>(contract: T) =>
	implementContract<T, HttpContext>(contract);
