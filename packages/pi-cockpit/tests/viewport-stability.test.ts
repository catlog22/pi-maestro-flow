import assert from "node:assert/strict";
import test from "node:test";
import { Container, CURSOR_MARKER, TuiAltScreen, TuiMainScreen, deleteKittyImage, type Component, type Terminal, type TUI } from "@earendil-works/pi-tui";
import { TuiBase } from "@earendil-works/pi-tui/dist/tui.js";
import { attachViewportStability } from "../src/viewport-stability.ts";
import { createDynamicTuiReference, createSwitchingDynamicTuiReference } from "./dynamic-tui-reference.ts";
import { TerminalEmulator } from "./terminal-emulator.ts";

class FakeTerminal implements Terminal {
	columns = 40;
	rows = 3;
	kittyProtocolActive = false;
	writes: string[] = [];
	private screen?: TerminalEmulator;
	observeScreen(): TerminalEmulator {
		this.screen = new TerminalEmulator(this.columns, this.rows);
		return this.screen;
	}
	start(): void {}
	stop(): void {}
	async drainInput(): Promise<void> {}
	write(data: string): void {
		this.writes.push(data);
		this.screen?.write(data);
	}
	moveBy(): void {}
	hideCursor(): void {}
	showCursor(): void {}
	clearLine(): void {}
	clearFromCursor(): void {}
	clearScreen(): void {}
	setTitle(): void {}
	setProgress(): void {}
	setProgramStatus(): void {}
}

// Exercise the old hook and measured layout against the legacy commit rule:
// an unchanged frame leaves the existing diff baseline array in place.
class LegacyRenderer extends TuiBase {
	readonly mode = "regular";
	previousLines: string[] = [];
	previousViewportTop = 0;
	previousHeight = 0;
	previousWidth = 0;
	mouseLayout?: { width: number; children: Array<{ component: Component; height: number }> };
	lines = ["zero", "one", "two", "three", "four"];

	constructor() {
		super(new FakeTerminal());
		for (let index = 0; index < this.lines.length; index += 1) {
			this.addChild({ render: () => [this.lines[index]!], invalidate() {} });
		}
	}

	override applyLineResets(lines: string[]): string[] {
		return super.applyLineResets(lines);
	}

	protected override doRender(): void {
		const { columns, rows } = this.terminal;
		const rawLines = this.render(columns);
		this.mouseLayout = { width: columns, children: this.children.map((component) => ({ component, height: 1 })) };
		const next = this.applyLineResets([...rawLines]);
		if (next.length !== this.previousLines.length || next.some((line, index) => line !== this.previousLines[index])) {
			this.previousLines = next;
		}
		this.previousViewportTop = Math.max(0, next.length - rows);
		this.previousHeight = rows;
		this.previousWidth = columns;
	}
}

function methodOwner(target: object, method: string): object {
	let owner: object | null = Object.getPrototypeOf(target);
	while (owner && !Object.hasOwn(owner, method)) owner = Object.getPrototypeOf(owner);
	assert.ok(owner, `${method} must exist on the renderer prototype chain`);
	return owner;
}

function renderHarness(initialLines: string[], opaque = false) {
	const terminal = new FakeTerminal();
	const tui = new TuiMainScreen(terminal);
	let lines = [...initialLines];
	const mount = (): void => {
		tui.clear();
		if (opaque) {
			tui.addChild({ render: () => [...lines], invalidate() {} });
		} else {
			// Fixed slots are independent components; opaque streams can reflow
			// rows within a single component even when their total height matches.
			for (let index = 0; index < lines.length; index += 1) {
				tui.addChild({ render: () => [lines[index]!], invalidate() {} });
			}
		}
	};
	mount();
	return {
		terminal,
		tui,
		state: () => tui.captureRenderState(),
		setLines(next: string[]) {
			const heightChanged = lines.length !== next.length;
			lines = [...next];
			if (heightChanged && !opaque) mount();
		},
		render() { tui.renderNow(); },
	};
}

const ANSI_ESCAPE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\))/g;

function plainLines(lines: readonly string[]): string[] {
	return lines.map((line) => line.replace(ANSI_ESCAPE, ""));
}

