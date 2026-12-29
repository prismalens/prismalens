// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { IdParamSchema } from "../schemas/index.js";
import {
	ListThreadFolderSchema,
	ReadThreadFileSchema,
	SearchThreadFilesSchema,
	ThreadFileSchema,
	ThreadFilesEditedSchema,
	ThreadFilesFoundSchema,
	ThreadFolderSchema,
} from "../schemas/thread-files.js";
import { oc } from "./access.js";

const tags = ["threadFiles"];

/** The Files tab: the folder a thread works in, as it is on disk now. */
export const threadFilesContract = {
	list: oc
		.route({
			method: "GET",
			path: "/threads/{id}/files",
			summary: "List one folder of the thread's folder, as it is on disk now",
			tags,
		})
		.input(ListThreadFolderSchema)
		.output(ThreadFolderSchema),
	search: oc
		.route({
			method: "GET",
			path: "/threads/{id}/files/search",
			summary: "Find files by name anywhere in the thread's folder",
			tags,
		})
		.input(SearchThreadFilesSchema)
		.output(ThreadFilesFoundSchema),
	edited: oc
		.route({
			method: "GET",
			path: "/threads/{id}/files/edited",
			summary: "List the files the agent's own edits made or changed",
			tags,
		})
		.input(IdParamSchema)
		.output(ThreadFilesEditedSchema),
	read: oc
		.route({
			method: "GET",
			path: "/threads/{id}/files/content",
			summary: "Read one file of the thread's folder, as it is on disk now",
			tags,
		})
		.input(ReadThreadFileSchema)
		.output(ThreadFileSchema),
};
