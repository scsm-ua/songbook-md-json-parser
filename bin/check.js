#!/usr/bin/env node

const { check, writeGithubOutput } = require('../lib/check');

const args = process.argv.slice(2);

if (args.includes('--help') || args.includes('-h')) {
    console.log(`Usage: songbook-check [--built] [--no-lastmod]

Runs the checks of a songbook, all of them even when one fails. Run it in the
songbook root, after the build. Exit code 1 if any check fails.

  JSON validation       the "test" script of package.json
  Authors list          the "test:authors" script, only if authors.log exists
  Last modified dates   songbook-lastmod --check

  --built         Also fail when json/ differs from what is committed,
                  which means the build was not committed.
  --no-lastmod    Skip the last modified dates.

The GitHub workflows run this command and read its results.
`);
    process.exit(0);
}

const known = ['--built', '--no-lastmod'];
const unknown = args.filter(arg => !known.includes(arg));
if (unknown.length) {
    console.error(`✗ Unknown option: ${unknown.join(' ')}`);
    process.exit(1);
}

const result = check({ built: args.includes('--built'), lastmod: !args.includes('--no-lastmod') });
writeGithubOutput(result.checks);
process.exit(result.exitCode);
