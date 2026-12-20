import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createPiExtension } from "@nubl/maestro/pi";
import {
	createLaunchSurfaceProvider,
	hostSurfaceBinding,
} from "./host-surface.ts";
import { borderLine, createWidgetController } from "./widgets.ts";
import { registerMessageRenderers } from "./renderers.ts";
import { toolRenderers } from "./tool-renderers.ts";

export {
	hasWorkingSubagents,
	shouldDeliverSubagentCompletion,
	selectCompletionApi,
	shouldPreserveSubagentsOnShutdown,
	cleanupSubagentsForShutdown,
	shouldAdvanceToFallback,
} from "@nubl/maestro/pi/subagents/index";

let parentApi: Pick<ExtensionAPI, "getSessionName"> | undefined;

function parentSessionName(): string | undefined {
	try {
		// Read live Pi metadata, not the pane title, path, or child request.
		return parentApi?.getSessionName?.();
	} catch {
		// No label is better than failing a launch on unavailable UI metadata.
		return undefined;
	}
}

// Invoke per load, not in the engine cache. Presentation never replaces a run owner.
const extension = createPiExtension({
	hostSurface: {
		...hostSurfaceBinding,
		createLaunchProvider: (snapshot) =>
			createLaunchSurfaceProvider(
				snapshot,
				snapshot.paneConfig.mode === "grouped"
					? parentSessionName()
					: undefined,
			),
	},
	presentation: {
		borderLine,
		createWidgets: createWidgetController,
		registerMessageRenderers,
		toolRenderers,
	},
	childEntryPath: fileURLToPath(
		new URL(
			"../../maestro/adapters/pi/child/subagent-done.ts",
			import.meta.url,
		),
	),
	configAssetRoot: fileURLToPath(new URL("../../", import.meta.url)),
});

export const __test__ = extension.__test__;
export default function (...args: Parameters<typeof extension>): void {
	parentApi = args[0];
	extension(...args);
}
