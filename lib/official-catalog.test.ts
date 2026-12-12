import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { refreshModelEntries } from "./model-management.ts";
import { enrichModelEntry, matchOfficialModel } from "./official-catalog.ts";
import type { OfficialModelMeta } from "./official-catalog.ts";
import type { ModelEntry } from "./types.ts";

const opus46: OfficialModelMeta = {
	id: "claude-opus-4-6",
	provider: "anthropic",
	name: "Claude Opus 4.6",
	api: "anthropic-messages",
	reasoning: true,
	input: ["text", "image"],
	cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
	contextWindow: 1_000_000,
	maxTokens: 128_000,
	thinkingLevelMap: { max: "max" },
	compat: {
		forceAdaptiveThinking: true,
		supportsStrictTools: true,
		// gateway/session-routing flags must NOT be forwarded to relay entries
		sendSessionAffinityHeaders: true,
	},
};

describe("enrichModelEntry compat forwarding", () => {
	it("copies model-level anthropic compat flags onto relay entries", () => {
		const r = enrichModelEntry([opus46], "claude-opus-4-6", "anthropic-messages");
		assert.equal(r.status, "matched");
		assert.deepEqual(r.entry.compat, {
			forceAdaptiveThinking: true,
			supportsStrictTools: true,
		});
		assert.deepEqual(r.entry.thinkingLevelMap, { max: "max" });
	});

	it("excludes gateway/session-routing compat flags", () => {
		const r = enrichModelEntry([opus46], "claude-opus-4-6", "anthropic-messages");
		assert.ok(!("sendSessionAffinityHeaders" in (r.entry.compat ?? {})));
	});

	it("does not forward transport flags that default to true in pi-ai", () => {
		// A gateway-specific deficiency (e.g. copilot's lack of eager tool
		// streaming) must not leak onto an unrelated relay that supports it;
		// pi-ai's defaults (true) are the safe choice for conformant relays.
		const copilotStyle: OfficialModelMeta = {
			...opus46,
			compat: {
				forceAdaptiveThinking: true,
				supportsEagerToolInputStreaming: false,
				supportsLongCacheRetention: false,
				supportsCacheControlOnTools: false,
				supportsToolReferences: true,
			},
		};
		const r = enrichModelEntry([copilotStyle], "claude-opus-4-6", "anthropic-messages");
		assert.deepEqual(r.entry.compat, { forceAdaptiveThinking: true });
	});

	it("marks adaptive-thinking models in the detail hint", () => {
		const r = enrichModelEntry([opus46], "claude-opus-4-6", "anthropic-messages");
		assert.match(r.detail, /\(adaptive\)/);
	});

	it("does not copy compat for non-anthropic APIs", () => {
		const gpt: OfficialModelMeta = {
			id: "gpt-5",
			provider: "openai",
			api: "openai-responses",
			reasoning: true,
			compat: { supportsDeveloperRole: true },
		};
		const r = enrichModelEntry([gpt], "gpt-5", "openai-responses");
		assert.equal(r.status, "matched");
		assert.equal(r.entry.compat, undefined);
	});

	it("omits compat when the official entry has none", () => {
		const plain: OfficialModelMeta = {
			id: "claude-haiku-4-5",
			provider: "anthropic",
			api: "anthropic-messages",
			reasoning: true,
		};
		const r = enrichModelEntry([plain], "claude-haiku-4-5", "anthropic-messages");
		assert.equal(r.status, "matched");
		assert.equal(r.entry.compat, undefined);
	});

	it("omits compat when only routing flags are present", () => {
		const routingOnly: OfficialModelMeta = {
			id: "claude-opus-4-6",
			provider: "anthropic",
			api: "anthropic-messages",
			reasoning: true,
			compat: { sendSessionAffinityHeaders: true, openRouterRouting: { order: ["x"] } },
		};
		const r = enrichModelEntry([routingOnly], "claude-opus-4-6", "anthropic-messages");
		assert.equal(r.status, "matched");
		assert.equal(r.entry.compat, undefined);
	});
});

