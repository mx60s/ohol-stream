export function roleWindows(prompts, round, year) {
  const alive = new Set();
  const windows = [];
  return {
    birth({playerId, motherId, eve}, bornRound = round()) {
      alive.add(playerId);
      const start = bornRound + (eve ? 0 : 5 * year);
      windows.push({player: eve ? playerId : motherId, child: eve ? null : playerId,
        kind: eve ? 'founder' : 'parent', start, end: start + year});
    },
    death(id) {
      alive.delete(id);
    },
    prompt(player) {
      const t = round();
      const active = windows.find(w => player === w.player && t >= w.start && t < w.end &&
        (!w.child || alive.has(w.child)));
      return active && alive.has(player) ? prompts[active.kind] : '';
    }
  };
}
