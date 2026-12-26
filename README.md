# Turkcord

[Download Turkcord for Windows x64](https://github.com/cemkurt198176/Turkcord/releases/latest/download/Turkcord-Portable-Windows-x64.zip) · [Latest release](https://github.com/cemkurt198176/Turkcord/releases/latest) · [Changelog](CHANGELOG.md)

Turkcord is a portable Windows x64 chat and calling app with a Turkish interface. Each profile keeps its message history on the user's computer. Peers exchange messages through Iroh and use WebRTC for voice, video and screen sharing. A [coordination worker](coordination/README.md) handles username reservation, invitations, discovery and encrypted fallback delivery.

## Kurulum ve güncelleme

[Windows ZIP dosyasını indirin](https://github.com/cemkurt198176/Turkcord/releases/latest/download/Turkcord-Portable-Windows-x64.zip), yazma izniniz olan bir klasöre çıkarın ve `Turkcord.exe` dosyasını açın. Profiliniz ve mesaj geçmişiniz `data` klasöründe saklanır. Bu klasörü başkalarıyla paylaşmayın.

v1.01 ve sonrasında Turkcord açıldığında güncellemeleri denetler. **Daha sonra** seçeneğini kullanırsanız **Şimdi güncelle** düğmesi pencerenin üstünde kalır. Görüşmeyi bitirdikten sonra bu düğmeye basabilirsiniz. v1.0 veya daha eski bir sürüm kullanıyorsanız sistem tepsisinden uygulamayı kapatın, klasörünüzün yedeğini alın ve indirdiğiniz dosyaları mevcut klasöre kopyalayın. `data` klasörünü koruyun.

## Davetler, yayınlar ve kısayollar

- **Sunucuya Davet Et** ekranında arkadaşınızı adıyla arayın. Zaten erişimi olan veya davet bekleyen arkadaşlar listede görünmez. Davet özel mesajla gider. Gönderim başarısız olursa mesajı yeniden gönderebilir veya bağlantıyı kopyalayabilirsiniz.
- Ses kanalında veya kayan pencerede **Yayını izle** düğmesine basın. İzlemeyi durdurmak için yayına sağ tıklayıp **Yayını izlemeyi bırak** seçeneğini kullanın. Bu seçim yalnızca sizi etkiler.
- **Kullanıcı Ayarları → Ses ve Görüntü → Kayan pencere kısayolu** seçeneğini açın. Görüşme sırasında F8 ile kendi pencerenizi açıp kapatabilirsiniz. Tuşu değiştirmek için F8 düğmesine basıp yeni kısayolu girin.
- **Izgara Düzeni → Otomatik** ilk açılışta yan yana en fazla üç görüntü gösterir. Pencereyi kenarından veya köşesinden büyüttükçe yeni görüntülere yer açılır. Küçülttüğünüzde daha az görüntü gösterilir. Sabit ve özel düzenler şeklini korur.
- Kayan pencereyi, ayrı görüntüleri ve fırçaları monitörler arasında sürükleyebilirsiniz. Pencereyi taşıyamıyor veya boyutunu değiştiremiyorsanız üst çubuktaki kilidi kontrol edin.
- Palet simgesini üst çubuktan sürükleyip ayırın. Açık fırçaları taşıyıp küçültürseniz simge bıraktığınız yerde kalır. Simgeyi normal veya küçültülmüş çubuğa sürükleyin ya da fırça penceresindeki **×** düğmesine basın. Simge çubuğa döner ve çizimleriniz korunur.
- Ekranınızı paylaşırken kayan pencereyi kapatırsanız o ekranın beyaz tahtası herkes için kapanır. Çizime devam etmek için pencereyi küçültün. Her iki durumda da yayın devam eder.
- **Kullanıcı Ayarları → Bildirimler → Düğme sesleri** bölümünde **Dinle** düğmesine her bastığınızda sekiz işlem sesinden birini duyarsınız. Aynı düğmeye art arda bastığınızda tıklama sesi hafifçe değişir. Varsayılan ses düzeyi %18’dir. Sesi kapatmak için %0’ı seçin.

## Install on Windows

Extract the Windows ZIP into a writable folder and run `Turkcord.exe`. Keep the files together. GitHub's **Code → Download ZIP** contains the source tree. The **Download Turkcord** link above gives you the ready-to-run app.

The [Releases page](https://github.com/cemkurt198176/Turkcord/releases) lists the latest Windows build. Pushing code or merging a pull request changes the source on GitHub. Installed copies offer an update only when a maintainer publishes a signed release.

## Start a conversation

- For a group without a space, open **Arkadaşlar → Yeni Grup Mesajı** or the **+** beside **Direkt Mesajlar**. Select at least two friends. Invitees accept under **Arkadaşlar → Bekleyen**. Start a voice or video call from the conversation header.
- In a space, join a voice channel. A green name indicates microphone activity. A shared video's audio lights its own tile independently.
- Select **Yayını izle** to watch a stream. Right-click it and select **Yayını izlemeyi bırak** to stop its video and audio in all your views. Each new broadcast needs a fresh click. Both sides need v1.04 or later for on-demand delivery.
- In **Ses ve Görüntü**, enable **Kayan pencere kısayolu** and choose a function key or a combination with Ctrl or Alt. The shortcut works during calls while Turkcord is minimized. Closing the main floating window ends any whiteboard you are hosting.
- Right-click a camera or share in the floating viewer to hide it locally. Right-click a free part of the viewer and choose **Geri getir** for the feed to restore.
- **Izgara Düzeni → Otomatik** starts with up to three feeds in one row. Drag an edge or corner to fit more or fewer feeds. Auto allows about 192 × 108 logical pixels per video and shows up to 16. Your last size is saved. Fixed and custom layouts keep their selected cells when resized.
- Move the viewer, detached videos and palette between monitors by dragging their handles. If the viewer will not move or resize, check its position lock. If you unplug a monitor, Turkcord brings the controls back to a connected display.
- Drag the palette icon off the toolbar to use it separately. Moving the open palette and folding it leaves the icon at that spot. Drag it onto the highlighted toolbar, even when collapsed, or click **×** on the palette to return it without ending the board.
- Open **Izgara Düzeni** and select or drag over cells in the 8 × 8 editor. Disconnected cells are allowed. **Çubuk saydamlığı** controls the idle bar in either layout. It defaults to 0%. After 4.5 seconds away from the bar, it fades for one second. Hover over the same position to reveal it at 100%.
- While sharing, open **Beyaz Tahtayı Aç**. Right-click the brush or press Shift+F10 for presets. Select the text tool and click the canvas to type. Enter or clicking outside commits, Shift+Enter adds a line, and Escape cancels.
- Open **Bildirimler → Düğme sesleri** and press **Dinle** to step through the eight action sounds. Volume starts at 18%. Set it to 0% to mute clicks. The 18 variations play offline and use [CC0 recordings from Freesound](app/assets/wood/CREDITS.md).

## Work on the code

Anyone can clone this repository. Collaborators can push a branch here. Other contributors can fork the project, push a branch to their fork and open a pull request against `main`.

```powershell
git clone https://github.com/cemkurt198176/Turkcord.git
cd Turkcord
git switch -c fix/voice-indicator
```

Choose a branch name that describes your change. Before starting your next change, switch back to `main` and run `git pull --ff-only origin main`. Keep each pull request focused. Describe what changed, how someone can reproduce the original problem and which checks you ran. For a call or display issue, include the Windows version, monitor setup and scaling if they matter. Keep account data and private messages out of screenshots and logs.

## Build on Windows

Use Node.js 26, PowerShell 7, Visual Studio 2022 with the C++ x64 workload, Windows SDK, MSVC redistributable files and the .NET Framework 4 compiler. The first setup downloads dependencies from npm and GitHub. Run these commands from the repository root.

```powershell
npm ci
npm run prepare:windows
npm test
npm start
```

Preparation restores the pinned native transport packages, builds both capture helpers and the update host, and verifies the Windows resource editor. The optional local files `app/assets/brand/login.webm` and `app/assets/brand/startup.mp3` enable the animated login panel and music. Source builds use the poster when those files are absent.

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

Keep the portable folder together in a user-writable location. Exit Turkcord from the tray and run `Backup-LocalData.ps1` beside the executable to make a private backup. Local messages, attachments and backups can contain readable personal data. Never commit or distribute a profile.

For v1.0 or earlier, download the [latest Windows ZIP](https://github.com/cemkurt198176/Turkcord/releases/latest/download/Turkcord-Portable-Windows-x64.zip) once. With the app closed, copy the contents of the extracted folder into your current portable folder, replacing matching files and keeping `data`. Launch `Turkcord.exe`.

From v1.01 onward, the packaged app checks at startup and every four hours. **Daha sonra** keeps a **Şimdi güncelle** button visible across sign-in. Finish any call before installing. The app verifies the release signature and ZIP, closes, installs and restarts. If the new process exits before loading its first window, the installer restores the previous files. If the new process remains open without confirming startup, the installer leaves the previous files in a `.tc-update-*` folder for recovery. Keep that folder until you confirm the app works.

Starting with v1.03, Turkcord moves each profile's local settings and attachments into its own Turkcord storage area when that account opens. The first sign-in may take longer if you have large attachments. Leave the app open and keep your usual backup until you have checked your accounts. If a previously selected microphone, camera or speaker is unavailable, choose it again in settings.

The migration checks the copied files before removing the original records. It leaves account IDs and signed chat history intact. Developers can test an upgrade with disposable profiles by running `python scripts/Test-ProfileMigration.py "C:\path\to\v1.02\Turkcord.exe"` after building the current version.

If a display disappears during capture, select the desired display again. The local file `data/diagnostics/stability.jsonl` keeps up to 64 display-removal and abnormal GPU or renderer events with time, version and call state. It contains no chat text, media or contact names. For a system restart, compare its timestamps with Windows Reliability Monitor and Event Viewer on the affected PC. A hard shutdown may prevent logging.

## Publish a release

The same repository holds the source and the Windows release. For each release, update `package.json` and `package-lock.json` together, add a dated entry to [CHANGELOG.md](CHANGELOG.md), run the tests, build and check the ZIP, then commit the reviewed changes. Package version `1.0.6` appears as **Turkcord v1.06** on GitHub.

The maintainer runs these commands from a clean `main` branch on the signing computer. The first validates and signs locally. The second pushes the commit and annotated tag, uploads the Windows ZIP and signed `update.json` to a draft, then publishes it after GitHub confirms the file sizes and checksums.

```powershell
pwsh -File scripts/Publish-Release.ps1 -CheckOnly
pwsh -File scripts/Publish-Release.ps1
```

The publisher downloads the new ZIP without signing in and checks it against the signed record. Once that succeeds, it removes older public Windows releases and their assets. Git commits and tags remain available for code review. If verification fails, the previous release stays available. Retry with the same commit and ZIP after resolving the failure.

Signing uses a non-exportable Windows CNG key. The app pins its public key and release repository in `update-config.json`. Before changing computers or resetting the publisher's Windows profile, sign a transition build that trusts the new key. If the current key is lost, users need to install a trusted replacement manually.
