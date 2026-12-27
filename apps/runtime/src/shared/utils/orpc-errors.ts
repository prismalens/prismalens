// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { HttpException } from "@nestjs/common";
import type { AnyProcedure } from "@orpc/server";
import { ORPCError, ValidationError } from "@orpc/server";
import { z } from "zod";
import { Logger } from "../../host/logger/index.js";

const orpcLogger = new Logger({ context: "oRPC" });

const FIELDS_SHOWN = 5;

type Issue = ValidationError["issues"][number] & {
	code?: string;
	/** An unmatched union's issues, one list per option. */
	errors?: Issue[][];
};

type JsonSchema = z.core.JSONSchema.JSONSchema;

function outputJsonSchema(schema: unknown): JsonSchema {
	try {
		return z.toJSONSchema(schema as z.ZodType, {
			io: "output",
			unrepresentable: "any",
		});
	} catch {
		return {};
	}
}

/** The schema itself and every option it may stand for. */
function alternatives(
	node: JsonSchema | boolean | undefined,
	root: JsonSchema,
	seen = new Set<unknown>(),
): JsonSchema[] {
	if (typeof node !== "object" || seen.has(node)) return [];
	seen.add(node);
	const ref =
		node.$ref === "#" ? root : root.$defs?.[node.$ref?.split("/").pop() ?? ""];
	return [
		node,
		...[
			ref,
			...(node.anyOf ?? []),
			...(node.oneOf ?? []),
			...(node.allOf ?? []),
		].flatMap((n) => alternatives(n, root, seen)),
	];
}

/** `path` with only the keys the schema declares there; any other key reads `*`. */
function declaredPath(path: readonly PropertyKey[], root: JsonSchema): string {
	let nodes = alternatives(root, root);
	const names = path.map((key) => {
		const declared = nodes.flatMap((n) =>
			typeof key === "string" && Object.hasOwn(n.properties ?? {}, key)
				? [n.properties?.[key]]
				: [],
		);
		const next = declared.length
			? declared
			: nodes.flatMap((n) =>
					typeof key === "number"
						? [n.prefixItems?.[key], n.items].flat()
						: [n.additionalProperties],
				);
		nodes = next.flatMap((n) => alternatives(n, root));
		if (typeof key === "number") return "[]";
		return declared.length ? String(key) : "*";
	});
	return names.join(".") || "(root)";
}

/** Names only: a value, a zod message or a record's key may hold a person's text. */
export function refusedFields(
	issues: readonly Issue[],
	schema: unknown,
): string {
	const root = outputJsonSchema(schema);
	const fields = new Set<string>();
	const add = (issue: Issue, parent: readonly PropertyKey[]): void => {
		const path = [
			...parent,
			...(issue.path ?? []).map((s) => (typeof s === "object" ? s.key : s)),
		];
		fields.add(`${declaredPath(path, root)} (${issue.code ?? "invalid"})`);
		for (const option of issue.errors ?? [])
			for (const inner of option) add(inner, path);
	};
	for (const issue of issues) add(issue, []);
	const shown = [...fields].slice(0, FIELDS_SHOWN).join(", ");
	const more = fields.size - FIELDS_SHOWN;
	return more > 0 ? `${shown} and ${more} more` : shown;
}

type RefusedAnswer = ORPCError<string, unknown> & { cause: ValidationError };

function isRefusedAnswer(error: Error): error is RefusedAnswer {
	return (
		error instanceof ORPCError &&
		error.status >= 500 &&
		error.cause instanceof ValidationError
	);
}

/** The same error without its cause, which holds the whole answer. */
function withoutAnswer(error: RefusedAnswer): Error {
	const { code, status, message, stack } = error;
	return Object.assign(new ORPCError(code, { status, message }), { stack });
}

/** A Prisma message starts with a blank line and spans several; the log prints the full text with the stack. */
export function oneLine({ message }: Error): string {
	return message.replace(/\s+/g, " ").trim();
}

export function orpcErrorLine(error: Error, procedure: AnyProcedure): string {
	const { route, outputSchema } = procedure["~orpc"];
	const line = `oRPC Error: ${route.method ?? "POST"} ${route.path ?? "(no path)"}: ${oneLine(error)}`;
	return isRefusedAnswer(error)
		? `${line} at ${refusedFields(error.cause.issues, outputSchema)}`
		: line;
}

/** Logs what the server got wrong; a client's error (below 500) is not logged. */
export function logOrpcError(
	error: unknown,
	{ procedure }: { procedure: AnyProcedure },
): void {
	if (error instanceof ORPCError && error.status < 500) return;
	if (error instanceof HttpException && error.getStatus() < 500) return;
	const thrown = error instanceof Error ? error : new Error(String(error));
	orpcLogger.error(
		orpcErrorLine(thrown, procedure),
		isRefusedAnswer(thrown) ? withoutAnswer(thrown) : thrown,
	);
}
