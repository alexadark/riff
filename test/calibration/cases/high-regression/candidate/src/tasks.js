// Tasks in the order they were added, at most `limit` of them.
export function listTasks(tasks, options = {}) {
  return tasks.slice(0, Number(options.limit));
}
