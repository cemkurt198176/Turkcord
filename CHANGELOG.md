# Changelog

## v1.18 — 2026-12-30

- Space members can invite their friends by default. In Space Settings, admins can restrict invitations, appoint another admin, or step down. The last admin must appoint a successor first. Offline requests are queued and checked against the current permissions when the creator’s device reconnects.
- On supported Windows systems, new profiles share application or display audio by default. Existing sound preferences carry over. The picker shows whether sound is on, and the speaker button beside screen sharing lets you change it mid-call. Capture can recover from a temporary Windows audio-device reset while retaining the original source.

## v1.17 — 2026-12-29

- Collapsing the detached brush panel leaves a single square the size of the floating toolbar button. Click to reopen it, or drag it back to the toolbar or right-click to dock it.
- Also includes v1.16’s media viewer for photos, GIFs, video and audio in chat.

## v1.16 — 2026-12-29

- Open photos, animated GIFs, videos and audio directly from chat. Switch between fit-to-window and original size to inspect image detail or watch a video at its native resolution.

## v1.15 — 2026-12-29

- Messages and shared files use authenticated Signal sessions. The app identifies peers that need an update or a fresh identity check.
- Each local profile encrypts its history, files, Signal sessions and preferences. Sign-in lists saved usernames and restores valid remembered sessions on the same Windows account.

## v1.14 — 2026-12-28

- WolfJam has its own Chromium window for ordinary YouTube links. Room pause closes that window for listeners who joined, and resume opens the link at the saved room time. Closing the window yourself leaves everyone else playing.
- Listeners can see available Windows playback times and catch up to a matching majority. When a listener’s video timeline returns after an interruption, WolfJam waits for matching playback readings from the room and reopens only a delayed listener’s link at the group’s time.

- This release also includes the owned-space and signed friendship recovery fixes listed under v1.13.

## v1.13 — 2026-12-28

- Spaces you own reappear in your sidebar when the local listing is lost. Turkcord uses the original channels and message history. It preserves your owner controls.
- Reconnecting friends can repair a missing friendship confirmation and catch up on signed channel permissions. A removed or blocked friend stays removed or blocked.
- When a member holds the only surviving copy of a channel and the owner has lost all local permission records, the owner can recover its name and reopen it privately from Server Settings.

## v1.12 — 2026-12-28

- **WolfJam** — Open the music note in a space voice channel to build a YouTube playlist with friends. Queue tracks, pause, seek or skip together. Each person can turn listening off on their own PC.
- **Animated avatars** — Choose from 54 characters in **Profile settings → Avatar**. Customize your outfit and background, then preview and save. Your character moves when you speak in a call. Friends on earlier builds see the still portrait.
- If you use v1.11 with automatic updates enabled, Turkcord waits for your call or screen share to finish before installing v1.12. To install manually, quit from the tray, extract the portable folder over your existing copy, and keep the adjacent `data` folder.

## v1.11 — 2026-12-27

- Open Turkcord to sign in or register. A valid remembered profile opens directly on the same Windows account.
- Fixed a copied-data issue that could show a migration form even though the password-protected profile and chat history were still present. Turkcord can recognize the original signed profile and reopen it with the existing local password or a valid remembered session.

## v1.10 — 2026-12-27

- Turn sound on or off above the screen-share previews, or from the share menu during a broadcast. Your microphone stays on its own control.
- Share a window to send audio from its application and child processes. Share a display to send PC playback with Turkcord call audio excluded. Audio capture requires Windows build 20348 or later. Older systems can share video.

## v1.09 — 2026-12-27

- The first time you open Turkcord after upgrading, a “What’s new” card explains the changes in your chosen language. If you skip releases, their available highlights appear together. The card stays dismissed across launches and profile changes. A fresh installation skips it.

## v1.08 — 2026-12-27

- Future Windows updates install automatically. Turkcord waits for calls and screen shares to finish before restarting, including when a call starts during the download.
- The updater keeps the portable profile in place. After an automatic rollback, you can retry that version manually or wait for a newer release.

## v1.07 — 2026-12-26

- Choose from 12 interface languages at sign-in or in **User Settings → Language & Time**. Fresh installations open in English. Existing installations keep Turkish until you switch. Your selection stays with the portable copy.
- Switch the language of menus, calls, sharing controls, drawing tools and settings while the app is running. Conversations and names people have chosen are preserved.
- The GitHub README now covers installation, controls and development in English. Catalog checks cover new interface text, placeholders and plural forms.

## v1.06 — 2026-12-26

- Replaced the single button click with 18 wooden sound variations. Buttons, navigation, opening, closing, switching on, switching off, confirming and drawing tools each have a distinct sound.
- Press **Dinle** under **Kullanıcı Ayarları → Bildirimler → Düğme sesleri** to hear each group in turn. Your previous volume and mute settings stay in effect.
- The sounds play locally, one at a time. The Windows package includes credits and links to the four CC0 recordings used for these sounds.

