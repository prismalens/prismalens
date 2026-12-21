// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Module } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { ThreadSearchService } from "../investigations/thread-window/thread-search.service.js";
import { MessagesProvider } from "../references/citations.js";
import { REFERENCE_PROVIDERS } from "../references/reference-provider.js";
import { ReferencesService } from "../references/references.service.js";
import {
	WORK_ITEMS,
	WorkItemsProvider,
	type WorkItemsSource,
} from "../references/work-items.provider.js";
import {
	DraftsController,
	ReferencesController,
} from "./composer.controller.js";
import { DraftsService } from "./drafts.service.js";

/** Composer drafts and the reference search (#1024); PrismaModule is global. */
@Module({
	controllers: [DraftsController, ReferencesController],
	providers: [
		DraftsService,
		ReferencesService,
		{
			// The git hosts' work items and message text under `#` (#1024 spec B).
			provide: REFERENCE_PROVIDERS,
			inject: [ModuleRef],
			useFactory: (refs: ModuleRef) => [
				// Message text across threads under `#`; the investigations module depends on this one (#1195).
				new MessagesProvider(() => {
					try {
						return refs.get(ThreadSearchService, { strict: false });
					} catch {
						return null;
					}
				}),
				new WorkItemsProvider(() => {
					try {
						return refs.get<WorkItemsSource>(WORK_ITEMS, { strict: false });
					} catch {
						return null;
					}
				}),
			],
		},
	],
	exports: [DraftsService, ReferencesService],
})
export class ComposerModule {}
