// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What the Tools page reads and changes on one shared MCP server. */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { SharedServerNameSchema } from "./agent-setup.js";

/** Asks for one server's approved definition; a value in it is only ever a name. */
export const ToolServerDefinitionInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ name: SharedServerNameSchema }),
);

/** Which agents get the server; its approved definition and saved values stay. */
export const SetToolServerAgentsInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		name: SharedServerNameSchema,
		agents: z.array(z.string().min(1).max(64)).max(32),
	}),
);
export type SetToolServerAgentsInput = z.infer<
	typeof SetToolServerAgentsInputSchema
>;
