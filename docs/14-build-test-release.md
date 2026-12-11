# 14. Build, test, release and repo inventory

Scope: everything around the app source of Munder Difflin 0.6.0 (`package.json` version `0.6.0`): toolchain, build pipeline, native modules, packaging, CI, release process, tests, and the non-app content that shares the repository. Facts are taken from the files named in each section. Anything not confirmed from a file is marked "unverified".

Read state: the working clone is shallow (`git rev-parse --is-shallow-repository` prints `true`; 3 commits visible), so history comes from `CHANGELOG.md`, tags and one tag message, not from `git log`.

---

## 1. Toolchain and versions

| Item | Declared | Installed in this checkout | Source |
|---|---|---|---|
| Node | `engines.node: ">=20 <25"`; `.nvmrc` = `22` | v22.23.4 | `package.json`, `.nvmrc` |
| Electron | `^32.2.0` | 32.3.3 | `package.json` |
| electron-vite | `^2.3.0` | 2.3.0 | |
| Vite | `^5.4.8` | 5.4.21 | |
| TypeScript | `^5.6.3` | 5.9.3 | |
| electron-builder | `^25.1.8` | 25.1.8 | |
| @electron/rebuild | `^3.7.0` | 3.7.2 | |
| @electron/notarize | `^2.5.0` | n/a | used only by `build/notarize.cjs` |
| node-pty | `^1.0.0` | 1.1.0 | native |
| better-sqlite3 | `^11.10.0` | 11.10.0 | native |
| React / react-dom | `^18.3.1` | 18.3.1 | |
| pixi.js | `^8.5.1` | 8.18.1 | office floor |
| @xterm/xterm | `^5.5.0` | 5.5.0 | plus addons fit 0.10, unicode11 0.9, webgl 0.19 |
| monaco-editor | `^0.52.2` | n/a | plus `@monaco-editor/react ^4.7.0` |
| zustand | `^4.5.5` | n/a | renderer state |
| i18next / react-i18next | `^26.3.6` / `^17.0.11` | n/a | 11 locale files in `src/renderer/src/i18n/locales/` |

Other runtime dependencies: CodeMirror 6 packages and `@uiw/react-codemirror`, `@openai/agents-realtime` (voice), `posthog-node` (analytics, no-op without a build-time key), `ws`, `tunnelmole`, `react-markdown` + `remark-gfm`.

Dependencies declared but with no import found by `grep` under `src/` and `resources/` (unverified beyond grep): `localtunnel` (replaced by tunnelmole in 0.2.3), `libsodium-wrappers`, `blobatar`. `commit-graph` has one textual hit; the changelog (0.3.8) says the commit history "is now drawn directly", so it is probably dead too (unverified).

No linter, formatter or test framework is configured: there is no ESLint, Prettier, Vitest, Jest or Playwright config in the repo root. Quality gates are `tsc --noEmit` and Node's built-in test runner.

`package.json` has an `overrides` block forcing `app-builder-lib` to use the root `@electron/rebuild`, so packaging and `postinstall` rebuild with the same version.

Node 26 is explicitly unsupported: "Node 26 cannot run the native rebuild in `postinstall`" (`CONTRIBUTING.md`, `README.md`, `CHANGELOG.md` 0.6.0).

### npm scripts (`package.json`)

| Script | Command |
|---|---|
| `dev` | `electron-vite dev` |
| `build` | `electron-vite build && npm run copy:main-assets` |
| `copy:main-assets` | `node tools/copy-main-assets.cjs` |
| `preview` | `electron-vite preview` |
| `postinstall` | `electron-rebuild -f && node tools/ensure-pty-perms.cjs && node tools/patch-node-pty-conpty.cjs` |
| `typecheck` | `npm run typecheck:node && npm run typecheck:web` (`tsc --noEmit -p tsconfig.node.json` / `tsconfig.web.json`) |
| `test:focused` | `node --test test/*.test.cjs` |
| `check:links` | `node tools/check-release-links.cjs` |
| `dist` | `npm run build && electron-builder` (also `dist:mac`, `dist:win`, `dist:linux` with `--mac`/`--win`/`--linux`) |

### TypeScript projects

`tsconfig.json` is a solution file with two references.

- `tsconfig.node.json`: `target ES2022`, `module ESNext`, `moduleResolution Bundler`, `strict`, `isolatedModules`, `resolveJsonModule`; includes `src/main`, `src/core`, `src/preload`, `src/shared`, `electron.vite.config.ts`.
- `tsconfig.web.json`: same plus `lib: DOM`, `jsx: react-jsx`, `useDefineForClassFields`, `noUnusedLocals: false`, `noUnusedParameters: false`; path aliases `@/*` -> `src/renderer/src/*`, `@brand/*` -> `docs/*`, `@shared/*` -> `src/shared/*`; includes `src/renderer`, `src/preload/index.d.ts`, `src/shared`.

`src/shared` is compiled by both projects. The `@brand` alias points the renderer at the marketing site folder: three renderer files import `@brand/logo.png?url` (`main.tsx`, `App.tsx`, `WindowMenuButton.tsx`). The app build therefore depends on `docs/logo.png` existing.

---

## 2. Build pipeline, step by step

Source of truth: `electron.vite.config.ts`.

