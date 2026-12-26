'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

function fail(message) {
  console.error(`::error::${message.replace(/[\r\n]+/g, ' ')}`);
  process.exit(2);
}

function output(name, value) {
  if (/[\r\n]/.test(String(value))) fail(`Invalid newline in output ${name}.`);
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
  }
}

function bool(name, fallback = false) {
  const raw = (process.env[name] ?? '').trim().toLowerCase();
  if (raw === '') return fallback;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return fail(`${name} must be true or false.`);
}

function findNpm() {
  const candidates = [
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const name of ['npm', 'npm.cmd']) {
      const candidate = path.join(dir, name);
      try {
        const real = fs.realpathSync(candidate);
        if (real.endsWith('npm-cli.js')) candidates.push(real);
        candidates.push(path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'));
      } catch (_) {
        // Continue searching PATH.
      }
    }
  }
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) fail('Could not locate npm.');
  return found;
}

function install() {
  const version = (process.env.JK_CLI_VERSION || '').trim();
  if (!/^(latest|[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)$/.test(version)) {
    fail('cli-version must be an exact version such as 0.4.2, or latest.');
  }
  const prefix = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'jokalala-action-'));
  const result = spawnSync(process.execPath, [
    findNpm(), 'install', '--prefix', prefix, '--no-audit', '--no-fund',
    '--include=optional', `jokalala-cli@${version}`,
  ], { stdio: 'inherit', cwd: prefix });
  if (result.error) fail(`Failed to install jokalala-cli: ${result.error.message}`);
  if (result.status !== 0) process.exit(result.status || 2);

  const pkgDir = path.join(prefix, 'node_modules', 'jokalala-cli');
  const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
  const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin.jokalala;
  output('cli', path.join(pkgDir, bin));
}