test("equal-height hidden Agent Bar changes stay frozen without replaying scrollback", () => {
	const h = renderHarness(["▸ @main  @builder · teammate •2", "one", "two", "three", "four"]);
	const screen = h.terminal.observeScreen();
	const patch = attachViewportStability(h.tui);
	assert.equal(patch.active, true);

	h.render();
	assert.equal(h.tui.fullRedraws, 1);
	assert.equal(h.state().previousViewportTop, 2);
	assert.ok(h.terminal.writes.some((value) => value.includes("▸ @main  @builder · teammate •2\x1b[0m")));
	h.terminal.writes.length = 0;

	h.setLines(["▸ @main  @builder · read path=src •3", "one", "two", "three", "four"]);
	h.render();
	assert.equal(h.tui.fullRedraws, 1, "hidden Agent activity must not clear and replay scrollback");
	assert.equal(h.terminal.writes.some((value) => value.includes("\x1b[3J")), false);
	assert.equal(h.terminal.writes.some((value) => value.includes("read path=src")), false);
	assert.deepEqual(screen.scrollback, ["▸ @main  @builder · teammate •2", "one"]);
	assert.deepEqual(screen.visibleText(), ["two", "three", "four"]);
	assert.deepEqual(h.state().previousLines, [...screen.scrollback, ...screen.visibleText()], "the diff baseline must match terminal scrollback");
});

test("a hidden Agent Bar change does not block a visible differential update", () => {
	const h = renderHarness(["▸ @main  @builder · teammate •2", "one", "two", "three", "four"]);
	const screen = h.terminal.observeScreen();
	attachViewportStability(h.tui);
	h.render();
	h.terminal.writes.length = 0;

	h.setLines(["▸ @main  @builder · read path=src •3", "one", "two", "three", "FOUR"]);
	h.render();
	assert.equal(h.tui.fullRedraws, 1);
	assert.equal(h.terminal.writes.some((value) => value.includes("\x1b[3J")), false);
	assert.equal(h.terminal.writes.some((value) => value.includes("read path=src")), false);
	assert.ok(h.terminal.writes.some((value) => value.includes("FOUR\x1b[0m")));
	assert.deepEqual(screen.scrollback, ["▸ @main  @builder · teammate •2", "one"]);
	assert.deepEqual(screen.visibleText(), ["two", "three", "FOUR"]);
	assert.deepEqual(h.state().previousLines, [...screen.scrollback, ...screen.visibleText()]);
});

test("same-height rows crossing the viewport boundary retain the native canonical redraw", () => {
	const initial = ["agent one", "agent two", "todo", "editor", "footer"];
	const shifted = ["agent new", "agent one", "agent two", "editor", "footer"];
	const h = renderHarness(initial, true);
	attachViewportStability(h.tui);
	h.render();
	assert.equal(h.state().previousViewportTop, 2);
	h.terminal.writes.length = 0;

	h.setLines(shifted);
	h.render();
	assert.equal(h.tui.fullRedraws, 2, "a stable row crossing into the viewport requires canonical reflow");
	assert.equal(h.terminal.writes.some((value) => value.includes("\x1b[3J")), true);
	assert.deepEqual(plainLines(h.state().previousLines), shifted);
});

test("mutable rows interleaved across the viewport boundary retain the native canonical redraw", () => {
	const initial = ["history", "Todo 1/2", "@main · 9s", "editor", "footer"];
	const interleaved = ["history", "@main · 10s", "Todo 2/2", "editor", "footer"];
	const h = renderHarness(initial, true);
	attachViewportStability(h.tui);
	h.render();
	assert.equal(h.state().previousViewportTop, 2);
	h.terminal.writes.length = 0;

	h.setLines(interleaved);
	h.render();
	assert.equal(h.tui.fullRedraws, 2, "an ambiguous boundary change must not combine old and new rows");
	assert.equal(h.terminal.writes.some((value) => value.includes("\x1b[3J")), true);
	assert.deepEqual(plainLines(h.state().previousLines), interleaved);
});

test("a boundary redraw replays canonical text even when a separate hidden component also changes", (t) => {
	const h = renderHarness([]);
	let lines = ["history old", "agent A running 1s", "todo", "editor", "footer"];
	h.tui.addChild({ render: () => [lines[0]!], invalidate() {} });
	h.tui.addChild({ render: () => lines.slice(1), invalidate() {} });
	const screen = h.terminal.observeScreen();
	const patch = attachViewportStability(h.tui);
	t.after(patch.detach);
	assert.equal(patch.active, true);
	h.render();

	lines = ["history new", "new heading", "agent A running 2s", "editor", "footer"];
	h.render();
	assert.equal(h.tui.fullRedraws, 2);
	assert.deepEqual([...screen.scrollback, ...screen.visibleText()], lines);
});

