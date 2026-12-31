// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type ContractRouter,
	implement as implementContract,
	type Meta,
} from "@orpc/server";
import type { Request } from "express";

/** What every handler reads from its context. */
export interface HttpContext {
	request: Request;
}

export const implement = <T extends ContractRouter<Meta>>(contract: T) =>
	implementContract<T, HttpContext>(contract);
