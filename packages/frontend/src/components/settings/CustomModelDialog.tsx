// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type CustomModel,
	MODEL_LABELS,
	type ModelLabel,
} from "@prismalens/contracts";
import { useState } from "react";
import { MARKS } from "@/components/kit/marks";
import { FormDialog } from "@/components/shared/FormDialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const LABEL_WORDS: Record<ModelLabel, string> = MARKS.modelCapability.words;

/** The model as saved: an empty name and no labels leave only the id (#1180). */
export function editedModel(
	id: string,
	name: string,
	labels: readonly ModelLabel[],
): CustomModel {
	const trimmed = name.trim();
	return {
		id,
		...(trimmed ? { name: trimmed } : {}),
		...(labels.length
			? { labels: MODEL_LABELS.filter((l) => labels.includes(l)) }
			: {}),
	};
}

/** A custom model's name and what the person says it is; PrismaLens never checks either. */
export function CustomModelDialog({
	model,
	onOpenChange,
	onSave,
}: {
	/** The model being edited; null keeps the dialog closed. */
	model: CustomModel | null;
	onOpenChange: (open: boolean) => void;
	/** The dialog closes when this resolves and shows a rejection inside. */
	onSave: (next: CustomModel) => unknown;
}) {
	const [name, setName] = useState(model?.name ?? "");
	const [labels, setLabels] = useState<ModelLabel[]>(model?.labels ?? []);
	const [shown, setShown] = useState(model?.id);
	if (model?.id !== shown) {
		setShown(model?.id);
		setName(model?.name ?? "");
		setLabels(model?.labels ?? []);
	}
	const dirty =
		!!model &&
		(name !== (model.name ?? "") ||
			labels.length !== (model.labels ?? []).length ||
			labels.some((l) => !model.labels?.includes(l)));
	return (
		<FormDialog
			open={model !== null}
			onOpenChange={onOpenChange}
			title="Edit name and options"
			description={
				<>
					{model?.id}. What you set here is shown beside it; PrismaLens never
					checks it.
				</>
			}
			submitLabel="Save"
			onSubmit={() => model && onSave(editedModel(model.id, name, labels))}
			dirty={dirty}
			testId="custom-model-dialog"
			submitTestId="custom-model-save"
		>
			<Label htmlFor="custom-model-name">Name</Label>
			<Input
				id="custom-model-name"
				value={name}
				maxLength={80}
				placeholder={model?.id}
				onChange={(e) => setName(e.target.value)}
				data-testid="custom-model-name"
			/>
			{MODEL_LABELS.map((l) => (
				<div key={l} className="flex items-center gap-2">
					<Checkbox
						id={`custom-model-${l}`}
						checked={labels.includes(l)}
						onCheckedChange={(on) =>
							setLabels((was) =>
								on ? [...was, l] : was.filter((x) => x !== l),
							)
						}
						data-testid={`custom-model-label-${l}`}
					/>
					<Label htmlFor={`custom-model-${l}`}>{LABEL_WORDS[l]}</Label>
				</div>
			))}
		</FormDialog>
	);
}
