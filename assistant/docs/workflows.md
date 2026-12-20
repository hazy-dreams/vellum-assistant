# Workflows — Authoring Guide

The workflow engine lets the assistant author a short JS/TS script that runs in a
sandbox and fans work out across many parallel, ephemeral **leaf agents**. A
workflow is the right tool when a task decomposes into a lot of similar small
sub-tasks that can run concurrently — score every item in a list, extract a field
from each of a hundred documents, draft-then-verify a batch — and you want the
results orchestrated deterministically and reported back when the whole run
finishes.

The `run_workflow` / `manage_workflows` tools are served by the `workflows`
bundled skill rather than as always-on tools — load it with `skill_load` and invoke
its tools via `skill_execute`.

- Engine code: `assistant/src/workflows/`
- Skill (tool surface): `assistant/src/config/bundled-skills/workflows/`
- Architecture overview: [`ARCHITECTURE.md` § Workflow Orchestration Engine](../../ARCHITECTURE.md#workflow-orchestration-engine)
- Manual e2e runbook: [`workflows-testing.md`](./workflows-testing.md)

---

## Why it works this way (design rationale)

### The sandbox is hooks-only because scripts may be authored from untrusted input

A workflow script can be written by the assistant **after** it has read untrusted
content — a hostile email, a web page, a shared document. The script must
therefore be unable to do anything on its own. It runs in a fresh QuickJS-WASM VM
per run with **no** `fetch`, `XMLHttpRequest`, `WebSocket`, `process`, `Bun`,
`require`, no dynamic `import()`, no timers, no filesystem, and no network. The
only way a script affects the outside world is through the host functions the
engine injects (`agent`, `parallel`, …). There are no ambient capabilities to
escalate, and the sandbox stops the script from reaching around its declared
capabilities.

### The capability declaration is the single consent point

A run declares **once**, up front, which side-effecting tools and host functions
its leaves may use and whether they may speak in the assistant's persona. That
declaration is the only place consent is given for the whole run — there are **no
per-call permission prompts inside a running workflow**. This is deliberate: a
run may spawn hundreds of leaves, and prompting per call would be unworkable and
would defeat the point of unattended fan-out. Leaves always get a curated
read-only baseline for free; anything that writes, sends, or executes must be
named in the manifest.

### The runaway guard is the agent cap — by design, no dollar kill-switch

The only structural limit on a run is the **agent cap** (`maxAgentsPerRun`,
default 500): the total number of leaves a single run may spawn. There is
intentionally **no spend/dollar kill-switch**. The cap bounds the blast radius in
a way that is deterministic and resume-safe (it counts agents, not wall-clock or
cost), and leaves default to a cost-optimized model. Concurrency is separately
bounded by `maxConcurrentLeaves` (default 6).

### Scripts must be deterministic so runs can resume

Every leaf call is journaled by a deterministic sequence number and an input
hash. If the assistant restarts mid-run, resuming the same `runId` **replays
the unchanged prefix from the journal** instead of re-spawning agents — so a
long run survives a deploy or crash without redoing (or re-paying for) completed
work. (Resume is explicit, not automatic — see
[Recovering a crashed run](#recovering-a-crashed-run).) That guarantee only
holds if the script is deterministic, so `Date.now()`, `Math.random()`, and
argless `new Date()` **throw**. Pass any timestamps or seeds in through `args`.

---

## Host API reference

#### `persona` vs anonymous leaves, and profile resolution

By default a leaf is **anonymous**: a minimal task-scoped system prompt, no
assistant identity, no memory pipeline. Use anonymous leaves for impartial
judging, scoring, and extraction of input — the bulk of fan-out work.

`persona: true` opts the leaf into **persona mode**: it carries the assistant's
identity system prompt and runs the same memory-injection pipeline a normal turn
uses, so its output is authentically the assistant's voice (e.g. drafting a reply
to be sent). This is the costly path — use it for the small number of leaves whose
output is meant to be _in the assistant's voice_, not for bulk judging.

Model profile resolution:

- An explicit `profile` always wins and is validated up front — an unknown
  profile throws (a deliberate, loud failure rather than a silent downgrade).
- With no explicit `profile`, a **persona** leaf mirrors the main agent: the
  workspace `activeProfile` floats above the call-site default (a deleted/stale
  active profile degrades gracefully to the default).
- With no explicit `profile`, an **anonymous** leaf uses the shipped
  `workflowLeaf` call-site default (cost-optimized).

No leaf — anonymous or persona — ever creates a conversation row, jsonl mirror,
title job, or turn broadcast. Leaves are ephemeral.

---

## Capability manifest semantics

The `capabilities` argument to `run_workflow` is the single consent point:

```jsonc
{
  "tools": ["file_write", "gmail_send"], // side-effecting tools granted to leaves
  "hostFunctions": [], // host-function names the run may invoke
  "persona": true, // grant leaves persona (identity + memory) access
}
```

Resolution: the leaf tool set is the **read-only baseline ∪ declared `tools`**,
minus a forbidden set.

- **Read-only baseline** (always available, no declaration needed): `file_read`,
  `file_list`, `recall`, `web_search`. The baseline is auto-granted with no
  launch approval, so it carries only read-only tools. `web_fetch` is **not**
  here — it is classified as a side-effect tool (its URL can exfiltrate read data
  or trigger external actions), so a run that needs it must declare it (which
  arms the threshold-aware launch approval gate).
- **Declared tools** must exist in the tool registry — an unknown name is a hard
  authoring error, not a silent drop.
  Side-effecting tools (`file_write`, sends, shell, …) and `persona` are **not** in
  the baseline; a run must declare them. Once declared, every leaf may use them with
  no further prompting.

### Launch and resume approval are threshold-aware

Declaring any side-effecting tool or host function arms a **launch approval**: the
single point at which the user consents to the whole run. It is threshold-aware —
at the full-access posture (auto-approve threshold `high`) it does **not** prompt;
in normal posture it prompts once. A read-only run (no declared side effects)
never prompts.

The same posture gates **resume** of a run whose stored manifest granted side
effects, since resuming restarts the unfinished side-effecting leaves:

- **Conversationally** (`manage_workflows` action `resume`): full access bypasses;
  normal posture re-prompts for fresh approval.
- **Over HTTP** (`POST /v1/workflows/runs/:id/resume`, and the
  `vellum workflows resume` CLI on top of it): full access proceeds; normal
  posture is **refused** (403) and the caller is directed to resume through the
  assistant, since the route has no prompt channel.

A read-only run resumes freely regardless of posture. The check is
`isFullAccessThreshold` in `assistant/src/permissions/threshold.ts`, applied in
`permission-checker.ts` and `workflow-routes.ts`.

---

## Saved workflows (library) and the scheduler

### Saving and invoking by name

A saved workflow is a normal script at `<workspace>/workflows/<name>.workflow.ts`.
It is resolved by its `meta.name` first, then by filename base. Invoke it by name
instead of an inline script:

- From the tool: `run_workflow({ name: "triage-inbox", args: { … } })`.
- Inline from another script: `workflow("triage-inbox", { … })`.

### Nesting is depth-1 only

A top-level script may call `workflow(name, args)` to run a saved workflow inline;
the child draws from the **same** seq counter, agent cap, journal, and signal, so
determinism and resume carry across the boundary. A child workflow may **not**
call `workflow()` — nesting deeper than one level throws.

### Scheduler `workflow` mode

A scheduled job can trigger a saved workflow by name (e.g. "triage the inbox every
morning"). Each `workflow`-mode schedule carries a **persisted capability manifest**
(`capabilities_json` on `cron_jobs`), consented to **once at schedule creation**:
`schedule_create` accepts a `capabilities` manifest, validates it against the same
forbidden/unknown checks `run_workflow` applies, and — if it grants side effects —
arms the threshold-aware approval at creation time. Both firing paths (the
scheduler's auto-fire and the run-now `POST /v1/schedules/:id/run` route) execute
the run under that stored manifest. Legacy or null-manifest schedules fall back to
the read-only baseline. The trigger records success once the run starts;
completion/failure is surfaced out-of-band via workflow events and the completion
wake.

---

## Persistence and resume

### Recovering a crashed run

Resume is **not automatic**. If the assistant restarts mid-run, the run row is
left `running`; at startup the assistant reconciles every such orphaned row to
`interrupted` (status only — the agent/token accounting is preserved so the agent
cap still carries across the restart). An `interrupted` run sits there until you
explicitly resume it:

- **From the assistant**: `manage_workflows` with `action: "resume"` and the
  `run_id`.
- **From the CLI**: `vellum workflows resume <run-id>`.

Resuming re-invokes the engine with the same `runId`: it replays the completed
prefix from the journal and continues from the first unfinished leaf, under the
run's originally-declared capabilities and the same structural agent cap. Only
`interrupted` runs are resumable; a `completed` / `failed` / `aborted` run is
terminal.