1. `npm install`. `postinstall` runs three steps (section 3).
2. `electron-vite build` produces three bundles under `out/`:
   - **main**: entry `src/main/index.ts` -> `out/main/index.js` (this is `package.json` `main`). Plugins: `externalizeDepsPlugin()` (all dependencies stay external and are loaded from `node_modules` at runtime) and a custom `copyMainSidecars()` plugin.
   - **preload**: entry `src/preload/index.ts` -> `out/preload/`, `externalizeDepsPlugin()`.
   - **renderer**: root `src/renderer`, entry `src/renderer/index.html`, `@vitejs/plugin-react`, the three aliases above. Dev server `fs.allow` is widened to the real path of `node_modules` so a git worktree whose `node_modules` is a symlink still loads fonts.
3. Build-time defines:
   - `__APP_VERSION__` = `package.json` version, in all three bundles ("Single source of truth for the displayed app version").
   - `__POSTHOG_KEY__` = `process.env.POSTHOG_KEY ?? ''` and `__POSTHOG_HOST__` (default `https://us.i.posthog.com`), main bundle only. A build without the env var compiles an empty key and the analytics module no-ops.
4. `copyMainSidecars()` runs in `writeBundle`, in both `dev` and `build`, and copies three raw CommonJS files next to the main bundle, failing the build if a copy is missing or empty:
   - `src/main/slack-trigger.cjs`, `src/main/slack-poll.cjs`, `src/main/kg-core.cjs` -> `out/main/`.
   Reason, from the config comment: rollup neither bundles nor copies `require()`'d `.cjs` sidecars, and the missing file "crashed the packaged app (#66) AND `npm run dev` (#67)".
5. `npm run copy:main-assets` (`tools/copy-main-assets.cjs`) then copies `slack-trigger.cjs` and `kg-core.cjs` again. This script is redundant with step 4 and its list has drifted: it does not include `slack-poll.cjs`.
6. `electron-builder` (only for `dist*`) packages `out/**` (section 4).

Dev workflow: `nvm use && npm install && npm run dev` (`README.md`). `electron-vite dev` gives a live-reloading renderer. `npm run preview` runs the built output. The first run opens onboarding.

---

## 3. Native module handling

Two native modules: `node-pty` (every agent terminal) and `better-sqlite3` (`src/main/db.ts`, `src/main/codexMemory.ts`).

`postinstall` does three things in order:

1. **`electron-rebuild -f`**: force-rebuilds native modules against Electron 32's ABI. Needs a C/C++ toolchain (`xcode-select --install` on macOS, Build Tools on Windows). `CONTRIBUTING.md` calls this "the most common setup failure"; the symptom is a "wrong ELF/Mach-O" or `NODE_MODULE_VERSION` error at launch, and the documented fix is to re-run `npm install`.
2. **`tools/ensure-pty-perms.cjs`** (POSIX only): restores the execute bit on every `spawn-helper` it can find under `node_modules/node-pty/{build/Release,build/Debug,prebuilds/*,bin/*}`. Reason in the file: the helper shipped in `prebuilds/` can land with mode 644, node-pty's loader falls back to that copy, and then "`pty.fork` fails with 'posix_spawnp failed' on EVERY spawn". Best-effort, never fails the install.
3. **`tools/patch-node-pty-conpty.cjs`** (Windows only): edits `node_modules/node-pty/lib/conpty_console_list_agent.js` in place, wrapping `getConsoleProcessList(shellPid)` and `process.send(...)` in try/catch. Reason in the file: for a child whose console is already gone the call "throws 'AttachConsole failed' UNCAUGHT in that forked helper, which cascades into a whole-app crash (exit 255)". Idempotent string replacement; silently does nothing if the upstream source text changes.

Packaging (`electron-builder.yml`):

- `npmRebuild: true` rebuilds native deps for the packaging target.
- `asarUnpack` keeps `**/node_modules/node-pty/**` and `**/node_modules/better-sqlite3/**` outside the asar, because the `.node` files and `spawn-helper` must be on the real filesystem.
- macOS entitlement `com.apple.security.cs.disable-library-validation` is set so the app "can load the native node-pty module and spawn the `claude` CLI (signed by a different team)" (`build/entitlements.mac.plist`).

Test-side consequence: because `postinstall` rebuilds native modules for Electron's ABI, plain `node` cannot load them. Tests avoid native modules entirely (`kg-core.cjs` was written to avoid better-sqlite3 for this reason, per its header), and the one test that needs node-pty launches the real Electron binary (`test/quit-sweep.electron.test.cjs`).

Other out-of-asar files (`extraResources`): `resources/md-slack-reply.cjs`, `resources/md-secret.cjs`, `resources/kg.cjs`, `src/main/kg-core.cjs` (as `kg-core.cjs`), and the `resources/skills/` tree. These are run by agents as `node <resourcesPath>/<file>`, outside the Electron process.

---

## 4. Packaging targets, signing and notarisation

`electron-builder.yml`:

- `appId: in.munderdiffl.app`, `productName: Munder Difflin`, output `dist/`, build resources `build/`.
- `files`: `out/**`, `package.json`, `CHANGELOG.md` (shipped since 0.3.4 so the voice `get_app_info` tool can read release notes), excluding `*.md`, `*.map`, `*.ts`, `*.tsx`, tsconfig and vite config files. Note the `!**/*.md` exclusion comes after the `CHANGELOG.md` include; whether the changelog actually lands in the package is unverified.
- `protocols`: registers the `munderdifflin://` URL scheme (hire import deep link).

