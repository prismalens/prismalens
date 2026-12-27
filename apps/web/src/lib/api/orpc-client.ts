// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHostApi } from "@/lib/host/host-api";
import { createReadCursor } from "./read-cursor";

/** This page's own server. Another host's client comes from its session (`lib/host/session.ts`). */
export const homeReads = createReadCursor();
export const { client, orpc } = createHostApi({
	base: "/api",
	reads: homeReads,
});

export type { Contract } from "@prismalens/wire";
export { ConnectionError } from "@/lib/host/host-api";
