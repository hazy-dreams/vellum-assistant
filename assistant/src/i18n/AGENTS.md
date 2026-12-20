# Daemon i18n

- Fixed text the daemon shows users is a key in `messages.ts`, not an inline string.
- Store the key, never the translation. Resolve it where the text is sent out.
- Never map stored display text back to a key: a user's title can be in any language.
