# Changelog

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
