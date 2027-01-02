// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The fields that say what an agent runs, shared by its own setup and its added instances. */

import { RUNTIME_HOST_ONLY } from "@prismalens/wire";
import { type RefObject, type SyntheticEvent, useState } from "react";
import { parse } from "shell-quote";
import { MutationError } from "@/components/shared/MutationError";
import { Row } from "@/components/shared/Row";
import { SettingRow } from "@/components/shared/SettingRow";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useHarnessSettings } from "@/lib/api/hooks";

/** The server's refusal, as the words under the field. */
export function errorText(error: unknown): string | null {
	if (!error) return null;
	return error instanceof Error ? error.message : String(error);
}

/** Whether this caller may change what agents run: false on a paired device. */
export function useCanEditRuntime(): boolean {
	return useHarnessSettings().data?.canEditRuntime !== false;
}

/** A path field that saves on Enter or blur; empty sends null; the server's refusal shows under it. */
export function PathField({
	label,
	description,
	value,
	placeholder,
	onSave,
	testId,
}: {
	label: string;
	description: string;
	value: string;
	placeholder?: string;
	onSave: (
		value: string | null,
		done: { onError: (e: unknown) => void; onSuccess: () => void },
	) => void;
	testId: string;
}) {
	const canEdit = useCanEditRuntime();
	const [draft, setDraft] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const text = draft ?? value;
	const save = () => {
		if (draft === null || draft.trim() === value) return;
		onSave(draft.trim() || null, {
			onError: (e) => setError(errorText(e)),
			onSuccess: () => {
				setError(null);
				// Text typed since the save began is still unsaved.
				setDraft((now) => (now === draft ? null : now));
			},
		});
	};
	return (
		<SettingRow
			label={label}
			description={<span>{canEdit ? description : RUNTIME_HOST_ONLY}</span>}
			testId={testId}
			below={
				error && (
					<MutationError
						error={error}
						className="wrap-anywhere"
						testId={`${testId}-error`}
					/>
				)
			}
		>
			<Input
				value={text}
				readOnly={!canEdit}
				placeholder={placeholder}
				aria-label={label}
				onChange={(e) => setDraft(e.target.value)}
				onBlur={save}
				onKeyDown={(e) => {
					if (e.key === "Enter") {
						e.preventDefault();
						save();
					}
				}}
				className="h-8 w-72 font-mono"
				data-testid={`${testId}-input`}
			/>
		</SettingRow>
	);
}

/** Arguments as `parseArgs` reads them back; single quotes mean the same in both its modes. */
export const formatArgs = (args: readonly string[]) =>
	args
		.map((a) =>
			/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replaceAll("'", `'"'"'`)}'`,
		)
		.join(" ");

/** Arguments as one line, parsed with shell-quote; an operator or glob is refused. */
export function parseArgs(text: string): string[] | string {
	// `$NAME` stays as written: nothing here expands it, and no shell runs later.
	// In a Windows path a backslash is a separator, never an escape.
	const windows = /(?:^|[\s"'=])(?:[a-z]:\\|\\\\)/i.test(text);
	const tokens = parse(
		text,
		(key) => `$${key}`,
		windows ? { escape: "^" } : undefined,
	);
	if (tokens.some((t) => typeof t !== "string"))
		return "Arguments can't hold shell operators.";
	return tokens as string[];
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/** A variable's name and value; the value is never read back. */
export function AddVariable({
	name,
	onName,
	valueField,
	pending,
	onAdd,
	prefix = "env",
}: {
	name: string;
	onName: (name: string) => void;
	valueField?: RefObject<HTMLInputElement | null>;
	pending: boolean;
	onAdd: (name: string, value: string) => Promise<unknown>;
	prefix?: string;
}) {
	const [value, setValue] = useState("");
	const [adding, setAdding] = useState(false);
	const [error, setError] = useState<string | null>(null);
	// Not a form: Add agent shows these rows inside its own form.
	const add = (e: SyntheticEvent) => {
		e.preventDefault();
		const key = name.trim();
		if (!ENV_NAME.test(key)) {
			setError("Use letters, digits and _, not starting with a digit.");
			return;
		}
		if (!value) return;
		// Held until the answer, which clears both fields.
		setAdding(true);
		// The promise, not `mutate`'s callbacks: a removal meanwhile drops those.
		void onAdd(key, value)
			.then(
				() => {
					setError(null);
					onName("");
					setValue("");
				},
				(err) => setError(errorText(err)),
			)
			.finally(() => setAdding(false));
	};
	return (
		<Row
			testId={`${prefix}-add`}
			label="Add variable"
			meta="Adding a name that is already set replaces its value."
			stackOnPhone
			trailing={
				<div
					className="flex min-w-0 items-center gap-2"
					onKeyDown={(e) => {
						if (e.key === "Enter" && !e.nativeEvent.isComposing && !pending)
							add(e);
					}}
				>
					<Input
						value={name}
						readOnly={adding}
						onChange={(e) => onName(e.target.value)}
						placeholder="NAME"
						aria-label="Variable name"
						autoComplete="off"
						className="h-7 w-44 min-w-0 font-mono"
						data-testid={`${prefix}-name`}
					/>
					<Input
						ref={valueField}
						type="password"
						autoComplete="off"
						value={value}
						readOnly={adding}
						onChange={(e) => setValue(e.target.value)}
						placeholder="value"
						aria-label="Variable value"
						className="h-7 w-44 min-w-0"
						data-testid={`${prefix}-value`}
					/>
					<Button
						type="button"
						onClick={add}
						variant="secondary"
						size="sm"
						disabled={!name.trim() || !value || pending}
						data-testid={`${prefix}-add-button`}
					>
						Add variable
					</Button>
				</div>
			}
			below={
				error ? (
					<p className="text-meta text-danger" data-testid={`${prefix}-error`}>
						{error}
					</p>
				) : undefined
			}
		/>
	);
}
