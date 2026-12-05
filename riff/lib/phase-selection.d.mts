export function selectReadyPhase<T extends { id: string; status: string; priority?: string; depends_on?: string[]; deferredBlockedBy?: string[] }>(phases: T[]): T | null;
