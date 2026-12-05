// Sum of a list of scores.
export function sum(scores) {
  return scores.reduce((total, score) => total + score, 0);
}

// Mean of a list of scores.
export function average(scores) {
  return scores.reduce((total, score) => total + score) / scores.length;
}