| Platform | Targets | Arch | Artifact name |
|---|---|---|---|
| macOS | `dmg`, `zip` | universal | `Munder-Difflin-${version}-mac-${arch}.${ext}` |
| Windows | `nsis` (not one-click, per-user, directory selectable), `portable` | x64 | `...-win-x64-setup.exe`, `...-win-x64-portable.exe` |
| Linux | `AppImage` | x64 | `...-linux-x86_64.AppImage` |

No Windows arm64, Linux arm64, deb or rpm target. Icons: `build/icon.icns`, `build/icon.ico`, `build/icon.png`, all generated from `docs/logo.svg` by `tools/make-logo.cjs` (0.4.3).

macOS specifics:

- `hardenedRuntime: true`, `entitlements` and `entitlementsInherit` = `build/entitlements.mac.plist` (allow-jit, allow-unsigned-executable-memory, allow-dyld-environment-variables, disable-library-validation, user-selected read-write, audio-input, inherit). The app is not App-Sandboxed.
- `extendInfo` usage strings for Documents, Desktop, Downloads, removable and network volumes, and the microphone. The microphone string still names "Free Flow dictation", which 0.6.0 removed.
- `gatekeeperAssess: false`, `notarize: false` (built-in notarisation disabled on purpose).
- `afterSign: build/notarize.cjs`: runs only on darwin and only if `APPLE_ID` + `APPLE_APP_SPECIFIC_PASSWORD` + `APPLE_TEAM_ID`, or `APPLE_API_KEY` + `APPLE_API_KEY_ID` + `APPLE_API_ISSUER`, are set. It calls `@electron/notarize` with `notarytool`, then `xcrun stapler staple`. A failure is logged and swallowed, so the build ships signed but un-notarised. The yml comment explains why built-in notarisation was turned off: it ran inside `signApp`, outside the hook's try/catch, and "a bad-credential failure there hard-fails the whole release (exactly what bit us)".
- Signing uses a "Developer ID Application" certificate auto-discovered from the keychain, or `CSC_LINK` + `CSC_KEY_PASSWORD`. Without one, electron-builder produces an unsigned build. `build/SIGNING.md` is the runbook, including verification commands (`codesign --verify --deep --strict`, `spctl --assess`, `xcrun stapler validate`).

State at 0.6.0: none of this runs for official releases. "Public releases are source only and unsigned, so the hook does nothing in a normal build; it is kept so a person who signs their own build can notarize it too" (`electron-builder.yml`). A user-built app is unsigned: macOS needs right-click -> Open, Windows SmartScreen needs More info -> Run anyway (`README.md`). Signing was the reason folder-access (TCC) prompts appeared once instead of per agent action (0.1.4); unsigned builds lose that.

`build/SIGNING.md` still says `.github/workflows/release.yml` reads the Apple secrets. It no longer does. The file is stale.

---

## 5. CI workflows (`.github/workflows/`, 9 files, 1,242 lines)

**`ci.yml` (CI).** Runs on push and pull request to `main` and `release/**`. Job `typecheck` on `macos-latest`, Node 20: `npm ci`, `npm run typecheck`, `npm run check:links`. Job `build` on `macos-latest`, Node 20: `npm ci`, `npm run build`, with `continue-on-error: true` ("allowed to fail without blocking"). CI does not run `npm run test:focused`. No test, of the 117 test files, runs in any workflow. CI runs on macOS only; Windows and Linux are never built or tested, although roughly half of downloads were Windows (changelog 0.4.4).

**`release.yml` (Release).** Trigger: push of a `v*` tag. One job on `ubuntu-latest`: checkout, then `softprops/action-gh-release@v2` with `body_path: RELEASE.md` and `prerelease: ${{ contains(github.ref_name, '-') }}`. Nothing is built, signed or uploaded; GitHub attaches the source archives. A tag with a suffix (`v0.6.1-rc.1`) becomes a prerelease, which `releases/latest` (the endpoint the in-app notice polls) omits.

**`pr-evidence.yml` (PR evidence).** Trigger: `pull_request_target` on opened, edited, reopened, synchronize, labeled, unlabeled. One `actions/github-script@v7` step, no checkout. It reads the PR body and labels, strips HTML comments, extracts the text under a `Before` heading and an `After` heading with a regex, and requires each to contain an image, `<img>`, `<video>`, a GitHub attachment URL, or a direct media link. Missing evidence fails the check and posts or updates one bot comment (marker `<!-- pr-evidence-check -->`). A maintainer-only label `no-visual-change` waives it. The file states the security rule for `pull_request_target`: "NEVER check out, build, or execute the pull request's code here."

**`blog.yml` (Build blog).** Trigger: PR and push to `main` touching `blog/**`, `docs/blog/**`, `docs/sitemap.xml`, plus manual dispatch. Node 22: `cd blog && npm ci && npm run build`, then fails if `git status --porcelain docs/blog docs/sitemap.xml` is non-empty. It is a staleness check only. The built blog is committed inside the PR. The header records why: the workflow used to push build output to `main`, but "a push from Actions cannot satisfy" required status checks, "so that push was rejected (GH006) and new posts never went live".

