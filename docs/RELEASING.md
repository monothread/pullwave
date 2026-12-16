# Publishing a new version

The app updates itself (via `electron-updater`) from the **public Releases** of
`github.com/monothread/pullwave`. Configuration lives in `electron-builder.yml` (`publish`).

## Step by step (all platforms)
1. Bump the version in `package.json` (semver; the app only offers versions **greater** than the installed one).
2. Run the checks: `npx tsc --noEmit --project tsconfig.json`, `npx eslint src/ test/ --max-warnings=0`, `npx vitest run`, `npm run test:e2e`. The **Test Windows** workflow is not part of these checks: run it only when asked.
3. Push `main` to GitHub (`git push origin main`). Releases are built from the code that is on GitHub.
4. **Linux package** (the AppImage, the only one), pick one:
   - Locally: `export GH_TOKEN=<token>` and `npm run release`.
   - On GitHub: Actions tab → **Release Linux** → *Run workflow* (no token needed, it uses the repository's own). From a terminal: `gh workflow run release-linux.yml --ref main`, then `gh run watch <id>` and `gh run view <id> --json conclusion` (the conclusion of the run, not the exit code of `watch`).
5. **Windows installer:** Actions tab → **Release Windows** → *Run workflow* (`gh workflow run release-windows.yml --ref main`).
6. Each run uploads its files to the **draft** Release `v<version>` (creating it if needed): Linux uploads `pullwave-<version>.AppImage` and `latest-linux.yml`; Windows uploads `pullwave-<version>-setup.exe` and `latest.yml`. Wait until every run you started has finished.
7. On GitHub, open the draft Release, check the assets and click **Publish release**. Drafts are **not** seen by installed apps. From a terminal: `gh release view v<version> --json assets` to check them, then `gh release edit v<version> --notes-file <file> --draft=false --latest` (the notes of the earlier releases have a *What changed* list and the *Third-party programs* paragraph of step 8).
8. In the Release notes, mention where the FFmpeg source code can be found (https://github.com/BtbN/FFmpeg-Builds on both systems; GPLv3). The app also downloads ani-cli (GPLv3, https://github.com/pystardust/ani-cli), BusyBox (GPLv2, https://busybox.net) and a static curl (https://github.com/stunnel/static-curl); see `resources/THIRD_PARTY_NOTICES.md`.

Run the two workflows **one after the other**, not at the same time: both create the draft Release if it does not exist yet, and running them in parallel can create two drafts for the same tag.

Rules that keep the updater working:
- Publish the Release only **after** all platforms were uploaded.
- Do not build Linux both locally and on GitHub for the same version: both upload `latest-linux.yml` and the last one wins.

`npm run dist` (Linux) and `npm run dist:win` (a Windows machine) generate the same files in `dist/` **without publishing**.

## How the app updates
- On startup (if "Check for updates on startup" is on, 5 s after opening) and via the **CHECK FOR UPDATES** button in Settings.
- If a newer version exists, a yellow banner appears with **UPDATE TO x.y.z** → downloads (only the changed blocks) → **RESTART & INSTALL**.
- Installing takes a separate click on purpose: restarting interrupts downloads in progress.
- **AppImage:** replaces its own file (needs write permission where the file lives).
- **.deb, .rpm and .pacman:** these packages were published up to 0.21.11 and are not built any more. An install made from one of them has no newer file of its own type to find, so it does not update itself: install the AppImage once.
- **Windows:** the assisted NSIS installer (`oneClick: false`, per-user, allowing installation directory selection) creates shortcuts and registers the uninstaller; in-app updates install automatically through `electron-updater`; releases are unsigned, so Windows SmartScreen may warn on the first install.
- In development (`npm run dev`) the app shows "Updates are only available in the installed app.".
- With no Release published yet, the check shows "No published versions on GitHub" — that is expected before the first one.

## Things to keep in mind
- The repository must be **public** (the app does not carry a token).
- The packages do not contain yt-dlp, deno, ffmpeg, ani-cli, busybox or curl: the app downloads them the first time it opens (D-099), and its "Status of the programs" boxes update them, independent of the app version.
- The version of each program the app is made with (and its sha256) is pinned in `src/main/services/tools/programSpecs.ts`; to move one, change it there. ffmpeg has no pinned version: the first install takes the latest build and the box can bring a newer one.
- `npm run fetch-binaries` is only for the end-to-end tests (it fills `resources/bin` with real copies, which `test/e2e/programs.ts` links into the folder that stands for the downloaded programs); `npm run dist` / `npm run release` do not run it and the packages do not include them.
- In a virtual screen (what the end to end tests run in when nobody watches), use a window manager (`metacity --sm-disable &`) and two sizes: the projects `secondary` and `primary-files` in a screen of 3440x1900 (the layout and design audits resize the window to 1080x1850 and to 3440x1400), and `primary-tagged` (the fullscreen tests) in one of 1920x1080: from 2200x1300 the interface is magnified a fifth (`--ui-zoom`) and those tests measure bars of 8 px and lines of 1 px. A screen of 3440x1440 makes the fullscreen tests fail for that reason.
- Before releasing, run `npm run test:e2e` locally (Linux, with a fake ani-cli). The **Test Windows** workflow (Actions tab) is run **only when the maintainer asks for it**: never start it as part of a release on your own. It runs the unit tests of the anime section, of the interface and of the manga section (the lists are in the workflow, not the whole suite) and uploads Playwright artifacts with `if: always()` (D-208). Its inputs: `scope` (`windows`, the default, runs only the end-to-end tests tagged `@windows`, the ones that check what is different on Windows (D-166; a new test gets the tag only if it does, and every tag goes directly on the individual `test(...)`, never on a whole `describe`); `all` runs every end-to-end test of the anime section, of the buttons and of the translation of manga), `workers` (tests side by side, 4 by default; the runner has 4 cores) and `live=true`, which also runs the tests that use the real source (it needs the network and can fail because of the source). The Windows installer is not code-signed; antivirus programs may distrust BusyBox/curl, which are the official builds.
- Code signing is not required on Linux. On Windows it is optional, but unsigned installers trigger a SmartScreen warning.

## Troubleshooting
- **A Windows or Linux workflow run created a second draft:** the draft is matched by tag; if it was already published, unpublish it or delete the extra draft and run again before publishing.
- **The app says "No published versions on GitHub" or never shows the banner:** the Release is still a draft. Publish it, then confirm with
  `curl -s https://api.github.com/repos/monothread/pullwave/releases/latest | grep -E '"tag_name"|"name"'`.
- **403 "Resource not accessible by personal access token" on `npm run release`:** the token cannot write Releases. Use a fine-grained token with *Contents: Read and write* on this repository (repository access must be "Only select repositories"), or a classic token with the `repo` scope.
- **The upload looks stuck:** electron-builder prints nothing while uploading ~470 MB; check the Assets of the draft Release on GitHub.
- **Installed version < new version but no banner:** an app older than 0.1.1 crashes with `write EPIPE` when opened from a file manager; open it from a terminal or download the new file manually.
