// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	DriverAdapterError,
	SqlDriverAdapter,
	SqlQuery,
} from "@prisma/driver-adapter-utils";

export interface SqliteOptions {
	url: string;
	readonly: boolean;
	fileMustExist: boolean;
	timeout: number;
}

export type Command =
	| { kind: "connect" | "dispose" }
	| { kind: "queryRaw" | "executeRaw"; query: SqlQuery; transaction?: number }
	| { kind: "executeScript"; script: string }
	| {
			kind: "startTransaction";
			isolationLevel: Parameters<SqlDriverAdapter["startTransaction"]>[0];
	  }
	| { kind: "commit" | "rollback"; transaction: number }
	| {
			kind: "createSavepoint" | "rollbackToSavepoint" | "releaseSavepoint";
			transaction: number;
			name: string;
	  };

export type Request = Command & { id: number };
export type Reply =
	/** `ran`: how long the statement itself ran, after waiting its turn on the connection. */
	| { id: number; value: unknown; ran?: number }
	| {
			id: number;
			error: { message: string; driver?: DriverAdapterError["cause"] };
			ran?: number;
	  };