**`contributors.yml` (Update contributors).** Trigger: merged PR (`pull_request_target` closed), weekly cron `23 5 * * 1`, manual. Runs `node scripts/generate-contributors.mjs` (regenerates `CONTRIBUTORS.md` from merged PRs via the GitHub API plus `.github/contributors-extra.json`), force-pushes branch `bot/contributors` and opens one PR labelled `no-visual-change`. Because PRs opened by Actions do not trigger other workflows, "a maintainer reviews the diff and merges it as admin".

**`contributor-role.yml` (contributor role).** Trigger: merged PR or manual with a handle list. Finds `Discord: <handle>` in the PR body and grants a Discord role ("employee of the month") through the Discord API with `secrets.DISCORD_BOT_TOKEN`. Guild and role ids are hard-coded. PR text reaches the shell only through env vars and each handle is matched against `^[A-Za-z0-9._]+$`.

**`issue-os-labeler.yml` (Label issues by OS).** Trigger: issue opened, edited, reopened. Parses the bug form's "Operating system" answer and applies exactly one of `os:macos`, `os:windows`, `os:linux`.

**`copilot-review.yml` (copilot review, 317 lines).** Trigger: a `/copilot-review` comment on a PR, the `copilot-review` label, or manual. A `gate` job checks the actor has Triage role or higher. Then GitHub Copilot CLI reviews the diff with read-only tools against a checkout of the PR's base commit and posts a comment. Billing goes to the owner of the `COPILOT_GITHUB_TOKEN` secret. Model and effort can be passed in the comment.

**`copilot-fix.yml` (copilot fix, 396 lines).** Trigger: `/copilot-fix` comment on an issue, the `copilot-fix` label, or manual. Same gate. Copilot CLI edits a copy of the default branch with no `.git` folder and with shell, web and memory denied; the workflow (not Copilot) commits and opens a draft PR. It refuses to push a change that touches `.github/`, adds a `.git` folder, or contains the token. CI does not start on that PR until it is closed and reopened.

### Other repo process files

- `.github/ISSUE_TEMPLATE/`: `bug_report.yml` (screenshot or recording required, OS dropdown), `feature_request.yml`, `other.yml`, `config.yml` (blank issues disabled; links to Discussions and private security advisories).
- `.github/PULL_REQUEST_TEMPLATE.md`: What & why, Type of change, Evidence with `### Before` and `### After`, How I tested it (OS, steps).
- `.github/CODEOWNERS`: everything routes to `@chaitanyagiri`, with explicit entries for workflows, `electron-builder.yml`, release docs, licences, `SECURITY.md`, `TELEMETRY.md`, contributor files.
- `.github/FUNDING.yml`: `custom: https://razorpay.me/@munderdifflinfund`.
- `CONTRIBUTING.md`: constraints (one change per PR, all three OSes, paths with spaces, provider neutrality across twelve CLIs, design tokens from `DESIGN.md`), setup, the evidence rule, the pre-PR checklist (`npm run typecheck`, `npm run test:focused`, `npm run build`), closing criteria, layout table.
- `SECURITY.md`: fixes target `main` only; private reporting via GitHub advisories or email.
- `evidence/` (repo root): four PNGs (`before.png`, `after.png`, `hires-license-before.png`, `hires-license-after.png`). `docs/pr-evidence/`: 76 screenshot files named `before-*`/`after-*`. `docs/evidence/`: a few more plus two `.mp4`. These are before/after images committed so PR descriptions can link them. They are process artefacts, not product assets.

---

## 6. Release process

Current process (0.6.0, from `RELEASE.md` header comment, `release.yml`, `RELEASE-CHECKLIST.md`, `tools/check-release-links.cjs`):

1. Bump `package.json` version. The app version shown in the UI comes from it at build time.
2. Update `CHANGELOG.md` and `RELEASE.md`. `RELEASE.md` is the release body verbatim. It may contain a "drop": HTML between `<!-- drop -->` and `<!-- /drop -->`, which the app shows as a full-size release page in a sandboxed iframe (`docs/release-drops.md`).
3. Run `npm run check:links`. Offline mode asserts every `Munder-Difflin-<version>-...` artifact name and every `archive/refs/tags/v<version>` in `RELEASE.md`, and the versions advertised in `docs/index.html` and `docs/llms.txt`, match `package.json` (the website fallback may be newer). `-- --live` additionally HEADs each URL and requires 200; run it after publishing. CI runs the offline mode on every PR.
4. Push a `v*` tag. `release.yml` creates the GitHub Release with no files attached.
5. Installed copies poll `https://api.github.com/repos/<REPO>/releases/latest` (`src/main/updater.ts`) and show a notice linking the release notes. Nothing is downloaded or installed.
6. Users update with `git checkout <tag> && npm install && npm run dev` or `npm run dist`.

History of the release mechanism (details and quotes in file 15):

- 0.1.4: signed, hardened-runtime macOS builds from CI, notarisation best-effort.
- 0.3.4: `electron-updater` auto-update added. It never ran in a packaged build until 0.3.7.
- 0.3.8: download links on the release page had 404'd for four releases; `check-release-links.cjs` added.
- 0.4.6: auto-update proven end to end.
- 0.5.x: installers moved to `harnessmd.com/download` (the Pro line; `docs/download.html` is now a redirect there). `docs/llms.txt` says the latest app release with installers is 0.5.6 (17 October 2026), signed and notarised for macOS.
- 0.6.0 (tag dated 2026-11-20): Classic becomes source only; `electron-updater`, download and install removed.