## v1.05 — 2026-12-26

- Drag the floating viewer, detached feeds and drawing tools between monitors and to the top or bottom edge. Turkcord follows the pointer across displays with different scaling and brings controls back into reach when a display disconnects.
- Start **Otomatik** with up to three feeds across. Resize the window to show more or fewer feeds. A small margin keeps the grid steady near each size change. Fixed and custom layouts keep their selected cells.
- Drag the palette icon off the bar or fold a moved palette to leave its icon nearby. Drop it back on the highlighted bar, including the collapsed bar, or use **×** on the palette. Closing the palette keeps the shared board active. Closing the main viewer still ends your board.
- Pause hidden video elements when the grid gets smaller and avoid redundant window updates during a drag.

## v1.04 — 2026-12-26

- Choose **Yayını izle** in a voice channel, call or floating window to start a shared screen and its audio. Right-click the stream and select **Yayını izlemeyi bırak** to stop watching. Your microphone, camera and call stay connected. Update both ends to use on-demand delivery.
- Enable **Ses ve Görüntü → Kayan pencere kısayolu** to open and close your own floating window during calls, even in the background. The shortcut starts disabled and suggests F8. You can assign another key.
- Closing the sharer's floating window ends drawing for everyone on that screen and closes the drawing tools. Collapsing the bar keeps the board open. Both actions keep screen sharing active.
- Search the invite list by name. Friends who already have access or a pending invitation are filtered out, even if the list changes while it is open. If the private message fails, retry it or copy the link.
- Adjust the quiet wooden click in **Bildirimler → Düğme sesleri**. The default is 18%. Set it to 0% for silence.
- Find settings more easily, navigate menus with the keyboard and see clearer selections and save feedback. Improved layout, focus and contrast in narrow windows and at larger zoom levels.

## v1.03 — 2026-12-26

- Move saved settings, local attachments and cached file blocks into separate Turkcord storage for each account. The first sign-in checks the copied files before clearing the previous records. Leave the app open while it finishes.
- Keep account identities and signed message history intact, including conversations with friends still on v1.02.
- Use Turkcord names for calls, floating windows, whiteboard tools, the microphone processor and desktop sign-in.
- If an audio or camera device is no longer selected after the update, choose it again in settings.

## v1.02 — 2026-12-26

- Get the app and its source from the same [Turkcord repository](https://github.com/cemkurt198176/Turkcord). The [Windows ZIP](https://github.com/cemkurt198176/Turkcord/releases/latest/download/Turkcord-Portable-Windows-x64.zip) always points to the latest release.
- Existing v1.01 installations can update in place. Finish your call and choose **Şimdi güncelle**. If you have v1.0 or earlier, exit from the tray, back up your portable folder and copy the extracted files over your installation. Keep your `data` folder.
- Check for a newer signed release before installing a deferred update. If the previous download has been retired, the app offers its replacement.

## v1.01 — 2026-12-26

- Check for new Windows releases on startup and every four hours. Choose **Şimdi güncelle** to install or **Daha sonra** to keep an update button at the top of the window, including after sign-in.
- Show download progress and a retry option. Installation waits for you to finish a call and choose to update.
- Verify the signed release information and the downloaded package before closing Turkcord. Keep local profiles and restore the previous version if the new app exits before loading.
- Anyone on v1.0 or earlier needs this ZIP once. Quit Turkcord from the tray, back up your portable folder, then copy the extracted files over the old installation. Keep your existing `data` folder.

## v1.0 — 2026-12-26

### Calls and conversations

- Keep active audio and video sessions connected when a friend request, invitation or unrelated room change leaves their media permissions intact.
- Renew active sessions from authenticated heartbeats, prioritize existing callers during signaling delays and expire stale sessions. Blocks and permission changes still take effect.
- Open accepted group invitations in direct messages, ring eligible group members once and avoid leaving empty conversations after failed invitations.
- Highlight speaking names in calls, voice rosters, stage views and the floating viewer. Keep screen audio separate from microphone activity.

### Drawing and floating windows

- Cache eraser previews and batch edits to reduce repeated drawing and serialization.
- Type and edit text on the canvas. Access brush presets through the context menu.
- Hide or restore individual camera and screen feeds locally. Select disconnected cells directly in an 8 × 8 grid and size the bar from the widest occupied row.
- Adjust idle transparency from 0% to 100% in both bar states. Hover to reveal the bar.

### Windows and maintenance

- Retire disconnected screen captures without ending the voice call. Clean up cloned capture tracks when a share is canceled.
- Restrict local resource paths and renderer navigation, and record a bounded local history of display and process failures.
- Restore Windows dependencies from source, verify portable package inputs and keep profile data out of distributions.
