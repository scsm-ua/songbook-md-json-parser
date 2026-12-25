/**
 * Maintain `meta.lastmod` (last content change, YYYY-MM-DD) in song and page markdown files.
 *
 * The date comes from git history. A commit counts only if it changed the body of the file:
 * meta-only, whitespace-only and rename-only commits are passed over automatically. For the
 * rest an operator decides per file whether it was a content change or a refactor. Refactor
 * decisions are stored in `lastmod-skips.json` in the songbook root.
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execFileSync } = require('child_process');
const yaml = require('js-yaml');
const { Song } = require('./Song');
const { Page } = require('./Page');

const SKIPS_FILE = 'lastmod-skips.json';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const FRONT_MATTER_RE = /^---\n([\s\S]*?)\n---/;
const META_KEY = 'lastmod';
const DATE_LINE_RE = new RegExp(`^${META_KEY}:.*$`, 'm');

// Thrown while collecting which file versions have to be loaded.
const NEED_BLOB = new Error('blob not loaded');

// Same answer needed this many times in a row before "apply to all" is offered.
const APPLY_ALL_AFTER = 3;

const CONTENT_DIRS = [
    { dir: 'songs', kind: 'song' },
    { dir: 'pages', kind: 'page' }
];

// ---------------------------------------------------------------------------
// Front matter text helpers
// ---------------------------------------------------------------------------

/**
 * Read `lastmod` from the front matter. Returns null when there is none or it is not YYYY-MM-DD.
 */
function getDate(text) {
    const match = text.match(FRONT_MATTER_RE);
    if (!match) return null;
    let meta;
    try {
        meta = yaml.load(match[1], { schema: yaml.CORE_SCHEMA });
    } catch (ex) {
        return null;
    }
    const date = meta && meta[META_KEY];
    return typeof date === 'string' && DATE_RE.test(date) ? date : null;
}

/**
 * Set `lastmod` in the front matter. Only the `lastmod:` line changes; a new one goes last.
 */
function setDate(text, date) {
    const match = text.match(FRONT_MATTER_RE);
    if (!match) {
        throw new Error('no front matter');
    }
    const frontMatter = match[1];
    const line = `${META_KEY}: ${date}`;
    const updated = DATE_LINE_RE.test(frontMatter)
        ? frontMatter.replace(DATE_LINE_RE, line)
        : `${frontMatter}\n${line}`;
    return `---\n${updated}\n---${text.slice(match[0].length)}`;
}

/**
 * The text without its `lastmod:` line. Used to tell date-only edits from other edits.
 */
function stripDate(text) {
    const match = text.match(FRONT_MATTER_RE);
    if (!match) return text;
    const frontMatter = match[1].split('\n').filter(l => !DATE_LINE_RE.test(l)).join('\n');
    return `---\n${frontMatter}\n---${text.slice(match[0].length)}`;
}

/**
 * What the reader sees: the parsed file without meta. Null when it cannot be parsed.
 */
function bodySignature(text, kind) {
    const consoleError = console.error;
    console.error = () => {}; // the parser reports unknown lines there
    try {
        if (kind === 'page') {
            return JSON.stringify(new Page({ text }).json.body);
        }
        const json = Object.assign({}, new Song({ text }).json);
        delete json.meta;
        delete json.attributes; // old-style meta lines, merged into meta on render
        return JSON.stringify(json);
    } catch (ex) {
        return null;
    } finally {
        console.error = consoleError;
    }
}

// ---------------------------------------------------------------------------
// Skips store
// ---------------------------------------------------------------------------

function loadSkips(file) {
    if (!fs.existsSync(file)) {
        return { version: 1, commits: {} };
    }
    const skips = JSON.parse(fs.readFileSync(file, 'utf8'));
    skips.commits = skips.commits || {};
    return skips;
}

function hasSkip(skips, entry) {
    const commit = skips.commits[entry.sha];
    return !!commit && commit.files.includes(entry.path);
}

function addSkip(skips, entry) {
    const commit = skips.commits[entry.sha] || (skips.commits[entry.sha] = {
        date: entry.date,
        subject: entry.subject,
        files: []
    });
    if (!commit.files.includes(entry.path)) {
        commit.files.push(entry.path);
    }
}

function saveSkips(file, skips) {
    const commits = {};
    Object.keys(skips.commits).sort().forEach(sha => {
        const c = skips.commits[sha];
        commits[sha] = { date: c.date, subject: c.subject, files: c.files.slice().sort() };
    });
    fs.writeFileSync(file, JSON.stringify({ version: 1, commits }, null, 2) + '\n', 'utf8');
}