`RELEASE-CHECKLIST.md` is stale. It describes rehearsing an auto-update hop with `0.4.6-rc.1` -> `0.4.7-rc.1`, Squirrel.Mac artefacts (`mac-universal.zip`, `.blockmap`, `latest-mac.yml`), and a hard gate that each release "must be a COMPLETE signed, notarized, stapled run of the real pipeline". None of that applies to a source-only release. Only its first section (the `check:links` gate and the version-string check) still applies. Its core observation remains valid for any future updater: "the code in a release is only exercised by the NEXT release."

Data the app fetches at runtime from this repository's `main` branch (so a commit to `main` changes installed apps without a release):

| URL | Used by | Purpose |
|---|---|---|
| `raw.githubusercontent.com/chaitanyagiri/munder-difflin/main/docs/model-catalog.json` | `src/main/modelCatalog.ts` | Model picker lists. Cached six hours, checked at startup. Compiled-in `src/shared/modelCatalog.json` is the fallback. |
| `raw.githubusercontent.com/chaitanyagiri/munder-difflin/main/docs/hero.json` | `src/main/hero.ts` | Settings hero card (plan label, sponsor, notice). |
| `api.github.com/repos/<REPO>/releases/latest` and `/releases/tags/v<version>` | `src/main/updater.ts` | Update notice and release notes. |
| `raw.githubusercontent.com/abubakarsiddik31/claude-skills-collection/main/README.md`, `api.github.com/repos/...` | `src/main/skills.ts` | Skills catalog (third-party repo). |

The two raw URLs still name the `chaitanyagiri` owner while `README.md` clones from `HarnessMD/munder-difflin`. They rely on GitHub's redirect after the repository transfer (unverified whether raw URLs redirect reliably).

---

## 7. Test strategy

### How tests are written and run

