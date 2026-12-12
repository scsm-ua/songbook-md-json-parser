# Plan: build the songbook in GitHub Actions and commit `json/` to the pull request

## Goal

When a pull request changes markdown, the workflow builds the songbook and commits the rebuilt `json/`
to the pull request branch. The author no longer has to run `npm run build` and commit the result.

The commit is optional. A songbook turns it on with one input in its workflow file. With the input off,
the workflow behaves exactly as today.

## What exists today (checked 2026-12-12)

- `json/` is committed in every songbook. `songbook-build` deletes it and regenerates it from markdown.
- The reusable workflow `.github/workflows/songbook-validate.yml` already runs `pnpm run build`, then
  validates. It throws the build result away.
- Nothing checks that the committed `json/` matches the markdown. A pull request with stale `json/` passes.
- The reusable workflow declares `permissions: contents: read, pull-requests: write` at the top.
- On a `pull_request` event `actions/checkout` checks out the merge commit of the pull request, in
  detached HEAD. A commit made there cannot be pushed to the branch.
- `gaudiya-gitanjali-ua` is on `feature/lastmod`. Its workflow and its `package.json` point at the parser
  branch `feature/lastmod`. Its working tree has rebuilt `json/` files that are not committed, which is
  the case this plan automates.

## Decisions

| Question | Decision | Why |
|---|---|---|
| How is it turned on? | Input `commit-build`, boolean, default `false`. | Pushing needs `contents: write` from the caller. With default `true`, every songbook that grants `contents: read` would fail on the next parser bump. |
| On which events does it commit? | `pull_request` only, and only when the branch is in the same repo. | The request is about the current pull request. On `push` to `main` there is no branch to fix, and `main` may be protected. For a pull request from a fork the token is read-only. |
| What is committed? | `git add -A json`, nothing else. | `json/` is the only build output. `-A` also records deleted files, because the build cleans the directory. `pnpm-lock.yaml`, `authors.log` and markdown stay untouched. |
| When is it committed? | After validation, only if validation passed and `json/` differs from the branch. | Invalid output should not land on the branch. No diff means no commit, so a second run does nothing. |
| Do the authors check and the lastmod check block the commit? | No. | They do not say anything about whether `json/` matches markdown. They still fail the run as today. |
| Which commit is checked out? | With `commit-build` on: the head of the pull request branch (`github.head_ref`). Otherwise: as today. | A commit can be pushed only from the branch itself. Validation then runs on the branch, not on its merge with `main`. |
| Who is the commit author? | `github-actions[bot]`, message `build`. | Same subject as the hand-made build commits ("build (#31)"). |
| Which token pushes? | The default `GITHUB_TOKEN`. | No secret to set up. See "The bot commit starts no new run" for the cost. |
| How does the reusable workflow get write access? | Remove its top-level `permissions` block. The caller's `permissions` then apply. | A called workflow can only lower the caller's permissions, and `permissions` cannot depend on an input. Without the block, a caller that grants `contents: read` keeps a read-only token. |
| Where does the logic live? | Inline shell step in the reusable workflow. | About ten lines. A separate script would need its own bin entry and release. |

## Part 1. Parser: reusable workflow

File: `.github/workflows/songbook-validate.yml`.

1. **Input.**

   ```yaml
   commit-build:
     description: 'Commit the rebuilt json/ to the pull request branch (needs contents: write in the caller)'
     required: false
     default: false
     type: boolean
   ```

2. **Permissions.** Delete the top-level `permissions` block.

3. **Checkout.** Add `ref`. It is empty on `push` and when the input is off, which means the default ref.

   ```yaml
   - uses: actions/checkout@v5
     with:
       fetch-depth: 0
       ref: ${{ inputs.commit-build && github.head_ref || '' }}
   ```

4. **Commit step**, after "Check last modified dates" and before the comment steps.

   ```yaml
   - name: Commit build
     id: commit-build
     if: >-
       inputs.commit-build
       && github.event_name == 'pull_request'
       && github.event.pull_request.head.repo.full_name == github.repository
       && steps.test.outcome == 'success'
     env:
       BRANCH: ${{ github.head_ref }}
     run: |
       git add -A json
       if git diff --cached --quiet; then
         echo "json/ is up to date" >> "$GITHUB_STEP_SUMMARY"
         exit 0
       fi
       git config user.name "github-actions[bot]"
       git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
       git commit -m "build"
       git push origin "HEAD:$BRANCH"
       echo "Committed rebuilt json/: $(git rev-parse --short HEAD)" >> "$GITHUB_STEP_SUMMARY"
   ```

   - The branch name goes through `env`, not straight into the script. A branch name is text chosen by
     the author of the pull request.
   - The step has no `continue-on-error`. A failed push fails the run.
   - A pull request from a fork skips the step. The run then works as today.

5. **Docs.** `README.md`, section "GitHub Actions":
   - the `commit-build` example, with the `permissions` block;
   - add the `permissions` block to the basic example too, because the reusable workflow no longer sets it;
   - a note for authors: after the bot commit, run `git pull` before the next push;
   - a note on required status checks: the bot commit has no check, and how to get one
     (see "The bot commit starts no new run").

