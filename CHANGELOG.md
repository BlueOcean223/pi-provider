# Changelog

## [0.5.0] - 2026-12-12

### Added

- **Edit context window** on the provider page sets one configured model's `contextWindow`. It takes a whole token count or a decimal `K`/`M` suffix (`1000000`, `272K`, `1M`) and leaves `maxTokens` and pricing tiers as they are. If the model changed in `models.json` while the edit was open, nothing is written and the page asks you to reopen it ([#6](https://github.com/BlueOcean223/pi-provider/pull/6) by [@Banboosu](https://github.com/Banboosu))

### Changed

- New models now take the context window the server's model list reports even when pi's catalog knows the model, so a relay that serves a smaller or larger window than upstream is recorded as it is. The catalog's window and then 128k are the fallbacks. Other metadata still comes from the catalog first. The model checklist says when the context comes from the server and the rest from the catalog ([#5](https://github.com/BlueOcean223/pi-provider/issues/5), [#6](https://github.com/BlueOcean223/pi-provider/pull/6) by [@Banboosu](https://github.com/Banboosu))
- **Sync metadata from pi's catalog** no longer changes `contextWindow`, so windows reported by the server or edited by hand survive a sync. The other synced fields are unchanged ([#6](https://github.com/BlueOcean223/pi-provider/pull/6))

### Fixed

- Import and sync cap `maxTokens` at the model's context window, so a 32k endpoint no longer gets a 128k reply limit from the catalog ([#6](https://github.com/BlueOcean223/pi-provider/pull/6))

## [0.4.0] - 2026-11-30

### Added

- Protocol-tailored `Compat` presets and editing for all protocols (`openai-completions`, `openai-responses`, `anthropic-messages`, `google-generative-ai`, and proxied built-ins), covering newer pi 1.5–1.7 flags (`requiresNonNullAssistantContent`, `requiresToolsWithToolHistory`, `promptCacheKeyMode`, `supportsMaxOutputTokens`, `supportsMessageThreads`, `supportsStrictMode`).
- Compat error hints for rejected `max_output_tokens` and `prompt_cache_key` fields.

### Changed

- Removed the now no-op `supportsDeveloperRole: false` preset from `openai-completions` (the default for non-OpenAI endpoints since pi 1.6.0) while keeping it on `openai-responses`.
- Preserved `cost.imageOutput` (pi 1.7.0) when enriching and syncing model metadata.
- Treated `azure` and `radius` as low-priority multi-vendor catalogs when matching official model metadata.

### Fixed

- Updated TUI component `render()` signatures to `readonly string[]` for pi 1.6.0+ compatibility.
- Allowed `xhigh` (and `extra_high`) for Google Generative AI models in `reportedThinking()` now that pi 1.6.1 supports `xhigh` on Gemini 4 models.
- Surfaced `models.json` schema validation errors from `modelRegistry.getError()` after saving, and stripped leading UTF-8 BOMs when reading `models.json`.
- Reported unresolved stored `!command` credentials in `auth.json` accurately (pi 1.6.1) instead of describing them as active `/login` tokens.
- Captured fullscreen viewport input (`capturesViewportInput: true`), handled `tui.select.pageUp`/`pageDown`, and used pi's injected `KeybindingsManager` across custom panels.
- Models from the Magpie gateway that the official catalog does not know now take the image input (`modalities.input`), name (`display_name`), reply limit (`max_output_tokens`) and thinking levels (`reasoning`, `reasoning_levels`) its `/v1/models` reports, instead of text-only, a 16k reply limit and no thinking. pi offers only the thinking levels the model lists; turning thinking off sends `none` when the model lists it, and on Anthropic Messages the level is sent as an effort, so max is no longer asked as high ([#3](https://github.com/BlueOcean223/pi-provider/issues/3))
- Groq's `context_window` is read as the context window

## [0.3.0] - 2026-11-16

### Added

- Models the official catalog does not know now take the context window and input types that vLLM, SGLang and llama.cpp servers report, instead of a 128k text-only default. The model checklist says where each model's metadata comes from (based on [#1](https://github.com/BlueOcean223/pi-provider/pull/1) by [@DolbyDAX2](https://github.com/DolbyDAX2))

### Changed

- Removed the display name setting from the provider page and from the add flow's review page. pi shows a provider's name only in `/login` and `/logout`, and `/model` always shows the provider id. A `name` already in `models.json` is left as it is.

### Fixed

- A long note above the model checklist, such as the error body of a relay that rejects the model list request, no longer makes pi exit with `Rendered line exceeds terminal width`. Notes now wrap, stay indented under the title, and end with an ellipsis after three lines ([#2](https://github.com/BlueOcean223/pi-provider/pull/2) by [@Banboosu](https://github.com/Banboosu))

## [0.2.3] - 2026-10-14

### Fixed

- A dialog that is open while the theme changes now takes the new colours. Unfocused checklist labels use the terminal's default colour, so they stay readable when the theme does not match the terminal's background.

## [0.2.2] - 2026-10-04

Tagged in git only; not published to npm.

### Fixed

- Every panel now fits into the rows pi leaves it in fullscreen mode, where a taller panel was cut off at the bottom together with its key hints and the test verdict. Lists shorten or scroll with the cursor, and the test panel shows a window of checks with a line saying how many are above and below.

## [0.2.1] - 2026-09-23

### Fixed

- On a narrow terminal, a list row now shortens its detail text before the badge at its end, so the last test result stays visible.

## [0.2.0] - 2026-09-23

- `/provider` opens the provider list. Each provider has a page whose rows (base URL, protocol, API key, compat, models) are edited in place and saved immediately.
- The add flow asks for the base URL, key and protocol, lists the endpoint's models, and ends on a review page where every field can still be changed. Saving runs the test panel.
- Chat tests go through pi's model registry, so they use pi's own credentials, headers, compat flags and request shape.
- The test panel shows each model's latency. It can switch to a passing model, apply the compat flag a relay's error points at and test the failures again, and remove failing models.
- One model checklist per provider: configured models are checked, models new on the relay are marked, and delisted ones are flagged.
- Presets for Ollama, LM Studio and vLLM. `/provider <id>` opens that provider's page.