test("an opaque boundary component cannot freeze a row that moves and changes text", () => {
	const h = renderHarness(["history", "agent A running 1s", "todo", "editor", "footer"], true);
	const patch = attachViewportStability(h.tui);
	h.render();
	const next = ["history", "new heading", "agent A running 2s", "editor", "footer"];
	h.setLines(next);
	h.render();
	assert.deepEqual(plainLines(h.state().previousLines), next);
	assert.equal(h.tui.fullRedraws, 2);
	patch.detach();
});

test("equal total height does not hide compensated component height changes", () => {
	const h = renderHarness([]);
	let upper = ["agent A running 1s"];
	let lower = ["todo", "editor", "footer"];
	const container = new Container();
	container.addChild({ render: () => [...upper], invalidate() {} });
	container.addChild({ render: () => [...lower], invalidate() {} });
	h.tui.addChild({ render: () => ["history"], invalidate() {} });
	h.tui.addChild(container);
	const patch = attachViewportStability(h.tui);
	h.render();
	upper = ["new heading", "agent A running 2s"];
	lower = ["editor", "footer"];
	h.render();
	assert.deepEqual(plainLines(h.state().previousLines), ["history", ...upper, ...lower]);
	assert.equal(h.tui.fullRedraws, 2);
	patch.detach();
});

test("replaced hidden components retain native redraw even at identical positions", () => {
	const h = renderHarness(["history", "old agent", "todo", "editor", "footer"]);
	const screen = h.terminal.observeScreen();
	const patch = attachViewportStability(h.tui);
	h.render();
	h.setLines(["history", "new agent", "todo", "editor", "footer"]);
	h.render();
	assert.equal(h.tui.fullRedraws, 1);
	assert.equal(h.state().previousLines[1], "old agent");
	assert.equal(h.tui.render(h.terminal.columns)[1], "new agent", "freezing must not mutate the Container's raw cache");

	// The replacement produces the exact same raw row as the frozen frame;
	// it must not reuse that frame's stale terminal text.
	h.tui.children[1] = { render: () => ["new agent"], invalidate() {} };
	h.render();
	assert.equal(plainLines(h.state().previousLines)[1], "new agent");
	assert.equal(h.tui.fullRedraws, 2);
	assert.deepEqual(screen.scrollback, ["history", "new agent"]);
	patch.detach();
});

test("a render wrapper without canonical layout evidence retains native redraw", () => {
	const h = renderHarness(["history", "old agent", "todo", "editor", "footer"]);
	const render = h.tui.render;
	h.tui.render = (width) => render.call(h.tui, width);
	const patch = attachViewportStability(h.tui);
	h.render();
	h.setLines(["history", "new agent", "todo", "editor", "footer"]);
	h.render();
	assert.equal(plainLines(h.state().previousLines)[1], "new agent");
	assert.equal(h.tui.fullRedraws, 2);
	patch.detach();
});

test("unchanged native frames keep layout evidence for subsequent hidden-only updates", () => {
	const h = renderHarness(["history", "old agent", "todo", "editor", "footer"]);
	const nested = new Container();
	for (const child of h.tui.children.splice(0, 2)) nested.addChild(child);
	h.tui.children.unshift(nested);
	const patch = attachViewportStability(h.tui);
	h.render();
	for (let tick = 0; tick < 4; tick += 1) {
		h.setLines(["history", `agent tick ${tick}`, "todo", "editor", "footer"]);
		h.render();
	}
	assert.equal(h.tui.fullRedraws, 1);
	assert.equal(plainLines(h.state().previousLines)[1], "old agent");
	patch.detach();
});

test("changes at the first visible line remain live", () => {
	const h = renderHarness(["zero", "one", "two", "three", "four"]);
	attachViewportStability(h.tui);
	h.render();
	h.terminal.writes.length = 0;

	h.setLines(["ZERO", "ONE", "TWO", "three", "four"]);
	h.render();
	assert.equal(h.tui.fullRedraws, 1);
	assert.equal(h.terminal.writes.some((value) => value.includes("\x1b[3J")), false);
	assert.ok(h.terminal.writes.some((value) => value.includes("TWO\x1b[0m")));
	assert.equal(h.state().previousLines[0], "zero");
	assert.equal(h.state().previousLines[1], "one");
	assert.equal(h.state().previousLines[2], "TWO");
});

