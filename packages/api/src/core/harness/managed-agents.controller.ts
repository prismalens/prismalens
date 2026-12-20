// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Controller, UseGuards } from "@nestjs/common";
import { Implement, implement } from "@orpc/nest";
import { agentsContract } from "@prismalens/contracts";
import { requireHostOwner } from "../auth/host.js";
import { MutationThrottleGuard } from "../throttle/mutation-throttle.guard.js";
import { ManagedAgentsService } from "./managed-agents.service.js";

const { managed, updates } = agentsContract;

@Controller()
export class ManagedAgentsController {
	constructor(private readonly agents: ManagedAgentsService) {}
	// POST carries the browser Origin required by the host check even for a same-origin read.
	@Implement(managed.program)
	program() {
		return implement(managed.program).handler(({ input, context }) => {
			requireHostOwner(context.request);
			return this.agents.program(input.agent);
		});
	}
	@Implement(updates.list)
	updates() {
		return implement(updates.list).handler(({ context }) => {
			requireHostOwner(context.request);
			return this.agents.updates();
		});
	}
	@UseGuards(MutationThrottleGuard)
	@Implement(updates.apply)
	update() {
		return implement(updates.apply).handler(({ input, context }) => {
			requireHostOwner(context.request);
			return this.agents.update(input);
		});
	}
	@UseGuards(MutationThrottleGuard)
	@Implement(managed.rollback)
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
	@UseGuards(MutationThrottleGuard)
	@Implement(managed.repair)
	repair() {
		return implement(managed.repair).handler(({ input, context }) => {
			requireHostOwner(context.request);
			return this.agents.maintain(input.agent, "repair", input.target);
		});
	}
	@UseGuards(MutationThrottleGuard)
	@Implement(managed.remove)
	remove() {
		return implement(managed.remove).handler(({ input, context }) => {
			requireHostOwner(context.request);
			return this.agents.maintain(input.agent, "remove", input.target);
		});
	}
	@Implement(managed.status)
	status() {
		return implement(managed.status).handler(async ({ input, context }) => {
			requireHostOwner(context.request);
			const offer = input.agent ? await this.agents.offer(input.agent) : null;
			return { offer, jobs: this.agents.status() };
		});
	}
	@UseGuards(MutationThrottleGuard)
	@Implement(managed.install)
	install() {
		return implement(managed.install).handler(({ input, context }) => {
			requireHostOwner(context.request);
			return this.agents.start(input.agent, input.version);
		});
	}
	@UseGuards(MutationThrottleGuard)
	@Implement(managed.cancel)
	cancel() {
		return implement(managed.cancel).handler(({ input, context }) => {
			requireHostOwner(context.request);
			this.agents.cancel(input.agent, input.id);
			return {};
		});
	}
}