// ---------------------------------------------------------------------------
// Git
// ---------------------------------------------------------------------------

function createGit(projectDir) {
    const exec = (cwd, args, options = {}) => execFileSync(
        'git',
        ['-c', 'core.quotePath=false', ...args],
        { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], ...options }
    );

    let top, prefix;
    try {
        top = exec(projectDir, ['rev-parse', '--show-toplevel']).trim();
        prefix = exec(projectDir, ['rev-parse', '--show-prefix']).trim();
    } catch (ex) {
        throw new Error(`Not a git repository: ${projectDir}`);
    }

    const git = (args, options) => exec(top, args, options);
    const blobs = new Map();

    return {
        prefix,
        run: git,

        isShallow() {
            return git(['rev-parse', '--is-shallow-repository']).trim() === 'true';
        },

        /** File content at `<rev>:<path>`, or null when it does not exist. */
        blob(spec) {
            if (!blobs.has(spec)) {
                let text = null;
                try {
                    text = git(['show', spec]);
                } catch (ex) {
                    // no such path at that revision
                }
                blobs.set(spec, text);
            }
            return blobs.get(spec);
        },

        hasBlob(spec) {
            return blobs.has(spec);
        },

        /** Load many blobs with one git process instead of one process each. */
        loadBlobs(specs) {
            specs = specs.filter(spec => !blobs.has(spec));
            if (!specs.length) return;
            const out = execFileSync('git', ['cat-file', '--batch'], {
                cwd: top,
                input: specs.join('\n') + '\n',
                maxBuffer: 1024 * 1024 * 1024,
                stdio: ['pipe', 'pipe', 'pipe']
            });
            let pos = 0;
            specs.forEach(spec => {
                const end = out.indexOf(10, pos);
                const header = out.toString('utf8', pos, end);
                pos = end + 1;
                const m = header.match(/^[0-9a-f]+ (\w+) (\d+)$/);
                if (!m) {
                    blobs.set(spec, null); // "<spec> missing"
                    return;
                }
                const size = Number(m[2]);
                blobs.set(spec, m[1] === 'blob' ? out.toString('utf8', pos, pos + size) : null);
                pos += size + 1;
            });
        },

        /**
         * Commits that touched each file, newest first, following renames:
         * Map<repoPath, entries>. `path` is the file's path at that commit,
         * `oldPath` its path just before. One `git log` for the whole repo.
         */
        histories(repoPaths) {
            const result = new Map(repoPaths.map(p => [p, []]));
            // Name the file has at the point of history being read -> its current name.
            const tracked = new Map(repoPaths.map(p => [p, p]));
            const out = git(['log', '-M', '--name-status', '--format=%x00%H%x09%cs%x09%s']);
            out.split('\0').slice(1).forEach(chunk => {
                if (!tracked.size) return;
                const lines = chunk.split('\n').filter(Boolean);
                const [sha, date, ...subject] = lines[0].split('\t');
                const renames = [];
                lines.slice(1).forEach(line => {
                    const cols = line.split('\t');
                    const status = cols[0][0];
                    const pathAt = cols[cols.length - 1];
                    const current = tracked.get(pathAt);
                    if (!current || status === 'D') return;
                    const oldPath = status === 'A' ? null : cols[1];
                    result.get(current).push({ sha, date, subject: subject.join('\t'), status, path: pathAt, oldPath });
                    if (status === 'A') {
                        tracked.delete(pathAt); // created here: nothing older
                    } else if (status === 'R') {
                        renames.push([pathAt, oldPath, current]);
                    }
                });
                // Apply after the whole commit is read, so swaps inside one commit work.
                renames.forEach(([pathAt]) => tracked.delete(pathAt));
                renames.forEach(([, oldPath, current]) => {
                    if (!tracked.has(oldPath)) tracked.set(oldPath, current);
                });
            });
            return result;
        },

        /** Paths under the content dirs with uncommitted changes: Map<repoPath, status>. */
        dirty(dirs) {
            const result = new Map();
            if (!dirs.length) return result;
            const out = git(['status', '--porcelain', '--untracked-files=all', '--', ...dirs]);
            out.split('\n').filter(Boolean).forEach(line => {
                const status = line.slice(0, 2);
                const file = line.slice(3).split(' -> ').pop();
                result.set(file, status);
            });
            return result;
        }
    };
}

