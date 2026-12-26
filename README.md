# Jokalala CLI Scan

Run [jokalala-cli](https://www.npmjs.com/package/jokalala-cli) in GitHub Actions to find security vulnerabilities in source code. The action writes a SARIF 2.1.0 report, can upload that report to GitHub Code Scanning, and fails the workflow when findings meet or exceed the configured severity.

By default the scan runs locally with the Rust backend. No API key is required.

The action installs `jokalala-cli` 0.4.2, scans the paths you specify, saves the SARIF report as a workflow artifact, and then applies the severity gate. The report is uploaded even when the scan finds blocking issues, because the gate runs after the upload steps.

## Requirements

- A GitHub-hosted or self-hosted runner with Node.js available. The action installs Node.js 24.
- `actions/checkout` before this action, so the repository files are present.
- Network access to npm during the install step. `offline: 'true'` stops the scan from sending source code over the network. It does not skip the npm install.
- For `backend: cloud`, a Jokalala API key stored in a repository secret.
- For `upload-sarif: 'true'`, the workflow permission `security-events: write`.

Supported runners include Linux, Windows, and macOS, on x64 and ARM64, matching the published `jokalala-cli` binaries.

The local analyzer scans JavaScript, TypeScript, Python, Java, Groovy, C#, Go, Rust, Ruby, PHP, C, and C++.

## Usage

Create `.github/workflows/security.yml`:

```yaml
name: Security scan

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  jokalala:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: jkalala/jokalala-action@v1
        with:
          files: '.'
          fail-on: high
```

`@v1` follows the latest v1 release. For stricter supply-chain control, pin the action to the full commit SHA of a release tag:

```yaml
- uses: jkalala/jokalala-action@0123456789abcdef0123456789abcdef01234567 # replace with the release commit
```

## Upload to GitHub Code Scanning

Grant `security-events: write` and set `upload-sarif: 'true'`. The action uploads the report before it fails the job, so you do not need `if: always()` on a separate upload step.

```yaml
name: Security scan

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read
  security-events: write

jobs:
  jokalala:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: jkalala/jokalala-action@v1
        with:
          files: '.'
          fail-on: high
          upload-sarif: 'true'
```

On pull requests from forks, GitHub provides a read-only token. The action skips the Code Scanning upload and writes a warning. The scan, the severity gate, and the workflow artifact still run.

By default the action also saves the SARIF report as a workflow artifact. Those reports can include excerpts of source code. Set `upload-artifact: 'false'` if you do not want that copy retained.

## Cloud analysis

```yaml
- uses: jkalala/jokalala-action@v1
  with:
    backend: cloud
    api-key: ${{ secrets.JOKALALA_API_KEY }}
```

`backend: cloud` requires `api-key`. With the default empty `no-llm` value, cloud scans leave LLM analysis enabled. Set `no-llm: 'true'` to disable it. `offline: 'true'` cannot be combined with `backend: cloud`.

## Scan a subset of files

`files` accepts paths or globs separated by spaces. For a path that contains spaces, put each path on its own line.

```yaml
- uses: jkalala/jokalala-action@v1
  with:
    files: |
      src
      packages/api
```

`working-directory` changes the directory in which the scan runs. `sarif-file` is relative to that directory.

## Scanner policy

The scanner reads configuration, baselines, and ignore comments from a trusted Git revision so a pull request cannot weaken the gate by editing those files.

- Pull requests fetch the base branch and read policy from that revision.
- Merge queue runs read policy from the merge group's base commit.
- Pushes, scheduled runs, manual runs, and releases on the default branch read policy from the checked-out tree.
- Other branches read policy from the default branch.

Set `diff-base` to pin a trusted revision. Set `allow-worktree-policy: 'true'` only for trusted code, because that option reads policy from the working tree. Do not set both options.

The action fetches the base branch and, when the checkout is shallow, the history needed to compare it with the current commit. A normal `actions/checkout` is enough for pull requests, including pull requests from forks.

## Dependency auditing

Dependency auditing is off by default. Set `sca: 'true'` to query OSV. `sca: 'true'` cannot be combined with `offline: 'true'`.

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `files` | `.` | Paths or globs to scan. Separate them with spaces, or put one path on each line when a path contains spaces. |
| `fail-on` | `high` | Minimum severity that fails the workflow: `low`, `medium`, `high`, or `critical`. |
| `backend` | `rust` | `rust` for local analysis, or `cloud` for cloud analysis. |
| `offline` | `false` | Run the local analyzer without sending scan data over the network. The npm install still needs network access. |
| `no-llm` | Depends on backend | Disable LLM analysis. The default is `true` for `rust` and `false` for `cloud`. |
| `sca` | `false` | Enable dependency auditing through OSV. |
| `api-key` | Empty | Jokalala cloud API key. Required when `backend` is `cloud`. Store it in a repository secret. |
| `api-url` | `https://jokalala.com` | Cloud API base URL. |
| `cli-version` | `0.4.2` | Exact npm version of `jokalala-cli`, or `latest`. |
| `diff-base` | Automatic | Trusted Git revision from which to read scanner policy. |
| `allow-worktree-policy` | `false` | Read scanner policy from the current working tree. Enable this only for trusted code. |
| `allow-empty` | `false` | Succeed when the selected paths contain no supported source files. |
| `sarif-file` | `jokalala-results.sarif` | Report path, relative to `working-directory`. |
| `upload-sarif` | `false` | Upload the report to GitHub Code Scanning. Requires `security-events: write`. |
| `upload-artifact` | `true` | Save the report as a workflow artifact. |
| `working-directory` | `.` | Directory in which to run the scan. |

Boolean inputs accept `true` or `false`.

## Outputs

| Output | Description |
| --- | --- |
| `sarif-file` | Absolute path to the SARIF report. |
| `exit-code` | Scan result: `0` when the scan succeeds, `1` when findings meet the `fail-on` threshold, and another nonzero value when the scan cannot run. |
| `upload-sarif` | `true` when the action will upload the report to GitHub Code Scanning. |

The action step fails when `exit-code` is not `0`. Read the outputs from an earlier step with `id` if a later step needs them:

```yaml
- id: scan
  uses: jkalala/jokalala-action@v1
  continue-on-error: true
- run: echo "Scan exit code ${{ steps.scan.outputs.exit-code }}"
```

## Time limits

`jokalala-cli` 0.4.2 stops a single file after 15 seconds and a repository scan after 180 seconds.

When the repository limit is reached, the scanner stops the remaining files and still writes a SARIF report. That report contains the findings from files that finished. Files that did not finish are recorded as incomplete, and the scan exits with code `1`. The action uploads that report when a report was written, then fails the job. A timeout is therefore a failed scan with a partial report.

Large repositories can reach the repository limit. Narrow `files`, or scan packages in separate jobs, when a full-repository scan times out.

## License

[MIT](LICENSE)
