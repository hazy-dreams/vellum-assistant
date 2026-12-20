# @vellumai/design-library

Shared UI component library for Vellum web applications. Built with React 19 and Tailwind CSS v4.

## Component authoring conventions

The rules live in [`AGENTS.md`](./AGENTS.md) beside this file.

`AGENTS.md` is the single owner of these rules. Add a rule there, not here.

## Tailwind class patterns

Tailwind scans source files as plain text — it cannot evaluate runtime
expressions. **Never construct class names with string interpolation.**

```ts
// ❌ BAD — Tailwind cannot detect these classes
className={`btn-${variant} size-${size}`}

// ✅ GOOD — static strings are always detectable
const VARIANT_CLASSES: Record<Variant, string> = {
  primary: "btn-primary",
  secondary: "btn-secondary",
};
className={VARIANT_CLASSES[variant]}
```

## Usage

Import from the package root:

```ts
import { Button, Typography, Tag, tagVariants, cn } from "@vellumai/design-library";
```

Subpath imports are also available for targeted imports:

```ts
import { Button } from "@vellumai/design-library/components/button";
import { cn } from "@vellumai/design-library/utils/cn";
```

### Just-in-Time compilation

This package uses the **Just-in-Time (JIT) internal package** strategy —
it exports raw TypeScript source that the consuming app's bundler (Vite)
compiles on the fly. This means:

- **No build step required** — clone, `bun install`, and start developing.
  Changes to design library components are picked up immediately by HMR.
### Tailwind and token setup

The consuming app must import the design token stylesheet and include this
package's source in its Tailwind source scan:

```css
/* In your app's global CSS (e.g. globals.css) */
@import "@vellumai/design-library/tokens.css";
@source "../node_modules/@vellumai/design-library/src";
```

Theme selection is controlled by a `data-theme` attribute on an ancestor element:

```html
<html data-theme="dark">  <!-- "light" | "dark" | "velvet" -->
```

## Adding design tokens

Tokens are defined in [`src/tokens.css`](./src/tokens.css). The file has three
layers that work together — follow this checklist when adding or modifying tokens:

1. **Add the CSS variable** in each theme block (`:root` / `[data-theme="light"]`,
   `[data-theme="dark"]`, `[data-theme="velvet"]`). All three themes must define
   every variable so no token falls through to an unintended default.

2. **Bridge to Tailwind (if needed)** — if the new token should generate a
   standard Tailwind utility class (e.g. `bg-*`, `text-*`, `border-*`), add a
   corresponding entry in the `@theme inline { }` block at the top of the file.
   Use the [Tailwind v4 theme variable namespaces](https://tailwindcss.com/docs/theme#theme-variable-namespaces)
   to pick the right prefix (`--color-*`, `--spacing-*`, etc.).
   Semantic tokens that are only referenced via `var()` in `@utility` classes or
   component styles do **not** need a `@theme` entry.

3. **Add `@utility` classes (if needed)** — composite utilities that combine
   multiple CSS properties (like the `text-title-large` typography classes)
   should be registered with `@utility` at the bottom of the file.

## Storybook

[Storybook](https://storybook.js.org/) provides isolated component development and auto-generated documentation.

```bash
cd packages/design-library
bun install                # installs deps + Playwright Chromium via @playwright/browser-chromium
bun run storybook          # dev server → http://localhost:6006
bun run build-storybook    # static build → storybook-static/
```

Stories are colocated next to their components (`*.stories.tsx`). Autodocs generates prop tables from TypeScript types automatically.

Use the **Theme** toolbar in Storybook to switch between Light, Dark, and Velvet modes. All components re-render with the selected theme's tokens.

### Testing

Every story doubles as a render test via the [Vitest addon](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon):

```bash
cd packages/design-library
bun run test               # run all render tests (Playwright Chromium)
```

Tests run in a real browser (headless Chromium via [Playwright](https://playwright.dev/)) and verify that each story renders without errors. No extra test files needed — stories _are_ the tests.

Playwright Chromium is installed automatically by the [`@playwright/browser-chromium`](https://www.npmjs.com/package/@playwright/browser-chromium) package (listed in `trustedDependencies` so bun runs its install script). The Storybook dev server also uses Playwright to power the in-UI testing widget — if you see a "Failed to initialize Vitest" error on startup, run `bunx playwright install chromium` to fix it.

### MCP (AI agent integration)

The [`@storybook/addon-mcp`](https://github.com/storybookjs/mcp) addon exposes component metadata (props, stories, variants) via the [Model Context Protocol](https://modelcontextprotocol.io/). AI coding agents (Claude, Cursor, Copilot, etc.) can discover and correctly use design library components when this Storybook is running.

## Peer dependencies

- `react >= 19`
- `react-dom >= 19`
- `tailwindcss >= 4`
