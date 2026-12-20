# Feature flags

- New gated features default to false unless they are meant to be generally available.
- Remove a flag's code reads and its registry entry in the same change.
- The `feature_flags.read` and `feature_flags.write` auth scopes are not flag keys. Leave them alone when you rename flags.
