# Plan: check that the songbook is built, and build it in GitHub Actions on request

> **Redesigned on 2026-12-13.** The first version of this plan committed the build from the validation
> workflow on every pull request (input `commit-build`). It was implemented and tested in
> `gaudiya-gitanjali-ua` pull request 37, then replaced by the design below. See "History".

## Goal

- A pull request with stale `json/` fails validation, with a comment that says so.
- The author can rebuild and commit `json/` without a local checkout: a second workflow, started by
  hand, does it.
- The validation workflow stays read-only. It never writes to the repo.

## What exists (checked 2026-12-12)

- `json/` is committed in every songbook. `songbook-build` deletes it and regenerates it from markdown.
- The reusable workflow `.github/workflows/songbook-validate.yml` runs `pnpm run build`, then validates.
- Before this change nothing checked that the committed `json/` matches the markdown.
- A build on GitHub gives the same bytes as a local build: in pull request 37 the run on a hand-made
  `build` commit found no difference.

## Decisions

| Question | Decision | Why |
|---|---|---|
| What happens when `json/` is stale? | The check fails and the workflow comments "Project Is Not Built" on the pull request. | A warning alone would let stale `json/` be merged by oversight. |
| Does a stale `json/` stop the other checks? | No. Every check runs, then the run fails once at the end. | One run shows all problems. The existing checks already work this way. |
| Can the check be turned off? | Yes, input `check-build`, default `true`. | Same as `check-lastmod`. |
| Who commits the build? | A separate reusable workflow, `songbook-build.yml`, started by hand in the songbook repo. | The bot commits only when asked. Authors do not get surprise commits on their branch. |
| Permissions | Validation: `contents: read`, `pull-requests: write`, declared in the reusable workflow as before. Build: `contents: write`. | Runs on pull requests keep a read-only token. Songbooks that only validate need no change in their `permissions`. |
| What does the build workflow commit? | `git add -A json`, nothing else, and only if validation passed and there is a difference. | `json/` is the only build output. `-A` records deleted files. Invalid output should not land on the branch. |
| Which branch? | The branch picked in "Run workflow". | That is the ref of a manual run. |
| Commit author and token | `github-actions[bot]`, message `build`, the default `GITHUB_TOKEN`. | No secret to set up. |

## Part 1. Parser

### `songbook-validate.yml`

1. Input `check-build`, boolean, default `true`.
2. Step "Check that the build is committed", right after `pnpm run build`:
   - `git status --porcelain -- json` is empty: pass.
   - Otherwise: write the number of files and the first 30 lines to `build-output.txt`, fail.
   - `continue-on-error: true`, like the other checks.
3. Step "Comment not built project on PR", with the content of `build-output.txt`.
4. The last step (`exit 1`) also looks at the new check.
5. The `commit-build` input, the `ref` of the checkout and the "Commit build" step of the first version
   are removed. The top-level `permissions` block is back.

### `songbook-build.yml` (new)

Trigger `workflow_call`, input `node-version`. Steps:

1. Fail if the run was not started on a branch.
2. Checkout, Node, pnpm, cache, `pnpm install`, `pnpm run build`.
3. `pnpm run test`. A failure stops the run, nothing is committed.
4. Commit: `git add -A json`; no difference means no commit; otherwise commit `build` as
   `github-actions[bot]` and push to the branch. The run summary names the commit.

### Docs

`README.md`, section "GitHub Actions": the build check and `check-build`, the manual build workflow,
the `git pull` note and the approval note.

### The bot commit and "awaiting approval"

Seen in pull request 37 (runs 183 and 185): a push made with `GITHUB_TOKEN` does start a `pull_request`
run, with `github-actions[bot]` as the actor, but GitHub holds it with the status "action required"
until someone with write access presses "Approve and run".

- After a manual build, the pull request therefore shows "awaiting approval". The approved run is the
  one that reports `json/` as built on the last commit.
- So the flow is: run the build workflow, then approve the validation run.
- This was seen for a push made from a `pull_request` run. For a push made from a manual run it is
  expected to be the same, and is one of the test cases.

## Part 2. Changes in `gaudiya-gitanjali-ua`

`.github/workflows/validate.yml` goes back to what it was before the first version:

```diff
-concurrency:
-  group: validate-${{ github.ref }}
-  cancel-in-progress: true
-
 jobs:
   validate:
     uses: scsm-ua/songbook-md-json-parser/.github/workflows/songbook-validate.yml@feature/lastmod
-    with:
-      commit-build: true

     permissions:
-      contents: write
+      contents: read
       pull-requests: write
```

New file `.github/workflows/build.yml`:

```yaml
name: Build Songbook

on:
  workflow_dispatch:

concurrency:
  group: build-${{ github.ref }}

jobs:
  build:
    uses: scsm-ua/songbook-md-json-parser/.github/workflows/songbook-build.yml@feature/lastmod

    permissions:
      contents: write
```

- `@feature/lastmod` is the ref used for testing. Before the merge to `main` it becomes the release tag
  in both files, together with the parser version in `package.json`.
- GitHub shows the "Run workflow" button only for a workflow file that is on the default branch. Until
  `build.yml` is on `main`, the workflow cannot be started from the Actions tab.
- The `concurrency` group makes two builds of the same branch run one after another.

## Part 3. Tests

On a pull request of `gaudiya-gitanjali-ua`, with both workflows pointing at the parser branch.

| Case | Expected |
|---|---|
| Markdown changed, `json/` not rebuilt | Run is red. Comment "Project Is Not Built" lists the files. No bot commit. |
| Stale `json/` and an outdated `lastmod` together | Two comments, one run, red. |
| Build workflow run on that branch | One `build` commit with `json/` only. |
| Validation run after the bot commit | Held as "awaiting approval". After approval: green, no "not built" comment. |
| Build workflow run when `json/` is up to date | No commit. Summary says nothing to commit. |
| Build workflow run when validation fails | Run is red, no commit. |
| `check-build: false` | Stale `json/` passes as before. |
| Push to `main` with `json/` built | Green. |

## Part 4. Rollout

1. Parser: merge, tag. The tag is the one after the lastmod release (`v1.11.0`), or the same tag if both
   are merged together.
2. `gaudiya-gitanjali-ua`: Part 2 with the tag.
3. Other songbooks, on their next parser bump: the build check is on by default, so a songbook with
   stale `json/` on `main` turns red until it is rebuilt. Add `build.yml` where wanted.

## Out of scope

- Building without a request, on every pull request (the first version).
- A push token other than `GITHUB_TOKEN`. It would avoid the approval step.
- Updating `meta.lastmod` or `authors.log` in a workflow. `songbook-lastmod` asks the operator
  questions, so it cannot run unattended.
- Pull requests from forks. The build workflow runs on branches of the repo itself.

## History

- 2026-12-12, first version: input `commit-build` in `songbook-validate.yml`. On a pull request the
  workflow checked out the branch, built, and pushed a `build` commit. It needed `contents: write` in
  the caller and no `permissions` block in the reusable workflow.
- Tested in pull request 37: the commit step worked. Each bot commit started a second run that waited
  for approval, and an approved run repeated the comments of the first.
- 2026-12-13, replaced: validation is read-only and reports stale `json/`; the commit moved to a
  workflow started by hand.
