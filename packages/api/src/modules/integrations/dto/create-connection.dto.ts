// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	IsNotEmpty,
	IsObject,
	IsOptional,
	IsString,
	IsUrl,
	IsUUID,
} from "class-validator";

export class CreateIntegrationDto {
	@IsString()
	@IsNotEmpty()
	templateId!: string;

	@IsString()
	label!: string;

	@IsOptional()
	@IsString()
	clientId?: string;

	@IsOptional()
	@IsString()
	clientSecret?: string;

	@IsOptional()
	@IsString({ each: true })
	scopes?: string[];

	@IsOptional()
	@IsUrl()
	callbackUrl?: string;
}

export class CreateConnectionDto {
	@IsUUID()
	integrationId!: string;

	@IsString()
	@IsNotEmpty()
	label!: string;

	@IsObject()
	credentials!: Record<string, string>;

	@IsOptional()
	@IsObject()
	connectionConfig?: Record<string, string>;
}
