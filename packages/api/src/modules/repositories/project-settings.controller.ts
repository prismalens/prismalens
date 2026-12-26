// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Controller, UseGuards } from "@nestjs/common";
import { Implement, implement } from "@orpc/nest";
import { projectSettingsContract } from "@prismalens/contracts";
import { requireHostOwner } from "../../core/auth/host.js";
import {
	isOwner,
	requireOperate,
	requireOwner,
} from "../../core/auth/owner.js";
import { MutationThrottleGuard } from "../../core/throttle/mutation-throttle.guard.js";
import { ProjectSettingsService } from "./project-settings.service.js";

/** Setup and teardown run on the host, and its folders are the owner's to point at. */
const OWNER = "Only the owner can change a project's settings.";
const VIEW_ONLY = "This device can view and answer, not change projects.";

@UseGuards(MutationThrottleGuard)
@Controller()
export class ProjectSettingsController {
	constructor(private readonly service: ProjectSettingsService) {}

	@Implement(projectSettingsContract)
	projectSettings() {
		const c = projectSettingsContract;
		const owned = { canEdit: true };
		return {
			get: implement(c.get).handler(async ({ input, context }) => ({
				...(await this.service.get(input.id)),
				canEdit: isOwner(context.request),
			})),
			update: implement(c.update).handler(async ({ input, context }) => {
				requireOwner(context.request, OWNER);
				return { ...(await this.service.update(input)), ...owned };
			}),
			scan: implement(c.scan).handler(async ({ input, context }) => {
				requireOwner(context.request, OWNER);
				return { ...(await this.service.scan(input.id)), ...owned };
			}),
			branches: implement(c.branches).handler(({ input, context }) => {
				requireOperate(context.request, VIEW_ONLY);
				return this.service.branches(input.id, input.memberId);
			}),
			addMember: implement(c.addMember).handler(async ({ input, context }) => {
				requireOwner(context.request, OWNER);
				return {
					...(await this.service.addMember(input.id, input.path)),
					...owned,
				};
			}),
			updateMember: implement(c.updateMember).handler(
				async ({ input, context }) => {
					requireOwner(context.request, OWNER);
					return { ...(await this.service.updateMember(input)), ...owned };
				},
			),
			removeMember: implement(c.removeMember).handler(
				async ({ input, context }) => {
					requireOwner(context.request, OWNER);
					return {
						...(await this.service.removeMember(
							input.id,
							input.memberId,
							input.revision,
						)),
						...owned,
					};
				},
			),
			locate: implement(c.locate).handler(async ({ input, context }) => {
				requireOwner(context.request, OWNER);
				return {
					...(await this.service.locate(input.id, input.path, input.memberId)),
					...owned,
				};
			}),
			rename: implement(c.rename).handler(({ input, context }) => {
				requireOperate(context.request, VIEW_ONLY);
				return this.service.rename(input.id, input.name);
			}),
			setSign: implement(c.setSign).handler(({ input, context }) => {
				requireOperate(context.request, VIEW_ONLY);
				return this.service.setSign(input.id, input.sign);
			}),
			openFolder: implement(c.openFolder).handler(({ input, context }) => {
				requireHostOwner(context.request);
				return this.service.openFolder(input);
			}),
		};
	}
}
