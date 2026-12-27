import { Container, type TUI } from "@earendil-works/pi-tui";
import { readStableReference } from "./stable-reference.ts";

const VIEWPORT_STABILITY_MARKER = Symbol.for("pi-cockpit.viewport-stability");
const containerRender = Container.prototype.render;

type ApplyLineResets = (lines: string[]) => string[];
type PrepareFrame = (width: number, height: number) => MainScreenFrame;

interface MainScreenFrame {
	readonly rawLines: readonly string[];
	readonly lines: string[];
	pureRows: number;
}

interface ComponentLayout {
	width: number;
	children: Array<{ component: LayoutComponent; height: number }>;
}

interface RenderedChildLines {
	width: number;
	height: number;
	children: readonly LayoutComponent[];
	entries: readonly ({ kind: "lines"; lines: readonly string[] } | { kind: "nested"; childLines: RenderedChildLines })[];
	joined?: readonly string[];
}

interface LayoutComponent {
	render?: (width: number) => readonly string[];
	children?: readonly LayoutComponent[];
	mouseLayout?: ComponentLayout;
	childLines?: RenderedChildLines;
}

interface HiddenComponent {
	component: LayoutComponent;
	start: number;
	end: number;
}

interface ViewportTuiInternals extends LayoutComponent {
	applyLineResets?: ApplyLineResets;
	prepareFrame?: PrepareFrame;
	previousLines?: string[];
	previousRawLines?: readonly string[];
	previousViewportTop?: number;
	previousHeight?: number;
	previousWidth?: number;
	maxLinesRendered?: number;
	getClearOnShrink?(): boolean;
	readonly hasOverlayEntries?: boolean;
	terminal?: { columns: number; rows: number };
}

interface FrameEvidence {
	baseline: string[];
	spans: HiddenComponent[];
}

interface ViewportStabilityMarker {
	retain(): () => void;
}

interface MethodSlot<F> {
	original: F;
	requiresDispatchProbe: boolean;
	current(): unknown;
	replace(value: F | symbol): void;
	restore(): void;
}

export interface ViewportStabilityPatch {
	active: boolean;
	/** Machine-readable reason when the host shape rejected the patch. */
	reason?: string;
	detach(): void;
}

function once(action: () => void): () => void {
	let called = false;
	return () => {
		if (called) return;
		called = true;
		action();
	};
}

function markerOf(fn: ApplyLineResets | PrepareFrame): ViewportStabilityMarker | undefined {
	return Object.getOwnPropertyDescriptor(fn, VIEWPORT_STABILITY_MARKER)?.value;
}

function isKittyImageLine(line: string | undefined): boolean {
	return typeof line === "string" && line.includes("\x1b_G");
}

function isImageLine(line: string | undefined): boolean {
	return isKittyImageLine(line) || (typeof line === "string" && line.includes("\x1b]1337;File="));
}

// Pi 1.12's Container keeps child output instead of a separate mouseLayout.
// Read the measurements from that render, including unjoined nested containers.
function renderedChildLayout(node: LayoutComponent): ComponentLayout | undefined {
	const layout = node.childLines;
	if (!layout || !Array.isArray(layout.children) || !Array.isArray(layout.entries)
		|| layout.children.length !== layout.entries.length) return undefined;
	const children: ComponentLayout["children"] = [];
	for (let index = 0; index < layout.children.length; index += 1) {
		const component = layout.children[index];
		const entry = layout.entries[index];
		if (!component) return undefined;
		if (entry?.kind === "nested" && entry.childLines && component.childLines === entry.childLines) {
			children.push({ component, height: entry.childLines.height });
		} else if (entry?.kind === "lines" && component.render !== containerRender && Array.isArray(entry.lines)) {
			children.push({ component, height: entry.lines.length });
		} else return undefined;
	}
	return { width: layout.width, children };
}

// Never render a component twice or infer row identity from its changing text.
function measuredComponents(
	root: LayoutComponent,
	lineCount: number,
	width: number,
	readLayout: (node: LayoutComponent) => ComponentLayout | undefined,
): HiddenComponent[] | undefined {
	if (root.render !== containerRender) return undefined;
	const result: HiddenComponent[] = [];
	const seen = new Set<LayoutComponent>();
	const walk = (node: LayoutComponent, start: number, height: number): boolean => {
		if (height === 0) return true;
		if (seen.has(node)) return false;
		seen.add(node);
		if (node.render === containerRender && Array.isArray(node.children)) {
			const layout = readLayout(node);
			if (!layout || layout.width !== width || layout.children.length !== node.children.length) return false;
			let total = 0;
			for (let index = 0; index < layout.children.length; index += 1) {
				const child = layout.children[index]!;
				if (child.component !== node.children[index] || !Number.isSafeInteger(child.height) || child.height < 0) return false;
				total += child.height;
			}
			if (total !== height) return false;
			let offset = start;
			for (const child of layout.children) {
				if (!walk(child.component, offset, child.height)) return false;
				offset += child.height;
			}
			return true;
		}
		result.push({ component: node, start, end: start + height });
		return true;
	};
	return Array.isArray(root.children) && walk(root, 0, lineCount) ? result : undefined;
}

