# Windows parity matrix

Parity is defined by the `VellumBridge` contract in
`packages/ipc-contract/src/bridge.ts`: the Windows preload must expose every
key the macOS preload exposes, except the surfaces listed under
[Not applicable](#not-applicable-on-windows). `src/preload/bridge-parity.test.ts`
enforces this by composing the real Windows feature modules and diffing their
nested surface against the macOS preload; the only permitted deltas are the
ones documented there and below.

## Notification sender parity

Under `push-avatar-sender`, Windows consumes the same optional exact sender
payload as macOS through the shared Electron notification module. The native
helper stages the verified avatar for the toast app-logo slot, promotes the
assistant name to the title, and uses the conversation title as the subtitle.
Actions, tap identifiers, and delivery acknowledgments keep their existing
owners. If the sender is absent or malformed, the plain route receives no
sender decoration. `local-notification-avatar` does not select the Windows
helper route, and the macOS grant-time sender confirmation has no Windows
counterpart.

## Windows-only surface

| Surface                                                             | Why                                                                                                                                                                             |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `menu.titles`, `menu.popup`                                         | The shell hides the native frame, so the renderer draws the menu bar in its title bar.                                                                                          |
| `mainWindow.setTitleBarOverlay`                                     | Native caption buttons are themed with the renderer's palette.                                                                                                                  |
| `helper.hotkey.setVoiceModeChord`, `helper.hotkey.onRegistrationChange` | The keyboard hook takes the voice mode shortcut's bare-modifier chord and reports whether the registration is live, so the renderer only quiets its focused-window tap listener while native capture is. |

## Not applicable on Windows

| macOS concept                                           | Windows equivalent                                                                                                                 |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `companion`, `voiceActivity` (companion surface)        | None. The shell opens no floating companion window; the renderer feature-detects both keys.                                        |
| `helper.hotkey.setModifierHold` (the voice key: Fn held to dictate, double-tapped for a call) | `helper.hotkey.setVoiceModeChord`: the voice mode shortcut's bare-modifier chord, registered with the helper's keyboard hook (`main/features/voice-mode-chord.ts`). |
| Dock badge and bounce                                   | Taskbar overlay icon and attention flash (`main/taskbar.ts`).                                                                      |
| Share sheet                                             | Native Save As dialog (`main/features/share.ts`).                                                                                  |
| Quick Look extension                                    | Explorer preview and thumbnail handler.                                                                                            |
| `permissions.setup` | macOS-only companion coachmark guides for helper-bundle drops into System Settings. Windows retains its existing permission prompts and Settings links. |
| Accessibility, Input Monitoring, Automation permissions | No Windows permission concept; the rows are hidden on a Windows host.                                                              |
| Notarization and stapling                               | Authenticode signatures, verified at release time.                                                                                 |
