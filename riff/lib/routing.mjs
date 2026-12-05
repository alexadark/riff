import { reviewTypesFor } from './gates.mjs';

// Routing: who does a worker action and which reviews a phase needs. The pilot (riff/lib/pilot) asks this module
// for everything it puts in an action's `role`, `profile` and `brief`, and for the review types; routing rules
// change here, never in the transition table. Roles are names of kinds of work, never a model or a host.
//
// Today's rules: building a phase is whole-phase work, a correction after a failed validation or review is a
// bounded change, a phase needs a functional review always and a security review when it is sensitive. No
// profile or brief is chosen yet: both are null.

export const ROLES = { build: 'whole-phase', fix: 'bounded-change' };

// The worker of a `build` or `fix` action: `{ role, profile, brief }`. Other actions get nulls.
export function workerFor(action, _phase, _facts) {
  return { role: ROLES[action] ?? null, profile: null, brief: null };
}

// The reviews a phase needs for its candidate: `{ types, mode }`. The types are the completion gate's own rule
// (gates.reviewTypesFor), so the pilot never asks for less than `wave complete` checks. `mode` is null: today
// `riff review run` itself chooses a delta or a full review.
export function reviewsFor(phase, _facts) {
  return { types: reviewTypesFor(phase), mode: null };
}