// ---------------------------------------------------------------------------
// Candidate search
// ---------------------------------------------------------------------------

/**
 * Revision spec of the file as it was just before `entries[index]`, or null for the creation.
 */
function beforeSpec(git, entries, index) {
    if (index === entries.length - 1) return null;
    const entry = entries[index];
    if (entry.status && entry.status !== 'A' && entry.oldPath) {
        const spec = `${entry.sha}^:${entry.oldPath}`;
        if (git.blob(spec) !== null) return spec;
    }
    // Merge commit or re-added file: compare with the previous commit that touched it.
    const older = entries[index + 1];
    return `${older.sha}:${older.path}`;
}

/**
 * Find the newest commit that counts as a content change.
 * Returns { entry, index, creation, before, after } plus the entries passed over.
 */
function findCandidate(git, entries, kind, skips) {
    const autoSkipped = [];
    for (let index = 0; index < entries.length; index++) {
        const entry = entries[index];
        const after = `${entry.sha}:${entry.path}`;
        const before = beforeSpec(git, entries, index);

        if (before === null) {
            // The commit that created the file cannot be skipped.
            return { entry, index, creation: true, before, after, autoSkipped };
        }
        if (hasSkip(skips, entry)) {
            continue;
        }
        const beforeText = git.blob(before);
        const afterText = git.blob(after);
        if (beforeText !== null && afterText !== null) {
            const a = bodySignature(beforeText, kind);
            const b = bodySignature(afterText, kind);
            if (a !== null && a === b) {
                autoSkipped.push(entry);
                continue;
            }
        }
        return { entry, index, creation: false, before, after, autoSkipped };
    }
    return null;
}

