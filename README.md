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

The `permissions` block is needed: the reusable workflow sets none and uses the ones given here.
`pull-requests: write` lets it comment on the pull request.

This workflow automatically:
- ✅ Builds the songbook
- ✅ Validates JSON files
- ✅ Tests authors list (if `authors.log` exists)
- ✅ Checks that `meta.lastmod` of every song and page is up to date (`songbook-lastmod --check`)
- ✅ Comments on PR if validation fails

To turn the date check off:

```yaml
jobs:
  validate:
    uses: scsm-ua/songbook-md-json-parser/.github/workflows/songbook-validate.yml@main
    with:
      check-lastmod: false
```

### Commit the build to the pull request

With `commit-build: true` the workflow commits the rebuilt `json/` to the pull request branch, so the
author does not have to run `npm run build`. It is off by default and needs `contents: write`:

```yaml
name: Validate Songbook

on:
  push:
    branches: [ main ]
  pull_request:

concurrency:
  group: validate-${{ github.ref }}
  cancel-in-progress: true

jobs:
  validate:
    uses: scsm-ua/songbook-md-json-parser/.github/workflows/songbook-validate.yml@main
    with:
      commit-build: true

    permissions:
      contents: write
      pull-requests: write
```

- The commit is made only on a pull request from a branch of the same repo, not from a fork and not on
  a push to `main`.
- It is made only if validation passed and `json/` differs. It contains `json/` only, its message is
  `build`, its author is `github-actions[bot]`.
- After the bot commit, run `git pull` before your next push.
- The `concurrency` block cancels the older run when two pushes come in a row, so it does not try to
  push to a branch that has moved.
- GitHub starts no workflow run for the bot commit, so the last commit of the pull request has no
  check. If the branch rules of `main` require a status check, close and reopen the pull request, or
  push one more commit, to get a run on it. "Re-run" in the Actions tab does not help: its check is
  reported on the old commit.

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

## Project Structure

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

This repository includes automated tests:

```bash
npm test  # Runs validation tests on valid and invalid fixtures
```

Tests run automatically on push/PR via GitHub Actions.

## License

ISC
