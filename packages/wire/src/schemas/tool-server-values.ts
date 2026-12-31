// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

export const TOOL_SERVER_STATES = [
	"checking",
	/** Works, and holds nothing. */
	"ready",
	"signed-in",
	"key-saved",
	"needs-sign-in",
	"signing-in",
	"sign-in-ended",
	"needs-key",
	"key-refused",
	"unreachable",
	/** It answered but can't be used; `problem` says why. */
	"unusable",
	/** A command, or a server PrismaLens hasn't connected to itself. */
	"not-checked",
] as const;
export type ToolServerState = (typeof TOOL_SERVER_STATES)[number];

/** Why a server is in its state. A code only: never a service's own text. */
export const TOOL_SERVER_PROBLEMS = [
	"no-answer",
	"name-not-found",
	"certificate",
	"proxy",
	"service-error",
	"not-mcp",
	"old-transport",
	"unsafe-sign-in",
	"refused-by-person",
	"refused-by-service",
	"link-expired",
	"took-too-long",
	"network-not-allowed",
	"no-self-registration",
	"client-refused",
	"sign-in-refused",
	"command-not-found",
	"command-failed",
	"file-changed",
] as const;
export type ToolServerProblem = (typeof TOOL_SERVER_PROBLEMS)[number];

export const TOOL_SERVER_REFUSALS = [
	"changed",
	"name-taken",
	"question-answered",
	"not-owner",
	"not-this-computer",
	"not-https",
	"bad-address",
	"address-has-sign-in",
	"own-address",
	/** It can't be sent as it is, or this server doesn't take it. */
	"bad-key",
	"bad-command",
	"command-not-found",
	"relative-path",
	"too-many",
	"unreadable",
] as const;
export type ToolServerRefusal = (typeof TOOL_SERVER_REFUSALS)[number];
