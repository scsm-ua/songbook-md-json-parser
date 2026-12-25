#!/usr/bin/env node

const { lastmod } = require('../lib/lastmod');

const args = process.argv.slice(2);

if (args.includes('--help') || args.includes('-h')) {
    console.log(`Usage: songbook-lastmod [--check] [--file <path>]

Sets meta.lastmod (last content change, YYYY-MM-DD) in songs/*.md and pages/*.md
from git history. Run it in the songbook root.

  (no options)    Interactive: shows the last commit of each file that changed
                  its body and asks whether it is a content change or a refactor.
                  Refactor answers are stored in lastmod-skips.json.
  --check         No prompts, no writes. Lists files that need attention,
                  exit code 1 if there are any.
  --file <path>   Only this file, e.g. songs/some-song.md
`);
    process.exit(0);
}

// Output piped into `head` or a closed pager: stop quietly.
process.stdout.on('error', error => {
    if (error.code === 'EPIPE') process.exit(0);
    throw error;
});

const fileIndex = args.indexOf('--file');
const file = fileIndex !== -1 ? args[fileIndex + 1] : null;

if (fileIndex !== -1 && !file) {
    console.error('✗ --file needs a path');
    process.exit(1);
}

lastmod({ check: args.includes('--check'), file })
    .then(result => process.exit(result.exitCode))
    .catch(error => {
        console.error('✗', error.message);
        process.exit(1);
    });
