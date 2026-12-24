// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What the Tools page asks of one tool server. */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import {
	SharedMcpServerViewSchema,
	SharedServerNameSchema,
	SharedValueNameSchema,
} from "./agent-setup.js";
import { TOOL_SERVER_REFUSALS } from "./tool-server-values.js";

export const ToolServerNameInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ name: SharedServerNameSchema }),
);
const target = () => ({
	name: SharedServerNameSchema,
	revision: z.string().max(128),
});

export const SaveToolServerKeyInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		...target(),
		/** `values` fills names the server already has. */
		key: z.discriminatedUnion("as", [
			z.object({ as: z.literal("bearer"), value: z.string().min(1).max(8192) }),
			z.object({
				as: z.enum(["header", "env"]),
				name: SharedValueNameSchema,
				value: z.string().min(1).max(8192),
			}),
			z.object({
				as: z.literal("values"),
				values: z.record(SharedValueNameSchema, z.string().max(8192)),
			}),
		]),
	}),
);
export type SaveToolServerKeyInput = z.infer<
	typeof SaveToolServerKeyInputSchema
>;

export const SaveToolServerClientInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		...target(),
		/** Null forgets it. */
		client: z
			.object({
				id: z.string().trim().min(1).max(2048),
				secret: z.string().min(1).max(8192).optional(),
			})
			.nullable(),
	}),
);
export type SaveToolServerClientInput = z.infer<
	typeof SaveToolServerClientInputSchema
>;

export const StartSignInInputSchema = /* @__PURE__ */ lazySchema(() =>
	/** `moreAccess` also asks for what a tool was refused. */
	z.object({ ...target(), moreAccess: z.boolean().default(false) }),
);
export type StartSignInInput = z.infer<typeof StartSignInInputSchema>;
export const StartSignInResultSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ url: z.string().url(), expiresAt: z.string().datetime() }),
);

export const SignOutResultSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		server: SharedMcpServerViewSchema,
		/** Whether the service said it has forgotten the sign-in. */
		confirmed: z.boolean(),
	}),
);

export const AnswerNetworkInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ ...target(), id: z.string().max(64), allow: z.boolean() }),
);
export type AnswerNetworkInput = z.infer<typeof AnswerNetworkInputSchema>;

/** `data` of a refused call; the page has the sentence. */
export const ToolServerRefusalSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ reason: z.enum(TOOL_SERVER_REFUSALS) }),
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