test("a Kitty image at the first visible line does not block hidden scrollback preservation", () => {
	const image = "\x1b_Ga=T,f=100,r=1,i=1;image\x1b\\";
	const h = renderHarness(["zero", "one", image, "three", "four"]);
	attachViewportStability(h.tui);
	h.render();
	assert.equal(h.state().previousViewportTop, 2);
	h.terminal.writes.length = 0;

	h.setLines(["ZERO", "ONE", image, "three", "four"]);
	h.render();
	assert.equal(h.tui.fullRedraws, 1);
	assert.equal(h.terminal.writes.some((value) => value.includes("\x1b[3J")), false);
	assert.equal(h.state().previousLines[0], "zero");
	assert.equal(h.state().previousLines[1], "one");
	assert.equal(h.terminal.writes.some((value) => value.includes(image)), false);
	assert.equal(h.state().previousLines[2], image);
});

test("content height changes retain pi-tui full redraw behavior", () => {
	const h = renderHarness(["zero", "one", "two", "three", "four"]);
	attachViewportStability(h.tui);
	h.render();
	h.terminal.writes.length = 0;

	h.setLines(["ZERO", "one", "two", "three", "four", "five"]);
	h.render();
	assert.equal(h.tui.fullRedraws, 2);
	assert.equal(h.terminal.writes.some((value) => value.includes("\x1b[3J")), true);
	assert.equal(h.state().previousLines[0], "ZERO");
});

test("content shrink retains pi-tui full redraw behavior", () => {
	const h = renderHarness(["zero", "one", "two", "three", "four", "five"]);
	attachViewportStability(h.tui);
	h.render();
	h.terminal.writes.length = 0;

	h.setLines(["ZERO", "one", "two", "three", "four"]);
	h.render();
	assert.equal(h.tui.fullRedraws, 2);
	assert.equal(h.terminal.writes.some((value) => value.includes("\x1b[3J")), true);
	assert.equal(h.state().previousLines[0], "ZERO");
	assert.equal(h.state().previousLines.length, 5);
});

test("clearOnShrink replays current hidden rows when an overlay closes after a shrink", (t) => {
	const h = renderHarness(["old", "one", "two", "three", "four", "five"]);
	const screen = h.terminal.observeScreen();
	h.tui.setClearOnShrink(true);
	const patch = attachViewportStability(h.tui);
	t.after(patch.detach);
	h.render();
	const handle = h.tui.showOverlay({ render: () => ["menu"], invalidate() {} }, { anchor: "bottom-center" });
	h.setLines(["old", "one", "two", "three", "four"]);
	h.render();
	assert.equal(h.state().maxLinesRendered, 6);
	const redraws = h.tui.fullRedraws;
	handle.hide();
	const current = ["new", "one", "two", "three", "four"];
	h.setLines(current);
	h.render();
	assert.equal(h.tui.fullRedraws, redraws + 1);
	assert.deepEqual([...screen.scrollback, ...screen.visibleText()], current);
});

test("terminal height changes retain the native canonical redraw", () => {
	const h = renderHarness(["zero", "one", "two", "three", "four"]);
	attachViewportStability(h.tui);
	h.render();
	assert.equal(h.state().previousHeight, 3);
	h.terminal.writes.length = 0;

	h.setLines(["ZERO", "ONE", "two", "three", "four"]);
	h.render();
	assert.equal(h.tui.fullRedraws, 1);
	assert.equal(h.state().previousLines[1], "one");
	h.terminal.writes.length = 0;

	h.terminal.rows = 4;
	h.render();
	assert.equal(h.tui.fullRedraws, 2);
	assert.ok(h.terminal.writes.some((value) => value.includes("ONE\x1b[0m")));
	assert.equal(h.terminal.writes.some((value) => value.includes("\x1b[3J")), true);
	assert.equal(h.state().previousLines[0], "ZERO");
	assert.equal(h.state().previousLines[1], "ONE");
});

