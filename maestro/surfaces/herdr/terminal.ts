import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	buildScriptLaunchCommand,
	classifyPaneShell,
	type PaneShell,
	type ScriptShellResolver,
} from "@nubl/maestro/core/script-launch";
import { shellQuote } from "@nubl/maestro/core/shell";
import {
	closeHerdrSurface,
	createHerdrSurface,
	createHerdrGroupedSurface,
	createHerdrSurfaceSplit,
	createHerdrWorktree,
	focusHerdrWorkspace,
	readHerdrScreen,
	readHerdrScreenAsync,
	renameHerdrTab,
	renameHerdrWorkspace,
	sendHerdrCommand,
	sendHerdrEscape,
} from "./herdr.ts";
import {
	getHerdrPaneProcessInfoAsync,
	waitForHerdrShellReady,
	isProcessAlive,
	inspectHerdrPane,
	listHerdrPanes,
	waitForHerdrPaneAbsence,
	waitForProcessesExit,
	type HerdrPaneProcessInfo,
} from "./herdr-pane.ts";
import { isHerdrAvailable } from "./herdr-cli.ts";

export type PaneId = string;
export type SplitDirection = "right" | "down";
export type { HerdrWorktreeSurface } from "./herdr.ts";

const SETUP_HINT = "Start pi inside herdr (`herdr`, then run `pi`).";

export function isTerminalAvailable(): boolean {
	return isHerdrAvailable();
}

export function terminalSetupHint(): string {
	return SETUP_HINT;
}

function assertTerminalAvailable(): void {
	if (!isTerminalAvailable())
		throw new Error(`herdr is not available. ${SETUP_HINT}`);
}

export { shellQuote };

/** Create a new herdr tab and return its root pane ID. */
export function createSubagentPane(
	name: string,
	cwd?: string,
): Promise<PaneId> {
	assertTerminalAvailable();
	return createHerdrSurface(name, cwd);
}

/** Place a child in an owned Agents tab in the target checkout's workspace. */
export function createGroupedSubagentPane(
	name: string,
	cwd: string,
	maxPerTab: number,
	direction: SplitDirection,
): Promise<PaneId> {
	assertTerminalAvailable();
	return createHerdrGroupedSurface(name, cwd, maxPerTab, direction);
}

/** Create a Git worktree in its own herdr workspace and return its root surface. */
export function createSubagentWorktree(
	name: string,
	cwd: string,
	branch: string,
	base: string,
): Promise<import("./herdr.ts").HerdrWorktreeSurface> {
	assertTerminalAvailable();
	return createHerdrWorktree(name, cwd, branch, base);
}

/** Split the current herdr pane and return the child pane ID. */
export function splitCurrentPane(
	name: string,
	direction: SplitDirection,
	cwd?: string,
): Promise<PaneId> {
	assertTerminalAvailable();
	return createHerdrSurfaceSplit(name, direction, cwd);
}

export function renameCurrentTab(title: string): Promise<void> {
	assertTerminalAvailable();
	return renameHerdrTab(title);
}

export function renameCurrentWorkspace(title: string): Promise<void> {
	assertTerminalAvailable();
	return renameHerdrWorkspace(title);
}

export function focusWorkspace(workspaceId: string): Promise<void> {
	assertTerminalAvailable();
	return focusHerdrWorkspace(workspaceId);
}

export function runInPane(paneId: PaneId, command: string): Promise<void> {
	assertTerminalAvailable();
	return sendHerdrCommand(paneId, command);
}

export function interruptPane(paneId: PaneId): Promise<void> {
	assertTerminalAvailable();
	return sendHerdrEscape(paneId);
}

/**
 * The shell a Windows pane runs: the `foreground_processes` entry whose pid is
 * `shell_pid` in `herdr pane process-info`, by `name` (or `argv0`) only.
 * Unknown shells and failed lookups are `undefined`.
 */
