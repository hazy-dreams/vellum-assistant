# clients/

Home for end-user client surfaces of the Vellum assistant — browser, mobile,
and desktop wrappers that users interact with directly.

The iOS app is a Capacitor shell that lives in [`ios/`](./ios/); it loads the
web app over HTTPS and does not consume any code from the other client
surfaces.

The Android app is a Capacitor shell that lives in [`android/`](./android/);
it follows the same remote web app loading model as iOS.

The macOS, Linux, and Windows Electron shells share their platform-neutral main and
preload foundations through `@vellumai/electron-desktop` and native helper process supervision through `@vellumai/native-sidecar`. Thin client adapters
under each platform package connect that core to platform lifecycle and native
features. Dependency-free Electron helpers remain in `@vellumai/electron-utils`.

## What does not belong here

- Shared libraries — these live in `packages/`.
- Backend services — `assistant/`, `gateway/`, `credential-executor/`, `cli/`
  stay at the repo root.

## Conventions

- `web/`, `macos/`, `linux/`, `windows/`, and `docs/` are members of the root bun
  workspace: the single root `bun.lock` covers them, and `bun install` anywhere in the tree
  resolves to the workspace root. Each keeps its own `package.json`,
  `tsconfig.json`, and lint config.
- `chrome-extension/` is the one standalone package, with its own `bun.lock`
  and per-package `bun install`. Native shells (`ios/`, `android/`) are
  Capacitor shells built from `web/` and have no package manifests of their
  own.
- Exact version pinning applies repo-wide (see root [`AGENTS.md`](../AGENTS.md)).

## Notes

- **Desktop parity** - the Electron shells expose the same `VellumBridge`
  contract from `packages/ipc-contract`; `clients/windows/docs/parity-matrix.md`
  maps each capability to its Windows module, macOS counterpart, and test, and
  names the macOS concepts with no Windows equivalent.

## Chrome Extension

See [`chrome-extension/README.md`](chrome-extension/README.md) for build, load,
environment, and publishing instructions.