function sameHiddenComponents(previous: readonly HiddenComponent[], next: readonly HiddenComponent[]): boolean {
	return previous.length === next.length && previous.every((span, index) => {
		const other = next[index]!;
		return span.component === other.component && span.start === other.start && span.end === other.end;
	});
}

function freezeHiddenLines(
	tui: ViewportTuiInternals,
	lines: string[],
	spans: HiddenComponent[] | undefined,
	previousFrame: FrameEvidence | undefined,
	frame?: MainScreenFrame,
): number | undefined {
	const { previousLines, previousViewportTop, previousHeight, previousWidth, terminal } = tui;
	if (!Array.isArray(previousLines) || previousLines.length !== lines.length
		|| typeof previousViewportTop !== "number" || !Number.isFinite(previousViewportTop) || previousViewportTop <= 0
		|| previousHeight !== terminal?.rows || previousWidth !== terminal?.columns
		|| !spans || previousFrame?.baseline !== previousLines || !sameHiddenComponents(previousFrame.spans, spans)) return undefined;

	// 宿主关闭浮层后可能补做收缩清屏，重放的历史必须使用当前内容。
	if (frame && tui.maxLinesRendered !== undefined && lines.length < tui.maxLinesRendered
		&& !tui.hasOverlayEntries && tui.getClearOnShrink?.()) return undefined;

	const hiddenEnd = Math.min(lines.length, Math.trunc(previousViewportTop));
	for (let index = 0; index < hiddenEnd; index += 1) {
		if (frame ? isImageLine(previousLines[index]) || isImageLine(lines[index])
			|| isImageLine(tui.previousRawLines?.[index]) || isImageLine(frame.rawLines[index])
			: isKittyImageLine(previousLines[index]) || isKittyImageLine(lines[index])) return undefined;
	}
	// Only freeze rows hidden both from the real viewport and from the new
	// frame's cursor/overlay work. The legacy path has no pure-row boundary.
	const freezeEnd = Math.min(hiddenEnd, frame?.pureRows ?? hiddenEnd);
	if (frame) {
		// If an unfreezable hidden row forces a replay anyway, keep the whole
		// prepared frame canonical rather than replaying some stale rows.
		const unfreezableStart = spans.find((span) => span.end > freezeEnd)?.start ?? lines.length;
		for (let index = unfreezableStart; index < hiddenEnd; index += 1) {
			if (lines[index] !== previousLines[index]) return undefined;
		}
	}
	let firstFrozen: number | undefined;
	for (const span of spans) {
		if (span.end > freezeEnd) break;
		for (let index = span.start; index < span.end; index += 1) {
			if (lines[index] === previousLines[index]) continue;
			lines[index] = previousLines[index]!;
			firstFrozen ??= index;
		}
	}
	return firstFrozen;
}

function wrapPrepareFrame(original: PrepareFrame): PrepareFrame {
	const frames = new WeakMap<ViewportTuiInternals, FrameEvidence>();
	return function (this: ViewportTuiInternals, width, height) {
		const frame = original.call(this, width, height);
		if (!Array.isArray(frame?.lines) || !Array.isArray(frame.rawLines) || frame.lines === frame.rawLines
			|| frame.lines.length !== frame.rawLines.length || this.childLines?.joined !== frame.rawLines
			|| !Number.isSafeInteger(frame.pureRows) || frame.pureRows < 0 || frame.pureRows > frame.lines.length
			|| width !== this.terminal?.columns || height !== this.terminal?.rows) {
			frames.delete(this);
			return frame;
		}
		const spans = measuredComponents(this, frame.lines.length, width, renderedChildLayout);
		const firstFrozen = freezeHiddenLines(this, frame.lines, spans, frames.get(this), frame);
		// A frozen line no longer corresponds to its raw cache key. Shorten the
		// reusable prefix, never edit the shared Container render or its raw lines.
		if (firstFrozen !== undefined) frame.pureRows = firstFrozen;
		// This renderer commits the new array even on a no-change frame.
		if (spans) frames.set(this, { baseline: frame.lines, spans });
		else frames.delete(this);
		return frame;
	};
}

function prototypeMethodSlot<F>(target: object, method: string): MethodSlot<F> | undefined {
	const seen = new WeakSet<object>();
	let owner: object | null = Object.getPrototypeOf(target);
	for (let depth = 0; owner && depth < 32; depth += 1) {
		if (seen.has(owner)) return undefined;
		seen.add(owner);
		const descriptor = Object.getOwnPropertyDescriptor(owner, method);
		if (descriptor) {
			const original: F = descriptor.value;
			if (typeof original !== "function" || descriptor.writable !== true) return undefined;
			const prototype = owner;
			return {
				original,
				requiresDispatchProbe: true,
				current: () => Object.getOwnPropertyDescriptor(prototype, method)?.value,
				replace: (value) => Object.defineProperty(prototype, method, { ...descriptor, value }),
				restore: () => Object.defineProperty(prototype, method, descriptor),
			};
		}
		owner = Object.getPrototypeOf(owner);
	}
	return undefined;
}