test("terminal width changes in either direction retain the native canonical redraw", () => {
	for (const [initialWidth, nextWidth] of [[40, 50], [50, 40]]) {
		const h = renderHarness(["zero", "one", "two", "three", "four"]);
		h.terminal.columns = initialWidth;
		attachViewportStability(h.tui);
		h.render();
		assert.equal(h.state().previousWidth, initialWidth);
		h.terminal.writes.length = 0;

		h.terminal.columns = nextWidth;
		h.setLines(["ZERO", "ONE", "two", "three", "four"]);
		h.render();
		assert.equal(h.tui.fullRedraws, 2, `${initialWidth} -> ${nextWidth} must use a full redraw`);
		assert.equal(h.terminal.writes.some((value) => value.includes("\x1b[3J")), true);
		assert.equal(h.state().previousLines[0], "ZERO");
		assert.equal(h.state().previousLines[1], "ONE");
	}
});

test("capturing overlays repaint visible rows without replaying hidden main-screen churn", () => {
	const h = renderHarness(["history old", "one", "two", "three", "four"]);
	attachViewportStability(h.tui);
	let overlayText = "overlay old";
	const handle = h.tui.showOverlay({
		render: () => [overlayText],
		invalidate: () => undefined,
	}, { row: 0, col: 0, width: 20 });
	h.tui.renderNow();
	assert.equal(h.state().previousViewportTop, 2);
	h.terminal.writes.length = 0;

	h.setLines(["history NEW", "ONE", "two", "three", "four"]);
	overlayText = "overlay NEW";
	h.tui.renderNow();
	assert.equal(h.tui.fullRedraws, 1);
	assert.equal(h.terminal.writes.some((value) => value.includes("\x1b[3J")), false);
	assert.equal(h.terminal.writes.some((value) => value.includes("overlay NEW")), true);
	assert.equal(h.state().previousLines[0], "history old");
	assert.equal(h.state().previousLines[1], "one");

	handle.hide();
	h.tui.renderNow();
});

test("cursor positioning stays live while hidden content remains immutable", () => {
	const h = renderHarness(["history old", "one", "two", "three", `four${CURSOR_MARKER}`]);
	const screen = h.terminal.observeScreen();
	attachViewportStability(h.tui);
	h.render();
	assert.equal(h.state().hardwareCursorRow, 4);
	assert.equal(screen.cursorRow, 2);
	h.terminal.writes.length = 0;

	h.setLines(["history NEW", "ONE", "two", `three${CURSOR_MARKER}`, "four"]);
	h.render();
	assert.equal(h.tui.fullRedraws, 1);
	assert.equal(h.terminal.writes.some((value) => value.includes("\x1b[3J")), false);
	assert.equal(h.terminal.writes.some((value) => value.includes("\x1b[1A")), true);
	assert.equal(h.terminal.writes.some((value) => value.includes(CURSOR_MARKER)), false);
	assert.equal(h.state().hardwareCursorRow, 3);
	assert.equal(h.state().previousLines[0], "history old");
	assert.equal(screen.cursorRow, 1);
	assert.equal(screen.cursorCol, 5);
});

test("hidden Kitty image controls stay in the native redraw path", () => {
	const oldImage = "\x1b_Ga=T,f=100,r=2,i=1;old\x1b\\";
	const newImage = "\x1b_Ga=T,f=100,r=2,i=1;new\x1b\\";
	const h = renderHarness([oldImage, "one", "two", "three", "four"]);
	attachViewportStability(h.tui);
	h.render();
	h.terminal.writes.length = 0;

	h.setLines([newImage, "ONE", "two", "three", "four"]);
	h.render();
	assert.equal(h.tui.fullRedraws, 2);
	assert.equal(h.terminal.writes.some((value) => value.includes("\x1b[3J")), true);
	assert.ok(h.terminal.writes.some((value) => value.includes(deleteKittyImage(1))));
	assert.ok(h.terminal.writes.some((value) => value.includes(newImage)));
	assert.equal(h.state().previousLines[0], newImage);
	assert.equal(h.state().previousLines[1], "ONE");
});

test("native fullscreen misses are not cached by a dynamic TUI reference", (t) => {
	const fullscreen = new TuiAltScreen(new FakeTerminal());
	const regular = renderHarness(["zero", "one", "two", "three", "four"]);
	let current: TUI = fullscreen;
	const reference = createSwitchingDynamicTuiReference(() => current);
	assert.equal(attachViewportStability(reference).active, false);

	current = regular.tui;
	const patch = attachViewportStability(reference);
	t.after(patch.detach);
	assert.equal(patch.active, true);
	regular.render();
	regular.terminal.writes.length = 0;
	regular.setLines(["ZERO", "ONE", "two", "three", "four"]);
	regular.render();
	assert.equal(regular.tui.fullRedraws, 1);
	assert.equal(regular.terminal.writes.some((value) => value.includes("\x1b[3J")), false);
	patch.detach();
});

