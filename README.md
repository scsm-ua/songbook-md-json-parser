# Songbook MD JSON Parser

Converts markdown song files to structured JSON format with validation.

## Installation

```bash
npm install songbook-md-json-parser
```

## Quick Start for Songbook Projects

### 1. Add to package.json

```json
{
  "scripts": {
    "build": "songbook-build",
    "validate": "songbook-validate ./json/songs",
    "update-authors": "npm run build && songbook-list-authors > authors.log",
    "test:authors": "songbook-test-authors"
  }
}
```

### 2. Run build

```bash
npm run build
```

This parses all markdown files from `./songs` to `./json/songs`.

### 3. Validate

```bash
npm run validate
```

Validates all JSON files against the schema.

## GitHub Actions

Use the reusable workflow in your songbook repo:

```yaml
name: Validate Songbook

on: [push, pull_request]

jobs:
  validate:
    uses: scsm-ua/songbook-md-json-parser/.github/workflows/songbook-validate.yml@main

    permissions:
      contents: read
      pull-requests: write
```

`pull-requests: write` lets the workflow comment on the pull request. It never writes to the repo.

This workflow automatically:
- ✅ Builds the songbook
- ✅ Checks that the committed `json/` matches the build result
- ✅ Validates JSON files
- ✅ Tests authors list (if `authors.log` exists)
- ✅ Checks that `meta.lastmod` of every song and page is up to date (`songbook-lastmod --check`)
- ✅ Comments on PR for every check that fails

All checks run even when an earlier one fails, so one run shows every problem.

The checks themselves are one command of this package, `songbook-check`. Both workflows (validation
and build) run it, so they always test the same things. Because the command comes from the installed
package, the workflow ref and the parser version in the songbook's `package.json` and lock file have to
be moved together: a workflow that is newer than the installed parser fails with
"Command songbook-check not found".

To turn the date check or the build check off:

```yaml
jobs:
  validate:
    uses: scsm-ua/songbook-md-json-parser/.github/workflows/songbook-validate.yml@main
    with:
      check-lastmod: false
      check-build: false
```

### Build in GitHub Actions

When `json/` is not rebuilt, the validation fails with the comment "Project Is Not Built"
(unless the songbook sets `check-build: false`). Either run `npm run build` and commit `json/`, or let
a second workflow do it. Add it to the songbook repo as `.github/workflows/build.yml`:

```yaml
name: Build Songbook

on:
  workflow_dispatch:

concurrency:
  group: build-${{ github.head_ref || github.ref }}

jobs:
  build:
    uses: scsm-ua/songbook-md-json-parser/.github/workflows/songbook-build.yml@main

    permissions:
      contents: write
      checks: write
```

This one runs only by hand: Actions tab, "Build Songbook", "Run workflow", pick the branch. GitHub
shows that button only when `build.yml` is on the default branch.

What the build does:

- It builds, runs the same checks as the validation, and commits the rebuilt `json/` to the branch.
- The commit contains `json/` only, its message is `build [skip ci]`, its author is
  `github-actions[bot]`.
- If the JSON validation fails, or `json/` is already up to date, it commits nothing. A failed authors
  or `meta.lastmod` check does not stop the commit, but the run ends red.
- After the bot commit, run `git pull` before your next push.

#### Other ways to start the build

The songbook repo chooses when the build runs, by the `on:` block of its `build.yml`. The reusable
workflow works with each of these, alone or together with `workflow_dispatch`.

On every push to a pull request (commits to the pull request branch):

```yaml
on:
  pull_request:
```

On every push to chosen branches (commits to that branch):

```yaml
on:
  push:
    branches: [ 'songs/**' ]
```

By the label `build` on a pull request. The workflow removes the label afterwards, so it needs
`pull-requests: write` too. Create the label in the repo once.

```yaml
on:
  pull_request:
    types: [ labeled ]

jobs:
  build:
    if: github.event.label.name == 'build'
    uses: scsm-ua/songbook-md-json-parser/.github/workflows/songbook-build.yml@main

    permissions:
      contents: write
      checks: write
      pull-requests: write
```