### The bot commit starts no new run

GitHub does not start workflows for a push made with `GITHUB_TOKEN`. So the `build` commit becomes the
head of the pull request and has no check run of its own.

- The content of that commit was validated in the run that created it: build, validate, then commit.
- If the repo has a branch protection rule with a required status check, the pull request waits for a
  check on the new head and cannot be merged until a run happens on that head. Ways to get one:
  - close and reopen the pull request;
  - push one more commit. If it changes no markdown, the build finds no diff and the check stays on the head.

  "Re-run" in the Actions tab does not help: the check of a re-run is reported on the old commit.
- Without such a rule the pull request merges normally. It only shows no checks on its last commit.
- An author who runs `npm run build` and commits `json/` by hand, as before, never meets this: the
  workflow finds no diff and makes no commit.
- This is accepted (decided 2026-12-12): the workflow uses the default token only. A push with another
  token (a personal access token or a GitHub App token in a secret) would start a new run, but it is not
  planned.

### Two runs at once

Two pushes in a row start two runs. The older one may try to push its `build` commit after the branch
has moved, and the push is rejected. The caller avoids this with a `concurrency` group that cancels the
older run (see Part 2).

### What does not change

- `meta.lastmod`. The `build` commit touches only `json/`, and `songbook-lastmod` reads the history of
  `songs/*.md` and `pages/*.md`. The dates in markdown are still set by hand with `npm run lastmod`.
- `authors.log`. Still updated by hand with `npm run update-authors`.

## Part 2. Changes in `gaudiya-gitanjali-ua`

One file: `.github/workflows/validate.yml`. `package.json` does not change.

```diff
 name: Validate Songbook

 on:
   push:
     branches: [ main ]
   pull_request:
   workflow_dispatch:

+concurrency:
+  group: validate-${{ github.ref }}
+  cancel-in-progress: true
+
 jobs:
   validate:
     uses: scsm-ua/songbook-md-json-parser/.github/workflows/songbook-validate.yml@feature/lastmod
+    with:
+      commit-build: true

     permissions:
-      contents: read
+      contents: write
       pull-requests: write
```

The file after the change:

```yaml
name: Validate Songbook

on:
  push:
    branches: [ main ]
  pull_request:
  workflow_dispatch:

concurrency:
  group: validate-${{ github.ref }}
  cancel-in-progress: true

jobs:
  validate:
    uses: scsm-ua/songbook-md-json-parser/.github/workflows/songbook-validate.yml@feature/lastmod
    with:
      commit-build: true

    permissions:
      contents: write
      pull-requests: write
```

- `@feature/lastmod` is the ref the file has today, for testing. Before the merge to `main` it becomes
  the release tag, together with the parser version in `package.json`.
- What the author of a pull request sees: they push markdown, and a minute later a `build` commit by
  `github-actions[bot]` appears in the pull request. The run summary names the commit. They run
  `git pull` before the next push.
- The rebuilt `json/` files that are uncommitted in the working tree today can be dropped
  (`git restore json`). The first run commits them.

## Part 3. Tests

A workflow cannot be run locally, so it is tested on the open pull request of `gaudiya-gitanjali-ua`
(`feature/lastmod`), with the workflow pointing at the parser branch.

| Case | Expected |
|---|---|
| Markdown changed, `json/` stale | One `build` commit on the branch, with `json/` only. Run is green. |
| Close and reopen the pull request after the `build` commit | New run on the `build` commit. No new commit. Summary says `json/` is up to date. Check is green on the head. |
| Song deleted | The `build` commit deletes its JSON file. |
| Validation fails | No commit. Comment "Validation Failed" as today. |
| lastmod check fails, validation passes | `build` commit is pushed, run is red. |
| `commit-build` removed from the caller, `contents: read` | No commit, run works as before this change. |
| Push to `main` | No commit. |

Not tested by hand: a pull request from a fork. The condition is read from the workflow file.

## Part 4. Rollout

1. Parser: implement Part 1 on a branch, test with `gaudiya-gitanjali-ua`, merge, tag. The tag is the one
   after the lastmod release (`v1.11.0`), or the same tag if both are merged together.
2. `gaudiya-gitanjali-ua`: Part 2, with the tag in the workflow ref and in `package.json`.
3. Other songbooks, on their next parser bump: check that the workflow file has a `permissions` block
   (see "To confirm"). Turn `commit-build` on where wanted.

## Out of scope

- Committing on `push` to `main` or on `workflow_dispatch`.
- A check that fails when `json/` is stale and `commit-build` is off.
- Updating `meta.lastmod` or `authors.log` in the workflow. `songbook-lastmod` asks the operator
  questions, so it cannot run unattended.
- A separate push token that starts a new run after the bot commit. The default token is the choice.

## To confirm

- Whether the workflow files of the other 8 songbooks have their own `permissions` block. Without one,
  after the block is removed from the reusable workflow, the token gets the default permissions of the
  repo, and the comment steps fail if that default is read-only. Not checked: those repos were not read.

Confirmed on 2026-12-12: default token only, commit on pull requests only, `commit-build` defaults to
`false` for the start.
