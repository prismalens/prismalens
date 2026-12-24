// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The state of a person's tool server, beside its definition. No secret is in it. */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import {
	TOOL_SERVER_PROBLEMS,
	TOOL_SERVER_STATES,
} from "./tool-server-values.js";

/** An address inside the person's network that nothing was sent to yet. */
export const NetworkQuestionSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().max(64),
		host: z.string().max(253),
		port: z.number().int().min(1).max(65535),
		address: z.string().max(45),
		/** Whether the server itself moved inside, or its sign-in service is inside. */
		what: z.enum(["server", "sign-in"]),
	}),
);

export const ToolServerExtrasSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Sent back with a call that ties a secret or a sign-in to the server as shown. */
		revision: z.string().max(128),
		state: z.enum(TOOL_SERVER_STATES),
		/** When it entered this state; null when that was before PrismaLens kept it. */
		since: z.string().datetime().nullable(),
		problem: z.enum(TOOL_SERVER_PROBLEMS).nullable(),
		/** Ways in, best first; empty when it needs none. */
		ways: z.array(z.enum(["sign-in", "client-id", "key"])),
		client: z
			.object({ id: z.string().max(2048), hasSecret: z.boolean() })
			.nullable(),
		/** To copy into the service when registering a client; null for a command. */
		returnAddress: z.string().url().nullable(),
		/** Where the person signs in; null when that is the server's own site. */
		signsInAt: z.string().max(253).nullable(),
		/** It works, but some tools were refused. */
		moreAccess: z
			.object({
				tools: z.array(z.string().max(200)).max(100),
				access: z.array(z.string().max(200)).max(100),
			})
			.nullable(),
		network: z.array(NetworkQuestionSchema).max(8),
		/** Whether turns nobody sent a message to may use it; null when it holds nothing. */
		unattended: z.boolean().nullable(),
		/** Null when PrismaLens hasn't listed its tools. */
		tools: z
			.object({ total: z.number().int(), off: z.number().int() })
			.nullable(),
	}),
);
export type ToolServerExtras = z.infer<typeof ToolServerExtrasSchema>;

/** What this device may do to tool servers. */
export const ToolServerCanSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		addAddress: z.boolean(),
		addCommand: z.boolean(),
		enterKey: z.boolean(),
		signIn: z.boolean(),
		/** Why something above is false. */
		because: z.enum(["not-owner", "not-this-computer", "not-https"]).nullable(),
		computer: z.string().max(253),
	}),
);
export type ToolServerCan = z.infer<typeof ToolServerCanSchema>;