function git(args) {
  return spawnSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function validRef(ref) {
  return Boolean(ref) && !ref.startsWith('-') && !/[\s\x00-\x1f]/.test(ref);
}

function resolveCommit(ref) {
  if (!validRef(ref)) return null;
  const r = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return r.status === 0 ? r.stdout.trim() : null;
}

function fetchBranch(branch, sha) {
  if (sha) {
    const local = resolveCommit(sha);
    if (local) return local;
  }
  if (!branch || !validRef(branch)) return null;
  const check = git(['check-ref-format', `refs/heads/${branch}`]);
  if (check.status !== 0) fail('Invalid base branch name.');

  const target = 'refs/jokalala-action/base';
  const source = sha && /^[0-9a-f]{40,64}$/i.test(sha) ? sha : `refs/heads/${branch}`;
  let fetched = git(['fetch', '--no-tags', 'origin', `+${source}:${target}`]);
  if (fetched.status !== 0 && source !== `refs/heads/${branch}`) {
    fetched = git(['fetch', '--no-tags', 'origin', `+refs/heads/${branch}:${target}`]);
  }
  if (fetched.status === 0) {
    const commit = resolveCommit(target);
    if (commit) return commit;
  }
  return resolveCommit(`refs/remotes/origin/${branch}`);
}

function ensureMergeBase(base) {
  if (git(['merge-base', 'HEAD', base]).status === 0) return;
  // Pull request checkouts are often depth 1, so the base commit is missing
  // until the action fetches the connecting history.
  git(['fetch', '--no-tags', '--unshallow', 'origin']);
  if (git(['merge-base', 'HEAD', base]).status === 0) return;
  git(['fetch', '--no-tags', 'origin', base]);
  if (git(['merge-base', 'HEAD', base]).status !== 0) {
    fail(`Could not find a merge base between HEAD and ${base}. Check out the repository with full history.`);
  }
}

function policyArgs() {
  const explicit = (process.env.JK_DIFF_BASE || '').trim();
  const allowWorktree = bool('JK_ALLOW_WORKTREE_POLICY');
  if (explicit && allowWorktree) {
    fail('Set either diff-base or allow-worktree-policy, not both.');
  }
  if (explicit) {
    if (!validRef(explicit)) fail('Invalid diff-base.');
    ensureMergeBase(explicit);
    return ['--diff-base', explicit];
  }
  if (allowWorktree) return ['--allow-worktree-policy'];

  const event = process.env.GITHUB_EVENT_NAME || '';
  const defaultBranch = process.env.JK_DEFAULT_BRANCH || '';
  const prBranch = process.env.GITHUB_BASE_REF || '';

  if (prBranch) {
    const base = fetchBranch(prBranch, process.env.JK_PR_BASE_SHA || '');
    if (!base) fail(`Could not fetch the pull request base branch ${prBranch}.`);
    ensureMergeBase(base);
    return ['--diff-base', base];
  }

  const mergeBase = process.env.JK_MERGE_BASE_SHA || '';
  if (event === 'merge_group' && mergeBase) {
    const base = resolveCommit(mergeBase) || fetchBranch(defaultBranch, mergeBase);
    if (!base) fail('Could not fetch the merge group base commit.');
    ensureMergeBase(base);
    return ['--diff-base', base];
  }

  const trustedEvent = ['push', 'schedule', 'workflow_dispatch', 'release'].includes(event);
  if (trustedEvent && defaultBranch && process.env.GITHUB_REF === `refs/heads/${defaultBranch}`) {
    return ['--allow-worktree-policy'];
  }

  if (defaultBranch) {
    const base = fetchBranch(defaultBranch, '');
    if (base) {
      ensureMergeBase(base);
      return ['--diff-base', base];
    }
  }
  return fail('Could not determine a trusted policy revision. Set diff-base, or set allow-worktree-policy to true for a trusted branch.');
}

function parseFiles(raw) {
  const text = (raw || '').trim();
  if (!text) fail('files must contain at least one path or glob.');
  const files = /[\r\n]/.test(text)
    ? text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    : text.split(/\s+/);
  for (const file of files) {
    if (file.startsWith('-')) fail(`Invalid scan path ${file}: paths cannot start with '-'.`);
  }
  return files;
}

function scan() {
  const cli = process.env.JK_CLI;
  if (!cli || !fs.existsSync(cli)) fail('The jokalala-cli installation was not found.');

  const files = parseFiles(process.env.JK_FILES);
  const failOn = (process.env.JK_FAIL_ON || 'high').trim();
  if (!['low', 'medium', 'high', 'critical'].includes(failOn)) {
    fail('fail-on must be low, medium, high, or critical.');
  }
  const backend = (process.env.JK_BACKEND || 'rust').trim();
  if (!['rust', 'cloud'].includes(backend)) fail('backend must be rust or cloud.');

  const offline = bool('JK_OFFLINE');
  const noLlm = bool('JK_NO_LLM', backend === 'rust');
  const sca = bool('JK_SCA');
  const allowEmpty = bool('JK_ALLOW_EMPTY');
  const uploadSarif = bool('JK_UPLOAD_SARIF');

  if (offline && backend === 'cloud') fail('offline cannot be combined with backend: cloud.');
  if (offline && sca) fail('offline cannot be combined with sca: true.');
  if (backend === 'cloud' && !process.env.JOKALALA_API_KEY) {
    fail('backend: cloud requires api-key.');
  }

  const reportInput = process.env.JK_SARIF_FILE || 'jokalala-results.sarif';
  if (/[\r\n]/.test(reportInput)) fail('Invalid sarif-file.');
  const report = path.resolve(reportInput);
  fs.mkdirSync(path.dirname(report), { recursive: true });
  try {
    fs.lstatSync(report);
    fs.unlinkSync(report);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const args = [
    'scan',
    '--output', 'sarif',
    '--output-file', report,
    '--fail-on', failOn,
    ...policyArgs(),
  ];
  if (offline) args.push('--offline');
  else args.push('--backend', backend);
  if (noLlm) args.push('--no-llm');
  if (sca) args.push('--sca');
  else args.push('--no-sca');
  if (allowEmpty) args.push('--allow-empty');
  args.push('--', ...files);

  const env = { ...process.env };
  if (!env.JOKALALA_API_KEY) delete env.JOKALALA_API_KEY;
  const result = spawnSync(process.execPath, [cli, ...args], { stdio: 'inherit', env });
  let code = result.status;
  if (result.error) {
    console.error(`::error::Failed to run jokalala-cli: ${result.error.message}`);
    code = 2;
  } else if (code === null || code === undefined) {
    console.error(`::error::jokalala-cli terminated by ${result.signal || 'an unknown error'}.`);
    code = 2;
  }

  const exists = fs.existsSync(report) && fs.lstatSync(report).isFile();
  if (code === 0 && !exists) {
    console.error('::error::jokalala-cli did not produce a SARIF report.');
    code = 2;
  }

  output('sarif-file', report);
  output('exit-code', code);
  output('has-report', exists ? 'true' : 'false');

  let upload = uploadSarif && exists;
  if (upload && process.env.JK_FORK_PR === 'true') {
    console.log('::warning::Skipping SARIF upload for a pull request from a fork because its token is read-only.');
    upload = false;
  }
  output('upload-sarif', upload ? 'true' : 'false');
  output('artifact-name', `jokalala-sarif-${process.env.GITHUB_RUN_ATTEMPT || '1'}-${Date.now()}`);
}

function finish() {
  const raw = process.env.JK_EXIT_CODE;
  if (raw === undefined || raw === '' || !/^\d+$/.test(raw)) {
    fail('The security scan did not complete.');
  }
  process.exit(Number(raw));
}

const mode = process.argv[2];
if (mode === 'install') install();
else if (mode === 'scan') scan();
else if (mode === 'finish') finish();
else fail('Unknown action phase.');