describe("enrichModelEntry server-reported metadata", () => {
	const reported = { contextWindow: 32_768, input: ["text", "image"] as Array<"text" | "image"> };

	it("replaces the defaults of a model the catalog doesn't know", () => {
		const r = enrichModelEntry([opus46], "qwen3-vl-8b", "openai-completions", undefined, reported);
		assert.equal(r.status, "default");
		assert.equal(r.entry.contextWindow, 32_768);
		assert.deepEqual(r.entry.input, ["text", "image"]);
		assert.equal(r.entry.maxTokens, 16_384);
		assert.equal(r.detail, "no official match · 33k from server");
	});

	it("keeps the defaults when the server reported nothing", () => {
		const r = enrichModelEntry([opus46], "qwen3-vl-8b", "openai-completions", undefined, {});
		assert.equal(r.entry.contextWindow, 128_000);
		assert.deepEqual(r.entry.input, ["text"]);
		assert.equal(r.detail, "no official match · defaults 128k");
		assert.equal(r.entry.maxTokens, 16_384);
		assert.equal(r.entry.reasoning, false);
		assert.equal(r.entry.thinkingLevelMap, undefined);
	});

	it("takes the reply limit and thinking levels the server reports", () => {
		const r = enrichModelEntry([opus46], "deepseek/deepseek-flash", "openai-completions", "DeepSeek Flash", {
			contextWindow: 1_048_576,
			maxTokens: 393_216,
			reasoning: true,
			reasoningLevels: ["none", "high", "max"],
		});
		assert.equal(r.status, "default");
		assert.equal(r.entry.name, "DeepSeek Flash");
		assert.equal(r.entry.maxTokens, 393_216);
		assert.equal(r.entry.reasoning, true);
		assert.deepEqual(r.entry.thinkingLevelMap, { off: "none", minimal: null, low: null, medium: null, high: "high", max: "max" });
		assert.equal(r.entry.compat, undefined);
	});

	it("maps the reported levels for the API the provider uses", () => {
		const reported = { reasoning: true as const, reasoningLevels: ["none", "high", "max"] };
		const anthropic = enrichModelEntry([opus46], "deepseek/deepseek-flash", "anthropic-messages", undefined, reported);
		assert.deepEqual(anthropic.entry.compat, { forceAdaptiveThinking: true });
		const google = enrichModelEntry([opus46], "deepseek/deepseek-flash", "google-generative-ai", undefined, reported);
		assert.deepEqual(google.entry.thinkingLevelMap, { minimal: null, low: null, medium: null, high: "high" });
	});

	it("ignores reported levels without reported reasoning", () => {
		const r = enrichModelEntry([opus46], "qwen3-8b", "openai-completions", undefined, { reasoningLevels: ["high"] });
		assert.equal(r.entry.reasoning, false);
		assert.equal(r.entry.thinkingLevelMap, undefined);
	});

	it("prefers a larger server context without moving the catalog's pricing threshold", () => {
		const cost = {
			input: 2, output: 10, cacheRead: 0.1, cacheWrite: 0,
			tiers: [{ inputTokensAbove: 272_000, input: 4, output: 15, cacheRead: 0.2, cacheWrite: 0 }],
		};
		const model = { id: "gpt-test", provider: "openai", contextWindow: 272_000, cost };
		const r = enrichModelEntry([model], model.id, "openai-responses", undefined, { contextWindow: 1_000_000 });
		assert.equal(r.entry.contextWindow, 1_000_000);
		assert.deepEqual(r.entry.cost, cost);
		assert.equal(enrichModelEntry([model], model.id).entry.contextWindow, 272_000);
	});

	it("keeps the imported window out of catalog sync while applying other fixes", () => {
		const catalog = [{ ...opus46, contextWindow: 272_000, compat: undefined }];
		const imported = enrichModelEntry(catalog, opus46.id, "anthropic-messages", undefined, { contextWindow: 1_000_000 });
		const updated = [{ ...opus46, contextWindow: 272_000 }];
		const sync = (id: string) => enrichModelEntry(updated, id, "anthropic-messages").entry;
		const result = refreshModelEntries([imported.entry], sync);
		assert.equal(result.models[0]!.contextWindow, 1_000_000);
		assert.equal(result.models[0]!.compat?.forceAdaptiveThinking, true);
		assert.deepEqual(result.changes.map((c) => c.field), ["compat"]);
	});

	it("caps output at a smaller endpoint window on import and subsequent sync", () => {
		const imported = enrichModelEntry([opus46], opus46.id, "anthropic-messages", undefined, { contextWindow: 32_000 });
		assert.equal(imported.entry.maxTokens, 32_000);
		const sync = (id: string) => enrichModelEntry([opus46], id, "anthropic-messages").entry;
		assert.deepEqual(refreshModelEntries([imported.entry], sync).changes, []);
		const edited = { ...imported.entry, contextWindow: 16_000 };
		const result = refreshModelEntries([edited], sync);
		assert.equal(result.models[0]!.maxTokens, 16_000);
		assert.equal(result.models[0]!.contextWindow, 16_000);
	});

	it("prefers a smaller server context but keeps other metadata from a catalog match", () => {
		const r = enrichModelEntry([opus46], "claude-opus-4-6", "anthropic-messages", undefined, {
			contextWindow: 200_000,
			input: ["text"],
			maxTokens: 32_000,
			reasoning: true,
			reasoningLevels: ["high"],
		});
		assert.equal(r.status, "matched");
		assert.equal(r.entry.contextWindow, 200_000);
		assert.deepEqual(r.entry.input, ["text", "image"]);
		assert.equal(r.entry.maxTokens, 128_000);
		assert.deepEqual(r.entry.thinkingLevelMap, { max: "max" });
	});
});

