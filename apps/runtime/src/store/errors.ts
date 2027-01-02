// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Schema } from "effect";

/**
 * The database could not take the work, through no fault of the work itself.
 * `busy`: another writer held it past the timeout, so the same work may be sent again.
 * `unavailable`: PrismaLens is stopping, or the connection was closed and must be reopened.
 */
export class DatabaseError extends Schema.TaggedError<
	DatabaseError,
	{ readonly brand: unique symbol }
>()("DatabaseError", {
	reason: Schema.Literals(["busy", "unavailable"]),
	/** What Prisma or SQLite reported, as it was thrown. */
	cause: Schema.Defect(),
}) {}

/** A rule of the schema a statement can break. `missing`: it named a row that is not there. */
export type ConstraintKind = "unique" | "foreignKey" | "missing";
/** A broken rule, and the columns of it where the database names them. */
export interface Constraint {
	readonly kind: ConstraintKind;
	readonly fields?: ReadonlyArray<string>;
}

const CONSTRAINT_BY_CODE: Readonly<Record<string, ConstraintKind>> = {
	P2002: "unique",
	P2003: "foreignKey",
	P2025: "missing",
};
const CONSTRAINT_BY_DRIVER: Readonly<Record<string, ConstraintKind>> = {
	UniqueConstraintViolation: "unique",
	ForeignKeyConstraintViolation: "foreignKey",
};

const field = (value: unknown, key: string): unknown =>
	typeof value === "object" && value !== null
		? (value as Record<string, unknown>)[key]
		: undefined;
const text = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** Which constraint a thrown Prisma or driver error reports, if it reports one. */
export function constraintOf(error: unknown): Constraint | undefined {
	// Prisma wraps the driver's error in its own; either may be what was thrown.
	const driver =
		field(field(field(error, "meta"), "driverAdapterError"), "cause") ??
		field(error, "cause");
	const code = field(error, "code");
	const named = field(driver, "kind");
	const kind =
		(typeof code === "string" ? CONSTRAINT_BY_CODE[code] : undefined) ??
		(typeof named === "string" ? CONSTRAINT_BY_DRIVER[named] : undefined);
	if (!kind) return undefined;
	const fields = field(field(driver, "constraint"), "fields");
	return Array.isArray(fields)
		? { kind, fields: fields.map(String) }
		: { kind };
}

/** SQLite busy or locked, or a transaction that could not start before Prisma stopped waiting for the connection. */
const BUSY =
	/database is locked|SQLITE_BUSY|Unable to start a transaction in the given time/;
const UNAVAILABLE =
	/PrismaLens is stopping|The SQLite connection was closed because/;

/**
 * The database's own refusal in a thrown error; undefined for anything else, which is a defect.
 * Prisma rewraps what the driver threw and keeps only its words, so the words are what is read.
 */
export function databaseErrorOf(error: unknown): DatabaseError | undefined {
	if (error instanceof DatabaseError) return error;
	const code = field(error, "code");
	const message = text(error);
	if (UNAVAILABLE.test(message))
		return new DatabaseError({ reason: "unavailable", cause: error });
	if (
		code === "P1008" ||
		code === "P2034" ||
		field(field(error, "cause"), "kind") === "SocketTimeout" ||
		BUSY.test(message)
	)
		return new DatabaseError({ reason: "busy", cause: error });
	return undefined;
}
