# Contributing

Thank you for contributing to **Zen GitHub PR Space**!

## Pull Requests & Conventional Commits

This repository uses linear history with **squash merges** onto `main` and automated versioning via **Release Please**.

- **PR titles must follow [Conventional Commits](https://www.conventionalcommits.org/):**
  - Format: `type(scope): subject` or `type: subject` (optional `!` before `:` for breaking changes).
  - Allowed types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
  - The subject must start with a lowercase letter, fit on a single line, and must not end with a period.
  - Examples:
    - `feat(badges): show draft indicator on PR tabs`
    - `fix: prevent duplicate tab creation on space switch`
    - `docs: update Sine installation steps`

## Local Checks

Run syntax checks, JSON validation, and the unit test suite before opening a PR:

```bash
node --check JS/zen-github-pr-space.uc.js
node --check tests/pr-space.test.mjs
jq empty theme.json preferences.json release-please-config.json .release-please-manifest.json
node --test tests/pr-space.test.mjs
```
