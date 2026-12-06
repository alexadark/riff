# Project taste

Goal: preserve useful product, design and engineering judgment across tasks without prescribing an implementation script. `PROJECT.md` owns the product goal; taste records how this project delivers it well.

## Code: learn from the best repositories, not from personal rules

RIFF keeps no personal coding preferences. For code, the reference is how the best repositories of each technology are written: official examples, the maintainers' own applications and active, well-regarded open source projects. The `learn-stack` skill studies them and records rules tagged `[example]` with the repository and file, and [the stack index](taste/stacks/INDEX.md) lists the rules already collected. Project taste records only conventions proven in this project's code; it never invents a house style.

## Read and resolve

For implementation or review, read the project's `taste.md` when present, then only the topic and stack references relevant to the changed behavior. Read [frontend taste](taste/frontend.md) for visual or interaction work, including when the project has no taste yet. Consult [the stack index](taste/stacks/INDEX.md) when identifying the stack. File patterns are navigation hints, not automatic loading rules.

Explicit user instructions and repository instructions take precedence. Preserve approved design references, project decisions and established contracts over generic defaults. Resolve an obsolete convention against current repository evidence and verified documentation; record the reason for a targeted correction. Do not silently weaken security or data guarantees to preserve a pattern.

## Establish and reuse

Production `start` and `onboard` establish a small project-owned `taste.md`: stack and version evidence, load-bearing architectural conventions, a table of topic paths with “Read when” triggers, and links to non-obvious decisions already in `PROJECT.md`.

Seed `taste/frontend.md` from its reference in this directory when the project has a UI. Seed `taste/testing.md` from its reference. Create backend or security topics only from verified project patterns, never from generic advice. Omit irrelevant topics and empty placeholders. Keep each topic short enough to scan; split by responsibility only when needed. Include visual direction and skill routing in frontend taste. Reference shared sources instead of duplicating their full text.

Existing host or project `taste.md`, `taste/` and project `references/taste/stacks/` are shared artifacts: read and preserve them, including legacy monolithic taste files. Merge only evidence-backed additions or corrections; do not rename, overwrite, reformat wholesale, or copy foreign `.riff` state. Resolve symlinks before writing: a project path linked to the framework, another consumer or a managed skill is read-only. Put a project-specific addition in a regular project-owned file and link it from a writable project index instead.

For an existing production project without taste, an authorized implementation may establish only the conventions needed for its current outcome. Read-only map/review work reports useful conventions without creating or changing taste; an explicit request to save a map may also save verified conventions. Scratch work reads existing taste but does not bootstrap a production file set.

## Learn and finish

Use the `learn-stack` skill for explicit stack-convention research or a reusable knowledge gap that materially affects the current outcome. Its output belongs to the invoking project under `references/taste/stacks/`, linked from project taste so future work actually finds it. A one-off API lookup stays a normal lookup.

When implementation or a concrete failure proves a reusable convention, merge the concise rule, its applicability, reason and evidence into the appropriate project topic before final validation/review. Do not persist guesses, duplicate rules, or create a `PENDING` approval queue. Refresh only affected rules after stack upgrades. A consumer task never edits framework references or another project to promote a lesson.

In loop mode, choose and record conservative conventions without source-shortlist approval, replace/merge questions, fixed research quotas, periodic audits or additional phase ceremonies. Follow the operating contract for real blockers and candidate-bound receipts. Taste changes are part of the same candidate; a later edit invalidates its receipts.
