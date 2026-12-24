# Test box

A small Linux computer inside your Mac, for running this repo's tests, throwaway assistants and cleanup scripts. Whatever goes wrong in it stays in it.

## Why

A test started on the machine that runs your assistant is the same user as the assistant. One wrong path can delete its real files, and one wrong process match can stop it. Clearing environment variables or adding a check covers one mistake at a time. In the box, the assistant's files, processes and ports aren't there to hit.

So tests refuse to run on a machine where an assistant lives. `guard.ts` is the first thing every package's tests load. It looks for the lockfile the `vellum` command keeps in your home folder, and there is no switch to turn it off.

## Use it

```bash
scripts/testbox/testbox setup                                      # once: installs and starts it
scripts/testbox/testbox test assistant src/util/some-file.test.ts  # copies this checkout in and tests it
scripts/testbox/testbox run < some-script.sh                       # runs any script in the box
scripts/testbox/testbox stop                                       # turns it off now
```

- `test` uses the Bun version in `.tool-versions` and installs dependencies first. With no files it runs the package's whole `test` script.
- `run` sends the script in through stdin, so your Mac never runs a line of it. **Put the whole script in the box, cleanup included.** A sealed test with an unsealed cleanup script isn't sealed.
- Each checkout gets its own copy, named after its folder. After `push` it's in `~/<folder name>` in the box.

It takes 2 CPUs and 4 GB of memory while it's on (`cpus` and `memory` in `box.yaml`). It turns itself off after 30 minutes without a `testbox` command, which also ends anything left running in it, and the next command turns it back on.

It needs a Mac with Apple silicon and no admin password. Everything lives in `~/.testbox` (set `TESTBOX_HOME` to move it), plus the downloaded Linux image in `~/Library/Caches/lima`. To remove it, run `testbox delete`, then delete those two folders.

## What keeps it sealed

[Lima](https://lima-vm.io) runs the VM. The settings in `box.yaml` that matter:

| Setting                      | Without it                                                                                               |
| ---------------------------- | -------------------------------------------------------------------------------------------------------- |
| `mounts: []`                 | Folders from the Mac could be visible in the box.                                                        |
| `hostLoopback: false`        | The box could open the live gateway, daemon and Qdrant on the Mac's `127.0.0.1`.                         |
| `portForwards` with `ignore` | A test server's port would appear on the Mac and could take a live port.                                 |
| The `sealed` firewall        | The box could reach the assistant through the Mac's LAN or Tailscale address, and other devices at home. |

The internet still works, so installs do too. It protects against accidents, not hostile code: a script in the box can use `sudo` to turn the firewall off. Never copy credentials or a real workspace into it.

## What it can't test

It runs Linux. Tests that need macOS itself (native helpers, signing, Keychain, the packaged app) can't run there. Don't fall back to running them on the machine with your live assistant without the owner's OK.

## Other machines

On Linux, Windows or an Intel Mac, use any VM or container that mounts nothing from the host, doesn't share its network and publishes no ports. Create an empty `/etc/vellum-testbox` file in it if you also hatch an assistant there, so tests still run.
