const RANK = { P0: 0, P1: 1, P2: 2, P3: 3 };

// A phase held back by an open or failed deferred entry (riff/lib/deferred.mjs writes `deferredBlockedBy`)
// isn't selectable; every other ready phase is.
function readyPhases(phases) {
  const completed = new Set(phases.filter((phase) => ['completed', 'skipped'].includes(phase.status)).map((phase) => phase.id));
  return phases.filter((phase) => phase.status === 'ready' && !phase.deferredBlockedBy?.length && (phase.depends_on ?? []).every((id) => completed.has(id)))
    .sort((left, right) => (RANK[left.priority] ?? 4) - (RANK[right.priority] ?? 4));
}

export function selectReadyPhase(phases) {
  return readyPhases(phases)[0] ?? null;
}

// The statuses of a phase a stop command (park, block, await) left for the owner.
export const STOPPED_STATUSES = new Set(['parked', 'blocked', 'awaiting_human']);

// Every unfinished phase that depends on `id`, directly or not, in roadmap order.
export function dependentsOf(phases, id) {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const phase of phases) {
      if (out.has(phase.id) || ['completed', 'skipped'].includes(phase.status)) continue;
      if ((phase.depends_on ?? []).some((dependency) => out.has(dependency))) { out.add(phase.id); grew = true; }
    }
  }
  return phases.filter((phase) => phase.id !== id && out.has(phase.id)).map((phase) => phase.id);
}

// The phases set aside for this run: each phase stopped with a recorded blocker kind, and every unfinished
// phase that depends on one. Maps each id to the id of the stopped phase that set it aside (its own id for the
// stopped phase). A stop without a kind (guided mode) sets nothing aside: the owner is there to answer it.
// Selection already leaves dependents out, since their dependencies aren't completed; this names them.
export function setAsidePhases(phases) {
  const aside = new Map();
  for (const phase of phases) {
    if (!STOPPED_STATUSES.has(phase.status) || !phase.blockerKind) continue;
    if (!aside.has(phase.id)) aside.set(phase.id, phase.id);
    for (const id of dependentsOf(phases, phase.id)) if (!aside.has(id)) aside.set(id, phase.id);
  }
  return aside;
}

const ownedPath = (entry) => {
  const value = String(entry).replace(/\\/g, '/').replace(/^(\.\/+)+/, '').replace(/\/+$/, '');
  return value === '.' ? '' : value;
};

// Two owned path lists overlap when one entry equals or contains another; '.' owns the whole repository.
export function ownsOverlap(left = [], right = []) {
  return left.map(ownedPath).some((a) => right.map(ownedPath).some((b) => !a || !b || a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)));
}

// A phase can run beside others only when every phase involved declares what it owns and nothing overlaps.
export function canRunBeside(phase, others) {
  return Boolean(phase.owns?.length) && others.every((other) => other.id === phase.id || (other.owns?.length && !ownsOverlap(other.owns, phase.owns)));
}

// Active phases first, then ready phases in priority order that fit beside everything already chosen.
export function selectParallelBatch(phases) {
  const batch = phases.filter((phase) => phase.status === 'active');
  for (const phase of readyPhases(phases)) {
    if (!batch.length || canRunBeside(phase, batch)) batch.push(phase);
  }
  return batch.length > 1 && batch.every((phase) => phase.owns?.length) ? batch : batch.slice(0, 1);
}
