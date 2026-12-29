// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { ORPCError } from "@orpc/server";
import { agentsContract } from "@prismalens/wire";
import { requireHostOwner } from "../../host/access/host.js";
import { implement } from "../../shared/utils/implement.js";
import { contract, type HttpFace } from "../../transport/http/route.js";
import { agentWrites } from "../../transport/http/throttle.js";
import { InstanceInUseError } from "./agent-instance.service.js";
import { HarnessService } from "./harness.service.js";
import { HarnessSettingsError } from "./harness-settings-error.js";
import { ManagedAgentsService } from "./managed-agents.service.js";

const { instances, managed, updates } = agentsContract;

@Injectable()
export class ManagedAgentsController {
	static readonly http: HttpFace<ManagedAgentsController> = {
		throttle: agentWrites,
		routes: {
			removeInstance: contract,
			program: contract,
			updates: contract,
			update: contract,
			rollback: contract,
			repair: contract,
			remove: contract,
			status: contract,
			install: contract,
			cancel: contract,
		},
	};

	constructor(
		private readonly agents: ManagedAgentsService,
		private readonly harness: HarnessService,
	) {}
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
	program() {
		return implement(managed.program).handler(({ input, context }) => {
			requireHostOwner(context.request);
			return this.agents.program(input.agent);
		});
	}
	updates() {
		return implement(updates.list).handler(({ context }) => {
			requireHostOwner(context.request);
			return this.agents.updates();
		});
	}
	update() {
		return implement(updates.apply).handler(({ input, context }) => {
			requireHostOwner(context.request);
			return this.agents.update(input);
		});
	}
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
	repair() {
		return implement(managed.repair).handler(({ input, context }) => {
			requireHostOwner(context.request);
			return this.agents.maintain(input.agent, "repair", input.target);
		});
	}
	remove() {
		return implement(managed.remove).handler(({ input, context }) => {
			requireHostOwner(context.request);
			return this.agents.maintain(input.agent, "remove", input.target);
		});
	}
	status() {
		return implement(managed.status).handler(async ({ input, context }) => {
			requireHostOwner(context.request);
			const offer = input.agent ? await this.agents.offer(input.agent) : null;
			return { offer, jobs: this.agents.status() };
		});
	}
	install() {
		return implement(managed.install).handler(({ input, context }) => {
			requireHostOwner(context.request);
			return this.agents.start(input.agent, input.version);
		});
	}
	cancel() {
		return implement(managed.cancel).handler(({ input, context }) => {
			requireHostOwner(context.request);
			this.agents.cancel(input.agent, input.id);
			return {};
		});
	}
}
