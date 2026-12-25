---
name: vellum-browser-use
description: Drive a web browser yourself with `assistant browser` commands
compatibility: "Designed for Vellum personal assistants"
metadata:
  emoji: "🌐"
  vellum:
    category: "browsing"
    display-name: "Browser"
    activation-hints:
      - "Load before working in a browser yourself with `assistant browser`, or checking the page a browsing helper left open"
---

How to drive the browser yourself with `assistant browser`, run through `bash`. For most web tasks, hand the work to a browsing helper with the `browse` tool instead, then check its result on the page it leaves open. Do it yourself when the task needs the user's own browser or a saved login, when a helper got stuck, or when it's a single quick look.

## The basic loop

1. `assistant browser navigate --url <url>` opens the page and returns its text and its elements with ids.
2. Act on an element by id: `assistant browser click --element-id e14`.
3. Read what you need next with `extract` (text) or `snapshot` (elements).

Start with the page's text and structure. Take a screenshot only when they don't explain what is on screen, such as a map, a picture or a layout.

Long pages come back a piece at a time, with the full text saved to a file named in the result. Use `--query "add to cart"` on `snapshot` or `extract` to find something, `--offset` to read on, or search the saved file.

| Command | What it does |
| --- | --- |
| `navigate --url <url>` | Open a page and read it |
| `snapshot` | List the elements you can act on |
| `extract` | Read the text (`--include-links` adds link addresses) |
| `screenshot --output page.jpg` | Save a picture (`--full-page` for all of it), then view it with `file_read` |
| `click`, `hover` | By `--element-id` or `--selector` |
| `type --text <text>` | Fill a field (`--press-enter` submits it) |
| `press-key --key Enter` | Press a key |
| `select-option` | Choose in a native `<select>`, by `--value`, `--label` or `--index` |
| `scroll --direction down` | Scroll the page or one element |
| `wait-for` | Wait for `--text`, `--selector` or `--duration` |
| `wait-for-download` | Wait for a file to finish downloading |
| `fill-credential` | Fill a saved credential without seeing it |
| `close` | Close the page |
| `detach` | Let go of the user's Chrome or the desktop's |
| `status` | Find out why the browser isn't working |

Put `--json` right after `assistant browser` for output a script can read. `assistant browser <command> --help` lists every option.

## Ids and pages

- An element keeps its id until the page loads again. If an id is refused as out of date, take a new `snapshot`.
- If an action fails or its result is unclear, look at the page before repeating it. It may have worked.
- `--session <name>` keeps a separate page open under that name, so you can come back to it from later commands and conversations. Without it, each conversation has one page.
- To check a browsing helper's work, use the `--session` command that came with its report.

## Which browser

Leave the choice automatic unless the task needs a particular browser. To choose one, put `--browser-mode` before the command:

| Mode | Browser |
| --- | --- |
| `local` | The assistant's own browser, without the user's logins |
| `extension` | The user's own Chrome through the Vellum extension, with their logins |
| `cdp-inspect` | A Chrome that is already running with remote debugging on |

`--virtual-desktop` uses Chrome on the streamed desktop, where the user can watch and take over. If its components are missing, report that the image has a problem. Don't install packages or launch Chrome yourself.

In the user's Chrome, `navigate` opens its own tab and stays in it, so it doesn't disturb theirs. `--new-tab` starts another one and `--use-active-tab` works in the tab they're on. If several clients are connected, choose one with `--target-client-id <id>` from `assistant clients list --capability host_browser`. Run `detach` when you finish in the user's Chrome or on the desktop.

Run `assistant browser --json status` only when a command says no browser is available. It lists what is wrong with each mode and how to fix it.

If a page needs the user's own login or network, such as a company site, a browser they are signed in to can open it: their Chrome with the [Vellum extension](https://chromewebstore.google.com/detail/vellum-assistant-browser/hphbdmpffeigpcdjkckleobjmhhokpne), or the [desktop app](https://www.vellum.ai/downloads). Both need a computer; a phone has neither.

## Human checks

A "checking your browser" screen often clears by itself, and `navigate` waits for that. If the page can be used after all, carry on. If a check stays in the way, try another site that has the same information. Ask the user only when nothing but that site will do.

A person has to solve every CAPTCHA and bot-detection challenge, including drag-to-verify sliders, press-and-hold checks, verification checkboxes and image puzzles. Stop before interacting with the challenge, even if its controls look easy to automate. Do not try it yourself, retry it, or script a solution.

In the virtual desktop, request the desktop-help card immediately, using one short sentence for the needed action. Wait for Done or Skip. After Done, take a fresh snapshot; if verification remains, ask for help again. In any other browser, ask the user to complete verification in their browser and wait for confirmation.

For ordinary logins, use saved credentials or securely prompt for missing credentials, then fill the form yourself. A CAPTCHA on a login page still requires human help.

## Common page controls

- **Dates:** for `<input type="date">`, `type` the date as `YYYY-MM-DD`. For a calendar, click the field, take a `snapshot`, go to the right month, then click the day.
- **Custom dropdowns:** click to open, take a `snapshot`, then click the option.
- **Suggestions while typing:** type, `wait-for --duration 1000`, take a `snapshot`, then click the suggestion.
- **Menus that open on hover:** `hover`, then take a `snapshot`.

## Buying and booking

Prepare everything, then stop before the final button. Check the items, the total, the dates and the address on the page itself, and tell the user exactly what would be ordered. Press the button only after they approve that order. A saved login or a prepared cart is not approval.

After any form or order, read the page that follows and confirm it went through before you say so.