const hookHosts = [
	{ name: "main screen", make: () => new TuiMainScreen(new FakeTerminal()), method: "prepareFrame" },
	{ name: "legacy", make: () => new LegacyRenderer(), method: "applyLineResets" },
];

for (const { name, make, method } of hookHosts) {
	test(`${name}: overlapping attachments retain the hook until the last detach`, (t) => {
		const tui = make();
		const original = Reflect.get(tui, method);
		const first = attachViewportStability(tui);
		t.after(first.detach);
		const wrapped = Reflect.get(tui, method);
		const second = attachViewportStability(tui);
		t.after(second.detach);
		assert.ok(first.active && second.active);
		assert.notEqual(wrapped, original);

		first.detach();
		first.detach();
		assert.equal(Reflect.get(tui, method), wrapped);
		second.detach();
		second.detach();
		assert.equal(Reflect.get(tui, method), original);
	});

	test(`${name}: detach restores the exact prior hook and preserves later replacements`, (t) => {
		const tui = make();
		const original = Reflect.get(tui, method);
		assert.equal(Object.hasOwn(tui, method), false);
		const patch = attachViewportStability(tui);
		t.after(patch.detach);
		assert.equal(patch.active, true);
		assert.notEqual(Reflect.get(tui, method), original);
		assert.equal(Object.hasOwn(tui, method), true);
		patch.detach();
		assert.equal(Reflect.get(tui, method), original);
		assert.equal(Object.hasOwn(tui, method), false, "detach removes the temporary own method slot");

		const second = attachViewportStability(tui);
		t.after(second.detach);
		const replacement = () => { throw new Error("later owner"); };
		assert.equal(Reflect.set(tui, method, replacement), true);
		second.detach();
		assert.equal(Reflect.get(tui, method), replacement);
	});

	test(`${name}: detach restores an existing instance descriptor exactly`, (t) => {
		const tui = make();
		Object.defineProperty(tui, method, {
			configurable: true,
			enumerable: true,
			writable: true,
			value: Reflect.get(tui, method),
		});
		const before = Object.getOwnPropertyDescriptor(tui, method);
		const patch = attachViewportStability(tui);
		t.after(patch.detach);
		assert.equal(patch.active, true);
		patch.detach();
		assert.deepEqual(Object.getOwnPropertyDescriptor(tui, method), before);
	});

	test(`${name}: dynamic TUI prototype attachments stay installed until every owner detaches`, (t) => {
		const tui = make();
		const owner = methodOwner(tui, method);
		const original = Object.getOwnPropertyDescriptor(owner, method);
		const first = attachViewportStability(createDynamicTuiReference(tui));
		t.after(first.detach);
		const wrapped = Object.getOwnPropertyDescriptor(owner, method);
		const second = attachViewportStability(createDynamicTuiReference(tui));
		t.after(second.detach);
		assert.ok(first.active && second.active);
		assert.notDeepEqual(wrapped, original);

		first.detach();
		assert.deepEqual(Object.getOwnPropertyDescriptor(owner, method), wrapped);
		second.detach();
		assert.deepEqual(Object.getOwnPropertyDescriptor(owner, method), original);
	});

	test(`${name}: dynamic TUI probing fails closed for shadowed methods`, (t) => {
		const tui = make();
		const owner = methodOwner(tui, method);
		const original = Object.getOwnPropertyDescriptor(owner, method);
		let probes = 0;
		Object.defineProperty(tui, method, {
			configurable: true,
			writable: true,
			value: () => { probes += 1; },
		});
		const reference = createDynamicTuiReference(tui);
		assert.equal(attachViewportStability(reference).active, false);
		assert.deepEqual(Object.getOwnPropertyDescriptor(owner, method), original);

		const ownerPatch = attachViewportStability(createDynamicTuiReference(make()));
		t.after(ownerPatch.detach);
		assert.equal(ownerPatch.active, true);
		const wrapped = Object.getOwnPropertyDescriptor(owner, method);
		assert.equal(attachViewportStability(reference).active, false, "a shared hook is not reachable through an instance shadow");
		assert.deepEqual(Object.getOwnPropertyDescriptor(owner, method), wrapped);
		assert.equal(probes, 0, "attachment must not invoke an unknown shadow method");
	});
}

