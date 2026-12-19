// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use client";

import {
	enumOptions,
	SERVICE_NOTES_MAX,
	SERVICE_TIER_METADATA,
	SERVICE_TYPE_LABEL,
	type ServiceInvestigationMetadata,
	ServiceInvestigationMetadataSchema,
	type ServiceTier,
	type ServiceType,
	ServiceTypeSchema,
	type ServiceWithRelations,
} from "@prismalens/contracts";
import { useEffect, useState } from "react";
import { Field } from "@/components/settings/Field";
import { FormDialog } from "@/components/shared/FormDialog";
import { TagInput } from "@/components/shared/TagInput";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
	useAddRepositorySource,
	useCreateService,
	useUpdateService,
} from "@/lib/api/hooks";
import { BrowseButton } from "../projects/AddProjectDialog";
import { tierWord } from "./service-detail.utils";

export interface ServiceFormDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** Pass existing service for edit mode, null/undefined for create mode */
	service?: ServiceWithRelations | null;
	onSuccess?: () => void;
}

const SERVICE_TYPES = enumOptions(ServiceTypeSchema, SERVICE_TYPE_LABEL);

/** The service's `metadata.investigation`, as much of it as parses. */
function investigationOf(
	metadata: Record<string, unknown> | null | undefined,
): ServiceInvestigationMetadata {
	const parsed = ServiceInvestigationMetadataSchema.safeParse(
		metadata?.investigation ?? {},
	);
	return parsed.success ? parsed.data : {};
}

/** "Tier 1", the word the services list and the band use. */
const SERVICE_TIERS: { value: ServiceTier; label: string }[] = Object.keys(
	SERVICE_TIER_METADATA,
).map((value) => ({ value: value as ServiceTier, label: tierWord(value) }));

