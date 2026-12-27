# v0.36.0 — Pi 1.12, Pi-Bolt & Retry Cancellation

**GitHub-only release.** Download the four `.tgz` files together. No npm
packages were published; npm still serves Flow **0.35.1**. This release
includes the compatibility work from `v0.36.0-rc.1` and fixes retry
cancellation. The full release gate did not pass; see the limitations below.

## Changes since v0.35.1

- **Stop when the user cancels.** Pressing Esc during retry backoff no longer
  starts a request on a fallback model. If a connection error arrives after
  cancellation, Flow keeps the original diagnostic in `message.diagnostics`
  and reports cancellation to Pi without triggering another retry or claiming
  success. Ordinary network failures remain retryable. See `569c81e3`,
  `pi-maestro-flow/src/providers/model-failover.ts` (+25/−16).
- **Pi 1.12:** use the host's read-only render results and required overlay
  invalidation. Keep scrollback stable while hidden rows change and replay
  current content on full redraw. Preserve existing notice preferences and
  flag images unsupported by the selected model. See `84e11fcc`,
  `pi-cockpit/src/viewport-stability.ts` (+235/−119).
- **Pi-Bolt:** use the embedded Pi version for native child tools, virtual
  routing and RPC. Leave `/theme` and `/usage` to Bolt; the Cockpit selector
  defaults to `/cockpit-usage` there. Use host compaction validation when the
  private module is not shipped. See `pi-maestro-teammate/src/runs/native-child.ts`
  (+18/−2).
- **Shell:** `bash_bg` and `loop` support argv, environment and stdin command
  transport. Running shell loops retain ownership through shutdown without
  replaying an in-flight command. Standalone Bolt needs `node` on `PATH` for
  shell loops. See `pi-maestro-flow/src/tools/loop.ts` (+120/−72).
