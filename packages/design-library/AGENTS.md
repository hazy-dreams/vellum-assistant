# Design library

- Let callers inject domain behavior through props. Domain-specific wrappers belong in the app.
- Keep a component in one file unless it passes 300 lines and has several independently useful parts, or carries its own tests or utilities.
- Show hover and open states in stories through the component's real API, never CSS overrides or forced state.
- A `useArgs` story cannot assert its own state changes in `play`. Put that interaction in a sibling story with local state.
- Open a new story before calling it done. A blank one still reads as covered.
- No `forwardRef` or default exports. Components are function declarations with a `data-slot` on the root, and CVA variants are exported.
- Use `ComponentProps<"element">`, not `HTMLAttributes`, unless the component takes `as`.
- Every component has a story with an args-driven `Default`. A `render` spreads `args` or disables controls.
- Peer dependencies use `>=` ranges.