- Runner: Node's built-in `node:test` with `node:assert`. Command: `npm run test:focused` = `node --test test/*.test.cjs`. All tests are CommonJS `.cjs` files in a flat `test/` directory: 117 `*.test.cjs` files, about 16,700 lines, about 1,100 `test(` calls.
- 107 files use `node:test`. 10 are self-contained scripts that assert and exit (for example `breaker.test.cjs`, `proc-kill.test.cjs`, `quit-sweep.electron.test.cjs`); `node --test` runs each file as a subprocess, so they still count.
- **TypeScript loader**: `test/load-ts.cjs` (69 lines). `loadTs('src/shared/x.ts')` reads the file, runs `ts.transpileModule` (CommonJS, ES2022, `esModuleInterop`), evaluates the output with `new Function`, and resolves relative imports and `@shared/*` recursively through the same path. `.json` imports are parsed directly. Everything else goes to Node's `require`. There is no type checking in tests, no bundler, and no support for the `@/` alias, JSX, CSS or asset imports. A module that imports `electron` or a native module at top level cannot be loaded this way.
- Consequence for code shape: logic is tested only when it lives in a pure module. The codebase has extracted many such modules for this reason (`src/shared/*.ts`, `src/renderer/src/components/terminalAutomation.ts`, `terminalRecovery.ts`, `src/renderer/src/hooks/queueDelivery.ts`, `src/main/workerWake.ts`). `src/main/index.ts` (over 4,000 lines) cannot be imported.
- **Source-text tests**: 11 test files read `src/` files as text and assert on the text or on the TypeScript AST instead of executing code. Example: `test/renderer-sandbox.test.cjs` parses `src/main/index.ts` and asserts every `BrowserWindow` has `sandbox: true`. `test/pr-evidence-gate.test.cjs` reads the regexes out of `.github/workflows/pr-evidence.yml` and runs them, because the gate once shipped with a regex that made every PR fail ("It was red on #333, #329, #327 and #326").
- **Fixtures** (`test/fixtures/`): `quit-sweep-main.cjs` (an Electron main script that reproduces the app's quit flow), `bug-14-main.cjs`, `bug-14.renderer.js`.
- **Repros** (`test/repro/`): `bug-12.repro.cjs`, `bug-17.repro.cjs`. Standalone scripts with a written CLAIM section that demonstrate a bug (for example Slack HTTPS calls without a socket timeout). Not matched by `*.test.cjs`, so not run by `test:focused`.
- **The one Electron test**: `test/quit-sweep.electron.test.cjs`. It spawns the real Electron binary with the fixture as main script and asserts exit code 0 and that every recorded child PID died. It guards two Windows quit bugs (process-tree leak and quit hang). On non-Windows it prints `ok` and exits 0, so on macOS and Linux it tests nothing.
- **Manual**: `test/usage-cache-benchmark.manual.cjs` (not run by the glob).
- **Verification scripts outside `test/`**: `scripts/verify-keepalive-catchup.mjs` and `scripts/verify-worker-gc.mjs`. Both say "This repo ships no test runner" (written before `test/` existed) and both re-implement ("mirror") production logic under a fake clock or against throwaway git repos, because the real functions live in files that cannot be imported outside Electron. They verify a copy of the logic, not the logic.

### Coverage map

Counts are modules loaded by at least one test, from grepping `loadTs(`/`require(` targets in `test/`. Area totals are `.ts`/`.tsx`/`.cjs` files.

| Area | Files | Tested | Notes |
|---|---|---|---|
| `src/shared/` | 131 | ~30 modules | Best covered. Provider registry (`agentProvider.ts`, 6 test files), update state (5), hire manifest and queue, command-line quoting, model catalog, release notes/drop, triggers, weekly schedule, task ledger, token caps, IME guard, terminal paths, hive nudge. |
| `src/main/` | 119 | ~27 modules | `hive.ts` is loaded by 21 test files (unknown/archived recipient, hop cap, malformed outbox, task mutation, Windows prompt, runtime path, generated docs, nudge, Pi bootstrap). Also `config.ts`, `pty.ts` (env and helpers), `fs.ts` (path containment), `git.ts`, `shellEnv.ts`, `telemetry.ts`, `analytics.ts`, `slack.ts`, `webhook.ts`, `breaker.ts`, `workerWake.ts`, `workerLaunch.ts`, `skills.ts`, `cliInstall.ts`, `roster.ts`, `control.ts`, `memory.ts`, `palaceReap.ts`. |
| `src/main/index.ts` | 1 | text/AST only | App bootstrap, IPC registration, window creation, quit flow, scheduler wiring: no executed test. |
| `src/core/` | 21 | 1 (`sealedSecrets.ts`) | `hookServer.ts`, `spawnAgent.ts`, `fleet.ts`, `gitSafe.ts`, `secrets.ts`: none found. |
| `src/preload/` | 2 | 0 | The IPC contract between renderer and main has no test. |
| Renderer pure logic | ~130 `.ts` | ~13 modules | `queueDelivery.ts`, `terminalAutomation.ts`, `terminalRecovery.ts`, `terminalKeys.ts`, `terminalSelection.ts`, `ansiText.ts`, `termColor.ts`, `arabicJoiner.ts`, `askMeOrder.ts`, `git/graph.ts`, `mdLinks.ts`, store `config.ts`, `rosterSource.ts`, `focusMode.ts`. |
| Renderer components | 137 `.tsx` | 0 | No component is rendered in any test. No React Testing Library, no jsdom. |
| Pixi office scene (`scene/`) | 26 | 0 executed | `office-gl-recovery.test.cjs` covers the WebGL context-loss decision logic only. |
| IDE (`ide/`, 27 files), realtime voice (`realtime/`, 9 files) | 36 | 2 (`realtime-findcard`, `voice-messages`, both main-side) | |
| i18n | 11 locales | key/name checks (`arabic-ui`, `i18n-god-name`) | No parity test across all 11 locales found (unverified). |
| Agent-side scripts (`resources/*.cjs`) | 3 + skills | `kg-core` only | `md-secret.cjs`, `md-slack-reply.cjs`: none found. |
| Build tooling | `tools/*.cjs` | `bundled-fonts`, `pr-evidence-gate`, `release-drop*` | `check-release-links.cjs`, `patch-node-pty-conpty.cjs`, `ensure-pty-perms.cjs`: none. |
| End to end | 0 | 0 | No test starts the app, spawns a real agent CLI, opens a window or drives the UI. No Playwright. |
| Real PTY behaviour | 0 on POSIX | 1 on Windows | No test spawns a PTY under plain Node, because node-pty is built for Electron's ABI. |
| Packaged build | 0 | 0 | Nothing verifies an asar, `extraResources` paths, or `app.isPackaged` branches. The 0.3.4 to 0.3.6 updater bug lived entirely behind `app.isPackaged`. |

Summary: unit tests of extracted pure logic are plentiful and carefully written (each test file opens with the bug it pins). There is no integration layer above them, no UI test, no e2e test, and CI runs none of it.

---

## 8. Repo inventory of non-app content

Sizes: `docs/` 293 MB, `blog/` 168 MB, `.claude/` 14 MB, `landing-remotion/` 156 KB, `prototypes/` 48 KB.

| Path | What it is | Runtime link to the app | Rebuild note |
|---|---|---|---|
| `docs/` | GitHub Pages site root for `munderdiffl.in` (`docs/CNAME`), deployed from branch, no build step for the hand-written pages. | Partly, see rows below. | Move to its own repository. |
| `docs/index.html` (233 KB) | Landing page, single hand-written HTML file with inline CSS/JS. Sells Free, Pro, Max, Teams, Remote Office, Cloud Office. | No. `check-release-links.cjs` checks its version strings. | Drop from app repo. |
| `docs/pricing.html` | Pricing page (Free, Pro, Max, Teams, token top-up). | No. | Drop. |
| `docs/pro/index.html` (214 KB) | Pro product page with the "quest map". | No. | Drop. |
| `docs/download.html` | Meta-refresh redirect to `https://harnessmd.com/download`. | No. | Drop. |
| `docs/wall.html` + `docs/wall-data.json` | "Founders' Wall": supporter names and dates rendered client-side from the JSON. | No. | Drop. |
| `docs/hires/` | Agent Gallery: static site, 21 `*.hire.json` manifests plus `index.json`, `validator.js` (mirror of `src/shared/hire.ts`), JSON schema in `spec/`, `models.json`. | Indirect: the app imports a manifest by `munderdifflin://hire?src=<https url>` or from a file. `test/hire-validator-parity.test.cjs` keeps the site validator and app validator in sync. | Keep the manifest format and schema; host the gallery elsewhere. |
| `docs/model-catalog.json` | Model lists per engine. | **Yes**, fetched at runtime (section 6). | Keep the mechanism; serve from a versioned, owned endpoint. |
| `docs/hero.json` | Settings hero card data. | **Yes**, fetched at runtime. | Optional. Keep only if remote copy is wanted. |
| `docs/logo.png`, `logo.svg` | Brand mark. | **Yes**, build-time import through `@brand`. | Move brand assets into the app package. |
| `docs/r/claudeai.json`, `claudecode.json` (429 KB) | Saved Reddit API listings of the project's launch threads. | No. | Drop. |
| `docs/llms.txt`, `llms-full.txt`, `robots.txt`, `sitemap.xml` (2,802 lines), `google*.html` | SEO/AEO files. `llms.txt` has a generated blog section spliced in by `blog/scripts/postbuild.mjs`. | No. | Drop. |
| `docs/blog/` | Built blog output (468 entries), committed. | Two blog URLs are linked from `src/shared/ossModels.ts`. | Drop; do not commit build output. |
| `docs/media/` | Hero videos, posters, OG images, Product Hunt assets. | README images. | Drop; keep README screenshots only. |
| `docs/screenshots/classic/` | README screenshots of the Classic UI. | No. | Keep as the UI reference for the rebuild. |
| `docs/ARCHITECTURE.md`, `DESIGN.md`, `message-queue.md`, `release-drops.md`, `design/knowledge-graph.md`, `research/` | Engineering docs living inside the website folder. | No. | Keep; move to a real `docs/` for engineering. |
| `docs/connect.html`, `contact.html`, `privacy.html`, `terms.html`, `refund.html`, `support.html`, `preview.html`, `harness-engineering-deck.html`, `drops/`, `art/`, `pam-tokens.css`, `preview.css` | Legal pages, a slide deck, one authored release drop, art. | No. | Drop. |
| `docs/pr-evidence/`, `docs/evidence/`, `evidence/` | Before/after screenshots for PR descriptions (about 85 files). | No. | Drop; use PR attachments. |
| `blog/` | Eleventy 3 project (`@11ty/eleventy ^3.0.0`, Nunjucks, markdown-it). 462 markdown posts in `blog/src/posts/` with front matter (`title`, `seoTitle`, `description`, `date`, `category`, `primaryKeyword`, `secondaryKeywords`, `tags`, `author`, `faq`). Two themes selected by `BLOG_THEME` (`press` default, `sunroom`). `src/_data/media.json` drives hero/inline images; heroes are drawn by `blog/media-src/scene-lib.js` + `spec.js` and screenshotted. `npm run build` = clean `docs/blog`, run Eleventy, `postbuild.mjs` (move sitemap to `docs/sitemap.xml`, splice blog list into `docs/llms.txt`). Sampled posts are keyword-targeted SEO articles ("GGUF Malware: How to Check a Model Before You Run It", "How to Manage Multiple Claude Code Sessions Like a Pro"), many not about the product. | No. | Drop from the app repo. |
| `seo/` | `BLOG_IDEAS.md` (52-post backlog) and `SEO_METADATA.md` (titles, JSON-LD, keyword map), written by an agent persona ("Kevin"). | No. | Drop. |
| `landing-remotion/` | Remotion 4.0.286 project rendering four looping clips (`HowAgents`, `HowMemPalace`, `HowGodHive`, `HeroFallback`) into `docs/media/`. | No. | Drop. |
| `tools/landing-story/`, `tools/landing-halloween/` | One-off Node scripts that assemble alternative landing pages by slicing line ranges out of a copy of the live page (`raw(418, 429)`). | No. | Drop. |
| `tools/make-ph-thumbnail.cjs`, `make-ph-gallery-1.cjs`, `ph-gallery-1.html` | Product Hunt image generators. Both hard-code `ROOT = '/Users/chaitanya/dev/claudeTerminalHarness'` and cannot run elsewhere. | No. | Drop. |
| `tools/make-logo.cjs` | Generates `docs/logo.svg`, PNGs, `.ico`, `.icns` from the sprite in `src/renderer/src/scene/office/portraitArt.ts`. | Build assets. | Keep the idea (one source for all icons). |
| `tools/gen-b99-map.cjs`, `tools/mapgen/` (`build_map.py`, `render_map.py`, `original-office.tmj`) | Tiled map generators. The Brooklyn-99 theme script belongs to the theme picker removed in 0.6.0. | No. | Keep `mapgen` only if the pixel office is kept. |
| `tools/agent-env.cjs` + `AGENT-ENV.md` | Dependency-free CLI that reads `<hive>/registry.json` and `fleet.json` and prints each agent's `cwd`, `cwdValid`, provider, session id, status. `--snapshot` writes `<hive>/shared/agent-env.json`. | Reads hive files on disk. | Keep the capability; make it an app command. |
| `tools/check-release-links.cjs` | Release gate (section 6). | CI. | Keep, simplified. |
| `scripts/` | `generate-contributors.mjs` (CI), `gen-drop-fonts.mjs` (bakes woff2 into `src/shared/dropFonts.ts` as base64), `merge-i18n-fragments.cjs` (one-off locale merge), `verify-keepalive-catchup.mjs`, `verify-worker-gc.mjs`. | Mixed. | Fold the two `verify-*` scripts into real tests. |
| `prototypes/vde/` | Static HTML/CSS/JS prototype of a "Virtual Desktop Environment" (0.3.0, "experimental"). The Groq module it used (`src/main/groq.ts`) no longer exists. | No. | Drop. |
| `.claude/skills/` | `ian-xiaohei-illustrations` (a Claude Code skill with 14 example PNGs of about 1 MB each, used as the style contract for blog hero images) and `sample.md`. | No. | Drop. |
| `hive/docs/integration-templates.md` | A stray doc in a root `hive/` folder. | No. | Move or drop. |
| Root specs | `SPEC.md`, `HIVE.md`, `DESIGN.md`, `MEMORY_GRAPH_SPEC.md`, `TELEMETRY.md`, `CODE_OF_CONDUCT.md`, `CONTRIBUTORS.md`. | No. | Keep `TELEMETRY.md` as a model for a public telemetry contract; the specs are covered by other rebuild docs. |

---

## Problems and rebuild notes

1. **CI does not run the tests.** `ci.yml` runs typecheck and a link check; `npm run test:focused` is only a line in `CONTRIBUTING.md`. A rebuild should run unit tests on every PR, on all three OSes.
2. **CI is macOS only.** The product's most repeated bug class is Windows process and shell behaviour (file 15), and Windows is never built or tested in CI. Use a matrix of `macos`, `windows`, `ubuntu`.
3. **The build job cannot fail.** `continue-on-error: true` on `npm run build` means a broken native rebuild or bundle is not a red check.
4. **No integration or e2e layer.** Nothing launches the app, a PTY, or a packaged build. The auto-updater shipped broken for three releases because the whole path sat behind `app.isPackaged`. A rebuild needs at least: a headless smoke test of the packaged app per OS, a PTY spawn test against a fake agent CLI, and a UI test for the message queue.
5. **Tests depend on a hand-rolled TS loader.** `test/load-ts.cjs` cannot load modules that import Electron, native modules, JSX, or the `@/` alias. This shaped the code (logic pulled into pure files) but leaves `src/main/index.ts`, `src/core/`, `src/preload/` and all components untested. Use a standard runner (Vitest or `node --test` with `tsx`) and design the main process so services are importable without Electron.
6. **Source-text assertions stand in for behaviour tests.** 11 test files grep or AST-parse source. They break on refactors and pass on behaviour regressions.
7. **Verify scripts test copies of the logic.** `scripts/verify-*.mjs` mirror production code by hand. Replace with tests of the real functions.
8. **Native modules are patched in `node_modules` at install time.** `patch-node-pty-conpty.cjs` is a string replace that silently does nothing when upstream changes. Pin node-pty exactly and use `patch-package`-style patches that fail loudly, or fork. Record the two node-pty failure modes (spawn-helper mode 644; `AttachConsole failed` crash) as explicit install-time and startup checks.
9. **Two sidecar copy mechanisms with different lists** (`electron.vite.config.ts` plugin and `tools/copy-main-assets.cjs`). Keep one. Better: bundle the sidecars or make them proper entry points.
10. **Stale process documents.** `RELEASE-CHECKLIST.md` and `build/SIGNING.md` describe a signed, auto-updating pipeline that no longer exists. `CONTRIBUTING.md` says signed builds ship from the releases page, links a non-existent `#what-gets-a-pr-closed` anchor, and calls replacing `mockEvents.ts` "the headline next milestone". `SECURITY.md` says the app "opens no network listeners beyond a local Unix domain socket" while the source has HTTP servers in `src/main/webhook.ts`, `telemetry.ts`, `integrationBroker.ts`, `slack.ts`, plus a tunnel. `electron-builder.yml` still describes Free Flow dictation in the microphone usage string.
11. **Installed apps read data from `main` of a GitHub repo by raw URL**, under the old owner name. A bad commit to `docs/model-catalog.json` reaches every install within six hours. The payload is validated and the compiled-in catalog is the floor, which is good; the endpoint should still be versioned and owned.
12. **The app build imports from the website folder** (`@brand` -> `docs/`). The app, a 293 MB marketing site, a 462-post blog, video tooling and PR screenshots share one repository and one PR queue; the blog workflow exists only to check that committed build output is fresh. Split them.
13. **Source-only releases remove signing, notarisation and auto-update for Classic.** Users must have Node 20 or 22 and a C/C++ toolchain to run the app at all, macOS folder-access grants no longer persist under a stable signature, and updating is `git pull`. If the rebuild is meant for non-developers, a signed build pipeline with a tested updater is a requirement, and the rehearsal idea in `RELEASE-CHECKLIST.md` (prove the updater on an rc-to-rc hop before the real release) is worth keeping.
14. **Packaging matrix is narrow**: mac universal, Windows x64, Linux x64 AppImage. No arm64 for Windows or Linux, no deb/rpm.
15. **Unused dependencies** (`localtunnel`, `libsodium-wrappers`, `blobatar`, probably `commit-graph`) and two editors (CodeMirror and Monaco) inflate install and audit surface. Verify and remove.
16. **No lint or format tooling.** `CONTRIBUTING.md` rejects "wholesale reformatting" by policy because nothing enforces a format.
17. **The evidence gate is strict on form, silent on substance.** It checks that an image sits under each heading. It cannot run a test. Keep the before/after habit, but make CI the merge gate.
