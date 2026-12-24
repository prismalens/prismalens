// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Read } from "@/components/kit/Read";
import { useOperator } from "@/hooks/use-operator";
import { usePreviews, useSetPreview } from "@/lib/api/hooks/use-previews-orpc";
import { useRead } from "@/lib/api/read";
import { PreviewsView } from "./PreviewsView";

const OWNER_ONLY = "Only the owner can turn a preview on or off.";

/** Settings, Previews: features that aren't finished, each off until a person turns it on. */
export function PreviewsSettings() {
	const device = useOperator();
	const previews = useRead("previews", usePreviews());
	const update = useSetPreview();
	return (
		<Read read={previews} failed="Previews didn't load." empty={null}>
			{(list) => (
				<PreviewsView
					previews={list}
					busy={update.isPending}
					locked={
						device.data && !device.managesPairing ? OWNER_ONLY : undefined
					}
					onChange={(id, on) => update.mutateAsync({ id, on })}
				/>
			)}
		</Read>
	);
}
