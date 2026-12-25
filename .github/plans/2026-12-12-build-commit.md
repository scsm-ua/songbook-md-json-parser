# Plan: check that the songbook is built, and build it in GitHub Actions on request

> **Redesigned on 2026-12-13.** The first version of this plan committed the build from the validation
> workflow on every pull request (input `commit-build`). It was implemented and tested in
> `gaudiya-gitanjali-ua` pull request 37, then replaced by the design below. See "History".

## Goal

- A pull request with stale `json/` fails validation, with a comment that says so.
- The author can rebuild and commit `json/` without a local checkout: a second workflow does it. It runs
  by hand for now. Each songbook repo can also turn it on for pull requests or branches.
- Each songbook repo can turn the "not built" check off.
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
| Who commits the build? | A separate reusable workflow, `songbook-build.yml`. | The bot commits only when asked. Authors do not get surprise commits on their branch. |
| How is the build started? | The songbook repo decides, by the `on:` block of its own `build.yml`. For now: by hand only (`workflow_dispatch`). It can add `pull_request` (every push, or the label `build`) or `push` to branches. | The reusable workflow has no trigger of its own, so no input is needed for this. A repo starts with the safest way and widens it when wanted. |
| What about the label afterwards? | If a label started the run, the workflow removes it, also when the run fails. | So it can be added again for the next build. |
| Permissions | Validation: `contents: read`, `pull-requests: write`, declared in the reusable workflow as before. Build: no `permissions` block in the reusable workflow, the caller's apply. The caller grants `contents: write`, and `pull-requests: write` only for the label. | A called workflow cannot ask for more than its caller grants: with `pull-requests: write` declared inside, a manual-only `build.yml` that grants `contents: write` alone would fail at startup. |
| What does the build workflow commit? | `git add -A json`, nothing else, and only if validation passed and there is a difference. | `json/` is the only build output. `-A` records deleted files. Invalid output should not land on the branch. |
| Which branch? | The pull request branch on `pull_request`, otherwise the branch of the run (manual start or push). | |
| Commit author and token | `github-actions[bot]`, the default `GITHUB_TOKEN`. | No secret to set up. |
| Commit message | `build [skip ci]`. | GitHub then starts no run for the bot commit: no run waits for approval, and a build started on push does not start itself again. See "The bot commit and `[skip ci]`". |
| Which checks does the build workflow run? | The same as validation: JSON validation, authors, lastmod. Only a failed JSON validation stops the commit. The others make the run red. | With `[skip ci]` no validation run follows the bot commit, so the build run is the one that checks its content. |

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

Trigger `workflow_call`, inputs `node-version` and `check-lastmod`. Steps:

1. Fail if the pull request comes from a fork, or if the run is on a tag.
2. Checkout of the branch itself (`github.head_ref`, or the picked branch) with full history, Node,
   pnpm, cache, `pnpm install`, `pnpm run build`.
3. JSON validation, authors check, lastmod check. Each with `continue-on-error`.
4. Commit, only if the JSON validation passed: `git add -A json`; no difference means no commit;
   otherwise commit `build [skip ci]` as `github-actions[bot]` and push to the branch. The run summary
   names the commit.
5. Remove the label, always, when the run was started by a label. Without `pull-requests: write` the
   step only warns.
6. Fail the run if any check failed.

The workflow posts no comments. The validation run on the author's last push has already posted them.

### Docs

`README.md`, section "GitHub Actions": the build check and `check-build`, the manual build workflow,
the label, the `git pull` note and the `[skip ci]` notes.

### The bot commit and `[skip ci]`

Seen in pull request 37 (runs 183 and 185): a push made with `GITHUB_TOKEN` starts a `pull_request`
run with `github-actions[bot]` as the actor, and GitHub holds it with the status "action required"
until someone with write access presses "Approve and run".

`[skip ci]` in the commit message avoids that: GitHub creates no run for the push. The price:

- The bot commit shows no checks in the pull request, neither red nor green. Its content was checked by
  the build run, which reports on the commit before it.
- With a branch rule that requires a status check, the merge is blocked until one more commit is pushed.
- On a squash merge GitHub puts the commit messages into the description of the merged commit. With
  `[skip ci]` left there, the validation run on `main` is skipped as well. The line has to be deleted
  when merging.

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

`.github/workflows/build.yml`, by hand only. This is what is on `main` since pull request 39:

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

No change is needed in it now. To widen it later, only the `on:` block changes (and `permissions` for
the label). The variants are in `README.md`, "Other ways to start the build":

| Wanted | `on:` |
|---|---|
| Every push to a pull request | `pull_request:` |
| Every push to chosen branches | `push:` with `branches` |
| The label `build` on a pull request | `pull_request:` with `types: [ labeled ]`, job `if` on the label name, `pull-requests: write` |

- With `pull_request` in the `on:` block, the `concurrency` group should be
  `build-${{ github.head_ref || github.ref }}`, so that two builds of the same branch run one after another.
- `@feature/lastmod` is the ref used for testing. It becomes the release tag after the parser release.
- The "Run workflow" button exists because `build.yml` is on `main`.

## Part 3. Tests

On a pull request of `gaudiya-gitanjali-ua`, with both workflows pointing at the parser branch.

| Case | Expected |
|---|---|
| Markdown changed, `json/` not rebuilt | Run is red. Comment "Project Is Not Built" lists the files. No bot commit. |
| Stale `json/` and an outdated `lastmod` together | Two comments, one run, red. |
| Build started by hand on the branch | One `build [skip ci]` commit with `json/` only. No validation run starts, nothing waits for approval. |
| Build started when `json/` is up to date | No commit. Summary says nothing to commit. |
| Build started when JSON validation fails | Run is red, no commit. |
| Build started when only `lastmod` is outdated | `build [skip ci]` commit is pushed, run is red. |
| Next push by the author after the bot commit | Validation runs as usual, no "not built" comment. |
| Later, if enabled: `pull_request`, `push`, label | Same commit on the right branch. With `push`: the bot commit starts no second build. With the label: the label is gone. |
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
- A push token other than `GITHUB_TOKEN`. It would give the bot commit a validation run of its own.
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
  separate workflow.
- 2026-12-13, later: the commit message got `[skip ci]`, so that no run waits for approval after the
  bot commit. The build was started by the label `build` on the pull request.
- 2026-12-25: the trigger became the songbook's choice. By hand for now; `pull_request`, `push` or the
  label can be enabled per repo. The "not built" check stays behind the input `check-build`.
