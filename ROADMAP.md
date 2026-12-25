# Roadmap

Open items. How things work is in [README.md](README.md) and [SCHEMA.md](SCHEMA.md).

## Open questions

- **Do the site templates show `meta.author` (songs) or `meta.title` (pages)?** `songbook-lastmod`
  counts only changes to the body of a file. If one of these meta fields is shown on the page, a fix to
  it will not move `meta.lastmod`. To check in the site repo.

## To test on GitHub

Written, but not yet seen working on a pull request:

- **The check reported by the build.** After its `build [skip ci]` commit, `songbook-build.yml` creates
  the check `validate / test` on that commit. To confirm: a branch rule that requires `validate / test`
  accepts it, and the pull request can be merged. Before this was added, pull request 38 of
  `gaudiya-gitanjali-ua` stayed on "Expected — Waiting for status to be reported".
- **`songbook-check` inside a songbook.** Both workflows run it from the parser installed in the
  songbook. Tested only by `test/check.js`, in a temporary repo.
- **Other ways to start the build.** `pull_request` (every push) and `push` to branches. Only the manual
  start and the label were tried. With `push`: the bot commit must not start a second build.
- **A fresh install of the parser into a songbook**, after the command files moved to `bin/`.

## Rollout

Not released yet: the last tag is `v1.9.0`. `songbook-lastmod`, `songbook-check`, the "not built"
check and `songbook-build.yml` are on the branch `feature/lastmod`.

1. Parser: merge, tag.
2. Per songbook, on its up to date default branch:
   1. Set the new tag in `package.json` **and** in the workflow files, then update the lock file
      (`pnpm update songbook-md-json-parser`). The workflows run commands of the installed parser, so a
      workflow newer than the lock file fails with "Command songbook-check not found".
   2. Add `"lastmod": "songbook-lastmod"` to `scripts`.
   3. Run `npm run lastmod` and answer the prompts.
   4. `npm run build && npm test`.
   5. Commit markdown, `json/` and `lastmod-skips.json` together, in one commit with no other content
      edits. The date-only rule then passes over that commit on the next run.
   6. Optional: add `.github/workflows/build.yml` (see README, "Build in GitHub Actions").
3. Start with `kirtan-guide-pt` (few commits, 112 songs) to try the prompts, then the rest.
   `gaudiya-gitanjali-ua` already has the workflows, pointing at the branch `feature/lastmod`; there the
   ref becomes the tag.

Things that will show up during the rollout:

- **Red until built.** The "not built" check is on by default. A songbook whose `json/` on the default
  branch does not match its markdown turns red until it is rebuilt. `check-build: false` turns the
  check off.
- **Outdated dates fail too.** `check-lastmod` is on by default, so step 3 has to be done in the same
  pull request as the bump.

## For the site repo

- `sitemap.xml` reads `meta.lastmod` from the JSON. It needs a fallback for files without a date.
- `contents.md` and `index.md` have no meta. The site can use the newest song date for them.
- Redirects from renamed slugs. A rename does not move `meta.lastmod`, on purpose: the date describes
  the text, not the address.

## Ideas

- Remove unused validation files.
- Validate the markdown itself, not only the built JSON.
- A push token other than `GITHUB_TOKEN` for the build. Its commit would get a normal validation run,
  and neither `[skip ci]` nor the reported check would be needed.
