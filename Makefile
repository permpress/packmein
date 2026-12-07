# One task entry point. CI runs these targets; `make ci` runs all of them locally.

.PHONY: help install check check-docs check-code fmt test test-static test-node test-bun todos doctor ci

help: ## List targets
	@grep -E '^[a-z-]+:.*##' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-12s %s\n", $$1, $$2}'

install: ## Install the pinned dependencies
	@echo "==> Install the pinned dependencies"
	pnpm install --frozen-lockfile

check: check-docs check-code ## Docs and code checks

check-docs: ## Todo board, doc index, and fact-check log checks (no network, no build)
	@echo "==> Check the todo board, the doc indexes and the fact log"
	node scripts/check-todos.mjs
	node scripts/check-doc-indexes.mjs
	node scripts/check-fact-log.mjs

check-code: ## Typecheck and build packages; lint, unused code, duplication, dependency and license checks
	@echo "==> Typecheck, build, lint, unused code, duplication, dependency and license checks"
	pnpm run check-code

fmt: ## Format and apply safe lint fixes
	pnpm run fmt

test: ## Script tests, then package tests on Node and on Bun
	@echo "==> Script tests"
	node --test scripts/test/*.test.mjs
	@echo "==> Package tests on Node"
	node --test "packages/*/test/**/*.test.ts"
	@echo "==> Package tests on Bun"
	bun test ./packages

# The number of Node test shards: the `shard` list of the `node` job in ci.yml must have as many
# entries (scripts/test/test-shard.test.mjs checks that).
NODE_SHARDS := 3

# The next three targets are the pieces of `test` that CI runs as separate jobs.
test-static: ## Script tests, the shard coverage check and the committed-scripts test (after a build)
	@echo "==> Script tests"
	node --test scripts/test/*.test.mjs
	@echo "==> Every package test file is in a shard or in this target"
	node scripts/test-shard.mjs --check $(NODE_SHARDS)
	@echo "==> Committed-scripts test"
	files=$$(node scripts/test-shard.mjs --static) && test -n "$$files" && node --test $$files

# `node --test` with no file runs every test, so the list is made first: when the script fails or
# prints nothing, the `&&` stops the recipe before node starts.
test-node: ## Package tests on Node, one of NODE_SHARDS shards: make test-node SHARD=2
	@test -n "$(SHARD)" || (echo "usage: make test-node SHARD=<number>" && exit 1)
	@echo "==> Package tests on Node, shard $(SHARD) of $(NODE_SHARDS)"
	files=$$(node scripts/test-shard.mjs $(SHARD)/$(NODE_SHARDS)) && test -n "$$files" && node --test $$files

test-bun: ## Package tests on Bun
	@echo "==> Package tests on Bun"
	bun test ./packages

todos: ## Print the todo board (derived, never committed)
	node scripts/check-todos.mjs --board

doctor: ## Check that required tools are installed at the pinned versions
	@command -v git >/dev/null || (echo "missing: git" && exit 1)
	@command -v gh  >/dev/null || (echo "missing: gh (GitHub CLI)" && exit 1)
	@command -v node >/dev/null || (echo "missing: node $$(cat .nvmrc) or later" && exit 1)
	@node scripts/check-toolchain.mjs

ci: install check test ## Everything CI runs
