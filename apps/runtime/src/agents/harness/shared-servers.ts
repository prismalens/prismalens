// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { SharedMcpServerStoredSchema } from "@prismalens/contracts/schemas";
import { z } from "zod";

export const SHARED_SERVERS_KEY = "AGENT_SHARED_SERVERS";
export const StoredServersSchema = z.array(SharedMcpServerStoredSchema);
