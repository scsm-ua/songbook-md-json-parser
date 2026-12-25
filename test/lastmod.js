#!/usr/bin/env node

/**
 * Tests for songbook-lastmod. Builds a temporary git repo and drives the CLI,
 * feeding operator answers on stdin.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { setDate, getDate } = require('../lib/lastmod');

const CLI = path.join(__dirname, '..', 'bin', 'lastmod.js');
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'songbook-lastmod-'));

let failures = 0;
function check(name, ok, details) {
    console.log(`${ok ? '✅' : '❌'} ${name}`);
    if (!ok) {
        failures++;
        if (details !== undefined) console.log('   ', details);
    }
}

function git(args, date) {
    const env = Object.assign({}, process.env);
    if (date) {
        env.GIT_AUTHOR_DATE = env.GIT_COMMITTER_DATE = date.includes('T') ? date : `${date}T12:00:00+0000`;
    }
    return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
        { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
function commit(date, message) {
    git(['add', '-A']);
    git(['commit', '-q', '-m', message], date);
    return git(['rev-parse', 'HEAD']).trim();
}
const file = name => path.join(repo, name);
const read = name => fs.readFileSync(file(name), 'utf8');
const write = (name, text) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), text);
};
const edit = (name, from, to) => {
    const text = read(name);
    if (!text.includes(from)) throw new Error(`"${from}" not in ${name}`);
    write(name, text.replace(from, to));
};
function run(args = [], answers = '', env = {}) {
    const result = spawnSync('node', [CLI, ...args], {
        cwd: repo, input: answers, encoding: 'utf8', env: Object.assign({}, process.env, env)
    });
    return { code: result.status, out: result.stdout + result.stderr };
}

const song = id => `---
first_line: first line ${id}
no-author: 1
---

# Song ${id}

    verse line one
    verse line two

Translation of ${id}.
`;

try {
    git(['init', '-q']);

    // 1. Creation.
    const songs = ['a', 'b', 'c', 'd', 'e', 'f', 'g1', 'g2', 'g3', 'g4', 'h'];
    songs.forEach(id => write(`songs/${id}.md`, song(id)));
    write('pages/p.md', '---\ntitle: Page\n---\n\nSome page text.\n');
    commit('2026-01-01', 'initial commit');

    // 2. Content changes.
    edit('songs/a.md', 'Translation of a.', 'Better translation of a.');
    edit('songs/h.md', 'Translation of h.', 'Reworded h.');
    const commit2 = commit('2026-02-01', 'edit a and h');

    // 3. Body-wide refactor the operator will skip.
    ['b', 'g1', 'g2', 'g3', 'g4'].forEach(id => edit(`songs/${id}.md`, '# Song', '# The Song'));
    const commit3 = commit('2026-03-01', 'refactor titles');

    // 4. Changes that must be passed over without asking.
    edit('songs/c.md', 'no-author: 1', 'no-author: 1\npage: 5');            // meta only
    edit('songs/d.md', 'verse line one', 'verse line one   ');             // trailing spaces
    write('songs/d.md', read('songs/d.md') + '\n\n');                      // trailing newlines
    git(['mv', 'songs/e.md', 'songs/e2.md']);                              // pure rename
    commit('2026-04-01', 'meta, whitespace, rename');

    // 5. Indentation change is content. Pure rename after a content change.
    edit('songs/f.md', 'Translation of f.', '    Translation of f.');
    git(['mv', 'songs/h.md', 'songs/h2.md']);
    commit('2026-05-01', 'indent f, rename h');

    // --- first run ---------------------------------------------------------
    check('--check fails before the first run', run(['--check']).code === 1);
    check('--check writes nothing', git(['status', '--porcelain']) === '');

    const before = read('songs/a.md');
    // Largest group first (commit 3: b, g1, g2 answered, then "all"), then commit 2 (a, h2), then commit 5 (f).
    const first = run([], 's\ns\ns\na\nc\ns\nc\n');
    check('interactive run exits 0', first.code === 0, first.out);

    const dates = {};
    fs.readdirSync(file('songs')).forEach(f => { dates[f.replace('.md', '')] = getDate(read(`songs/${f}`)); });
    const expected = {
        a: '2026-02-01', b: '2026-01-01', c: '2026-01-01', d: '2026-01-01', e2: '2026-01-01',
        f: '2026-05-01', g1: '2026-01-01', g2: '2026-01-01', g3: '2026-01-01', g4: '2026-01-01',
        h2: '2026-01-01'
    };
    check('content change sets the date', dates.a === expected.a, dates.a);
    check('stored skip falls back to the creation commit', dates.b === expected.b, dates.b);
    check('"apply to all" covers the rest of the commit', dates.g3 === expected.g3 && dates.g4 === expected.g4);
    check('meta-only commit is passed over', dates.c === expected.c, dates.c);
    check('whitespace-only commit is passed over', dates.d === expected.d, dates.d);
    check('pure rename is passed over', dates.e2 === expected.e2, dates.e2);
    check('indentation change counts as content', dates.f === expected.f, dates.f);
    check('all dates as expected', JSON.stringify(dates) === JSON.stringify(expected), dates);
    check('page gets its creation date', getDate(read('pages/p.md')) === '2026-01-01');
    check('only the date line is added',
        read('songs/a.md') === before.replace('no-author: 1\n', 'no-author: 1\nlastmod: 2026-02-01\n'));

    const skips = JSON.parse(read('lastmod-skips.json'));
    check('skips are stored per commit and path at that commit',
        JSON.stringify(skips.commits[commit3].files) ===
            JSON.stringify(['songs/b.md', 'songs/g1.md', 'songs/g2.md', 'songs/g3.md', 'songs/g4.md']) &&
        JSON.stringify(skips.commits[commit2].files) === JSON.stringify(['songs/h.md']),
        skips);

    // --- repeated runs -----------------------------------------------------
    const status = git(['status', '--porcelain']);
    const second = run([], '');
    check('second run asks nothing and changes nothing',
        second.code === 0 && git(['status', '--porcelain']) === status && !second.out.includes('Answer ['), second.out);

    commit('2026-06-01', 'add dates');
    check('the commit that adds dates is passed over', run(['--check']).code === 0, run(['--check']).out);

    git(['mv', 'songs/h2.md', 'songs/h3.md']);
    commit('2026-06-02', 'rename h again');
    check('stored skip survives a later rename', run(['--check']).code === 0, run(['--check']).out);

    edit('songs/a.md', 'Better translation', 'Best translation');
    commit('2026-07-01', 'edit a again');
    check('--check reports a new content commit', run(['--check']).code === 1);
    check('--file limits the run', run(['--check', '--file', 'songs/b.md']).code === 0);
    run([], 'c\n');
    check('existing date line is replaced',
        getDate(read('songs/a.md')) === '2026-07-01' && read('songs/a.md').match(/^lastmod:/mg).length === 1);
    commit('2026-07-02', 'update date');

    // --- date edited by hand -----------------------------------------------
    edit('songs/b.md', 'lastmod: 2026-01-01', 'lastmod: 2026-12-31');
    commit('2026-07-03', 'wrong date by hand');
    check('--check reports a date that matches no counted change', run(['--check']).code === 1);
    run([], 'c\n');
    check('wrong date is corrected', getDate(read('songs/b.md')) === '2026-01-01');
    commit('2026-07-04', 'fix date');

    // --- quit --------------------------------------------------------------
    edit('songs/c.md', 'Translation of c.', 'New c.');
    edit('songs/d.md', 'Translation of d.', 'New d.');
    commit('2026-08-01', 'edit c and d');
    const quit = run([], 'c\nq\n');
    check('quit keeps what was decided',
        getDate(read('songs/c.md')) === '2026-08-01' && getDate(read('songs/d.md')) === '2026-01-01', quit.out);
    run([], 'c\n');
    check('next run continues after quit', getDate(read('songs/d.md')) === '2026-08-01');
    commit('2026-08-02', 'dates');

    // --- squash merge: content and date arrive in one commit with a later date
    edit('songs/e2.md', 'Translation of e.', 'New e.');
    edit('songs/e2.md', 'lastmod: 2026-01-01', 'lastmod: 2026-09-01');
    commit('2026-09-03', 'edit e (#1)');
    check('date written on the branch is accepted after a squash merge',
        run(['--check']).code === 0, run(['--check']).out);

    edit('songs/g1.md', 'Translation of g1.', 'New g1.');
    edit('songs/g1.md', 'lastmod: 2026-01-01', 'lastmod: 2026-09-20');
    commit('2026-09-10', 'edit g1 with a date in the future');
    check('a date later than its commit is reported', run(['--check']).code === 1);
    run([], 'c\n');
    check('and corrected to the commit date', getDate(read('songs/g1.md')) === '2026-09-10');
    commit('2026-09-11', 'fix g1 date');

    // --- time zones --------------------------------------------------------
    edit('songs/g2.md', 'Translation of g2.', 'New g2.');
    commit('2026-10-01T00:30:00+0300', 'edit g2 just after midnight, UTC+3');
    run([], 'c\n', { TZ: 'UTC' });
    check('the date is the commit day in the commit\'s own time zone',
        getDate(read('songs/g2.md')) === '2026-10-01', getDate(read('songs/g2.md')));
    commit('2026-10-02', 'g2 date');
    check('same result in any machine time zone',
        run(['--check'], '', { TZ: 'UTC' }).code === 0 &&
        run(['--check'], '', { TZ: 'Pacific/Honolulu' }).code === 0 &&
        run(['--check'], '', { TZ: 'Pacific/Kiritimati' }).code === 0);

    // --- preconditions -----------------------------------------------------
    edit('songs/f.md', 'verse line two', 'verse line 2');
    const dirty = run([], '');
    check('uncommitted content changes stop the run', dirty.code === 1 && dirty.out.includes('songs/f.md'), dirty.out);
    git(['checkout', '--', 'songs/f.md']);

    // --- unit --------------------------------------------------------------
    let threw = false;
    try { setDate('# No front matter\n', '2026-01-01'); } catch (ex) { threw = true; }
    check('setDate refuses a file without front matter', threw);
    check('setDate puts a new date last',
        setDate('---\na: 1\nstyles:\n  x: 1\n---\n\nbody\n', '2026-01-02') ===
            '---\na: 1\nstyles:\n  x: 1\nlastmod: 2026-01-02\n---\n\nbody\n');
} catch (error) {
    failures++;
    console.log('❌ Test script crashed:', error.stack || error);
} finally {
    fs.rmSync(repo, { recursive: true, force: true });
}

console.log('\n' + '='.repeat(50));
if (failures) {
    console.log(`❌ ${failures} lastmod test(s) failed!`);
    process.exit(1);
}
console.log('✅ All lastmod tests passed!');
