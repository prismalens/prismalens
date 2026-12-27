// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Commands an agent had PrismaLens run past its turn (`pl_command_start`), as a person sees them. */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { DateStringSchema } from "./common.js";

export const RunningCommandSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		command: z.string(),
		/** Why the agent started it, in its words. */
		reason: z.string(),
		startedAt: DateStringSchema,
	}),
);
export type RunningCommand = z.infer<typeof RunningCommandSchema>;

/** `GET /threads/{id}/commands`: what runs now, oldest first. */
export const ThreadCommandsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ commands: z.array(RunningCommandSchema) }),
);
export type ThreadCommands = z.infer<typeof ThreadCommandsSchema>;

export const StopThreadCommandSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ id: z.string().uuid(), commandId: z.string().uuid() }),
);