async function detectPaneShell(paneId: PaneId): Promise<PaneShell | undefined> {
	let info: HerdrPaneProcessInfo;
	try {
		info = await getHerdrPaneProcessInfoAsync(paneId);
	} catch {
		return undefined;
	}
	const shell = info.foregroundProcesses.find(
		(process) => process.pid === info.shellPid,
	);
	return classifyPaneShell(shell?.name ?? shell?.argv0);
}

/** How long a single probe command gets to render its marker before it is retried. */
const PROBE_TIMEOUT_MS = 2_000;
/** How long a pane may refuse input before its shell is declared unresponsive. */
const PROBE_BUDGET_MS = 60_000;
/** How long a dispatched launch gets to take over the pane's foreground. */
const DISPATCH_CONFIRM_MS = 5_000;

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

/** Sleep one poll interval, never past `until`. */
function pollDelay(intervalMs: number, until: number): Promise<void> {
	return sleep(Math.min(intervalMs, until - Date.now()));
}

/** Compare screens without whitespace so soft wrapping never hides a marker. */
function squash(text: string): string {
	return text.replace(/\s+/g, "");
}

/**
 * A probe's own command line contains its marker, and a terminal may echo or
 * redraw typed input, so seeing the marker somewhere proves nothing. Execution
 * leaves the marker alone on a line, which the marker's own command line never
 * does. The marker stays short so no pane width can wrap it.
 */
function markerExecuted(screen: string, marker: string): boolean {
	return screen.split("\n").some((line) => line.trim() === marker);
}

async function readPaneScreen(paneId: PaneId): Promise<string> {
	try {
		return await readPaneAsync(paneId, 200);
	} catch {
		return "";
	}
}

/** A pane that is gone never answers, so stop waiting for it. */
async function paneIsGone(paneId: PaneId): Promise<boolean> {
	const inspection = await inspectHerdrPane(paneId).catch(() => undefined);
	return inspection?.kind === "missing";
}

/**
 * Prove the pane's shell is reading input by running an idempotent echo and
 * waiting for its marker to render. This is the authoritative check: `pane run`
 * only acknowledges that text was queued, and a shell still running its startup
 * files drops that text without a trace. A login shell whose first prompt waits
 * on a nix-direnv evaluation stays unavailable for tens of seconds.
 */
async function confirmPaneInputLands(paneId: PaneId): Promise<void> {
	const budgetEnd = Date.now() + PROBE_BUDGET_MS;
	let marker = "";
	while (Date.now() < budgetEnd) {
		marker = `__PIR_${Math.random().toString(16).slice(2, 10)}__`;
		await runInPane(paneId, `echo ${marker}`);
		const until = Math.min(budgetEnd, Date.now() + PROBE_TIMEOUT_MS);
		while (Date.now() < until) {
			await pollDelay(50, until);
			if (markerExecuted(await readPaneScreen(paneId), marker)) return;
		}
		if (await paneIsGone(paneId))
			throw new Error(
				`Herdr pane ${paneId} disappeared before it ran a command.`,
			);
	}
	throw new Error(
		`Herdr pane ${paneId} never ran a probe command: its shell is not reading input (${marker} never rendered).`,
	);
}

/**
 * `pane run` does not wait for the command to execute, so confirm the launch
 * reached the shell: the launched bash replaces the pane's foreground process
 * group, which the shell itself never does.
 */
async function confirmLaunchTookOver(
	paneId: PaneId,
	scriptPath: string,
): Promise<void> {
	const until = Date.now() + DISPATCH_CONFIRM_MS;
	while (Date.now() < until) {
		await pollDelay(100, until);
		const info = await getHerdrPaneProcessInfoAsync(
			paneId,
			Math.max(1, until - Date.now()),
		).catch(() => undefined);
		if (
			info?.shellPid != null &&
			info.foregroundProcessGroupId !== info.shellPid
		)
			return;
	}
	// A launch visibly on screen is starting; do not call it lost.
	if (squash(await readPaneScreen(paneId)).includes(squash(scriptPath))) return;
	throw new Error(
		`Herdr pane ${paneId} did not start ${scriptPath}: the command never reached the shell.`,
	);
}

