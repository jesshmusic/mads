// MADS-082: the Activity sidebar's TODO, In progress and Backlog lists show the most recently changed task first.
export const recentFirst = (a: { changedAt?: number }, b: { changedAt?: number }) => (b.changedAt ?? 0) - (a.changedAt ?? 0);

/** Task IDs worth showing on a row: those its title does not already name (a title starting "MADS-078 …" needs no badge). */
export function extraTasks(title: string, tasks: string[]) {
  // Whole IDs only: "Investigate MADS-1000" does not name MADS-100.
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return tasks.filter(id => !new RegExp(`(^|[^A-Za-z0-9_-])${esc(id)}(?![A-Za-z0-9_-])`, 'i').test(title));
}