describe("matchOfficialModel", () => {
	const opus45: OfficialModelMeta = {
		id: "claude-opus-4-5",
		provider: "anthropic",
		api: "anthropic-messages",
	};

	it("does not let a base id absorb a newer version suffix", () => {
		const sonnet4: OfficialModelMeta = {
			id: "claude-sonnet-4",
			provider: "anthropic",
			api: "anthropic-messages",
		};
		assert.equal(matchOfficialModel([sonnet4], "claude-sonnet-4-6"), undefined);
	});

	it("matches dot-version ids (claude-opus-4.6) to dashed official ids", () => {
		assert.equal(matchOfficialModel([opus46], "claude-opus-4.6")?.id, "claude-opus-4-6");
		assert.equal(
			matchOfficialModel([opus46], "anthropic/claude-opus-4.6")?.id,
			"claude-opus-4-6",
		);
	});

	it("matches bedrock-style dotted ids with region prefixes and version suffixes", () => {
		assert.equal(
			matchOfficialModel([opus46], "anthropic.claude-opus-4-6")?.id,
			"claude-opus-4-6",
		);
		assert.equal(
			matchOfficialModel([opus46], "us.anthropic.claude-opus-4-6-v1:0")?.id,
			"claude-opus-4-6",
		);
		assert.equal(
			matchOfficialModel([opus46], "global.anthropic.claude-opus-4-6")?.id,
			"claude-opus-4-6",
		);
		assert.equal(
			matchOfficialModel([opus46], "anthropic.claude-opus-4-6-v1")?.id,
			"claude-opus-4-6",
		);
	});

	it("matches dated snapshot suffixes to their base model", () => {
		assert.equal(
			matchOfficialModel([opus46], "claude-opus-4-6-20260101")?.id,
			"claude-opus-4-6",
		);
		assert.equal(
			matchOfficialModel([opus45, opus46], "claude-opus-4-5-20251101")?.id,
			"claude-opus-4-5",
		);
		assert.equal(
			matchOfficialModel([opus45, opus46], "us.anthropic.claude-opus-4-5-20251101-v1:0")?.id,
			"claude-opus-4-5",
		);
	});

	it("ranks azure and radius below first-party catalogs", () => {
		// Neutral model id not covered by guessFamily, so LOW_PRIORITY_PROVIDERS
		// alone decides the winner even when the aggregator has richer metadata
		// and a matching preferredApi.
		const firstParty: OfficialModelMeta = {
			id: "acme-pro-1",
			provider: "acme",
			api: "openai-responses",
		};
		const azure: OfficialModelMeta = {
			id: "acme-pro-1",
			provider: "azure",
			api: "openai-completions",
			reasoning: true,
			thinkingLevelMap: { high: "high" },
			contextWindow: 200_000,
		};
		const radius: OfficialModelMeta = {
			id: "acme-pro-1",
			provider: "radius",
			api: "pi-messages",
			reasoning: true,
			thinkingLevelMap: { high: "high" },
			contextWindow: 200_000,
		};

		assert.equal(matchOfficialModel([azure, firstParty], "acme-pro-1", "openai-completions")?.provider, "acme");
		assert.equal(matchOfficialModel([radius, firstParty], "acme-pro-1", "openai-completions")?.provider, "acme");
		// Multi-vendor models on Radius also yield to their first-party catalog.
		const radiusOpus: OfficialModelMeta = { ...opus46, provider: "radius", api: "pi-messages" };
		assert.equal(matchOfficialModel([radiusOpus, opus46], "claude-opus-4-6")?.provider, "anthropic");
	});
});