Notes for these:

- The `permissions` block is needed: the reusable build workflow sets none and uses the ones given.
- It does not work for a pull request from a fork: the workflow cannot push there.
- Do not start it on a push to a protected branch such as `main`: the push of the commit is rejected.

#### `[skip ci]`

`[skip ci]` in the message of the bot commit means GitHub starts no workflow run for it. Without it,
GitHub would hold a validation run on the pull request until someone presses "Approve and run", and a
build started on push would start itself again.

- No validation run starts for the bot commit. So the build reports the result of its own checks on
  that commit, as a check named `validate / test`: green if JSON validation, authors and
  `meta.lastmod` all passed, red if any failed. This needs `checks: write`.
- The name has to be the one that the branch rules require, which is `<job name in the validation
  workflow> / test`. If the job is not called `validate`, set the input `report-check` to the right
  name. An empty `report-check` turns the report off.
- Without the report, a branch rule that requires the validation check shows "Expected — Waiting for
  status to be reported" on the bot commit and blocks the merge.
- On a squash merge GitHub puts the commit messages into the description of the merged commit. Delete
  the `[skip ci]` line there, or the validation run on the default branch is skipped too.

## Authors List Testing

Track changes to song authors automatically.

### Setup

1. **Generate baseline:**
   ```bash
   npm run update-authors
   git add authors.log
   git commit -m "Add authors baseline"
   ```

2. **Test automatically** - The GitHub Actions workflow tests this on every PR

3. **Update when needed:**
   ```bash
   npm run update-authors
   ```

The test fails if authors change, preventing accidental modifications.

## Available Commands

After installing this package, you can use:

### Build Commands
- `songbook-build` - Build everything (songs + metadata)
- `songbook-parse-songs` - Parse songs from `./songs` to `./json/songs`
- `songbook-parse-contents` - Parse `CONTENTS.md` to `json/contents.json`
- `songbook-parse-index` - Parse `INDEX.md` to `json/index.json`

### Validation Commands
- `songbook-validate <dir>` - Validate JSON files
- `songbook-validate <dir> --recursive` - Validate recursively

### Authors Commands
- `songbook-list-authors` - Display all unique authors
- `songbook-test-authors` - Test authors against `authors.log`

### Check Commands
- `songbook-check` - Run all checks (JSON validation, authors list, last modified dates), exit code 1 if any fails
- `songbook-check --built` - Also fail when `json/` differs from what is committed (run it right after the build)
- `songbook-check --no-lastmod` - Skip the last modified dates

### Last Modified Date Commands
- `songbook-lastmod` - Set `meta.lastmod` in songs and pages from git history (interactive)
- `songbook-lastmod --check` - Report files whose `meta.lastmod` needs attention, exit code 1 if any
- `songbook-lastmod --file songs/x.md` - Only one file

## Last Modified Date

`meta.lastmod` is the day the text of a song or page last changed (`YYYY-MM-DD`). The site uses it as
`lastmod` in `sitemap.xml`. `songbook-lastmod` fills it from git history. Run it in the songbook root,
with all changes committed:

```bash
songbook-lastmod
npm run build
```

Only changes to the body count. Commits that changed only meta, whitespace or the file name are passed
over automatically. For every other commit the tool shows the diff of the file and asks:

- `c` - content change: the commit date becomes `meta.lastmod`
- `s` - refactor: skip this commit for this file and look at the previous one
- `a` - same answer for the remaining files of this commit (offered after 3 equal answers)
- `v` - whole file diff in the pager
- `q` - quit; answers given so far are kept

Skipped commits are stored in `lastmod-skips.json`, per commit and file. Commit this file together with
the markdown and the rebuilt `json/`. On the next run only files with new commits are asked about.

The run needs full git history (not a shallow clone).

After editing a song, run `songbook-lastmod` and commit the new date in the same pull request,
otherwise the GitHub workflow fails on `songbook-lastmod --check`.

Which day is used:

- The commit date, in the time zone stored in the commit. The result is the same on any machine.
- If the commit that changed the text also moved `meta.lastmod` forward, that date is kept. This is what
  happens after a squash or rebase merge: GitHub creates a new commit dated on the merge day, while the
  date in the file was written on the branch. The date may be at most one day later than the commit.

## Songbook Project Structure

```
your-songbook/
├── songs/              # Input: Markdown files
│   ├── song1.md
│   └── song2.md
├── json/              # Output: Generated JSON
│   └── songs/
│       ├── song1.json
│       └── song2.json
├── authors.log        # Authors baseline (for testing)
├── lastmod-skips.json # Commits ignored by songbook-lastmod
├── CONTENTS.md        # Songbook table of contents
├── INDEX.md           # Song aliases and IDs
└── package.json
```

## Using as a Library

```javascript
const { build, parseSongs, validateDirectory } = require('songbook-md-json-parser');

// Build everything
build();

// Parse with custom options
parseSongs({
  projectDir: __dirname,
  inputDir: './custom-songs',
  outputDir: './dist/songs'
});

// Validate
const results = validateDirectory('./dist/songs');
if (results.invalidFiles.length > 0) {
  console.error('Validation failed!');
  process.exit(1);
}
```

### Main API

- `build(options)` - Build all (songs, contents, index)
- `parseSongs(options)` - Parse markdown to JSON
- `render(options)` - Render JSON back to markdown
- `parseContents(options)` - Parse CONTENTS.md
- `parseIndex(options)` - Parse INDEX.md
- `validateSong(data)` - Validate song object
- `validateSongFile(path)` - Validate song file
- `validateDirectory(path, options)` - Validate all files
- `listAuthors(options)` - Get unique authors list
- `lastmod(options)` - Update `meta.lastmod` from git history (async)
- `check(options)` - Run all checks of a songbook, returns the result of each

## Song Markdown Format

```markdown
---
page: 123
first_line: "First line of the song"
---

# Song Title

## Subtitle (optional)

Verse 1 line 1
Verse 1 line 2

[Translation]
Translation line 1
Translation line 2
```

## Validation

The package validates JSON against a strict schema:

- **Required:** `meta` (with `first_line`), `title`, `verses`
- **Optional:** `author`, `subtitle`, `word_by_word`
- **Author rules:** Must have root `author`, `meta.author`, or `meta.no-author: 1`

Run validation:
```bash
songbook-validate ./json/songs
```

Returns exit code 1 if validation fails (perfect for CI/CD).

## Documentation

- **[SCHEMA.md](SCHEMA.md)** - Schema details, validation testing, development

## Development

### Repository Structure

```
songbook-md-json-parser/
├── index.js            # The library: everything the package exports
├── bin/                # Commands, one file per `songbook-*` command
│   ├── build.js            # songbook-build
│   ├── parse-songs.js      # songbook-parse-songs
│   ├── parse-pages.js      # songbook-parse-pages
│   ├── parse-contents.js   # songbook-parse-contents
│   ├── parse-index.js      # songbook-parse-index
│   ├── validate.js         # songbook-validate
│   ├── list-authors.js     # songbook-list-authors
│   ├── test-authors.sh     # songbook-test-authors
│   ├── lastmod.js          # songbook-lastmod
│   └── check.js            # songbook-check
├── lib/                # The code behind the commands and the library
├── schema/             # Schema sources, the build script and the generated JSON Schemas
├── test/               # Automated tests
│   ├── exit-codes.js       # Exit codes of the validator
│   ├── lastmod.js          # songbook-lastmod
│   ├── check.js            # songbook-check
│   └── fixtures/           # Valid and invalid songs and pages
├── .github/workflows/   # Reusable workflows for songbooks, and the test workflow of this repo
├── README.md
├── SCHEMA.md
└── ROADMAP.md          # Open questions, things to test, rollout
```

A file in `bin/` only reads the command line and calls into `lib/`. To add a command: put the logic
in `lib/`, a thin file in `bin/`, and an entry in `bin` of `package.json`.

### Tests

```bash
npm test  # Runs every script in test/
```

Tests run automatically on pull requests via GitHub Actions.

## License

ISC