function resolveMethodSlot<F>(target: object, method: string, read: () => F | undefined): MethodSlot<F> | undefined {
	const original = readStableReference(read);
	// Pi's dynamic TUI Proxy returns a fresh dispatch closure on every method
	// read, but exposes the current renderer's real prototype.
	if (typeof original !== "function") return prototypeMethodSlot(target, method);
	const descriptor = Object.getOwnPropertyDescriptor(target, method);
	if (descriptor && (!("value" in descriptor) || descriptor.value !== original)) return undefined;
	return {
		original,
		requiresDispatchProbe: false,
		current: read,
		replace: (value) => Object.defineProperty(target, method, descriptor
			? { ...descriptor, value }
			: { configurable: true, enumerable: false, writable: true, value }),
		restore: () => {
			if (descriptor) Object.defineProperty(target, method, descriptor);
			else Reflect.deleteProperty(target, method);
		},
	};
}

function exposesPrototypeSlot<F>(slot: MethodSlot<F>, read: () => unknown): boolean {
	// The real forwarding Proxy passes through non-functions unchanged. Prove
	// it reaches this exact slot without rendering or invoking a shadow method.
	if (slot.current() !== slot.original) return false;
	const probe = Symbol();
	try {
		slot.replace(probe);
		return read() === probe && slot.current() === probe;
	} finally {
		if (slot.current() === probe) slot.restore();
	}
}

function inactive(reason: string): ViewportStabilityPatch {
	return { active: false, reason, detach() {} };
}

function installHook<F extends ApplyLineResets | PrepareFrame>(
	slot: MethodSlot<F> | undefined,
	read: () => F | undefined,
	wrap: (original: F) => F,
	legacyDispatchProbe?: () => boolean,
): ViewportStabilityPatch {
	if (!slot) return inactive("no-slot");
	if (slot.requiresDispatchProbe && !exposesPrototypeSlot(slot, read)) return inactive("dispatch-probe");
	if (slot.current() !== slot.original) return inactive("install-failed");
	const existing = markerOf(slot.original);
	if (existing) return { active: true, detach: existing.retain() };

	const wrapped = wrap(slot.original);
	let references = 1;
	const release = (): void => {
		references -= 1;
		if (references === 0 && slot.current() === wrapped) slot.restore();
	};
	const retain = (): (() => void) => {
		references += 1;
		return once(release);
	};
	Object.defineProperty(wrapped, VIEWPORT_STABILITY_MARKER, {
		value: { retain } satisfies ViewportStabilityMarker,
	});
	let verified = false;
	try {
		slot.replace(wrapped);
		if (slot.current() !== wrapped) return inactive("install-failed");
		if (slot.requiresDispatchProbe && legacyDispatchProbe && !legacyDispatchProbe()) return inactive("dispatch-probe");
		verified = true;
		return { active: true, detach: once(release) };
	} finally {
		if (!verified && slot.current() === wrapped) slot.restore();
	}
}

/**
 * Preserves fully hidden components only while their instances and measured
 * positions stay unchanged. Boundary-spanning components, missing layout
 * evidence, structural changes, resize and images retain the native path.
 */
export function attachViewportStability(tui: TUI): ViewportStabilityPatch {
	try {
		if (tui.mode === "fullscreen") return inactive("fullscreen-mode");
		const internals: ViewportTuiInternals = tui;
		// Pi 1.12's main screen consumes prepareFrame directly; a successful
		// applyLineResets probe there would not hook any actual render.
		if ("prepareFrame" in internals || internals.prepareFrame !== undefined) {
			const read = () => internals.prepareFrame;
			return installHook(resolveMethodSlot(internals, "prepareFrame", read), read, wrapPrepareFrame);
		}

		let dispatches = 0;
		const frames = new WeakMap<ViewportTuiInternals, FrameEvidence>();
		const read = () => internals.applyLineResets;
		return installHook(resolveMethodSlot(internals, "applyLineResets", read), read, (original) => {
			return function (this: ViewportTuiInternals, lines) {
				dispatches += 1;
				const nextLines = original.call(this, lines);
				const spans = measuredComponents(this, nextLines.length, this.terminal?.columns ?? 0, (node) => node.mouseLayout);
				freezeHiddenLines(this, nextLines, spans, frames.get(this));
				if (spans) {
					// The legacy no-change path retains the old array.
					const previous = this.previousLines;
					const baseline = previous?.length === nextLines.length && nextLines.every((line, index) => line === previous[index])
						? previous : nextLines;
					frames.set(this, { baseline, spans });
				} else frames.delete(this);
				return nextLines;
			};
		}, () => {
			const before = dispatches;
			internals.applyLineResets?.([]);
			return dispatches === before + 1;
		});
	} catch {
		return inactive("attach-error");
	}
}