describe("cost.imageOutput preservation", () => {
	const withImageCost: OfficialModelMeta = {
		id: "gemini-3-pro-image",
		provider: "google",
		api: "google-generative-ai",
		cost: { input: 2, output: 12, cacheRead: 0.2, cacheWrite: 0, imageOutput: 120 },
	};

	it("copies cost.imageOutput from official metadata when present", () => {
		const r = enrichModelEntry([withImageCost], "gemini-3-pro-image", "google-generative-ai");
		assert.equal(r.status, "matched");
		assert.deepEqual(r.entry.cost, {
			input: 2,
			output: 12,
			cacheRead: 0.2,
			cacheWrite: 0,
			imageOutput: 120,
		});

		const zeroImageCost: OfficialModelMeta = {
			...withImageCost,
			cost: { input: 2, output: 12, cacheRead: 0.2, cacheWrite: 0, imageOutput: 0 },
		};
		assert.equal(enrichModelEntry([zeroImageCost], "gemini-3-pro-image").entry.cost?.imageOutput, 0);
	});

	it("preserves user-set cost.imageOutput during refresh when the catalog omits it", () => {
		const existing: ModelEntry[] = [
			{
				id: "claude-opus-4-6",
				name: "Claude Opus 4.6",
				reasoning: true,
				input: ["text", "image"],
				contextWindow: 1_000_000,
				maxTokens: 128_000,
				cost: { input: 10, output: 25, cacheRead: 0.5, cacheWrite: 6.25, imageOutput: 40 },
				thinkingLevelMap: { max: "max" },
				compat: { forceAdaptiveThinking: true, supportsStrictTools: true },
			},
		];
		const enrich = (id: string, name?: string) => {
			const r = enrichModelEntry([opus46], id, "anthropic-messages", name);
			return r.status === "matched" ? r.entry : undefined;
		};

		const refreshed = refreshModelEntries(existing, enrich);
		assert.deepEqual(refreshed.models[0]!.cost, {
			input: 5,
			output: 25,
			cacheRead: 0.5,
			cacheWrite: 6.25,
			imageOutput: 40,
		});
		// Re-running once synced produces no spurious diff from the preserved imageOutput.
		assert.deepEqual(refreshModelEntries(refreshed.models, enrich).changes, []);
	});

	it("updates cost.imageOutput during refresh when the official catalog provides one", () => {
		const existing: ModelEntry[] = [
			{
				id: "gemini-3-pro-image",
				cost: { input: 2, output: 12, cacheRead: 0.2, cacheWrite: 0, imageOutput: 40 },
			},
		];
		const enrich = (id: string, name?: string) => {
			const r = enrichModelEntry([withImageCost], id, "google-generative-ai", name);
			return r.status === "matched" ? r.entry : undefined;
		};

		const refreshed = refreshModelEntries(existing, enrich);
		assert.equal(refreshed.models[0]!.cost?.imageOutput, 120);
	});
});
