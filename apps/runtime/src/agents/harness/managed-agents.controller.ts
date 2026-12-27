// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { ORPCError } from "@orpc/server";
import { agentsContract } from "@prismalens/wire";
import { requireHostOwner } from "../../host/access/host.js";
import { InstanceInUseError } from "./agent-instance.service.js";
import { HarnessService } from "./harness.service.js";
import { HarnessSettingsError } from "./harness-settings-error.js";
import { ManagedAgentsService } from "./managed-agents.service.js";
import { implement } from "../../shared/utils/implement.js";
import { Contract, Throttled } from "../../transport/http/route.js";
import { writes } from "../../transport/http/throttle.js";

const { instances, managed, updates } = agentsContract;

@Injectable()
export class ManagedAgentsController {
	constructor(
		private readonly agents: ManagedAgentsService,
		private readonly harness: HarnessService,
	) {}
	@Throttled(writes)
	@Contract()
	removeInstance() {
		return implement(instances.remove).handler(async ({ input, context }) => {
			requireHostOwner(context.request);
			try {
				await this.harness.removeInstance(input.id);
				return {};
			} catch (error) {
				if (error instanceof InstanceInUseError)
					throw new ORPCError("CONFLICT", { message: error.message });
				if (error instanceof HarnessSettingsError)
					throw new ORPCError(error.code, { message: error.message });
				throw error;
			}
		});
	}
	// POST carries the browser Origin required by the host check even for a same-origin read.
	@Contract()
	program() {
		return implement(managed.program).handler(({ input, context }) => {
			requireHostOwner(context.request);
			return this.agents.program(input.agent);
		});
	}
	@Contract()
	updates() {
		return implement(updates.list).handler(({ context }) => {
			requireHostOwner(context.request);
			return this.agents.updates();
		});
	}
	@Throttled(writes)
	@Contract()
	update() {
		return implement(updates.apply).handler(({ input, context }) => {
			requireHostOwner(context.request);
			return this.agents.update(input);
		});
	}
	@Throttled(writes)
	@Contract()
	rollback() {
		return implement(managed.rollback).handler(({ input, context }) => {
			requireHostOwner(context.request);
			return this.agents.maintain(
				input.agent,
				"rollback",
				input.target,
				input.expected,
			);
		});
	}
	@Throttled(writes)
	@Contract()
	repair() {
		return implement(managed.repair).handler(({ input, context }) => {
			requireHostOwner(context.request);
			return this.agents.maintain(input.agent, "repair", input.target);
		});
	}
	@Throttled(writes)
	@Contract()
	remove() {
		return implement(managed.remove).handler(({ input, context }) => {
			requireHostOwner(context.request);
			return this.agents.maintain(input.agent, "remove", input.target);
		});
	}
	@Contract()
	status() {
		return implement(managed.status).handler(async ({ input, context }) => {
			requireHostOwner(context.request);
			const offer = input.agent ? await this.agents.offer(input.agent) : null;
			return { offer, jobs: this.agents.status() };
		});
	}
	@Throttled(writes)
	@Contract()
	install() {
		return implement(managed.install).handler(({ input, context }) => {
			requireHostOwner(context.request);
			return this.agents.start(input.agent, input.version);
		});
	}
	@Throttled(writes)
	@Contract()
	cancel() {
		return implement(managed.cancel).handler(({ input, context }) => {
			requireHostOwner(context.request);
			this.agents.cancel(input.agent, input.id);
			return {};
		});
	}
}
