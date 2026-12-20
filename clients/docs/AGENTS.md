# Docs site

- Never change a page's `path:` value. Native clients link the legal pages directly.
- Every public URL starts with `/docs`, except `/api/health`.
- Do not rename the `%5Fmd` folder. A literal `_md` is private to the app router and would stop being served.
- A theme change sets both the `.dark` class and `data-theme="dark"` on `<html>`.
- Do not rename the `vellum_theme` or `device:theme` storage keys. The web app shares them.
- Images in `public/docs/` are WebP under 200 KB with declared width and height. OG images are PNG.
- Add a redirect-only page to `REDIRECT_STUB_ROUTES` so the sitemap skips it.
- Re-copy the urchin shapes in `peek-character.tsx` when `packages/avatar-catalog` changes.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
