# @zetesis/agent-ui

## [0.1.9](https://github.com/Zetesis-Labs/PayloadAgents/compare/agent-ui-v0.1.8...agent-ui-v0.1.9) (2026-12-21)


### Features

* **agent-ui:** ask for the usage bar of the agent that is open ([078d9a1](https://github.com/Zetesis-Labs/PayloadAgents/commit/078d9a1e5bfc4958765383c477949e00c7b8e25f))

## [0.1.8](https://github.com/Zetesis-Labs/PayloadAgents/compare/agent-ui-v0.1.7...agent-ui-v0.1.8) (2026-12-19)


### Features

* **agent-ui:** one status line for the answer in progress ([6b86e42](https://github.com/Zetesis-Labs/PayloadAgents/commit/6b86e42404c85f7e7510e67bcc643099752cd2b7))
* **agent-ui:** recall earlier questions and keep a refused message ([2d9acc3](https://github.com/Zetesis-Labs/PayloadAgents/commit/2d9acc3b8b6f49afba366a1aba683d4781b31577))
* **agent-ui:** show only the current tool call and fold the rest ([372a42b](https://github.com/Zetesis-Labs/PayloadAgents/commit/372a42bc48e02837fe97aae40f05c0bf47a8d335))
* **agent-ui:** show what a running tool call is searching for ([01d9694](https://github.com/Zetesis-Labs/PayloadAgents/commit/01d96945cf065529b3a1cb090dc9e13cc831fd3c))
* **agent-ui:** show what each answer cost under it ([c6a0037](https://github.com/Zetesis-Labs/PayloadAgents/commit/c6a00374805091b4080e57e98ad0ff84621dc9f8))


### Bug Fixes

* **agent-ui:** declare the libraries react-ag-ui expects its host to provide ([656d06d](https://github.com/Zetesis-Labs/PayloadAgents/commit/656d06d9ec896cd243350b10e0bd429e89bedb7d))
* **agent-ui:** load the recent conversation without remounting the chat ([f43249f](https://github.com/Zetesis-Labs/PayloadAgents/commit/f43249f73b3b46d21ebfb33dc650a6f87b181e24))
* **agent-ui:** show one bubble per answer again ([fa41bc1](https://github.com/Zetesis-Labs/PayloadAgents/commit/fa41bc16ed40406413848310ac5b75e4be92388a))
* **agent-ui:** update assistant-ui to 0.15 so the composer recovers from a lost compositionend ([7de5687](https://github.com/Zetesis-Labs/PayloadAgents/commit/7de568751a3629221eb996db11e4b585ad8e68f3))

## [0.1.7](https://github.com/Zetesis-Labs/PayloadAgents/compare/agent-ui-v0.1.6...agent-ui-v0.1.7) (2026-12-06)


### Bug Fixes

* **agent-ui:** say the assistant could not answer instead of an empty answer ([058e19d](https://github.com/Zetesis-Labs/PayloadAgents/commit/058e19d0cdf323a1856952fcef7c010ae49a2883))

## [0.1.6](https://github.com/Zetesis-Labs/PayloadAgents/compare/agent-ui-v0.1.5...agent-ui-v0.1.6) (2026-12-06)


### Features

* **payload-agents-core:** optional run quota claimed before each chat run ([#144](https://github.com/Zetesis-Labs/PayloadAgents/issues/144)) ([3371ae5](https://github.com/Zetesis-Labs/PayloadAgents/commit/3371ae5e27ea2c38e711a3f526a5c0ca6797344b))

## [0.1.5](https://github.com/Zetesis-Labs/PayloadAgents/compare/agent-ui-v0.1.4...agent-ui-v0.1.5) (2026-06-18)


### Bug Fixes

* **agent-ui:** show limit reset time only for quota errors ([9d59936](https://github.com/Zetesis-Labs/PayloadAgents/commit/9d59936757701f4399b42eb452ca251294b59aaa))

## [0.1.4](https://github.com/Zetesis-Labs/PayloadAgents/compare/agent-ui-v0.1.3...agent-ui-v0.1.4) (2026-05-17)


### Bug Fixes

* **security:** timing-safe internal-secret compare + LlamaParse upload limits ([77ac5c6](https://github.com/Zetesis-Labs/PayloadAgents/commit/77ac5c6954abb196b25f3cb3ef0fe120fa32ca28))

## [0.1.3](https://github.com/Zetesis-Labs/PayloadAgents/compare/agent-ui-v0.1.2...agent-ui-v0.1.3) (2026-05-09)


### Features

* replace chat-agent with AG-UI based @zetesis/agent-ui ([#64](https://github.com/Zetesis-Labs/PayloadAgents/issues/64)) ([adf5acd](https://github.com/Zetesis-Labs/PayloadAgents/commit/adf5acd9cf110bf0339389c215be2075bbf69e5e))


### Bug Fixes

* **agent-ui:** floating chat panel polish + extract chat-wrapper hooks ([a96d6a3](https://github.com/Zetesis-Labs/PayloadAgents/commit/a96d6a3c0f991f2c9e7b1487b7fa035d62470803))

## 0.1.2

### Patch Changes

- [`8396a55`](https://github.com/Zetesis-Labs/PayloadAgents/commit/8396a55ec848dac034bb797b52d43ddef573c649) - fix(agent-ui): floating chat panel polish + extract chat-wrapper hooks

  Floating wrapper polish:

  - FAB now visible on every viewport so users always have a way to (re)open the chat after closing it (previously `lg:hidden` hid it on desktop, leaving the chat unreachable once closed).
  - Drops the brittle `isFirstMount` / `shouldAnimate` / `setTimeout(500)` dance that broke under React StrictMode dev double-mount and left the panel invisible (or briefly visible then gone).
  - Panel `motion.div` `initial` / `animate` / `exit` now share the same property keys so `opacity` actually animates 0 → 1 (the panel was rendering invisible because `animate` was missing the visibility props).
  - Header gets `relative z-10` so its `backdrop-blur` stacking context lifts the agent-selector dropdown above the chat thread (was clipped behind the AgentThread DOM).
  - First open auto-restores the user's most recent active session for the agent that `useChatAgents` already pre-selects.

  Hook extraction (internal, no public API change):

  - `useAutoloadRecentThread` — restores the most recent active conversation matching the selected agent on first open, with a `markAttempted` escape hatch for explicit "+ new chat" actions.
  - `useChatThread` — owns `loadedThread` + `threadKey`, composes the autoload hook, exposes `loadConversation` and `startNewThread`.
  - `usePanelState` — open / maximized / historyOpen state with named handlers (`openPanel`, `closePanel`, `toggleMaximized`, `toggleHistory`, `closeHistory`).
  - `useChatAgents` now returns `recentSessions` so consumers can derive without a duplicate SWR call.

## 0.1.1

### Patch Changes

- [#64](https://github.com/Zetesis-Labs/PayloadAgents/pull/64) [`adf5acd`](https://github.com/Zetesis-Labs/PayloadAgents/commit/adf5acd9cf110bf0339389c215be2075bbf69e5e) Thanks [@Fiser12](https://github.com/Fiser12)! - feat: replace `@zetesis/chat-agent` with `@zetesis/agent-ui` (AG-UI based)

  The chat surface is now built on top of the AG-UI protocol with assistant-ui:

  - New package `@zetesis/agent-ui` exposes `AgentChatProvider`, `AgentThread`, `AgentThreadList` and helper components (`MarkdownText`, `Sources`, `ToolCalls`, `TokenUsageBar`, `LimitAlert`).
  - The runtime endpoint `POST /agents/{slug}/runs` is replaced by an AG-UI compliant `POST /agents/{slug}/agui` (multi-agent dispatcher around Agno's built-in `agno.os.interfaces.agui`). `agno-agent-builder` now depends on `ag-ui-protocol`.
  - `payload-agents-core`'s `/chat` endpoint accepts a vanilla `RunAgentInput` body (portal-specific routing rides inside `forwardedProps.agentSlug`) and passes AG-UI events through unchanged. `translateAgnoStream` is removed; `passthroughAguiStream` replaces it.
  - `selectedDocuments` is removed end-to-end (BFF schema, RAG search handler, RAG query builder, plugin types, dashboard read-only thread).
  - `payload-agents-metrics` swaps the legacy `Thread` runtime in its session side panel for a static read-only renderer using `MarkdownText`/`Sources`/`ToolCalls` from the new package.

  The legacy `@zetesis/chat-agent` package is deleted.
