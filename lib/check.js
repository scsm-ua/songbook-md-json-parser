const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

/**
 * The checks of a songbook, as run by the GitHub workflows.
 *
 * This is the one place that says which checks exist. Both reusable workflows
 * (songbook-validate.yml and songbook-build.yml) run `songbook-check` and only read its results,
 * so a check added here runs in both.
 *
 * Every check runs even when an earlier one fails, so one run shows all problems.
 */

// A comment on a pull request can hold 65536 characters.
const MAX_OUTPUT = 60000;
const MAX_BUILT_LINES = 30;

const PARSER_DIR = path.join(__dirname, '..');

/** Run a shell command in the songbook root. stdout and stderr come back as one text, in order. */
function shell(command, projectDir) {
    const bin = path.join(projectDir, 'node_modules', '.bin');
    const result = spawnSync('sh', ['-c', `{ ${command}\n} 2>&1`], {
        cwd: projectDir,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        env: Object.assign({}, process.env, { PATH: `${bin}${path.delimiter}${process.env.PATH}` })
    });
    if (result.error) {
        return { outcome: 'failure', output: `Could not run "${command}": ${result.error.message}` };
    }
    return { outcome: result.status === 0 ? 'success' : 'failure', output: (result.stdout || '').trimEnd() };
}

/** Run a script of the songbook's package.json, the way `npm run <name>` does. */
function script(name, projectDir) {
    let scripts;
    try {
        scripts = JSON.parse(fs.readFileSync(path.join(projectDir, 'package.json'), 'utf8')).scripts || {};
    } catch (error) {
        return { outcome: 'failure', output: `Could not read package.json: ${error.message}` };
    }
    if (!scripts[name]) {
        return { outcome: 'failure', output: `package.json has no "${name}" script` };
    }
    return shell(scripts[name], projectDir);
}

const quote = text => `'${String(text).replace(/'/g, `'\\''`)}'`;
const block = (output, language = '') => `\`\`\`${language}\n${output}\n\`\`\``;

const CHECKS = [
    {
        id: 'built',
        label: 'Build committed',
        // Meant to run right after the build: any difference from the commit means json/ was not rebuilt.
        enabled: options => options.built,
        run: projectDir => {
            const status = shell('git status --porcelain -- json', projectDir);
            if (status.outcome === 'failure') return status;
            if (!status.output) return { outcome: 'success', output: 'json/ is up to date' };
            const lines = status.output.split('\n');
            const shown = lines.slice(0, MAX_BUILT_LINES);
            if (lines.length > MAX_BUILT_LINES) shown.push(`... and ${lines.length - MAX_BUILT_LINES} more`);
            return {
                outcome: 'failure',
                output: `json/ differs from the build result: ${lines.length} file(s)\n${shown.join('\n')}`
            };
        },
        comment: output => `## ❌ Project Is Not Built\n\n${block(output)}\n\n` +
            'To fix, do one of:\n' +
            '- add the label `build` to this pull request;\n' +
            '- run the "Build Songbook" workflow for this branch in the Actions tab;\n' +
            '- run `npm run build` and commit `json/`.'
    },
    {
        id: 'test',
        label: 'JSON validation',
        enabled: () => true,
        run: projectDir => script('test', projectDir),
        comment: output => `## ❌ Validation Failed\n\n<details><summary>Error Details</summary>\n\n${block(output)}\n\n</details>`
    },
    {
        id: 'test-authors',
        label: 'Authors list',
        enabled: (options, projectDir) => fs.existsSync(path.join(projectDir, 'authors.log')),
        run: projectDir => script('test:authors', projectDir),
        comment: output => `## ❌ Authors List Changed\n\n${block(output, 'diff')}\n\n` +
            'Update the baseline: `npm run update-authors`'
    },
    {
        id: 'lastmod',
        label: 'Last modified dates',
        enabled: options => options.lastmod,
        run: projectDir => shell(
            `${quote(process.execPath)} ${quote(path.join(PARSER_DIR, 'bin', 'lastmod.js'))} --check`, projectDir),
        comment: output => `## ❌ Last Modified Dates Outdated\n\n${block(output)}\n\n` +
            'Update `meta.lastmod`: `npm run lastmod`, then `npm run build` and commit.'
    }
];

/**
 * Run the checks.
 *
 * @param {object} options
 * @param {string} options.projectDir - Songbook root (default: process.cwd())
 * @param {boolean} options.built - Also check that the committed json/ equals the build result (default: false)
 * @param {boolean} options.lastmod - Check meta.lastmod with songbook-lastmod --check (default: true)
 * @param {function} options.log - Where progress goes (default: console.log)
 * @returns {{exitCode: number, checks: Array<{id, label, outcome, output, comment}>}}
 *   outcome is 'success', 'failure' or 'skipped'; comment is the pull request comment of a failed check.
 */
function check(options = {}) {
    const { projectDir = process.cwd(), built = false, lastmod = true, log = console.log } = options;
    const settings = { built, lastmod };
    const checks = [];

    for (const item of CHECKS) {
        log(`=== ${item.label} ===`);
        let result = { outcome: 'skipped', output: '' };
        if (item.enabled(settings, projectDir)) {
            result = item.run(projectDir);
        }
        if (result.output) log(result.output);
        log(`${{ success: '✓', failure: '✗', skipped: '-' }[result.outcome]} ${item.label}: ${result.outcome}\n`);

        let output = result.output;
        if (output.length > MAX_OUTPUT) {
            output = `${output.slice(0, MAX_OUTPUT)}\n... (${output.length - MAX_OUTPUT} more characters)`;
        }
        checks.push({
            id: item.id,
            label: item.label,
            outcome: result.outcome,
            output,
            comment: result.outcome === 'failure' ? item.comment(output) : null
        });
    }

    const failed = checks.filter(item => item.outcome === 'failure');
    log(failed.length ? `✗ Failed: ${failed.map(item => item.label).join(', ')}` : '✓ All checks passed');
    return { exitCode: failed.length ? 1 : 0, checks };
}

/**
 * Hand the results to the GitHub workflow that runs the command.
 * Step outputs: one per check (`<id>=<outcome>`), `failed` (labels, comma separated),
 * `results` (JSON, label to outcome) and `report` (path of a JSON file with the full results).
 * Does nothing outside GitHub Actions.
 */
function writeGithubOutput(checks, env = process.env) {
    if (!env.GITHUB_OUTPUT) return null;
    const report = path.join(env.RUNNER_TEMP || os.tmpdir(), 'songbook-check-report.json');
    fs.writeFileSync(report, JSON.stringify(checks, null, 2));

    const results = {};
    checks.forEach(item => { results[item.label] = item.outcome; });
    const failed = checks.filter(item => item.outcome === 'failure').map(item => item.label);
    const lines = checks.map(item => `${item.id}=${item.outcome}`);
    lines.push(`failed=${failed.join(', ')}`, `results=${JSON.stringify(results)}`, `report=${report}`);
    fs.appendFileSync(env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
    return report;
}

module.exports = { check, writeGithubOutput };
