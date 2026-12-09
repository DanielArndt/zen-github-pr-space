# AGENTS.md

Guidelines for coding agents working in `zen-github-pr-space`.

## Overview

A [Sine](https://github.com/CosmoCreeper/Sine) mod for Zen Browser that organizes GitHub Pull Requests into status-based `<zen-folder>` groups inside a target Zen Space.

- `theme.json` — Sine mod manifest (versioned by Release Please).
- `preferences.json` — Mod preferences schema.
- `chrome.css` — Tab/folder/badge styling loaded into `browser.xhtml`.
- `JS/zen-github-pr-space.uc.js` — Main browser userChrome script (pure classification/reconciliation logic + Zen Browser DOM/XUL integration).
- `tests/pr-space.test.mjs` — Node.js built-in test runner (`node:test`) unit tests for pure PR parsing, classification, and tab-sync planning.

## Verification Commands

Always run before finishing changes:

```bash
node --check JS/zen-github-pr-space.uc.js
node --check tests/pr-space.test.mjs
jq empty theme.json preferences.json release-please-config.json .release-please-manifest.json
node --test tests/pr-space.test.mjs
```

## Workflow & Conventions

- Never commit directly to `main`; work on a feature branch and open a squash-merged PR.
- PR titles must pass the `Validate PR Title` Conventional Commits check (`type(scope): lowercase subject without trailing period`).
- Keep `JS/zen-github-pr-space.uc.js` dependency-free (no external npm packages; pure browser JS + Node.js-testable helpers).
- Pin any GitHub Actions in `.github/workflows/` by full 40-character commit SHA with a `# vX.Y.Z` comment.