function addDays(date, days) {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

/**
 * The date a candidate commit stands for.
 *
 * Normally the commit date. But when the commit itself moved `meta.lastmod` forward, that date
 * is taken: a squash or rebase merge makes a new commit with the merge day (in UTC on GitHub),
 * while the date was written on the branch from the original commit. One day of slack covers
 * the time zone difference between the two.
 */
function candidateDate(git, candidate) {
    const commitDate = candidate.entry.date;
    const afterText = git.blob(candidate.after);
    const declared = afterText === null ? null : getDate(afterText);
    if (!declared) return commitDate;

    const beforeText = candidate.before === null ? null : git.blob(candidate.before);
    const previous = beforeText === null ? null : getDate(beforeText);
    const moved = declared !== previous && (!previous || declared > previous);
    return moved && declared <= addDays(commitDate, 1) ? declared : commitDate;
}

/**
 * Compare the candidate with the date in the file.
 * States: ok | set (no choice to make) | ask | warn | untracked | no-front-matter
 */
function evaluate(item, git, skips) {
    if (!item.entries.length) {
        item.state = 'untracked';
        return item;
    }
    const text = fs.readFileSync(item.absPath, 'utf8');
    if (!FRONT_MATTER_RE.test(text)) {
        item.state = 'no-front-matter';
        return item;
    }
    item.metaDate = getDate(text);
    item.candidate = findCandidate(git, item.entries, item.kind, skips);

    item.candidate.date = candidateDate(git, item.candidate);
    const date = item.candidate.date;
    if (item.metaDate === date) {
        item.state = 'ok';
    } else if (!item.metaDate) {
        item.state = item.candidate.creation ? 'set' : 'ask';
    } else if (item.metaDate < date && !item.candidate.creation) {
        item.state = 'ask';
    } else {
        item.state = 'warn';
    }
    return item;
}

function describe(item) {
    const c = item.candidate && item.candidate.entry;
    const commit = c ? `${c.sha.slice(0, 7)} ${c.date} ${c.subject}` : '';
    switch (item.state) {
        case 'untracked': return 'not committed yet';
        case 'no-front-matter': return 'no front matter';
        case 'set': return `no date; created in ${commit}`;
        case 'ask': return item.metaDate
            ? `date ${item.metaDate} is older than ${commit}`
            : `no date; last change ${commit}`;
        case 'warn': return `date ${item.metaDate} does not match the last counted change ${commit}`;
        default: return '';
    }
}

// ---------------------------------------------------------------------------
// Operator prompt
// ---------------------------------------------------------------------------

function createPrompter(input, output) {
    const rl = readline.createInterface({ input, output, terminal: !!input.isTTY && !!output.isTTY });
    const lines = [];
    const waiters = [];
    let closed = false;

    rl.on('line', line => {
        if (waiters.length) waiters.shift()(line);
        else lines.push(line);
    });
    rl.on('close', () => {
        closed = true;
        waiters.splice(0).forEach(resolve => resolve(null));
    });
    rl.on('SIGINT', () => rl.close());

    return {
        /** Next line of input, or null at end of input. */
        ask(question) {
            // Through readline, so the question stays on screen while typing.
            rl.setPrompt(question);
            rl.prompt();
            if (lines.length) return Promise.resolve(lines.shift());
            if (closed) return Promise.resolve(null);
            return new Promise(resolve => waiters.push(resolve));
        },
        pause: () => rl.pause(),
        resume: () => rl.resume(),
        close: () => rl.close()
    };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

/**
 * Update `meta.lastmod` of songs and pages from git history.
 *
 * @param {object} options
 * @param {string} options.projectDir - Songbook root (default: process.cwd())
 * @param {boolean} options.check - Only report, no prompts and no writes
 * @param {string} options.file - Limit to one file, e.g. songs/x.md
 * @param {stream} options.input - Answers (default: process.stdin)
 * @param {stream} options.output - Messages (default: process.stdout)
 * @returns {Promise<object>} { exitCode, counts }
 */
async function lastmod(options = {}) {
    const projectDir = path.resolve(options.projectDir || process.cwd());
    const input = options.input || process.stdin;
    const output = options.output || process.stdout;
    const check = !!options.check;
    const color = !!output.isTTY;
    const out = (s = '') => output.write(s + '\n');
    const fail = message => {
        out(`✗ ${message}`);
        return { exitCode: 1, counts: null };
    };

    let git;
    try {
        git = createGit(projectDir);
    } catch (ex) {
        return fail(ex.message);
    }
    if (git.isShallow()) {
        return fail('Shallow clone: full git history is needed (git fetch --unshallow).');
    }

    // Collect files.
    let items = [];
    CONTENT_DIRS.forEach(({ dir, kind }) => {
        const abs = path.join(projectDir, dir);
        if (!fs.existsSync(abs)) return;
        fs.readdirSync(abs).filter(f => f.endsWith('.md')).sort().forEach(f => {
            items.push({
                file: `${dir}/${f}`,
                repoPath: `${git.prefix}${dir}/${f}`,
                absPath: path.join(abs, f),
                kind
            });
        });
    });
    if (options.file) {
        const wanted = options.file.split(path.sep).join('/').replace(/^\.\//, '');
        items = items.filter(item => item.file === wanted);
        if (!items.length) {
            return fail(`File not found: ${options.file}`);
        }
    }

    // Uncommitted edits are not in history, so only date-only edits are allowed.
    const dirty = git.dirty(CONTENT_DIRS
        .filter(({ dir }) => fs.existsSync(path.join(projectDir, dir)))
        .map(({ dir }) => `${git.prefix}${dir}`));
    const uncommitted = items.filter(item => {
        const status = dirty.get(item.repoPath);
        if (!status || status === '??') return false;
        const head = git.blob(`HEAD:${item.repoPath}`);
        return head === null || stripDate(head) !== stripDate(fs.readFileSync(item.absPath, 'utf8'));
    });
    if (uncommitted.length) {
        uncommitted.forEach(item => out(`  ${item.file}`));
        return fail('Uncommitted changes in the files above. Commit them first.');
    }

    // Evaluate.
    const skipsFile = path.join(projectDir, SKIPS_FILE);
    const skips = loadSkips(skipsFile);
    const autoSkips = new Map(); // sha -> { entry, files: Set }
    const noteAutoSkips = item => {
        ((item.candidate && item.candidate.autoSkipped) || []).forEach(entry => {
            if (!autoSkips.has(entry.sha)) autoSkips.set(entry.sha, { entry, files: new Set() });
            autoSkips.get(entry.sha).files.add(item.file);
        });
    };

    const histories = git.histories(items.map(item => item.repoPath));
    items.forEach(item => {
        item.entries = histories.get(item.repoPath);
    });

    // Evaluate in rounds: each round finds which file versions are still needed and
    // loads them all with one git process.
    let todo = items;
    while (todo.length) {
        const wanted = new Set();
        const lazy = Object.assign({}, git, {
            blob(spec) {
                if (git.hasBlob(spec)) return git.blob(spec);
                wanted.add(spec);
                throw NEED_BLOB;
            }
        });
        todo = todo.filter(item => {
            try {
                evaluate(item, lazy, skips);
                return false;
            } catch (ex) {
                if (ex !== NEED_BLOB) throw ex;
                return true;
            }
        });
        git.loadBlobs([...wanted]);
    }
    items.forEach(noteAutoSkips);

    const counts = { files: items.length, unchanged: 0, dated: 0, skipped: 0, kept: 0, problems: 0, pending: 0 };

    const printAutoSkips = () => {
        if (!autoSkips.size) return;
        const total = [...autoSkips.values()].reduce((n, s) => n + s.files.size, 0);
        out(`\nPassed over automatically (meta, whitespace or rename only): ${total}`);
        [...autoSkips.values()]
            .sort((a, b) => b.entry.date.localeCompare(a.entry.date) || a.entry.sha.localeCompare(b.entry.sha))
            .forEach(({ entry, files }) => {
                out(`  ${entry.sha.slice(0, 7)} ${entry.date} ${entry.subject}: ${files.size}`);
            });
    };

    // --check: report only.
    if (check) {
        const notOk = items.filter(item => item.state !== 'ok');
        counts.unchanged = items.length - notOk.length;
        counts.pending = notOk.length;
        if (notOk.length) {
            out(`Files that need attention: ${notOk.length} of ${items.length}`);
            notOk.forEach(item => out(`  ${item.file}: ${describe(item)}`));
            out('\nRun songbook-lastmod to fix.');
        } else {
            out(`✓ meta.lastmod is up to date in ${items.length} files`);
        }
        return { exitCode: notOk.length ? 1 : 0, counts };
    }

    // Interactive run.
    const writeDate = item => {
        const text = fs.readFileSync(item.absPath, 'utf8');
        fs.writeFileSync(item.absPath, setDate(text, item.candidate.date), 'utf8');
        counts.dated++;
    };

    let pending = [];
    const problems = [];
    const route = item => {
        switch (item.state) {
            case 'ok': counts.unchanged++; break;
            case 'set': writeDate(item); break;
            case 'ask':
            case 'warn': pending.push(item); break;
            default: problems.push(item);
        }
    };
    items.forEach(route);

    // Word diff, with whitespace runs as words so an indentation change is visible.
    // Reverse video makes added or removed spaces show up.
    const diffCommand = item => [
        '-c', 'color.diff.old=red reverse', '-c', 'color.diff.new=green reverse',
        'diff', color ? '--word-diff=color' : '--word-diff=plain',
        '--word-diff-regex=[^[:space:]]+|[[:space:]]+',
        item.candidate.before, item.candidate.after
    ];

    // A word diff cannot show an added or removed empty line. List those separately.
    const emptyLineChanges = item => {
        const oldLines = git.blob(item.candidate.before).split('\n');
        const clip = line => (line === undefined ? '(end of file)' : line.length > 90 ? line.slice(0, 90) + '…' : line);
        const notes = [];
        const hunks = git.run(['diff', '--no-color', '-U0', item.candidate.before, item.candidate.after])
            .split(/^(?=@@ )/m).slice(1);
        hunks.forEach(hunk => {
            const [header, ...body] = hunk.split('\n').filter((line, n) => n === 0 || line !== '');
            const m = header.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
            const changed = body.filter(line => /^[-+]/.test(line));
            if (!m || !changed.length || !changed.every(line => /^[-+]\s*$/.test(line))) return;
            const removed = m[2] === undefined ? 1 : Number(m[2]);
            const added = m[4] === undefined ? 1 : Number(m[4]);
            const oldStart = Number(m[1]);
            // Lines around the place, taken from the old file.
            const above = removed ? oldStart - 1 : oldStart;
            const below = removed ? oldStart + removed : oldStart + 1;
            const what = [
                removed ? `${removed} removed` : '',
                added ? `${added} added` : ''
            ].filter(Boolean).join(', ');
            notes.push(`  empty line: ${what}, between`);
            notes.push(`      ${clip(oldLines[above - 1])}`);
            notes.push(`      ${clip(oldLines[below - 1])}`);
        });
        return notes;
    };

    const showDiff = item => {
        if (item.candidate.creation) {
            out('(the commit that created the file)');
            return;
        }
        out(git.run(['--no-pager', ...diffCommand(item)]).trimEnd());
        const notes = emptyLineChanges(item);
        if (notes.length) {
            out('\nNot visible in the diff above:');
            notes.forEach(note => out(note));
        }
    };

    const prompter = pending.length ? createPrompter(input, output) : null;

    const askOperator = async (item, left, offerAll) => {
        const { entry, creation } = item.candidate;
        const warn = item.state === 'warn';
        out('\n' + '─'.repeat(60));
        out(`${item.file}   (${left} left in this commit)`);
        out(`commit ${entry.sha.slice(0, 7)} ${entry.date} ${entry.subject}`);
        if (warn) {
            out(`⚠ date ${item.metaDate} does not match this commit, the last counted change`);
        } else if (item.metaDate) {
            out(`current date ${item.metaDate}`);
        }
        showDiff(item);

        // [key, what it does]
        const choices = [['c', warn
            ? `set the date to ${item.candidate.date}`
            : `content change: the date becomes ${item.candidate.date}`]];
        if (!creation) {
            choices.push(['s', 'refactor, not a content change: skip this commit for this file']);
        }
        if (warn) {
            choices.push(['k', `keep ${item.metaDate} for now`]);
        }
        if (offerAll) {
            choices.push(['a', `"${offerAll}" for all ${left} remaining files of this commit`]);
        }
        if (!creation) {
            choices.push(['v', 'view the whole file diff in the pager']);
        }
        choices.push(['q', 'quit, answers so far are kept']);

        const valid = choices.map(choice => choice[0]);
        const question = `Answer [${valid.join('/')}] and Enter > `;
        const help = () => {
            out('');
            choices.forEach(([key, text]) => out(`  ${key}  ${text}`));
        };

        help();
        while (true) {
            const line = await prompter.ask(question);
            if (line === null) return 'q';
            const answer = line.trim().toLowerCase();
            if (answer === 'v' && valid.includes('v')) {
                prompter.pause();
                try {
                    git.run([...diffCommand(item), '-U99999'], { stdio: 'inherit' });
                } catch (ex) {
                    // pager closed
                }
                prompter.resume();
                continue;
            }
            if (valid.includes(answer)) return answer;
            help();
        }
    };

    let quit = false;
    while (pending.length && !quit) {
        // Largest candidate commit first, so "apply to all" covers the most files.
        const groups = new Map();
        pending.forEach(item => {
            const sha = item.candidate.entry.sha;
            if (!groups.has(sha)) groups.set(sha, []);
            groups.get(sha).push(item);
        });
        const group = [...groups.values()].sort((a, b) =>
            b.length - a.length ||
            b[0].candidate.entry.date.localeCompare(a[0].candidate.entry.date) ||
            a[0].candidate.entry.sha.localeCompare(b[0].candidate.entry.sha)
        )[0].sort((a, b) => a.file.localeCompare(b.file));
        pending = pending.filter(item => !group.includes(item));

        let last = null;
        let streak = 0;
        let applyAll = null;

        for (let k = 0; k < group.length; k++) {
            const item = group[k];
            let answer = applyAll;
            if (!answer || (answer === 's' && item.candidate.creation)) {
                answer = await askOperator(item, group.length - k, streak >= APPLY_ALL_AFTER ? last : null);
            }
            if (answer === 'q') {
                pending.push(...group.slice(k));
                quit = true;
                break;
            }
            if (answer === 'a') {
                applyAll = last;
                answer = last;
            }

            if (answer === 'c') {
                writeDate(item);
            } else if (answer === 's') {
                addSkip(skips, item.candidate.entry);
                saveSkips(skipsFile, skips);
                counts.skipped++;
                evaluate(item, git, skips);
                noteAutoSkips(item);
                route(item);
            } else if (answer === 'k') {
                counts.kept++;
            }

            if (answer === 'c' || answer === 's') {
                streak = answer === last ? streak + 1 : 1;
                last = answer;
            } else {
                streak = 0;
                last = null;
            }
        }
    }
    if (prompter) prompter.close();

    counts.pending = pending.length;
    counts.problems = problems.length;

    printAutoSkips();
    if (problems.length) {
        out(`\nProblems: ${problems.length}`);
        problems.forEach(item => out(`  ${item.file}: ${describe(item)}`));
    }
    out('\nSummary:');
    out(`  files:               ${counts.files}`);
    out(`  date unchanged:      ${counts.unchanged}`);
    out(`  date written:        ${counts.dated}`);
    out(`  skips recorded:      ${counts.skipped}`);
    if (counts.kept) out(`  kept with a warning: ${counts.kept}`);
    if (counts.pending) out(`  not decided (quit):  ${counts.pending}`);
    if (counts.dated) out('\nNow run: npm run build');

    return { exitCode: problems.length ? 1 : 0, counts };
}

module.exports = {
    lastmod,
    getDate,
    setDate,
    stripDate,
    bodySignature,
    SKIPS_FILE
};
