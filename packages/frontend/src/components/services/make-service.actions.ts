// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Server } from "lucide-react";
import {
	defineAction,
	defineObject,
	type Facts,
} from "@/components/kit/actions";

/** Make it a service, from a project's own form: create a service by name, then link the project. */
export interface MakeServiceCtx {
	/** The project it links: the target its one submit at a time is admitted on. */
	repositoryId: string;
	name: string;
	/** A service an earlier attempt made and its owner kept across a close: never created twice. */
	made: string | null;
	create: (name: string) => Promise<{ id: string }>;
	link: (serviceId: string) => Promise<unknown>;
	facts: Facts;
}

export const makeServiceObject = defineObject<MakeServiceCtx>("makeService");

export const makeServiceSubmit = defineAction({
	id: "makeService.submit",
	label: "Make service",
	icon: Server,
	placement: "form",
	target: (c) => c.repositoryId,
	steps: [{ id: "create", keep: "serviceId" }, { id: "link" }],
	run: async (c, io) => {
		const step = io?.step ?? (<T>(_: string, fn: () => Promise<T>) => fn());
		// A failed link keeps the created service in this attempt, so a retry only links (#1027);
		// the form restores its name from there (`useActionForm` `kept`).
		const id =
			c.made ??
			(
				await step("create", async () => ({
					serviceId: (await c.create(c.name)).id,
					name: c.name,
				}))
			).serviceId;
		await step("link", () => c.link(id));
		return id;
	},
});