/** A service name from a folder path or git URL: its last segment, lower-case. */
export function nameFromSource(source: string): string {
	const last =
		source
			.trim()
			.replace(/\.git\/?$/, "")
			.split(/[\\/:]/)
			.filter(Boolean)
			.pop() ?? "";
	return last
		.toLowerCase()
		.replace(/[^a-z0-9-]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

export function ServiceFormDialog({
	open,
	onOpenChange,
	service,
	onSuccess,
}: ServiceFormDialogProps) {
	const isEditing = !!service;

	// Form state
	const [name, setName] = useState("");
	const [displayName, setDisplayName] = useState("");
	const [description, setDescription] = useState("");
	const [type, setType] = useState<ServiceType>("service");
	const [tier, setTier] = useState<ServiceTier>("tier_3");
	const [team, setTeam] = useState("");
	const [tags, setTags] = useState<string[]>([]);
	const [repository, setRepository] = useState("");
	const [notes, setNotes] = useState("");
	const [named, setNamed] = useState(false);
	const [more, setMore] = useState(false);
	// A folder picked with Browse changes fields without typing.
	const [browsed, setBrowsed] = useState(false);
	// Set once create succeeds, so a retry after a repository error updates instead of creating twice.
	const [createdId, setCreatedId] = useState<string | null>(null);

	// Mutations
	const createService = useCreateService();
	const updateService = useUpdateService();
	const addSource = useAddRepositorySource();
	const primaryRepo = service?.repositories?.find((r) => r.isPrimary);
	const currentRepository = !primaryRepo
		? ""
		: primaryRepo.repository.sourceKind === "folder" && primaryRepo.subPath
			? `${primaryRepo.repository.url}/${primaryRepo.subPath}`
			: primaryRepo.repository.url;

	// Populate form when editing or reset for create
	useEffect(() => {
		if (open) {
			if (service) {
				setName(service.name);
				setDisplayName(service.displayName || "");
				setDescription(service.description || "");
				setType(service.type);
				setTier(service.tier);
				setTeam(service.team || "");
				setTags(service.tags || []);
				setRepository(currentRepository);
				setNotes(investigationOf(service.metadata).notes ?? "");
			} else {
				// Reset form for create
				setName("");
				setDisplayName("");
				setDescription("");
				setType("service");
				setTier("tier_3");
				setTeam("");
				setTags([]);
				setRepository("");
				setNotes("");
			}
			setCreatedId(null);
			setBrowsed(false);
			setNamed(!!service);
			setMore(!!service);
		}
	}, [service, open, currentRepository]);

	const handleSubmit = async () => {
		if (!name.trim()) throw new Error("A service needs a name.");

		// The rest of `metadata` (the trigger policy) is kept as stored (#673).
		const investigation = investigationOf(service?.metadata);
		const typed = notes.trim();
		const changedNotes = typed !== (investigation.notes ?? "");
		const metadata = changedNotes
			? {
					...(service?.metadata ?? {}),
					investigation: { ...investigation, notes: typed || undefined },
				}
			: undefined;

		{
			let serviceId = service?.id ?? createdId ?? undefined;
			if (serviceId) {
				await updateService.mutateAsync({
					id: serviceId,
					displayName: displayName || undefined,
					description: description || undefined,
					type,
					tier,
					team: team || undefined,
					tags: tags.length > 0 ? tags : undefined,
					...(metadata ? { metadata } : {}),
				});
			} else {
				const created = await createService.mutateAsync({
					name: name.trim(),
					displayName: displayName || undefined,
					description: description || undefined,
					type,
					tier,
					team: team || undefined,
					tags: tags.length > 0 ? tags : undefined,
					...(metadata ? { metadata } : {}),
				});
				serviceId = created.id;
				setCreatedId(created.id);
			}
			const source = repository.trim();
			if (serviceId && source && source !== currentRepository) {
				const repo = await addSource.mutateAsync({ serviceId, source });
				if (repo.syncError) {
					// The service and link are saved; keep the dialog open so git's answer is read.
					throw new Error(
						`Saved, but git could not read the code: ${repo.syncError}`,
					);
				}
			}
			onSuccess?.();
		}
	};

	return (
		<FormDialog
			open={open}
			onOpenChange={onOpenChange}
			title={isEditing ? `Edit ${service.name}` : "Add a service"}
			submitLabel={isEditing ? "Save" : "Create service"}
			submitDisabled={!name.trim()}
			onSubmit={handleSubmit}
			dirty={browsed || undefined}
			testId="service-form-dialog"
		>
			<div className="space-y-4">
				<Field label="Code" htmlFor="repository">
					<div className="flex items-center gap-2">
						<Input
							id="repository"
							value={repository}
							onChange={(e) => {
								setRepository(e.target.value);
								if (!named) setName(nameFromSource(e.target.value));
							}}
							placeholder="~/code/payments-api or a git URL"
							autoFocus={!isEditing}
							className="min-w-0 flex-1"
							data-testid="service-repository-input"
						/>
						<BrowseButton
							onPick={(path) => {
								setBrowsed(true);
								setRepository(path);
								if (!named) setName(nameFromSource(path));
							}}
							testId="service-repository-browse"
						/>
					</div>
				</Field>
				<Field label="Name" htmlFor="name">
					<Input
						id="name"
						value={name}
						onChange={(e) => {
							setName(e.target.value);
							setNamed(true);
						}}
						placeholder="payments-api"
						disabled={isEditing}
					/>
				</Field>
				{!more ? (
					<Button
						variant="text"
						size="sm"
						className="-ml-2"
						onClick={() => setMore(true)}
						data-testid="service-more"
					>
						More
					</Button>
				) : (
					<>
						<Field label="Display name" htmlFor="displayName">
							<Input
								id="displayName"
								value={displayName}
								onChange={(e) => setDisplayName(e.target.value)}
								placeholder="Payments API"
							/>
						</Field>
						<Field label="Description" htmlFor="description">
							<Textarea
								id="description"
								value={description}
								onChange={(e) => setDescription(e.target.value)}
								placeholder="Takes card payments for checkout"
								rows={2}
								className="min-h-14 resize-none"
							/>
						</Field>

						<div className="grid grid-cols-2 gap-3">
							<Field label="Kind" htmlFor="service-kind">
								<Select
									value={type}
									onValueChange={(v) => setType(v as ServiceType)}
								>
									<SelectTrigger id="service-kind" className="w-full">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										{SERVICE_TYPES.map((t) => (
											<SelectItem key={t.value} value={t.value}>
												{t.label}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</Field>
							<Field label="Tier" htmlFor="service-tier">
								<Select
									value={tier}
									onValueChange={(v) => setTier(v as ServiceTier)}
								>
									<SelectTrigger id="service-tier" className="w-full">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										{SERVICE_TIERS.map((t) => (
											<SelectItem key={t.value} value={t.value}>
												{t.label}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</Field>
						</div>

						<div className="grid grid-cols-2 gap-3">
							<Field label="Team" htmlFor="service-team">
								<Input
									id="service-team"
									value={team}
									onChange={(e) => setTeam(e.target.value)}
									placeholder="Payments"
								/>
							</Field>
							<Field label="Tags">
								<TagInput tags={tags} onChange={setTags} />
							</Field>
						</div>

						<Field
							label="Agent notes"
							htmlFor="service-investigation-notes"
							hint="What the agent should know first about this service: dashboards, usual causes, what not to touch."
						>
							<Textarea
								id="service-investigation-notes"
								value={notes}
								onChange={(e) => setNotes(e.target.value)}
								maxLength={SERVICE_NOTES_MAX}
								rows={3}
								className="min-h-20 resize-y"
								data-testid="service-investigation-notes"
							/>
						</Field>
					</>
				)}
			</div>
		</FormDialog>
	);
}