- **OpenCodeReview:** respect the reserved User-Agent header and the original
  commit or range when resuming a review (#48, `pi-maestro-flow/src/tools/ocr-review.ts`, +4/−3).

Before final release metadata, `v0.35.1..569c81e3` contains six commits across
62 files (+2,891/−9,019 including the lockfile). The nine other workspaces are
unchanged. Node.js **22.19.0+** is required. `maestro-flow >=0.5.91` includes
0.5.93. The SDK remains host-provided.

## GitHub assets and installation

| Package | Version | Files | Packed / unpacked bytes | Tarball SHA-1 |
|---|---|---:|---:|---|
| pi-maestro-settings-core | 0.2.4 | 20 | 24099 / 76152 | `82ac78fb851ebd6e4eeadd442241fb6013f48937` |
| pi-maestro-teammate | 2.10.3 | 492 | 1243849 / 5556486 | `34d26fa2b7b510c84681fb5957122aef53298383` |
| pi-cockpit | 0.24.6 | 115 | 333199 / 1228378 | `9ac5bef87ba6b25a5c9b55b34b0c69571ab77b52` |
| pi-maestro-flow | 0.36.0 | 952 | 3356081 / 13011289 | `5550a9614382c90c5fb8f78e20751e7cefef7851` |

With Pi 1.12 installed, download all four assets to a new directory, then run:

```bash
npm install --ignore-scripts --legacy-peer-deps --omit=optional --no-save ./pi-maestro-settings-core-0.2.4.tgz ./pi-maestro-teammate-2.10.3.tgz ./pi-cockpit-0.24.6.tgz ./pi-maestro-flow-0.36.0.tgz
pi --no-extensions -e ./node_modules/pi-maestro-teammate -e ./node_modules/pi-maestro-flow -e ./node_modules/pi-cockpit
```

This loads the suite for one invocation without running setup scripts or
installing optional native components. Use an isolated `PI_CODING_AGENT_DIR`
if you already have Maestro installed. Do not mix RC or older companion files
with this release.

## Verification and known limitations

- **The full release gate is not green.** It stopped in Teammate before RC1
  (2,697 passed, 15 failed, 2 cancelled, 4 skipped). The release owner explicitly
  accepted the remaining risk for this GitHub release. Later stages were not
  completed as part of that run; no full-suite pass is claimed.
- **Baseline comparison:** after deduplicating one imported test, 16 affected
  cases ran on both tags. Eight failed identically, seven passed on both, and
  one Pi 1.12 retry-classification difference was fixed after RC1. The v0.35.1
  lock needed a temporary Cockpit dependency repair for this comparison. Shared
  failures include Windows path handling on macOS, diagnostic/replay and
  fallback expectations, API/schema contracts and inbox state. Temporary-path
  aliases and long Unix socket paths reproduced additional failures; one
  broker timing failure did not reproduce.
- **Final assets:** all four tarballs passed local dry-runs and installed in
  an empty directory. Pi 1.12.0 discovered all three plugins, returned 101 RPC
  commands with no extension errors and exited normally after stdin EOF.
  The installed suite also passed the three terminal scenarios below.
- **Targeted validation:** macOS arm64, Node 22.22.0, Pi 1.12.0, local test
  provider. With fallback configured, Esc during backoff stopped at one request;
  Esc during the second request stopped at two and preserved the diagnostic;
  the no-cancel control succeeded on request three. Flow and Teammate typechecks
  and declaration checks passed. Earlier compatibility checks included Pi-Bolt
  1.7.3 (Pi 1.11.0); the final cancellation change was tested on Pi 1.12.0.
  No live provider or native Windows verification is claimed.

---

# v0.36.0-rc.1 — Pi 1.12 & Pi-Bolt Compatibility

**GitHub pre-release only.** The full release test gate did not pass. This
candidate is for testing; GitHub Latest and npm remain at **v0.35.1**.
Download the four `.tgz` assets together. None of the RCs was published to npm.

## Changes since v0.35.1

- **Pi 1.12:** align the four development SDK pins while retaining optional
  host-provided peers. Respect read-only render buffers and overlay invalidation.
  Cockpit keeps hidden rows stable on the new main screen without replaying
  stale scrollback during a full redraw (`pi-cockpit/src/viewport-stability.ts`,
  +235/−119). Cache-miss settings preserve other notices; quiet image reads show
  when the model received a placeholder.
- **Pi-Bolt:** detect the embedded Pi version in both CLI banner formats before
  enabling native child tools, RPC and virtual routers
  (`pi-maestro-teammate/src/runs/native-child.ts`, +18/−2). Unverified and
  prerelease versions stay unsupported. Bolt keeps `/theme` and `/usage`;
  use `/cockpit-usage` for the Cockpit selector unless a different custom name
  is configured. When Bolt bundles compaction, the host validates requests;
  the existing arbitration rules still apply.
- **Shell:** `bash_bg` and `loop` honor the SDK's argument, environment and
  stdin transports. A shell loop can finish an in-flight run after quit without
  starting it twice (`pi-maestro-flow/src/tools/loop.ts`, +120/−72). Keep
  `node` on `PATH` when using shell loops with a standalone Bolt executable.
- **OpenCodeReview:** respect the SDK's reserved User-Agent header and require
  the original commit or range when resuming a review (#48,
  `pi-maestro-flow/src/tools/ocr-review.ts`, +4/−3).

Before release metadata, `v0.35.1..f366c2db` contains four commits across
42 files (+2,565/−8,879, including the workspace lockfile).

## Versions and installation

| Package | GitHub version | Files | Packed / unpacked bytes | Tarball SHA-1 |
|---|---|---:|---:|---|
| pi-maestro-settings-core | 0.2.4-rc.1 | 20 | 24103 / 76157 | `1c0503cd92c4927b247524a98497455eec2458c2` |
| pi-maestro-teammate | 2.10.3-rc.1 | 492 | 1243698 / 5556487 | `a08e69b25b0558805c658c750a785ca1210f670c` |
| pi-cockpit | 0.24.6-rc.1 | 115 | 333206 / 1228413 | `844962828a9d67e650b8615e4a1978126c865d60` |
| pi-maestro-flow | 0.36.0-rc.1 | 952 | 3355757 / 13010861 | `0a88d39bcfafd181021800e9cea645b84b981b5c` |

The remaining nine workspaces are unchanged. Node.js **22.19.0+** is required.
The `maestro-flow >=0.5.91` dependency range includes 0.5.93.

Download all four assets to one empty directory. With Pi 1.12 installed, try
this build without replacing your configured plugins:

```bash
npm install --ignore-scripts --legacy-peer-deps --omit=optional --no-save ./pi-maestro-settings-core-0.2.4-rc.1.tgz ./pi-maestro-teammate-2.10.3-rc.1.tgz ./pi-cockpit-0.24.6-rc.1.tgz ./pi-maestro-flow-0.36.0-rc.1.tgz
pi --no-extensions -e ./node_modules/pi-maestro-teammate -e ./node_modules/pi-maestro-flow -e ./node_modules/pi-cockpit
```

This is a one-session preview. It does not run the Flow setup scripts or
install optional native components. Avoid mixing these packages with older
local overrides. If you already load Maestro through Pi settings, use a fresh
`PI_CODING_AGENT_DIR` for the preview.

## Verification and limits

- **Release gate not passed:** the serial `npm run test:release` run stopped
  in Teammate (2,697 passed, 15 failed, 2 cancelled, 4 skipped). The Pi 1.12
  custom-message test fixture was then updated and its failing case passed
  in isolation. Other failures remain unresolved, including launcher and CLI
  paths, control-center interaction, broker timing, retry and delivery behavior,
  and public API and schema expectations. Later stages did not run as part of
  that gate. This candidate is not a stable release.
- **RC artifacts:** all four tarballs passed local publish dry-runs. Installing
  these exact files in an empty directory and loading all three plugins with
  Pi 1.12.0 returned the expected RPC commands and exited cleanly after EOF.
  The docs site built successfully. Versions and dependency ranges were checked
  across all 13 workspaces.
- **Targeted checks:** macOS arm64, Node 22.22.0, Pi 1.12.0 and Pi-Bolt 1.7.3
  (embedded Pi 1.11.0). Covered local fixture-backed physical and virtual
  child dispatch, native RPC, rendering, shell execution and handoff, and
  Ask/Plan/Refine and Desktop target compatibility. The Windows SDK transport
  branches were simulated with Bash on macOS. Two Windows-specific Shell
  tests were not run. No live provider or Windows hardware validation is claimed.

---

# v0.35.1 — Recovery and Runtime Reliability

## Overview

Flow **0.35.1** and Teammate **2.10.2** include the changes after the published
v0.35.0 candidate commit `b2451eac`: 11 commits across 83 files before release
metadata, approximately 3.2k additions and 0.6k deletions. Teammate is published
first; Flow pins the new Teammate version. The other 11 workspace packages have
matching local and registry tarball SHA-1s and remain unchanged.

## Changes

- Bound session-history discovery and pagination across Flow and Teammate,
  including omission accounting and checkpoint recovery.
- Preserve recovery context and continuation behavior across compaction; improve
  teammate subprocess interaction and lifecycle handling.
- Resolve a Node executable for child processes and preserve lifecycle contracts
  when converting skills.
- Update workflow and swarm guidance, scoring behavior, knowledge closeout and
  self-evolve staging and routing.

## Versions and upgrade

| Package | Version |
|---|---|
| pi-maestro-flow | 0.35.1 |
| pi-maestro-teammate | 2.10.2 |
| pi-cockpit | 0.24.5 (unchanged) |
| pi-maestro-settings-core | 0.2.3 (unchanged) |
| pi-maestro-backend-core / pi-maestro-backends | 0.1.5 / 0.1.7 (unchanged) |
| pi-maestro-fabric / pi-maestro-fabric-core | 0.1.0 (unchanged) |
| pi-fluent-tui | 0.1.2 (unchanged) |
| @dyw1234/active-win | 9.0.1 (unchanged) |
| @dyw1234/nut-js / nut-shared / nut-provider-interfaces | 4.2.7 (unchanged) |

```bash
pi install npm:pi-maestro-flow@0.35.1
```

Close Pi before upgrading and restart afterward; update any preserved Teammate
override to 2.10.2. Flow's `maestro-flow >=0.5.91` range includes npm 0.5.93.

## Verification and known limitation

Focused tests passed: Flow 354, Teammate 110, swarm 79; both changed package
typechecks and Teammate declaration consistency passed. These results do not
claim repository-wide coverage.

The prior v0.35.0 installed Pi RPC process did not exit within 45 seconds after
stdin EOF; its cause remains unknown and clean shutdown has not been verified.
The user explicitly accepted this unresolved risk for this release. No shutdown
fix or successful end-to-end shutdown test is claimed.

---

# v0.35.0 — Refine Transport & Unified Runtime Lifecycles

## Overview

Flow **0.35.0**, Teammate **2.10.1**, and Cockpit **0.24.5** include all pending
changes and the commits since **v0.34.1**. The other ten publishable workspace
packages have unchanged tarball SHA-1s matching npm. Before the release metadata
commit, the range `v0.34.1..e250dfcf` contains **12 commits**; the working release
snapshot spans **42 files**, approximately **1.7k additions / 0.2k deletions**.

## Changes

- **Optional Refine transport:** remote surfaces can mirror authoritative Refine
  snapshots/events and relay actions. The local TUI retains authority; Flow owns
  subagents, revisions and terminal outcomes. Applied success follows the actual
  PlanStore commit, not a presentation-layer choice. Discard/cancel terminal
  events and subagent-error fallback are synchronized.
  Sources: `src/refine-transport.ts` (+170 lines), `src/refine-presenter.ts`
  (+216), `src/tools/plan-refine.ts`, `src/tools/plan.ts`, and
  `src/tui/plan-refine-overlay.ts` in Flow.
- **Model-facing tool schemas:** browser/computer-use declarations omit unsupported
  conditionals; teammate routing maps avoid `patternProperties`. Action validation
  and the full browser/computer-use schemas remain intact. No live Gemini/xAI
  inference acceptance is claimed. Sources: Flow `src/tools/browser-tool.ts`,
  `computer-use-tool.ts`, and `teammate-session-routing.ts`.
- **One Git polling lifecycle:** footer replacements reuse the original 30-second
  polling clock. Branch refreshes retain a shared five-second minimum interval,
  single in-flight request, trailing coalescing and session/footer result fences.
  Tool/agent completion does not query Git; hidden/headless footers do not poll.
  The Vitest adapter now pairs timer creation with cancellation APIs.
  Sources: Flow `src/statusline/statusline.ts`, `test/statusline.test.ts`, and
  `test/shims/node-test.ts`.
- **Native teammate launch:** compiled Bun Pi/pi-bolt hosts launch their own
  executable ahead of PATH shims, preserving direct child IPC. Explicit binary
  overrides retain precedence. Sources: Teammate `src/runs/execution-infra.ts`
  (+8 lines) and matching public declarations/native-launch regressions.
- **Account usage:** official ChatGPT authentication is distinct from Codex;
  direct-login tokens are not sent to WHAM. Unexposed subscription quota links
  users to ChatGPT settings instead. Account changes clear cached usage and
  re-resolve credentials. Sources: Cockpit `src/usage/core.ts` (+16) and
  `src/usage/extension.ts` (+22/-2).
- **Repository fixtures:** preserve effective global routing after session-clear,
  follow relocated Plan instructions, and test bounded observation output without
  requiring an oversized view to include every retained result. Project Codex
  Fast configuration is included as requested.

## Versions and upgrade

| Package | Version |
|---|---|
| pi-maestro-flow | 0.35.0 |
| pi-maestro-teammate | 2.10.1 |
| pi-cockpit | 0.24.5 |
| pi-maestro-settings-core | 0.2.3 (unchanged) |
| pi-maestro-backend-core / pi-maestro-backends | 0.1.5 / 0.1.7 (unchanged) |
| pi-maestro-fabric / pi-maestro-fabric-core | 0.1.0 (unchanged) |
| pi-fluent-tui | 0.1.2 (unchanged) |
| @dyw1234/active-win | 9.0.1 (unchanged) |
| @dyw1234/nut-js / nut-shared / nut-provider-interfaces | 4.2.7 (unchanged) |

Exact companion dependencies and workspace lock entries are synchronized without
unrelated peer-dependency pruning. `maestro-flow >=0.5.91` is retained and includes
current npm/local upstream **0.5.92**. Pi validation baseline **0.99.0**, optional
host peers `*`, and Node minimum **22.19.0** are unchanged.

```bash
pi install npm:pi-maestro-flow@0.35.0
```

Close Pi before upgrading and restart afterward. Update preserved local companion
overrides to Teammate **2.10.1** and Cockpit **0.24.5**. The remote Refine export is
an integration seam, not a claim that every client implements a Refine UI.

## Verification and limits

- **318 unique selected tests passed:** Flow **182**, Teammate **82**, Cockpit
  **54**. Three changed-package typechecks, teammate declaration consistency,
  all 13 workspace manifest/lock entries and exact dependency closure passed.
- Model-facing schema assertions passed with browser/computer-use action
  conditionals retained. The two Pi-host compaction regressions from v0.34.1
  now pass, including a managed tree without a local SDK and virtual host modules.
- Initial failures are not hidden: three Chromium tests exceeded Vitest's default
  timeout/collateral target closure and passed under their native Node runner;
  three stale assertions passed after focused repairs. Eight timer cases initially
  failed; seven passed after Date mocking, while the ownership case exhausted
  three validation attempts. After explicit user authorization to unify ownership,
  paired cancellation mocks and the shared polling lifecycle passed all 30 cases.
- Two additional **unchanged optional-desktop tests failed**: the native-provider
  contract still expects pre-v0.32 dependency versions, and its import probe finds
  a local `libnut` installation missing `@nut-tree-fork/shared`. These are not
  passing checks; optional dependency versions/runtime were not changed here.
  Native desktop input/OCR/model inference, live provider inference, minimum-Node
  and macOS/Linux acceptance are not claimed by this release.
- Verification follows changed behavior and directly affected package boundaries;
  the unrelated root `test:release` matrix was not run. Passing results are reused,
  with only materially invalidated or failed targets rerun. Name-filter exclusions
  are not disabled test cases.
- Documentation `tsc && vite build` passed (2466 modules); the existing >500 kB
  chunk advisory remains. No browser visual validation is claimed.
- Packaging and registry installation/runtime observations are recorded below;
  the complete smoke command failed at process shutdown. No previous release's
  verification waiver is reused, and no v0.35.0 tag/GitHub Release is claimed.

## Published artifacts

Candidate commit **`b2451eac`** contains the 13 commits since **v0.34.1**, including
release metadata. Actual immutable tarballs passed `npm publish --dry-run` and
were published in dependency order. Each contains bundled settings-core, no
private Pi SDK/typebox, and Flow includes all four on-demand instruction files.
The registry SHA-1s match the exact tested tarballs:

| Package | Files | Packed / unpacked bytes | Registry-matched SHA-1 |
|---|---:|---:|---|
| pi-maestro-teammate@2.10.1 | 492 | 1259775 / 5625653 | `d58061a85f074a9d945618141fb1c908dc1c36be` |
| pi-cockpit@0.24.5 | 115 | 333306 / 1251005 | `1a563a05c69344d13fef8bec6b689e410c4c7496` |
| pi-maestro-flow@0.35.0 | 1180 | 3869057 / 14885286 | `661c04954c06be294c36d09f071c22ecc9e31cd1` |

npm initially accepted each package for processing before metadata became
available. The first bounded Flow metadata wait expired; a subsequent read-only
observation found the version with the correct SHA. No package was republished.

## Registry install and incomplete shutdown acceptance

- The first fresh installation failed with **ETARGET**: npm's log showed a cache
  hit for the pre-publication Flow packument, despite the version being visible
  online. This failure is retained, not called a passing install.
- After adding **`--prefer-online`**, registry installation completed at
  **`D:/tmp/pi-registry035-RwtxIK`**, with isolated `HOME` and `USERPROFILE`.
  Flow **0.35.0**, Teammate **2.10.1**, and Cockpit **0.24.5** were verified as
  real installed directories, not workspace symlinks. Host Pi **0.99.0** packages
  were explicit inputs; install used `--legacy-peer-deps --omit=optional
  --ignore-scripts --no-audit --no-fund`, within the existing 600-second bound.
- Flow's real **postinstall passed**, and the four instruction references were
  present. This is npm consumer acceptance, not a claim that the `pi install`
  managed wrapper or optional/native providers were tested.
- A real offline Pi RPC process loaded all three installed extensions. Both
  **`get_state`** and **`get_messages`** returned `success: true`; the session
  probe recorded registered `todo`, `teammate`, `observe`, `plan-enter`, `browser`
  and `computer_use` tools. No model request was made and stderr was empty.
- **The complete runtime command failed:** after stdin EOF and shutdown cleanup
  output, the process did not exit within **45 seconds**, resulting in
  **ETIMEDOUT**. Startup/RPC/tool-registration evidence does not prove clean
  shutdown. The responsible active handle or pending shutdown hook is not yet
  localized. No timeout increase, forced-success conversion or further retry was
  performed after the cumulative installation/startup failure budget was reached.
- **Release blocker:** npm publication is complete; the v0.35.0 tag and GitHub
  Release remain withheld pending user-guided shutdown diagnosis or explicit
  acceptance of this exact incomplete boundary.

---

## Historical v0.34.1 notes

# v0.34.1 — Pi Host Compaction Loading Fix

> Fast patch release: the user explicitly authorized skipping verification for
> this version. Tests, typechecks, documentation builds, packaging dry-runs and
> registry install/startup smoke were not run. No runtime acceptance is claimed.

## Changes

- Resolve compaction internals through the Pi host's `getPackageDir()` instead
  of requiring SDK package resolution inside the managed npm tree. This supports
  host aliases and virtual modules without installing a private Pi SDK copy.
- Include both new regression cases in `test:compaction`: managed installation
  without a local SDK and host-provided virtual modules. These cases are not
  claimed executed for this release.
- Source: `packages/pi-maestro-flow/src/compaction/pi-internals.ts` and
  `packages/pi-maestro-flow/test/pi-internals.test.mjs`.
- Publish **pi-maestro-flow 0.34.1** only. Teammate **2.10.0**, Cockpit **0.24.4**,
  all other packages, engine range and optional host peers remain unchanged.
- Includes all pending working-tree changes since **v0.34.0**, plus synchronized
  version, lockfile, installation commands and bilingual release banners.

## Install / upgrade

```bash
pi install npm:pi-maestro-flow@0.34.1
```

Close Pi before upgrading and restart afterward. This patch does not establish
passing video, fresh-install or startup acceptance for v0.34.0 or v0.34.1.

---

## Historical v0.34.0 notes (not v0.34.1 acceptance)

# v0.34.0 — Browser Recording, Compaction & Runtime Stability

> Scoped Windows x64 / Node 22.22.0 verification. **The user explicitly accepted
> the unverified real-video encoding case for this release**: FFmpeg is absent,
> temporary installation stalled, and a bounded binary download timed out.
> This is not a passing recording/decoding test. **The user separately accepted
> incomplete registry install/startup acceptance for v0.34.0**, authorizing its
> tag and GitHub Release after the 600-second install timeout. Neither waiver
> is inferred from v0.33.0; neither failure is labelled a passing smoke.

## Overview

Flow **0.34.0**, Teammate **2.10.0**, and Cockpit **0.24.4** include all pending
working-tree changes and the fixes committed since **v0.33.0**. The ten other
publishable workspace packages are unchanged and match their registry SHA-1s.

## Highlights

- **Browser recording and presentation:** `start_video` / `stop_video` capture
  persistent, non-overwriting VP8/WebM artifacts for admitted pages; chapter
  cards, action labels and pointers support guided demos. Managed/profile/CDP
  recording requires FFmpeg; extension mode rejects unsupported video actions
  rather than silently switching channels. Artifacts survive tab cleanup.
  Implementation: `src/tools/browser/video*.ts`, `manager.ts`, `browser-tool.ts`.
- **Compaction summaries:** configurable summary thinking (default `off`) and
  timeout (default 240000 ms), fitted input windows, bounded retries, progress
  and usage/attempt metrics. Explicit `new_context` still makes no model-summary
  call; command-origin resets require bounded history recovery.
  Implementation: `src/compaction/` and `src/tui/compaction-settings.ts`.
- **Teammate lifecycle and routing:** exact-owner Monitor lifecycle subscriptions,
  one-time workspace objective/root delivery, and clearer separation of queued,
  consumed, settled, business success and physical process closure. Interactive
  task completion does not implicitly close its window. Model precedence remains
  owned by the tool contract; task-type guidance does not override it.
  Implementation: Teammate `src/extension/`, `src/sessions/`, `src/models/`.
- **Cockpit stability:** viewport ownership/layout checks, fullscreen rebuild and
  terminal cleanup improve redraw stability without hiding required native
  redraws. Agent-store/footer/tick handling follows the current viewport.
  Implementation: Cockpit `src/viewport-stability.ts`, `src/terminal-cleanup.ts`,
  `src/fullscreen-controller.ts`, `src/agents-store.ts`, `src/footer.ts`.
- **Runtime hardening:** bounded observation/RPC/search/error output, HTTP/2 and
  upstream stream-read retry classification, callback/transport error containment,
  verifier permission routing, native tool discovery and custom-turn failover
  compatibility. Cancellation/authentication boundaries remain intact.
- **Repository and docs:** instruction modules are split into on-demand references;
  install commands, bilingual banners, changelogs and affected guides are synced.

## Source scope

The pre-release snapshot spans **137 files**, approximately **9.2k inserted /
1.1k removed lines**, relative to **v0.33.0**. Runtime source accounts for
**3230 inserted / 762 removed lines** across the paths above. It includes
**12 existing commits**, followed by the release snapshot and publication-record
commits; test-only fixture repairs and release documentation are included.

## Package versions

| Package | Version | Publication |
|---|---|---|
| pi-maestro-teammate | 2.10.0 | before Flow |
| pi-cockpit | 0.24.4 | before Flow |
| pi-maestro-flow | 0.34.0 | after exact companions |
| pi-maestro-settings-core | 0.2.3 | unchanged |
| pi-maestro-backend-core / pi-maestro-backends | 0.1.5 / 0.1.7 | unchanged |
| pi-maestro-fabric / pi-maestro-fabric-core | 0.1.0 | unchanged |
| pi-fluent-tui | 0.1.2 | unchanged |
| @dyw1234/active-win | 9.0.1 | unchanged |
| @dyw1234/nut-js / nut-shared / nut-provider-interfaces | 4.2.7 | unchanged |

Flow's exact companion dependencies and lockfile are synchronized. Engine range
**`maestro-flow >=0.5.91`** is retained; npm latest and local upstream both report
**0.5.92**. Pi validation baseline remains **0.99.0**, optional host peers remain
`*`, and the Node minimum remains **22.19.0**. Minimum Node, macOS/Linux, model
inference and credential-dependent features are not claimed verified.

## Verification

- **1519 unique selected tests passed**, **9 selected skips** (7 POSIX cases
  and 2 Teammate cases),
  and **one real-video integration case failed for missing FFmpeg**, explicitly
  accepted by the user. No test was disabled to obtain a pass.
- Flow: **905 passed**, **7 POSIX skips**, **1 unaccepted-by-test-runner video
  failure**. The missing-FFmpeg case was not rerun after bootstrap/download
  failures. A stale extension test mock lacked `getAllTools`; that mock was
  corrected and only its failed case reran successfully.
- Teammate: **395 passed**, **2 skips**. Initial delegated execution inherited a
  disabled child nesting budget; root/child fixtures now isolate and restore
  their intended environment. All 37 affected cases passed after correction.
  Schema-description assertions now use runtime type narrowing instead of
  reading annotation fields absent from TypeBox's inferred types; the edited
  metadata case and typecheck passed. No production workaround was added.
- Cockpit: **219 passed**, no skips. All three changed package typechecks,
  Teammate declaration consistency, and all workspace manifest/lock/exact
  dependency-closure assertions passed.
- Documentation `tsc && vite build` passed. Existing >500 kB Mermaid/Cynefin
  chunk advisories remain; no visual browser validation is claimed.
- Verification selected changed test files and directly affected boundaries,
  not the unrelated root `test:release` matrix. Passing evidence was reused;
  only invalidated/failed cases were rerun.
- Initial tarball inventory parsing encountered lifecycle stdout; trailing JSON
  parsing corrected the harness and remaining packages were inspected. All ten
  unchanged workspace tarballs match npm; changed packages receive new versions.

### Locked artifacts and publication

The release snapshot is commit **`2b021bf9`**. Each immutable tarball passed
`npm publish --dry-run`, bundles settings-core but no private Pi host SDK/typebox
copy, and was published in dependency order: Teammate → Cockpit → Flow. Flow's
four on-demand instruction references are present. Registry SHA-1s match below.
Teammate initially returned HTTP **202**, followed by temporary metadata 404s;
publication was observed after processing, without republishing the version.

| Package | Files | Packed / unpacked bytes | Registry-matched SHA-1 |
|---|---:|---:|---|
| pi-maestro-teammate@2.10.0 | 492 | 1259610 / 5625114 | `37a25bd94adc8fe23664758ec99add5810872201` |
| pi-cockpit@0.24.4 | 115 | 332933 / 1249701 | `06a4edf363c1eeb201136145dd1137bbb9897a05` |
| pi-maestro-flow@0.34.0 | 1177 | 3861994 / 14858045 | `d5b20a950698558899cce1349abf995272446967` |

### Incomplete registry installation/startup acceptance

- A fresh consumer at `D:/tmp/pi-registry034-vb7Vgw`, with isolated `HOME` and
  `USERPROFILE`, attempted registry installation of Flow **0.34.0** and explicit
  Pi **0.99.0** host packages. It used `--legacy-peer-deps --omit=optional
  --ignore-scripts`, with no workspace links and a **600-second** install bound.
- The install timed out with **ETIMEDOUT**. Manifests for Flow **0.34.0**,
  Teammate **2.10.0**, Cockpit **0.24.4** and Pi **0.99.0** were present, but this
  does not prove installation completed. npm logs showed cache misses and some
  tarball downloads taking **45–110 seconds**; the complete timeout cause has
  not been localized. A runtime defect has not been excluded.
- Because install did not pass, **Flow postinstall and the offline RPC suite
  startup/tool-registration probe were not executed**. No model inference was
  attempted. The `pi install` managed wrapper and optional/native installations
  are also not claimed verified.
- The cumulative install/startup failure history was inspected and no further
  retry or timeout extension was made. The user then **explicitly accepted this
  incomplete acceptance scope for v0.34.0** and authorized its tag/GitHub Release.
  npm publication and matching hashes establish artifact identity, not readiness.

## Install / upgrade

```bash
pi install npm:pi-maestro-flow@0.34.0
pi list
```

Close Pi before upgrading and restart afterward. Update preserved local
companion overrides to Teammate **2.10.0** / Cockpit **0.24.4**; ordinary managed
registrations migrate automatically. Install FFmpeg separately for recording.

---

## Historical v0.33.0 notes (not v0.34.0 acceptance)

# v0.33.0 — Session-Scoped Browser & Human Auto Controls

> **Limited verification, explicitly accepted by the user:** 643 targeted tests
> passed, but fresh Pi install-wrapper/startup checks timed out. Runtime startup
> acceptance is incomplete. The user authorized tagging and GitHub publication
> without a passing startup smoke for this release; the timeouts are not passes.

## Overview

Flow **0.33.0** and Teammate **2.9.0** add session-scoped browser ownership,
human-controlled Ask timeout recommendations, persistent session Plan-auto
preauthorization, and paginated session-history search. Cockpit **0.24.3** and
all other workspace packages remain unchanged.

## Highlights

- **Browser ownership follows the trusted host session**, not the tool instance
  or turn. Named tabs persist across turns; status and close-all target only the
  caller's session. Missing host identity permits guide only. This isolates
  operation ownership, not shared cookies or login state.
- **One managed/profile/CDP run deadline** covers setup, execution and
  postprocessing. Passive failures retain bounded output, operation names,
  screenshot metadata and unresolved-dialog hints without probing a stalled
  renderer. Cleanup can add latency; borrowed profile/CDP pages may continue
  executing after disconnect. Extension interruptions retain draining ownership
  until terminals settle and explicit open revalidates the same tab/generation.
  Interrupted actions are never replayed automatically.
- **Human `/auto ask on [seconds]`** can adopt explicitly recommended safe
  choices after a timeout (default 60 seconds). Results are machine
  `recommendations`, never user answers or approval. Human answers/cancellation
  win; ambiguous choices, policy refusals, sensitive approvals and financial
  decisions remain human. Teammate relay preserves timeout provenance.
- **Plan-auto persists across Plan cycles and same-session context resets**,
  while each cycle receives fresh task authorization. Manual exit invalidates
  task authority without disabling the human session grant. Session/cwd changes,
  history navigation, reload and shutdown revoke the grant; no disk or child
  message can restore it. Automatic execution remains standalone/current.
- **Session history search** adds `mode:terms`, `sort:relevance` and `offset`.
  Terms require every normalized whitespace-separated query term in one visible
  entry; exact phrases and tighter spans rank first. Pagination rescans live
  transcripts, not a snapshot. FFF candidates do not exclude fresh inventory.
- **Classifier settings and diagnostics** gain Chinese/English catalogs,
  themed narrow-terminal rendering and clearer configured/effective values.
  Published SOP hints can be loaded from canonical content while outer lifecycle
  and title stay authoritative.
- **Teammate RPC telemetry** omits repeated image bytes from wire-only event
  projections while preserving original model/session data, text, errors and
  structured output. Malformed or oversized JSONL fails immediately and retires
  the child; a previously published answer is not rewritten by a later corrupt
  stream. The preload is included in the package and does not intercept ordinary
  tool subprocess stdout.
- **SDK maintenance** adds a grouped dependency-update configuration and a
  read-only compatibility CI workflow. The included HTML example and existing
  knowledge/SOP snapshots are repository-only changes, not new runtime features.

## Package versions

| Package | Version | Scope |
|---|---|---|
| pi-maestro-flow | 0.33.0 | publish |
| pi-maestro-teammate | 2.9.0 | publish before Flow |
| pi-cockpit | 0.24.3 | unchanged |
| pi-maestro-settings-core | 0.2.3 | unchanged |
| pi-maestro-backend-core | 0.1.5 | unchanged |
| pi-maestro-backends | 0.1.7 | unchanged |
| pi-maestro-fabric / pi-maestro-fabric-core | 0.1.0 | unchanged |
| pi-fluent-tui | 0.1.2 | unchanged |
| @dyw1234/active-win | 9.0.1 | unchanged |
| @dyw1234/nut-js / nut-shared / nut-provider-interfaces | 4.2.7 | unchanged |

The engine requirement remains **`maestro-flow >=0.5.91`**; registry latest and
local upstream both reported **0.5.91** at preflight. Pi validation baseline is
**0.99.0**, with optional host SDK peers; Node minimum is **22.19.0**.

## Source scope

Relative to **v0.32.1**, this release has **two release commits** (the feature
snapshot and this limited-verification publication record),
covering **82 files**, approximately **5.8k inserted / 0.9k removed lines**.
The scope includes the user-approved working-tree changes and release metadata.

## Verification

- **469 selected tests passed**, with no selected skips: Flow changed-boundary
  tests **343**, Teammate history/relay **42**, browser compiler/deadline/SDK
  contracts **18**, extension drain/revalidation **13**, Plan lifecycle **53**.
- Flow and Teammate typechecks, Teammate declaration consistency, and
  workspace manifest/lock dependency equality passed.
- All **11 unchanged publishable workspace tarballs** match their registry
  SHA-1s. Flow and Teammate are bumped rather than republishing changed content
  under an existing version.
- The first extension test invocation lacked the TypeScript transform flag;
  it passed with the correct runner. Two stale browser-message assertions were
  updated to the new ownership/deadline contract and only those cases reran.
- Verification is scoped to Windows x64 / Node **22.22.0**. The broad root
  `test:release` was not run; focused changed-boundary evidence is used instead.
  Minimum Node, macOS/Linux, credential-dependent integration and model
  inference are not claimed verified by this release.
- Documentation `tsc && vite build` passed; Vite reported its existing >500 kB
  chunk-size advisory. No browser visual check was performed for this copy-only
  documentation update.
- RPC/stdout work was explicitly added after the original checks. All **174**
  targeted projection, decoder, spawning and structured-output cases passed
  (**643 selected tests total**). Two legacy stdout-diagnostic expectations were
  updated for immediate protocol failure and rerun individually; the other 172
  passing cases were reused. Teammate typecheck and declaration consistency
  passed again after the RPC changes. No selected tests were skipped.
- Immutable package tarballs passed `npm publish --dry-run`; neither bundles
  private Pi host SDK/typebox copies. The Teammate preload is present in its
  tarball. Both npm versions are published and their registry SHA-1s match the
  locked artifacts below. Flow initially returned HTTP 202 (asynchronous
  processing); registry metadata later exposed the matching version without
  republishing.

### Locked artifacts

| Package | Files | Packed / unpacked bytes | SHA-1 |
|---|---:|---:|---|
| pi-maestro-teammate@2.9.0 | 488 | 1,244,176 / 5,571,343 | `11f316509f2f9495dfeb3ed6aed35a23677b82bf` |
| pi-maestro-flow@0.33.0 | 1,167 | 3,835,500 / 14,766,288 | `5cbb2c59fe0beadeb75d955cd2e6dc4d4468fef7` |

### Incomplete runtime acceptance

- The fresh-home `pi install npm:pi-maestro-flow@0.33.0` wrapper timed out at
  **600 seconds**. Its original npm child subsequently recorded **exit 0**;
  Flow **0.33.0**, Teammate **2.9.0**, and Cockpit **0.24.3** manifests exist in
  the isolated `HOME` / `USERPROFILE` installation directory. Companion
  registration exists, but the wrapper did not finish registering Flow itself.
- The previously unexecuted offline RPC startup check then timed out at
  **60 seconds**, without a successful state/messages response or tool-registration
  probe. There is no evidence that this installed suite completed startup.
  The cause has not been localized; cold loading, harness behavior and a runtime
  defect have not been distinguished. No timeout was extended and no failing
  command was relabelled as a passing startup test.
- After the failure history was reviewed, the user explicitly accepted this
  limited validation scope and waived the passing-startup prerequisite for this
  version's tag/GitHub Release. No further smoke retries were performed.

## Install / upgrade

```bash
pi install npm:pi-maestro-flow@0.33.0
pi list
```

Close Pi before upgrading and restart afterward. Update preserved local
Teammate overrides to **2.9.0** explicitly; ordinary managed companion
registrations migrate automatically.

---

## Historical v0.32.1 notes (not v0.33.0 acceptance)

# v0.32.1 — Dependency Repairs & Runtime Hardening

> Scoped release validation: 268 focused tests passed, with one existing
> platform skip; all nine unchanged workspace tarballs match npm. Native
> verification is limited to Windows x64 / Node 22.22.0; minimum Node and
> macOS/Linux remain unverified.

## Overview

Flow **0.32.1**, Teammate **2.8.1**, Cockpit **0.24.3**, and Backends
**0.1.7** deliver dependency repairs and runtime hardening. Backend-Core **0.1.5**,
Settings-Core **0.2.3**, and Fabric/Fabric-Core **0.1.0** are unchanged from
0.32.0. The baseline feature notes below are retained: human-scoped Plan
preauthorization, advisory decision routing, exact Goal evidence, and
multi-listener browser bridging.
The validation baseline is **Pi 0.99.0**. Legacy **0.87–0.98** compatibility
remains explicitly version-gated; optional host peers keep their `*` ranges.
Missing native APIs do not authorize a second legacy runtime on a native host.

## Dependency repairs

- Flow keeps the `active-win` import key via
  `npm:@dyw1234/active-win@9.0.1`, a compatibility/security fork of
  `active-win@9.0.0` (MIT). Native assets still use upstream `v9.0.0` identity;
  a scoped package name does not imply new upstream binaries or official support.
- Flow keeps `@nut-tree-fork/nut-js` via `npm:@dyw1234/nut-js@4.2.7`.
  Its `@nut-tree-fork/shared` and `@nut-tree-fork/provider-interfaces` keys
  resolve through aliases to `@dyw1234/nut-shared@4.2.7` and
  `@dyw1234/nut-provider-interfaces@4.2.7`. These Apache-2.0 forks derive from
  the corresponding `@nut-tree-fork` 4.2.6 packages, not upstream official releases.
- Provenance and retained licensing are recorded in
  `packages/maestro-active-win/UPSTREAM.json` / `PROVENANCE.md` and each
  `packages/maestro-nut-*/PROVENANCE.json`, `LICENSE`, and `NOTICE`.
- Node.js minimum remains **22.19.0**; the engine range is
  **`maestro-flow >=0.5.91`**, not an exact pin. Registry latest was **0.5.91**
  at release preflight; installation is not model inference validation.

## Runtime hardening since 0.32.0

- **Task-scoped Advisor supervision** — optional `/advisor todo` settings
  monitor host-owned root/local-child Todo progress, pause active-time accounting
  during tools and human/capacity waits, and fence stale task/model/session results.
  Supervision defaults off; shadow records classifications only. Active mode
  provides bounded reflection/escalation advice without aborting tools, changing
  Todo status, or granting approval (`src/advisor/todo-review*.ts`).
- **Bounded search and session history** — root-wide literal/regex search uses
  time-bounded ripgrep; FFF session candidates are verified against visible
  transcript projections with bounded fallback, and an unavailable host transcript
  reports an error instead of a misleading complete empty result
  (`src/tools/fff.ts`, `src/tools/session-history.ts`). Native FFF indexing
  now runs in an isolated plain-Node worker; cancellation and shutdown retain
  worker ownership until close is confirmed, with literal/regex fallback.
- **Consistent teammate tool cards** — call/result renderers share the same
  bounded grammar in normal and quiet modes, including resumed histories;
  Cockpit avoids duplicate shell chrome (`pi-maestro-teammate/src/tui/render.ts`,
  `pi-cockpit/src/quiet-tools.ts`).

- **Classifier settings and diagnostics** — unified configuration UI,
  configured/effective model reporting, session-scoped runtime quotas, and
  bounded handoff advice (`src/classifier/`, `src/decision-policy/`,
  `pi-maestro-teammate/src/classify/`). Advice is not human approval.
- **SSH PowerShell transport** — a static `-Command` bootstrap decodes a
  bounded payload without `-EncodedCommand` or reading the protocol stdin.
  Unicode output, literal working directories, explicit/final exit status,
  and repeated stdio exchanges have real Windows regressions
  (`src/ssh-manager/executor.ts`).
- **UTF-8 background output** — independent stdout/stderr decoders retain
  split Chinese/emoji characters, count raw bytes, truncate on character
  boundaries, and flush exactly once on terminal events
  (`src/ssh-manager/ssh-bg.ts`).
- **Bounded teammate recovery** — child prompts and compaction checkpoints
  preserve the dispatched task, cumulative search budget, negative results,
  caller/output contract, and exact child/publication identities. Recovery
  must not restart discovery or infer live child state from an old summary.
- **Image layout compatibility** — the Nut repair uses Jimp 1.6.1, preserves
  copied RGB/BGR data and alpha, and keeps three-channel buffer layouts
  consistent with channels/stride metadata across conversion paths.

- **Outcome-first orchestration** — Plan, planner, Monitor, and compaction
  recovery distinguish human-locked requirements from revisable implementation
  means. Blocking dependencies need a requirement or confirmed defect; correction
  budgets stay cumulative across workers and resets. Existing approval and
  lifecycle gates remain authoritative.

## Baseline feature highlights (0.32.0)

### Human-scoped Plan auto and advisory policy

- **Plan-auto is default off** — a human in the parent TUI can enable it during
  the current Plan cycle with `/plan-auto on` or `Alt+Shift+A`. The host-memory
  grant is scoped to session/cwd/cycle/generation; RPC, extension messages,
  children, history replay, reload, and a new Plan cycle cannot create or restore
  it. `/plan-auto off` revokes future automatic decisions, not already-started
  execution (`src/tools/plan-auto.ts`).
- **Exact approval, fixed execution** — the next `plan-confirm` uses the normal
  durable approval transaction and executes **standalone/current** only: no
  inherited Workflow, New Context, or decision-document authority. Revocation
  before handoff preserves committed approval but prevents execution; it does
  not silently retry (`src/tools/plan.ts`).
- **Advisory decision policy** — manually invoke `/skill:decision-policy` in the
  parent interactive session to propose and human-confirm a revision-checked
  `.pi/decision-policy.json`. Ask and self-evolve domains support `off`, `shadow`,
  and `enforce`. Classification can use the configured native classifier or a
  bounded LLM fallback; advice remains an LLM recommendation. Machine decisions
  are explicitly **not user answers or approval**; uncertain/external results,
  low confidence, unavailable models, exhausted budgets, and sensitive decisions
  remain human (`src/decision-policy/`, `src/tools/ask.ts`).

### Browser Bridge: explicit modes and shared resources

- **Multi-listener discovery** — each Pi listener binds an available loopback
  port in `19222..19231`; the MV3 extension discovers and maintains multiple
  listeners rather than replacing a live peer. A custom
  `PI_BROWSER_BRIDGE_PORT` shifts the ten-port server range; add the actual
  listening port in popup **Advanced** because Chrome cannot read Pi's env.
- **NONE is not authentication** — explicitly start Pi with
  `PI_BROWSER_BRIDGE_AUTH_MODE=none` for a token-free continuity handshake.
  Ready status is `transportReady:true`, `authenticatedConnected:false`, with
  no pending pairing and no token/pair step. Default `paired` mode still needs
  matching requestId/code approval followed by authenticated reconnection.
  NONE deliberately removes credential authorization; loopback/Origin filtering
  is not protection from malicious local processes (`src/tools/browser/bridge-server.ts`).
- **Real capability boundaries** — select `app.channel` explicitly:
  `managed | profile | cdp | extension`. Extension supports limited
  URL/title/goto/evaluate, raw CDP/batch, cookies, tabs, and screenshots, not full
  Puppeteer parity. Per-entry leases fence physical tabs across listeners;
  busy/draining does not prove work stopped. Cookies/login state remain shared,
  not isolated (`optional/browser-bridge/background.js`, `src/tools/browser/manager.ts`).
- **Profile attachment** — auto-launch uses `--remote-debugging-port=0` and
  `DevToolsActivePort`, or attaches a recorded endpoint. Chrome 136+ blocks
  debugging its default user-data directory even after windows close. Choose
  a non-default profile explicitly, or use extension for the daily browser;
  profiles are never copied or switched automatically. See
  `optional/BROWSER-BRIDGE-SETUP.md` and the browser guide.

### Exact Goal evidence and bounded review

- **Requirement-bound evidence** — `goal complete` accepts up to 16
  `evidenceRefs`, each with a requirement and exactly one explicit local path or
  exact `session://.../entry/...` / `agent://...` URI. Bounded resource pages
  preserve `nextPage` recovery; agent evidence pins an immutable publication.
  Missing/unauthorized/ambiguous evidence cannot become a passing verdict.
  Acceptance commands remain primary; fallback verifiers have a bounded read
  budget and may not replace exact evidence with broad workspace exploration
  (`src/tools/goal-evidence.ts`, `src/tools/goal-verification.ts`).
- **OpenCodeReview runner** — the external `ocr` CLI now has a bounded timeout,
  a combined 10 MiB stdout/stderr cap, abort and process-tree cleanup, and bounded
  stderr diagnostics. Windows npm/native launcher resolution follows the selected
  PATH installation; cleanup failures are errors, not success. This is code
  review, not browser image OCR (`src/ocr-review/runner.ts`).

### Scoped Codex Fast and native runtime safety

- **Codex Fast** — `/fast on|off|status` persists a project preference in
  `.pi/codex-fast.json`; `--fast` enables it for a launch. Only matching
  `openai-codex` / `openai-codex-responses` request payloads receive
  `service_tier:"priority"`; this may consume more quota and is not a latency
  guarantee. Teammate supports boolean `fast` at task/dispatch, taskType routing,
  and role levels; explicit false is authoritative. Child hooks are installed
  even on `--no-extensions` launches (`src/providers/codex-fast.ts`,
  `pi-maestro-teammate/src/shared/codex-fast.ts`, `src/extension/child-codex-fast.ts`).
- **Native classifier safety** — resolve the effective model before caching,
  validate native stop reason and question schema, and fence stale in-flight
  decisions. Classifier settings publish atomically with conflict/ownership
  checks and keep configured values separate from effective environment overrides
  (`pi-maestro-teammate/src/classify/`, `src/classifier/settings-provider.ts`).
- **Local TUI survives remote transport errors** — failed Ask/Plan transport
  promises do not count as user cancellation; the local prompt stays usable and
  pending remote requests remain available for reconnect. Explicit cancel and
  abort still clean up the race (`src/tools/ask.ts`, `src/tools/plan.ts`).
- **Host/provider polish** — Cockpit refreshes native host compatibility and
  status badges; Anthropic-compatible model discovery uses `/v1/models`.

### Self-evolve remains advisory and governed

- **Grounded enrichment and policy routing** — capture/review policy uses
  exact signalId/traceHash/sessionId joins and separate append-only sidecars;
  raw heuristic signals remain intact. Hybrid enrichment batches bounded model
  calls and references supplied evidence IDs only. Stale session/config/policy
  results cannot publish (`src/self-evolve/extension.ts`, `src/self-evolve/enrichment.ts`).
- **No automatic promotion** — policy off preserves the heuristic path;
  shadow is diagnostic; enforce can route grounded internal capture/review,
  not approve spec promotion. Self-evolve stays disabled by default, dry-run
  remains the default mode, and auto-deposit only stages reviewed candidates.
  Closeout must request explicit approval for concrete knowledge candidates;
  approved work or machine recommendations are not promotion authority.

## Package versions

| Package | Version | Release scope |
|---|---|---|
| pi-maestro-flow | 0.32.1 | this release |
| pi-maestro-teammate | 2.8.1 | this release |
| pi-cockpit | 0.24.3 | this release |
| pi-maestro-settings-core | 0.2.3 | unchanged |
| pi-maestro-backends | 0.1.7 | this release |
| pi-maestro-backend-core | 0.1.5 | unchanged |
| @dyw1234/active-win | 9.0.1 | published repair fork |
| @dyw1234/nut-shared | 4.2.7 | published repair fork |
| @dyw1234/nut-provider-interfaces | 4.2.7 | published repair fork |
| @dyw1234/nut-js | 4.2.7 | published repair fork |
| pi-maestro-fabric | 0.1.0 | unchanged |
| pi-maestro-fabric-core | 0.1.0 | unchanged |
| pi-fluent-tui | 0.1.2 | unchanged |

The external engine requirement is **`maestro-flow >=0.5.91`**.
The four forks are compatibility/security repairs, not official upstream
releases or a claim of upstream support. No model inference proof is claimed.

The DSH SDK is now an **optional peer** (`*`): install
`@deepseek-ai/dsh-sdk-client` manually when using DSH. The development baseline
is **0.1.0-rc.6**; ordinary Pi users do not need that SDK.

## Baseline scope (0.32.0; not repair-diff statistics)

Pre-release feature range: **`v0.31.3..aa054f450da2440c44b604bb8e6d3e1f41ced0a3`**.
It contains **12 commits, 130 files changed, +11,047 / −1,491 lines**.
These statistics exclude the 0.32.0 baseline's version, lockfile, and documentation
preparation and any later release or repair changes; they are not final-tag statistics.

## Repair validation status

- Focused Flow SSH/compaction regressions: **287/287 passed**. Teammate prompt
  regressions: **34 passed, 1 existing skip**. Active-win immutable-upstream
  contracts: **4/4 passed**.
- Three Nut source builds matched checked-in dist byte-for-byte. Following
  review, three-channel conversion was corrected, dist rebuilt, and the image
  regressions passed **7/7** in a real registry-alias consumer.
- Fresh Windows registry consumer executed native install scripts, loaded
  all four active-win APIs and Nut native providers, and observed windows
  without input injection. Its production audit returned **0 vulnerabilities**;
  this result is scoped to the fork consumer, not the entire Flow graph.
- All nine unchanged publishable workspaces, including the four repair forks,
  match their existing registry tarballs in this release preflight.
- Current scoped regressions: search/history/recovery/package resources **113/113**;
  Plan decomposition/lifecycle **54/54**; Advisor/history **70/70**; Teammate
  Monitor/permissions **31 passed, 1 existing Windows skip**. Two TypeScript
  inference errors were fixed with explicit result types, without runtime changes.
- Flow, Teammate, Cockpit, and Backends typechecks and Teammate declaration
  consistency passed. Passing focused results are reused; the broad root
  `test:release`, repeated native tests, and documentation build were not rerun
  for this fast release. Documentation changes were inspected as Markdown.
- Publication uses immutable tarballs matching these locked dry-run SHAs,
  in order Backends → Teammate → Cockpit → Flow. Registry SHA equality and
  a fresh registry-consumer Pi startup smoke are required before tagging.

### Locked 0.32.1 artifacts

| Package | Files | Packed / unpacked bytes | SHA-1 |
|---|---:|---:|---|
| pi-maestro-backends@0.1.7 | 20 | 58,017 / 200,470 | `4e5f2f45e189a7cca01eadda6028cbd0f24a006b` |
| pi-maestro-teammate@2.8.1 | 487 | 1,241,126 / 5,561,837 | `616c5afaaa92dc62076bb146fdec967312c72aea` |
| pi-cockpit@0.24.3 | 115 | 332,409 / 1,247,872 | `0d327d36e1f39ab85b02c393058d7678f3ba8563` |
| pi-maestro-flow@0.32.1 | 1,164 | 3,810,245 / 14,687,734 | `16b1601b711b46fb7ca24fb344b63cad55f43b8a` |
- Active-win acceptance on Node 22.19.0, macOS, and Linux remains unverified;
  the user explicitly approved a release limited to the verified scope.
  No cross-platform native or whole-graph audit-zero claim is made.

### Historical 0.32.0 preparation evidence (not 0.32.1 acceptance)

The following prior preparation notes are retained only as baseline history;
changed dependency versions invalidate reuse as final repair acceptance.

- All selected `test:release` targets passed. The initial command stopped on
  stale integration contracts and a missing Codex Fast barrel export; those
  boundaries were corrected and rerun individually, then the unexecuted gate
  stages resumed. Unchanged passing targets were reused, not rerun wholesale.
- Changed Flow boundaries omitted from the root gate were additionally checked:
  Plan-auto/decision policy, exact Goal evidence, bounded OCR, browser bridge and
  profile attachment, classifier configuration, Codex Fast, and self-evolve.
- Real-tarball packed consumer and packed child Todo discovery passed. Two
  earlier packed attempts timed out during external npm/Python downloads;
  official PyPI wheels were cached in an isolated temporary directory for the
  successful attempt. Test contents and timeout limits were not weakened.
- One Windows Chromium screenshot-cleanup timing assertion failed in the gate
  and passed in its focused reproduction without changing production code.
  Credential-dependent DSH integration and platform-inapplicable POSIX tests
  retained their existing skips; one existing Vitest case is also skipped.
- Documentation-site `npm run build` (`tsc && vite build`) passed after the final
  homepage copy change: Vite **25.60s**, with only its >500 kB chunk-size advisory.
  Managed-browser checks confirmed the Chinese/English v0.32.0 banner, dismiss
  persistence, no horizontal overflow, and the updated browser bridge guide.
- Four unchanged workspace package dry-run SHAs matched their registry versions.

These historical results are not reused for changed dependency boundaries;
current-request evidence above and the final registry smoke govern this repair.

## Historical 0.32.0 preparation artifacts (not repair artifacts)

The prior preparation recorded matching dry-run/tarball SHAs and passing
`npm publish --dry-run` for the tarballs below. They are not locked 0.32.1
artifacts and do not validate the changed dependency graph. The prior notes
recorded no bundled private Pi host SDK/typebox copy.

| Package | Files | Packed / unpacked bytes | SHA-1 |
|---|---:|---:|---|
| pi-maestro-backend-core@0.1.5 | 7 | 13,165 / 38,757 | `bbaa0d5620a15d32da0343e9f6be9a7d7a614a91` |
| pi-maestro-backends@0.1.6 | 20 | 58,015 / 200,470 | `a78ade2163511c9715c062ec17a5f9041282effc` |
| pi-maestro-teammate@2.8.0 | 485 | 1,235,399 / 5,536,921 | `aa0dbfaf37d11a48291c92b61b39502337f01b74` |
| pi-cockpit@0.24.2 | 115 | 332,557 / 1,248,528 | `427d4097afe3da0ac74a874915a45bed7cc7eaec` |
| pi-maestro-flow@0.32.0 | 1,154 | 3,765,034 / 14,520,453 | `c203fe91c562921875f9b59ad734ded2adeffaf4` |

## Install / upgrade

Requires **Node.js ≥ 22.19.0**. Use **Pi 0.99.0** as the validation baseline;
legacy Pi **0.87–0.98** uses version-gated compatibility paths.

```bash
npm install -g --ignore-scripts @earendil-works/pi-coding-agent
pi install npm:pi-maestro-flow@0.32.1
pi list
```

Close running Pi processes before upgrading, then restart Pi. Flow-managed
companion registrations migrate automatically; preserved local development
overrides must be upgraded or removed explicitly to match this suite.
