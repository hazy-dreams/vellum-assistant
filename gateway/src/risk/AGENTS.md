# Risk: Agent Instructions

- If a tool's risk is wrong or a rule cannot cover it, fix it here, never with a classifier in the assistant.
- Tools without a classifier use the `registryDefaultRisk` the assistant sends. That path consults no trust rule and offers no allowlist options, so a user rule cannot cover them.
- A classifier that returns no allowlist options leaves the user with no rule to save. The assistant builds none of its own.
- Put web URLs through `@vellumai/service-contracts/url-normalization` before building a rule pattern. Rule lookup is an exact string match and does not reconcile spellings.
