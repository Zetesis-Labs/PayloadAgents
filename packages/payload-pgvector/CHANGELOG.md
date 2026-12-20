# Changelog

## [0.1.7](https://github.com/Zetesis-Labs/PayloadAgents/compare/payload-pgvector-v0.1.6...payload-pgvector-v0.1.7) (2026-12-20)


### Bug Fixes

* **payload-pgvector:** reject invalid embedding response indices ([65c8216](https://github.com/Zetesis-Labs/PayloadAgents/commit/65c82165e6861f8f1dc37f40de3fee1bd461ce56))

## [0.1.6](https://github.com/Zetesis-Labs/PayloadAgents/compare/payload-pgvector-v0.1.5...payload-pgvector-v0.1.6) (2026-12-19)


### Features

* **payload-pgvector:** count fragments and distinct works by topic ([cfaf83a](https://github.com/Zetesis-Labs/PayloadAgents/commit/cfaf83ac7598535988ddace00798ba83b3932914))


### Bug Fixes

* **payload-pgvector:** report unreachable, slow and non-JSON embedding providers as embedding failures ([a343526](https://github.com/Zetesis-Labs/PayloadAgents/commit/a343526806a3a604737693d5cd223042b9d94871))

## [0.1.5](https://github.com/Zetesis-Labs/PayloadAgents/compare/payload-pgvector-v0.1.4...payload-pgvector-v0.1.5) (2026-12-09)


### Bug Fixes

* **payload-pgvector:** embed in batches under the per-request limits ([#147](https://github.com/Zetesis-Labs/PayloadAgents/issues/147)) ([eecf08a](https://github.com/Zetesis-Labs/PayloadAgents/commit/eecf08a441a68573c38b762c4d8bcad113d8f4a3))

## [0.1.4](https://github.com/Zetesis-Labs/PayloadAgents/compare/payload-pgvector-v0.1.3...payload-pgvector-v0.1.4) (2026-07-06)


### Features

* pgvector adapter + thin MCP server (A/B vs Typesense) ([#116](https://github.com/Zetesis-Labs/PayloadAgents/issues/116)) ([e66d963](https://github.com/Zetesis-Labs/PayloadAgents/commit/e66d9630ee2bb6d44951dd27092b83ecad46e031))
* updated payload to version 3.85.2 ([0293c78](https://github.com/Zetesis-Labs/PayloadAgents/commit/0293c78f8e07dcc07e0b6f450960a30cf93dfce0))


### Bug Fixes

* **payload-pgvector:** add missing repository field ([5bbcdbb](https://github.com/Zetesis-Labs/PayloadAgents/commit/5bbcdbb000635eb4a3bd8f252b6f3b09292b2960))
* **security:** timing-safe internal-secret compare + LlamaParse upload limits ([77ac5c6](https://github.com/Zetesis-Labs/PayloadAgents/commit/77ac5c6954abb196b25f3cb3ef0fe120fa32ca28))

## [0.1.3](https://github.com/Zetesis-Labs/PayloadAgents/compare/payload-pgvector-v0.1.2...payload-pgvector-v0.1.3) (2026-07-06)


### Features

* pgvector adapter + thin MCP server (A/B vs Typesense) ([#116](https://github.com/Zetesis-Labs/PayloadAgents/issues/116)) ([e66d963](https://github.com/Zetesis-Labs/PayloadAgents/commit/e66d9630ee2bb6d44951dd27092b83ecad46e031))
* updated payload to version 3.85.2 ([0293c78](https://github.com/Zetesis-Labs/PayloadAgents/commit/0293c78f8e07dcc07e0b6f450960a30cf93dfce0))


### Bug Fixes

* **security:** timing-safe internal-secret compare + LlamaParse upload limits ([77ac5c6](https://github.com/Zetesis-Labs/PayloadAgents/commit/77ac5c6954abb196b25f3cb3ef0fe120fa32ca28))

## [0.1.2](https://github.com/Zetesis-Labs/PayloadAgents/compare/payload-pgvector-v0.1.1...payload-pgvector-v0.1.2) (2026-07-06)


### Features

* pgvector adapter + thin MCP server (A/B vs Typesense) ([#116](https://github.com/Zetesis-Labs/PayloadAgents/issues/116)) ([e66d963](https://github.com/Zetesis-Labs/PayloadAgents/commit/e66d9630ee2bb6d44951dd27092b83ecad46e031))
* updated payload to version 3.85.2 ([0293c78](https://github.com/Zetesis-Labs/PayloadAgents/commit/0293c78f8e07dcc07e0b6f450960a30cf93dfce0))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @zetesis/payload-indexer bumped to 0.5.0

## [0.1.1](https://github.com/Zetesis-Labs/PayloadAgents/compare/payload-pgvector-v0.1.0...payload-pgvector-v0.1.1) (2026-07-06)


### Features

* updated payload to version 3.85.2 ([0293c78](https://github.com/Zetesis-Labs/PayloadAgents/commit/0293c78f8e07dcc07e0b6f450960a30cf93dfce0))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @zetesis/payload-indexer bumped to 0.4.3

## 0.1.0 (2026-06-24)


### Features

* pgvector adapter + thin MCP server (A/B vs Typesense) ([#116](https://github.com/Zetesis-Labs/PayloadAgents/issues/116)) ([e66d963](https://github.com/Zetesis-Labs/PayloadAgents/commit/e66d9630ee2bb6d44951dd27092b83ecad46e031))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @zetesis/payload-indexer bumped to 0.4.2
