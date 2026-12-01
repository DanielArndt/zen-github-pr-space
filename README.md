# Zen GitHub PR Space

A [Sine](https://github.com/CosmoCreeper/Sine) mod for **Zen Browser** that turns a chosen Zen Space (default: `Code`) into an auto-organized GitHub Pull Request workspace.

## Features

- **Status-Based `<zen-folder>` Groups:** Automatically maintains collapsible pinned folders in your target Zen Space:
  - `⚠️ Action Required` (Changes Requested, CI Failed, Conflicts, Unresolved Comments, Unsigned Commits)
  - `💬 Needs My Review` (Review Requested, Awaiting Re-review, optional Team Review)
  - `✓ Ready to Merge` (Approved and passing required checks)
  - `⚙️ Pending Checks` (Running checks or awaiting workflow approval)
  - `⏳ Waiting on Review` (Passing checks, awaiting approval)
  - `📝 Draft PRs` (Drafts with sub-reasons)
- **Repository & Reason Badges:** Each PR tab displays a repository + PR number pill (`owner/repo #123`) alongside color-coded reason pills below the tab title.
- **Hybrid Tab Lifecycle:**
  - Tracked PRs are synced as unloaded lazy tabs inside the pinned status folders at the top of the space (minimal memory until clicked).
  - Opening or already having an ad-hoc tab on a tracked PR (including `/files`, `/commits`, etc.) adopts it into the right status folder instead of creating a duplicate.
  - Non-PR tabs and untracked browsing tabs below the separator stay untouched (untracked PR tabs in the space still get a repository `#number` badge).
  - Closed/merged PR tabs are cleaned up automatically unless currently selected.
- **Zero-Config GitHub Auth via `gh` CLI:** Reads your existing GitHub token from `gh auth token` (with an optional fallback Personal Access Token in the modal if `gh` is not installed).
- **Quick Controls:** Press `Alt+Shift+P` or use the tab/folder context menu (**GitHub PR Space**) to sync immediately or inspect status.

## Installation (via Sine)

> **Prerequisite:** [Sine](https://github.com/CosmoCreeper/Sine) must be installed in your Zen Browser profile, with `sine.allow-unsafe-js` enabled in **Settings → Sine Mods**.

1. Symlink or copy this repository into `<profile>/chrome/sine-mods/zen-github-pr-space`.
2. Register it in `<profile>/chrome/sine-mods/mods.json` (or install from GitHub in **Settings → Sine Mods**).
3. Restart Zen Browser.

## Development & Tests

Run the pure classification and reconciler tests with Node.js:

```bash
node --test tests/pr-space.test.mjs
```
