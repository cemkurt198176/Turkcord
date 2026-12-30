# Turkcord

[Download Turkcord for Windows x64](https://github.com/cemkurt198176/Turkcord/releases/latest/download/Turkcord-Portable-Windows-x64.zip) · [Latest release](https://github.com/cemkurt198176/Turkcord/releases/latest) · [Changelog](CHANGELOG.md)

Turkcord is a portable Windows x64 chat and calling app for talking with friends. Each profile keeps its message history on the user's computer. Peers exchange messages through Iroh and use WebRTC for voice, video and screen sharing. A [coordination worker](coordination/README.md) handles username reservation, invitations, discovery and encrypted fallback delivery.

## Install on Windows

Download the Windows ZIP, extract it to a folder you can write to, and open `Turkcord.exe`. Your profiles and message history are stored in the adjacent `data` folder. Keep it private and include it in your backups. GitHub's **Code → Download ZIP** contains the source tree. The **Download Turkcord** link above gives you the ready-to-run app.

The [Releases page](https://github.com/cemkurt198176/Turkcord/releases) lists the latest Windows build. Pushing code or merging a pull request changes the source on GitHub. Installed copies offer an update only when a maintainer publishes a signed release.

## Choose a language

Choose your language on the sign-in screen or under **User Settings → Language & Time → App language**. The language changes immediately and stays selected after you restart. New installations start in English. Existing installations keep Turkish until you choose another language.

Turkcord includes English, German, French, Spanish, Italian, Brazilian Portuguese, Dutch, Polish, Russian, Ukrainian, Japanese and Turkish. All interface translations ship with the Windows app. Chat messages and the names people give their profiles, servers and channels appear as written.

## Friends, invitations and calls

- To invite someone to a space, open **Invite to Server** and search your friends by name. Turkcord filters out people who already have access or a pending invitation. The invitation arrives in a direct message. If delivery fails, you can retry it or copy the invitation link.
- By default, every member can invite friends. In **Space Settings → Invitations**, an admin can limit invitations to admins. In **Members**, admins can appoint or remove an admin, including the creator. At least one admin must remain. Delegated invitations and role changes wait for the creator’s device to confirm them. Existing members can continue chatting while the creator is offline.
- For a group without a space, open **Friends → New Group Message** or the **+** beside **Direct Messages**. Select at least two friends. Invitees accept under **Friends → Pending**. Start a voice or video call from the conversation header.
- In a space, join a voice channel. A green name indicates microphone activity. A shared video's audio lights its own tile independently.
- Select **Watch stream** to watch a stream. Right-click it and select **Stop watching** to stop its video and audio in all your views. Each new broadcast needs a fresh click. Both sides need v1.04 or later for on-demand delivery.
- In **Voice & Video**, enable **Floating window shortcut** and choose a function key or a combination with Ctrl or Alt. The shortcut works during calls while Turkcord is minimized. Closing the main floating window ends any whiteboard you are hosting.
- Right-click a camera or share in the floating viewer to hide it locally. Right-click a free part of the viewer and choose **Restore** for the feed to restore.

On Windows build 20348 or later, the share picker has a sound switch above the previews. Choose **Applications** to share sound from the selected application and its child processes. Windows or tabs that use the same process can share an audio stream. Choose the whole display for PC playback across monitors with Turkcord's own audio excluded. During a broadcast, use the speaker button beside screen sharing to turn share sound on or off. New profiles start with sound enabled. Existing profiles keep their saved setting. Your microphone has a separate mute control.

## Floating windows and the whiteboard

- **Grid layout → Automatic** starts with up to three feeds in one row. Drag an edge or corner to fit more or fewer feeds. Auto allows about 192 × 108 logical pixels per video and shows up to 16. Your last size is saved. Fixed and custom layouts keep their selected cells when resized.
- Move the viewer, detached videos and palette between monitors by dragging their handles. If the viewer will not move or resize, check its position lock. If you unplug a monitor, Turkcord brings the controls back to a connected display.
- Drag the palette icon off the toolbar to use it separately. Moving the open palette and folding it leaves the icon at that spot. Drag it onto the highlighted toolbar, even when collapsed, or click **×** on the palette to return it without ending the board.
- Open **Grid layout** and select or drag over cells in the 8 × 8 editor. Disconnected cells are allowed. **Toolbar opacity** controls the idle bar in either layout. It defaults to 0%. After 4.5 seconds away from the bar, it fades for one second. Hover over the same position to reveal it at 100%.
- While sharing, open **Open whiteboard**. Right-click the brush or press Shift+F10 for presets. Select the text tool and click the canvas to type. Enter or clicking outside commits, Shift+Enter adds a line, and Escape cancels.

## Interface sounds

Open **Notifications → Button sounds** and press **Listen** to step through the eight action sounds. Volume starts at 18%. Set it to 0% to mute clicks. The 18 variations play offline and use [CC0 recordings from Freesound](app/assets/wood/CREDITS.md).

## Work on the code

Anyone can clone this repository. Collaborators can push a branch here. Other contributors can fork the project, push a branch to their fork and open a pull request against `main`.

```powershell
git clone https://github.com/cemkurt198176/Turkcord.git
cd Turkcord
git switch -c fix/voice-indicator
```

Choose a branch name that describes your change. Before starting your next change, switch back to `main` and run `git pull --ff-only origin main`. Keep each pull request focused. Describe what changed, how someone can reproduce the original problem and which checks you ran. For a call or display issue, include the Windows version, monitor setup and scaling if they matter. Keep account data and private messages out of screenshots and logs.

### Update interface text

Add new buttons, menus, tooltips, accessibility labels and error messages to every catalog in `app/locales/` with the same key and named parameters. Write the wording a speaker of that language would expect in the actual screen. Use `t` at the point of display, `msg` to mark a label stored alongside an internal identifier, and `tp` for counts. Keep user content and stored protocol identifiers separate from interface text. Run `node --test tests/locales.test.mjs` to check catalog coverage and parameters. Check the changed screen in a narrow window as well as at normal size.

## Build on Windows

WolfJam opens ordinary YouTube watch links in Turkcord’s bundled Chromium browser. Each listener opts in and can show or close their own window. A read-only Windows media session supplies timing when it can identify the video in Turkcord. Friends exchange the room’s track ID, timing and controls. YouTube handles playback and ads on each device. If a listener’s video timing disappears, WolfJam waits until Windows reports the current video advancing again. Once every listener has a matching timeline, a delayed listener can automatically rejoin at an uninterrupted friend’s position. Missing or conflicting readings leave playback alone. If autoplay is blocked, open the WolfJam tab and press Play.

Use Node.js 26, PowerShell 7, Visual Studio 2022 with the C++ x64 workload, Windows SDK 10.0.20348 or newer, MSVC redistributable files and the .NET Framework 4 compiler. The first setup downloads dependencies from npm and GitHub. Run these commands from the repository root.

```powershell
npm ci
npm run prepare:windows
npm test
npm start
```

Preparation restores the pinned transport, Signal and database packages, builds the screen, window and audio helpers and the update host, and verifies the Windows resource editor.

After testing, review your changes with `git diff`, stage the files you changed, commit and push your branch. For the branch above, run `git push -u origin fix/voice-indicator` and open a pull request. Building and testing locally requires no release signing key.

### Build a portable copy

Use Python 3.11 or later for the ZIP and packaged tests. Close the portable app first if you are rebuilding it in place.

```powershell
python -m pip install websocket-client psutil
npm run package
python scripts/Archive-Release.py
python scripts/Test-PortableArchive.py
```

The build verifies the pinned Electron runtime. A new checkout creates `release/Turkcord-Portable`. Existing portable installations retain their folder name and `data` directory. The archive uses a list of runtime files and application inputs, excluding profiles, diagnostics and development tools.

## Tests

`npm test` runs the Node suite. The packaged interaction tests require Python packages `psutil` and `websocket-client`. They use disposable profiles. To target a specific build, set `TURKCORD_TEST_EXE` to an absolute executable path.

```powershell
python scripts/Test-GroupConversation.py
python scripts/Test-PeerInviteRosterUI.py
python scripts/Test-EmbeddedGroupCall.py
python scripts/Test-SharedWhiteboard.py
python scripts/Test-DynamicFloating.py
python scripts/Test-ButtonSounds.py
python scripts/Test-InstallUpdate.py
```

These tests exercise local peers and synthetic media. Check a real internet call with different networks, display scaling and GPU drivers before drawing conclusions about behavior on a particular laptop.

## Source layout

| Location | Responsibility |
| --- | --- |
| `main.cjs`, `preload.cjs`, `desktop-safety.cjs` | Windows lifecycle, permissions, capture selection, isolated IPC and diagnostics |
| `accounts.cjs`, `peer-*.cjs`, `sync-*.cjs` | Profile storage, signed membership, delivery and local history |
| `app/` | Social views, media sessions, floating windows and whiteboard |
| `native/transport/` | Iroh transport worker, coordination client and local media bridge |
| `native/whiteboard/` | Windows capture helpers and overlay placement |
| `updates.cjs`, `native/UpdateHost.cs`, `scripts/Install-Update.ps1` | Signed release checks, Windows handoff, installation and rollback |
| `coordination/` | Separately deployed directory and relay service |
| `scripts/`, `tests/` | Packaging, backup, integration and unit tests |

## Profiles, updates and diagnostics

Keep the portable folder together in a user-writable location. Open each local profile once after upgrading to v1.15 to encrypt its existing databases, settings and attachment stores. After the app closes, it compacts the old browser store to remove retired values. The saved username remains available in the sign-in picker. Device startup settings and the public account index are readable.

Exit Turkcord from the tray and run `Backup-LocalData.ps1` beside the executable to back up the encrypted profiles. Restore the entire backup and use the original profile password. The backup omits Windows session tickets and retired browser caches. Older backups and copies keep the format they had when made.

Desktop peers use Signal sessions for private and group messages and shared file data. Each recipient's Signal key is bound to their Turkcord identity. Two peers establish a session while connected before they can exchange newly encrypted content through an offline relay. Both peers need v1.15 or later. An authorized peer can send missing signed history through the encrypted session. Live media uses the existing WebRTC connections.

Turkcord code is licensed under the [GNU Affero General Public License, version 3](LICENSE). Dependencies retain their own licenses. The Windows build uses the [Signal library source for v0.110.0](https://github.com/signalapp/libsignal/tree/v0.110.0), [SQLite3 Multiple Ciphers binding for v13.2.0](https://github.com/m4heshd/better-sqlite3-multiple-ciphers/tree/v13.2.0), and [classic-level](https://github.com/Level/classic-level). Build inputs and upstream notices are referenced by the manifests under `native/`.

When moving an existing profile, place its entire `data` folder beside `Turkcord.exe`. A valid remembered session opens automatically under the same Windows account. You can also sign in with your original username and password. Turkcord checks them locally and opens the same profile, with its saved chats and settings. Choose **Register** for a new profile.

For v1.0 or earlier, download the [latest Windows ZIP](https://github.com/cemkurt198176/Turkcord/releases/latest/download/Turkcord-Portable-Windows-x64.zip) once. With the app closed, copy the contents of the extracted folder into your current portable folder, replacing matching files and keeping `data`. Launch `Turkcord.exe`.

Versions v1.01 through v1.07 check for updates at startup and every four hours. Select **Update now** once to install v1.08. Starting with v1.08, Turkcord automatically downloads and installs newer signed releases and restarts from the same portable folder. It waits for an active call or screen share to end. If a call starts during the download, the completed download waits for the call to end.

The app verifies the release signature and ZIP before installation. If the new process exits before loading its first window, the installer restores the previous files. After a rollback, the same release requires a manual retry. If the new process remains open without confirming startup, the installer leaves the previous files in a `.tc-update-*` folder for recovery. Keep that folder until you confirm the app works.

Starting with v1.03, Turkcord moves each profile's local settings and attachments into its own Turkcord storage area when that account opens. The first sign-in may take longer if you have large attachments. Leave the app open and keep your usual backup until you have checked your accounts. If a previously selected microphone, camera or speaker is unavailable, choose it again in settings.

The migration checks the copied files before removing the original records. It leaves account IDs and signed chat history intact. Developers can test an upgrade with disposable profiles by running `python scripts/Test-ProfileMigration.py "C:\path\to\v1.02\Turkcord.exe"` after building the current version.

If a display disappears during capture, select the desired display again. The local file `data/diagnostics/stability.jsonl` keeps up to 64 display-removal and abnormal GPU or renderer events with time, version and call state. It contains no chat text, media or contact names. For a system restart, compare its timestamps with Windows Reliability Monitor and Event Viewer on the affected PC. A hard shutdown may prevent logging.

After an upgrade, the first visible Turkcord window shows release highlights in the selected language. The app remembers the displayed version in the portable folder and skips this card on a fresh installation.

## Publish a release

Add a short user-facing entry to `app/release-highlights.mjs` for the new package version and translate its text in all interface catalogs. Keep earlier entries for people who skip versions.

The same repository holds the source and the Windows release. For each release, update `package.json` and `package-lock.json` together, add a dated entry to [CHANGELOG.md](CHANGELOG.md), run the tests, build and check the ZIP, then commit the reviewed changes. Package version `1.0.7` appears as **Turkcord v1.07** on GitHub.

The maintainer runs these commands from a clean `main` branch on the signing computer. The first validates and signs locally. The second pushes the commit and annotated tag, uploads the Windows ZIP and signed `update.json` to a draft, then publishes it after GitHub confirms the file sizes and checksums.

```powershell
pwsh -File scripts/Publish-Release.ps1 -CheckOnly
pwsh -File scripts/Publish-Release.ps1
```

The publisher downloads the new ZIP without signing in and checks it against the signed record. Once that succeeds, it removes older public Windows releases and their assets. Git commits and tags remain available for code review. If verification fails, the previous release stays available. Retry with the same commit and ZIP after resolving the failure.

Signing uses a non-exportable Windows CNG key. The app pins its public key and release repository in `update-config.json`. Before changing computers or resetting the publisher's Windows profile, sign a transition build that trusts the new key. If the current key is lost, users need to install a trusted replacement manually.
