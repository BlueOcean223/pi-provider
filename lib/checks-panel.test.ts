import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { initTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, type TUI, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import { type ChecksPanelOutcome, ChecksPanel, type CheckResult, type PanelCheck } from "./checks-panel.ts";
import { HOST_ROWS } from "./fit.ts";

// DynamicBorder and keyHint() read pi's global theme; the panel's own colouring
// goes through the injected theme, so a pass-through stub keeps the rendered
// output assertable.
initTheme();
const stubTheme = {
	fg: (_color: string, text: string) => text,
	bold: (text: string) => text,
} as unknown as Theme;
const stubTui = { requestRender() {}, terminal: { rows: 40, columns: 100 } } as unknown as TUI;

interface Controllable {
	check: PanelCheck;
	settle: (result: CheckResult) => void;
}

/** A check that stays in flight until settle() is called. */
function controllable(label: string, started: string[]): Controllable {
	let settle!: (result: CheckResult) => void;
	const check: PanelCheck = {
		label,
		run: () => {
			started.push(label);
			return new Promise<CheckResult>((resolve) => {
				settle = resolve;
			});
		},
	};
	return { check, settle: (result) => settle(result) };
}

/** Let the panel's .then() callbacks (and the pump they trigger) run. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe("ChecksPanel concurrency", () => {
	it("runs every check at once by default", () => {
		const started: string[] = [];
		const checks = ["a", "b", "c"].map((label) => controllable(label, started));
		const panel = new ChecksPanel(
			stubTui,
			stubTheme,
			{ title: "t", checks: checks.map((c) => c.check) },
			() => {},
		);

		assert.deepEqual(started, ["a", "b", "c"]);
		panel.dispose();
	});

	it("holds checks in a queue until a slot frees up", async () => {
		const started: string[] = [];
		const checks = ["a", "b", "c", "d"].map((label) => controllable(label, started));
		const panel = new ChecksPanel(
			stubTui,
			stubTheme,
			{ title: "t", checks: checks.map((c) => c.check), concurrency: 2 },
			() => {},
		);

		assert.deepEqual(started, ["a", "b"]);
		const queued = panel.render(80).join("\n");
		assert.ok(queued.includes("c — queued"), queued);
		assert.ok(queued.includes("d — queued"), queued);
		assert.ok(queued.includes("0/4 done"), queued);

		checks[0]!.settle({ ok: true, detail: "fine" });
		await flush();
		assert.deepEqual(started, ["a", "b", "c"]);

		checks[1]!.settle({ ok: false, detail: "broken" });
		checks[2]!.settle({ ok: true, detail: "fine" });
		await flush();
		assert.deepEqual(started, ["a", "b", "c", "d"]);

		checks[3]!.settle({ ok: true, detail: "fine" });
		await flush();

		const out = panel.render(80).join("\n");
		assert.ok(out.includes("✓ a — fine"), out);
		assert.ok(out.includes("✗ b — broken"), out);
		assert.ok(out.includes("✗ 1 of 4 check(s) failed"), out);
		assert.ok(!out.includes("queued"), out);
		panel.dispose();
	});

	it("does not start queued checks after the panel is closed", async () => {
		const started: string[] = [];
		const checks = ["a", "b", "c"].map((label) => controllable(label, started));
		let finished = 0;
		const panel = new ChecksPanel(
			stubTui,
			stubTheme,
			{ title: "t", checks: checks.map((c) => c.check), concurrency: 1 },
			() => finished++,
		);

		assert.deepEqual(started, ["a"]);
		panel.handleInput("\x1b"); // Esc closes the panel and aborts the run
		assert.equal(finished, 1);

		// A request that was already in flight can still land afterwards; it must
		// not pull the rest of the queue in behind it.
		checks[0]!.settle({ ok: true, detail: "late" });
		await flush();
		assert.deepEqual(started, ["a"]);
		panel.dispose();
	});

	it("does not start queued checks after the panel is disposed", async () => {
		const started: string[] = [];
		const checks = ["a", "b", "c"].map((label) => controllable(label, started));
		const panel = new ChecksPanel(
			stubTui,
			stubTheme,
			{ title: "t", checks: checks.map((c) => c.check), concurrency: 1 },
			() => {},
		);

		assert.deepEqual(started, ["a"]);
		panel.dispose();

		// Disposing aborts an in-flight request. If that request settles after
		// teardown, it must not use its newly-freed slot to start queued work.
		checks[0]!.settle({ ok: true, detail: "late" });
		await flush();
		assert.deepEqual(started, ["a"]);
	});

	it("fails the row (and frees the slot) when a check throws", async () => {
		const started: string[] = [];
		const next = controllable("next", started);
		const panel = new ChecksPanel(
			stubTui,
			stubTheme,
			{
				title: "t",
				checks: [
					{
						label: "throws",
						run: () => {
							throw new Error("boom");
						},
					},
					next.check,
				],
				concurrency: 1,
			},
			() => {},
		);

		await flush();
		assert.deepEqual(started, ["next"]);
		assert.ok(panel.render(80).join("\n").includes("✗ throws — boom"));
		panel.dispose();
	});

	it("skipped checks never occupy a slot", () => {
		const started: string[] = [];
		const runnable = controllable("runs", started);
		const panel = new ChecksPanel(
			stubTui,
			stubTheme,
			{
				title: "t",
				checks: [{ label: "skipped", skipReason: "no api" }, runnable.check],
				concurrency: 1,
			},
			() => {},
		);

		assert.deepEqual(started, ["runs"]);
		const out = panel.render(80).join("\n");
		assert.ok(out.includes("− skipped — skipped: no api"), out);
		assert.ok(!out.includes("0/1 done"), out); // single check: no progress counter
		panel.dispose();
	});
});

describe("ChecksPanel decisions after a run", () => {
	const ok = (id: string): PanelCheck => ({ id, label: id, run: async () => ({ ok: true, detail: "fine" }) });
	const bad = (id: string): PanelCheck => ({ id, label: id, run: async () => ({ ok: false, detail: "broken", hint: "try x" }) });

	it("puts a cursor on passing rows and picks one with Enter", async () => {
		const outcomes: ChecksPanelOutcome[] = [];
		const panel = new ChecksPanel(
			stubTui,
			stubTheme,
			{ title: "t", checks: [ok("a"), bad("b"), ok("c")], pickLabel: "use model" },
			(o) => outcomes.push(o),
		);
		await flush();
		const out = panel.render(100).join("\n");
		assert.ok(out.includes("→ ✓ a — fine"), out);
		assert.ok(out.includes("↳ try x"), out);
		assert.ok(out.includes("use model"), out);
		panel.handleInput("\x1b[B"); // skips the failed row
		panel.handleInput("\r");
		assert.equal(outcomes[0]?.kind, "picked");
		assert.equal(outcomes[0]?.kind === "picked" && outcomes[0].id, "c");
		assert.deepEqual(outcomes[0]?.summary.failed, ["b"]);
		assert.deepEqual(outcomes[0]?.summary.passed, ["a", "c"]);
	});

	it("offers actions only when available and reports latency", async () => {
		// biome-ignore lint/suspicious/noControlCharactersInRegex: key hints use pi's global theme colours
		const plain = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");
		const outcomes: ChecksPanelOutcome[] = [];
		const panel = new ChecksPanel(
			stubTui,
			stubTheme,
			{
				title: "t",
				checks: [ok("a"), bad("b")],
				actions: [
					{ key: "x", label: (s) => `remove ${s.failed.length} failing`, available: (s) => s.failed.length > 0 },
					{ key: "z", label: "never", available: () => false },
				],
			},
			(o) => outcomes.push(o),
		);
		await flush();
		const out = plain(panel.render(100).join("\n"));
		assert.ok(out.includes("x remove 1 failing"), out);
		assert.ok(!out.includes("never"), out);
		assert.match(out, /✓ a — fine · \d+ms/);
		panel.handleInput("z");
		assert.equal(outcomes.length, 0);
		panel.handleInput("x");
		const first = outcomes[0] as ChecksPanelOutcome | undefined;
		assert.equal(first?.kind === "action" && first.key, "x");
	});

	it("reports an unfinished summary when closed mid-run", () => {
		const outcomes: ChecksPanelOutcome[] = [];
		const panel = new ChecksPanel(
			stubTui,
			stubTheme,
			{ title: "t", checks: [{ id: "a", label: "a", run: () => new Promise(() => {}) }] },
			(o) => outcomes.push(o),
		);
		panel.handleInput("\x1b");
		assert.equal(outcomes[0]?.kind, "closed");
		assert.equal(outcomes[0]?.summary.finished, false);
		panel.dispose();
	});
});

/** Fullscreen Pi cuts a panel taller than its dock from the bottom: the verdict and hints. */
describe("ChecksPanel on a short terminal", () => {
	const ROWS = 30;
	const tui = { requestRender() {}, terminal: { rows: ROWS, columns: 100 } } as unknown as TUI;
	const UP = "\x1b[A";
	const PAGE_UP = "\x1b[5~";
	const PAGE_DOWN = "\x1b[6~";
	// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI escapes
	const plain = (lines: readonly string[]) => lines.join("\n").replace(/\x1b\[[0-9;]*m/g, "");
	const models = (failing: number[]): PanelCheck[] =>
		Array.from({ length: 30 }, (_, i) => ({
			id: `m${i}`,
			label: `Chat test (m${i})`,
			run: async (): Promise<CheckResult> =>
				failing.includes(i) ? { ok: false, detail: "HTTP 400", hint: "try compat" } : { ok: true, detail: "hi" },
		}));

	it("keeps the verdict and the key hints on screen", async () => {
		const panel = new ChecksPanel(tui, stubTheme, { title: "t", checks: models([27]) }, () => {});
		await flush();
		const lines = panel.render(100);
		assert.ok(lines.length <= ROWS - HOST_ROWS, `${lines.length} lines on ${ROWS} rows`);
		const out = plain(lines);
		assert.ok(out.includes("1 of 30 check(s) failed"));
		assert.ok(out.includes("run again"));
		panel.dispose();
	});

	it("shows the first failure, then lets ↑↓ move the list", async () => {
		const panel = new ChecksPanel(tui, stubTheme, { title: "t", checks: models([27]) }, () => {});
		await flush();
		assert.ok(plain(panel.render(100)).includes("✗ Chat test (m27)"));
		for (let i = 0; i < 30; i++) panel.handleInput(UP);
		const out = plain(panel.render(100));
		assert.ok(out.includes("Chat test (m0)"));
		assert.ok(!out.includes("(m27)"));
		panel.dispose();
	});

	it("keeps the row being picked in view", async () => {
		const panel = new ChecksPanel(tui, stubTheme, { title: "t", checks: models([]), pickLabel: "use model" }, () => {});
		await flush();
		assert.equal(panel.capturesViewportInput, true);
		panel.handleInput(UP); // wraps from the first row to the last
		const lines = plain(panel.render(100)).split("\n");
		assert.ok(lines.length <= ROWS - HOST_ROWS, `${lines.length} lines on ${ROWS} rows`);
		assert.ok(lines.some((line) => line.includes("→") && line.includes("(m29)")));
		panel.dispose();
	});

	it("pages through checks with PageUp / PageDown and honours injected keybindings", async () => {
		const customKb = new KeybindingsManager(TUI_KEYBINDINGS, { "tui.select.cancel": "ctrl+q" });
		const outcomes: ChecksPanelOutcome[] = [];
		const panel = new ChecksPanel(
			tui,
			stubTheme,
			{ title: "t", checks: models([]), pickLabel: "use model" },
			(o) => outcomes.push(o),
			customKb,
		);
		await flush();
		panel.render(100);
		panel.handleInput(PAGE_DOWN);
		const afterDown = plain(panel.render(100));
		assert.ok(!afterDown.includes("→ ✓ Chat test (m0)"), afterDown);
		panel.handleInput(PAGE_UP);
		assert.ok(plain(panel.render(100)).includes("→ ✓ Chat test (m0)"));
		panel.handleInput("\x11"); // Ctrl+Q cancels via injected keybindings
		assert.equal(outcomes[0]?.kind, "closed");
		panel.dispose();
	});
});