/**
 * Type a launch script into a pane once, and only once, the shell there can
 * accept input.
 */
async function dispatchScript(
	paneId: PaneId,
	launch: string,
	scriptPath: string,
): Promise<void> {
	await confirmPaneInputLands(paneId);
	await runInPane(paneId, launch);
	await confirmLaunchTookOver(paneId, scriptPath);
}

export async function runScriptInPane(
	paneId: PaneId,
	command: string,
	options?: {
		scriptPath?: string;
		scriptPreamble?: string;
		/** Resolves the absolute bash path used on Windows; unused elsewhere. */
		resolveShell?: ScriptShellResolver | undefined;
		/** Defaults to the host platform; injected by tests. */
		platform?: NodeJS.Platform | undefined;
	},
): Promise<string> {
	const scriptPath =
		options?.scriptPath ??
		join(
			tmpdir(),
			"pi-herdr-subagent-scripts",
			`cmd-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.sh`,
		);
	const platform = options?.platform ?? process.platform;
	// Build before touching the filesystem so a missing bash dispatches nothing.
	const launch = buildScriptLaunchCommand({
		scriptPath,
		platform,
		paneShell: platform === "win32" ? await detectPaneShell(paneId) : undefined,
		resolveShell: options?.resolveShell,
	});
	mkdirSync(dirname(scriptPath), { recursive: true });

	const scriptLines = ["#!/bin/bash"];
	if (options?.scriptPreamble)
		scriptLines.push(options.scriptPreamble.trimEnd());
	scriptLines.push(command);
	writeFileSync(scriptPath, `${scriptLines.join("\n")}\n`, { mode: 0o755 });

	await dispatchScript(paneId, launch, scriptPath);
	return scriptPath;
}

export function readPane(paneId: PaneId, lines = 50): string {
	assertTerminalAvailable();
	return readHerdrScreen(paneId, lines);
}

export async function readPaneAsync(
	paneId: PaneId,
	lines = 50,
): Promise<string> {
	assertTerminalAvailable();
	return readHerdrScreenAsync(paneId, lines);
}

export type {
	PaneInspection,
	SurfaceAgentStatus as HerdrAgentStatus,
} from "@nubl/maestro/core/types";

export async function listPanes(): Promise<
	import("./herdr-pane.ts").HerdrPaneListEntry[] | null
> {
	assertTerminalAvailable();
	return listHerdrPanes();
}

export async function inspectPane(
	paneId: PaneId,
): Promise<import("@nubl/maestro/core/types").PaneInspection> {
	assertTerminalAvailable();
	const result = await inspectHerdrPane(paneId);
	if (result.kind === "present") {
		return { ...result, observedAt: Date.now() };
	}
	return result;
}

export function closePane(paneId: PaneId): Promise<void> {
	assertTerminalAvailable();
	return closeHerdrSurface(paneId);
}

export type { HerdrPaneProcessInfo };

export function getPaneProcessInfo(
	paneId: PaneId,
): Promise<HerdrPaneProcessInfo> {
	assertTerminalAvailable();
	return getHerdrPaneProcessInfoAsync(paneId);
}

export async function waitForShellReady(
	paneId: PaneId,
	options?: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal },
): Promise<void> {
	assertTerminalAvailable();
	return waitForHerdrShellReady(paneId, options);
}

export async function waitForPaneAbsence(
	paneId: PaneId,
	options?: { timeoutMs?: number; intervalMs?: number },
): Promise<boolean> {
	assertTerminalAvailable();
	return waitForHerdrPaneAbsence(paneId, options);
}

export { isProcessAlive, waitForProcessesExit };