test("dynamic TUI references patch the stable renderer prototype without wrapping dispatch closures", (t) => {
	const h = renderHarness(["zero", "one", "two", "three", "four"]);
	const owner = methodOwner(h.tui, "prepareFrame");
	const original = Object.getOwnPropertyDescriptor(owner, "prepareFrame");
	const reference = createDynamicTuiReference(h.tui);
	assert.notEqual(Reflect.get(reference, "prepareFrame"), Reflect.get(reference, "prepareFrame"));
	let renders = 0;
	const first = h.tui.children[0]!;
	const renderFirst = first.render;
	first.render = (width) => {
		renders += 1;
		return renderFirst.call(first, width);
	};

	const patch = attachViewportStability(reference);
	t.after(patch.detach);
	assert.equal(patch.active, true);
	assert.notDeepEqual(Object.getOwnPropertyDescriptor(owner, "prepareFrame"), original);
	assert.equal(renders, 0, "probing prepareFrame must not render components");

	h.render();
	assert.equal(h.state().previousViewportTop, 2);
	h.terminal.writes.length = 0;
	h.setLines(["ZERO", "ONE", "two", "three", "four"]);
	h.render();
	assert.equal(renders, 2, "components render exactly once per frame");
	assert.equal(h.tui.fullRedraws, 1, "dynamic references preserve hidden scrollback without a full redraw");
	assert.equal(h.terminal.writes.some((value) => value.includes("\x1b[3J")), false);
	assert.deepEqual(h.state().previousLines.slice(0, 2), ["zero", "one"]);

	patch.detach();
	assert.deepEqual(Object.getOwnPropertyDescriptor(owner, "prepareFrame"), original);
});

test("legacy dynamic TUI references freeze hidden rows across no-change commits", (t) => {
	const tui = new LegacyRenderer();
	const owner = methodOwner(tui, "applyLineResets");
	const original = Object.getOwnPropertyDescriptor(owner, "applyLineResets");
	const patch = attachViewportStability(createDynamicTuiReference(tui));
	t.after(patch.detach);
	assert.equal(patch.active, true);
	assert.notDeepEqual(Object.getOwnPropertyDescriptor(owner, "applyLineResets"), original);
	tui.renderNow();
	const baseline = tui.previousLines;
	for (const text of ["ONE", "one again"]) {
		tui.lines[1] = text;
		tui.renderNow();
		assert.equal(tui.previousLines, baseline);
		assert.ok(tui.previousLines[1]?.startsWith("one\x1b[0m"));
	}
	patch.detach();
	assert.deepEqual(Object.getOwnPropertyDescriptor(owner, "applyLineResets"), original);
	tui.renderNow();
	assert.ok(tui.previousLines[1]?.startsWith("one again\x1b[0m"));
});

test("dynamic TUI probing fails closed for throwing or cyclic methods", () => {
	const throwing = new Proxy(new LegacyRenderer(), {
		get() { throw new Error("blocked"); },
		getPrototypeOf() { throw new Error("blocked"); },
	});
	assert.equal(attachViewportStability(throwing).active, false);

	const cyclic: TUI = new Proxy(new LegacyRenderer(), {
		get(target, property) {
			return property === "applyLineResets" ? () => undefined : Reflect.get(target, property);
		},
		getPrototypeOf() { return cyclic; },
	});
	assert.equal(attachViewportStability(cyclic).active, false);
});

test("dynamic TUI references preserve hidden scrollback when the renderer instance changes", (t) => {
	const first = renderHarness(["zero", "one", "two", "three", "four"]);
	const second = renderHarness(["zero", "one", "two", "three", "four"]);
	let current = first.tui;
	const reference = createSwitchingDynamicTuiReference(() => current);
	const patch = attachViewportStability(reference);
	t.after(patch.detach);
	assert.equal(patch.active, true);

	current = second.tui;
	second.render();
	second.terminal.writes.length = 0;
	second.setLines(["ZERO", "ONE", "two", "three", "four"]);
	second.render();
	assert.equal(second.tui.fullRedraws, 1);
	assert.equal(second.terminal.writes.some((value) => value.includes("\x1b[3J")), false);
	assert.equal(second.state().previousLines[0], "zero");
	assert.equal(second.state().previousLines[1], "one");

	patch.detach();
});
