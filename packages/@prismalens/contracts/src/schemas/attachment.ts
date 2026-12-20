// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { DateStringSchema } from "./common.js";
import { AttachmentRefSchema } from "./investigation.js";

export const AttachmentSchema = /* @__PURE__ */ lazySchema(() =>
	AttachmentRefSchema.extend({
		sha256: z.string(),
		createdAt: DateStringSchema,
	}),
);
export type Attachment = z.infer<typeof AttachmentSchema>;

export const GetAttachmentSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		attachmentId: z.string().uuid(),
	}),
);
/**
 * An attached file as served: only the four image types render inline, and
 * every response is sandboxed, so stored bytes never run in the app's origin.
 */
export const ServedAttachmentSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		headers: z.object({
			"content-disposition": z.string(),
			"content-security-policy": z.string(),
			"x-content-type-options": z.literal("nosniff"),
		}),
		body: z.file(),
	}),
);
export type ServedAttachment = z.infer<typeof ServedAttachmentSchema>;
