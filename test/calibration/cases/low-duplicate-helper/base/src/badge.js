import { capitalize } from './text.js';

// Label of a user's badge.
export function badge(user) {
  return `${capitalize(user.name)} (${user.role})`;
}
