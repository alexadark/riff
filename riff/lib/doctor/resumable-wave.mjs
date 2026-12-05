export const order = 170;

export function check(context) {
  const { state, add } = context;
  const interrupted = state?.phases.find((phase) => phase.status === 'active');
  if (interrupted) add('warn', 'resumable wave', `${interrupted.id} is active and can be resumed`);
  else add('ok', 'resumable wave', 'none');
}
