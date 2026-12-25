#!/usr/bin/env node

/**
 * Tests for songbook-check. Builds a temporary songbook-like git repo and runs the CLI in it.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const CLI = path.join(__dirname, '..', 'bin', 'check.js');
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'songbook-check-'));
const outputFile = path.join(repo, '.github-output');

let failures = 0;
function check(name, ok, details) {
    console.log(`${ok ? '✅' : '❌'} ${name}`);
    if (!ok) {
        failures++;
        if (details !== undefined) console.log('   ', details);
    }
}

const git = args => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
    { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    fs.writeFileSync(path.join(repo, name), text);
};
const scripts = value => write('package.json', JSON.stringify({ scripts: value }));

/** Run the CLI as a GitHub step would, and read back the step outputs. */
function run(args = []) {
    fs.writeFileSync(outputFile, '');
    const result = spawnSync('node', [CLI, ...args], {
        cwd: repo, encoding: 'utf8',
        env: Object.assign({}, process.env, { GITHUB_OUTPUT: outputFile, RUNNER_TEMP: os.tmpdir() })
    });
    const outputs = {};
    fs.readFileSync(outputFile, 'utf8').split('\n').filter(Boolean).forEach(line => {
        const at = line.indexOf('=');
        outputs[line.slice(0, at)] = line.slice(at + 1);
    });
    const report = outputs.report ? JSON.parse(fs.readFileSync(outputs.report, 'utf8')) : [];
    const byId = {};
    report.forEach(item => { byId[item.id] = item; });
    return { code: result.status, out: result.stdout + result.stderr, outputs, byId };
}

console.log('🧪 Testing songbook-check...\n');

git(['init', '-q']);
write('.gitignore', '.github-output\n');
write('json/songs/a.json', '{}\n');
write('json/songs/b.json', '{}\n');
scripts({ test: 'echo validation ok', 'test:authors': 'echo authors ok' });
git(['add', '-A']);
git(['commit', '-q', '-m', 'init']);

let r = run(['--built', '--no-lastmod']);
check('all pass: exit code 0', r.code === 0, r.out);
check('all pass: outputs per check',
    r.outputs.built === 'success' && r.outputs.test === 'success' &&
    r.outputs['test-authors'] === 'skipped' && r.outputs.lastmod === 'skipped', r.outputs);
check('all pass: nothing failed', r.outputs.failed === '', r.outputs.failed);
check('results output is JSON by label',
    JSON.parse(r.outputs.results)['JSON validation'] === 'success', r.outputs.results);

r = run(['--no-lastmod']);
check('without --built the build check is skipped', r.outputs.built === 'skipped', r.outputs);

// json/ differs from the commit: changed, deleted and new files
write('json/songs/a.json', '{"changed": true}\n');
fs.rmSync(path.join(repo, 'json/songs/b.json'));
write('json/songs/c.json', '{}\n');
r = run(['--built', '--no-lastmod']);
check('stale json: exit code 1', r.code === 1, r.out);
check('stale json: built fails, the other checks still run',
    r.outputs.built === 'failure' && r.outputs.test === 'success', r.outputs);
check('stale json: output lists the files',
    /3 file\(s\)/.test(r.byId.built.output) && r.byId.built.output.includes('json/songs/c.json'), r.byId.built.output);
check('stale json: comment for the pull request',
    r.byId.built.comment.includes('Project Is Not Built') && r.byId.test.comment === null, r.byId.built.comment);
r = run(['--no-lastmod']);
check('stale json passes without --built', r.code === 0, r.out);
git(['checkout', '-q', '--', 'json']);
fs.rmSync(path.join(repo, 'json/songs/c.json'));

// failing validation, with output on both stdout and stderr
scripts({ test: 'echo to-stdout; echo to-stderr >&2; exit 3' });
r = run(['--no-lastmod']);
check('failing validation: exit code 1', r.code === 1, r.out);
check('failing validation: outcome and failed list',
    r.outputs.test === 'failure' && r.outputs.failed === 'JSON validation', r.outputs);
check('failing validation: stdout and stderr are in the comment',
    r.byId.test.comment.includes('to-stdout') && r.byId.test.comment.includes('to-stderr') &&
    r.byId.test.comment.includes('Validation Failed'), r.byId.test.comment);

scripts({});
r = run(['--no-lastmod']);
check('missing "test" script fails', r.outputs.test === 'failure' && /no "test" script/.test(r.byId.test.output), r.byId.test);

// authors: only when authors.log exists
scripts({ test: 'true', 'test:authors': 'echo "< New Author"; exit 1' });
r = run(['--no-lastmod']);
check('authors skipped without authors.log', r.outputs['test-authors'] === 'skipped' && r.code === 0, r.outputs);
write('authors.log', 'Author\n');
r = run(['--no-lastmod']);
check('authors fail with authors.log',
    r.outputs['test-authors'] === 'failure' && r.byId['test-authors'].comment.includes('```diff\n< New Author'),
    r.byId['test-authors']);
check('two failures are both reported', (() => {
    scripts({ test: 'exit 1', 'test:authors': 'exit 1' });
    const both = run(['--no-lastmod']);
    return both.outputs.failed === 'JSON validation, Authors list';
})());

// lastmod runs unless turned off
scripts({ test: 'true', 'test:authors': 'true' });
r = run([]);
check('lastmod check runs by default', r.outputs.lastmod === 'success' || r.outputs.lastmod === 'failure', r.outputs);

r = run(['--nope']);
check('unknown option: exit code 1', r.code === 1 && /Unknown option/.test(r.out), r.out);

fs.rmSync(repo, { recursive: true, force: true });

console.log(failures ? `\n❌ ${failures} check(s) failed` : '\n✅ All songbook-check tests passed');
process.exit(failures ? 1 : 0);
