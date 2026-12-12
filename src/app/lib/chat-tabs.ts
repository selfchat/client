export type ChatTab = { path: string; pinned: boolean };
export type Visits = Record<string, { count: number; last: number }>;
export type TabState = { tabs: ChatTab[]; active: string | null; visits: Visits };

export function visit(state: TabState, path: string, separate: boolean, now: number): TabState {
  if (state.active === path) return state;
  const tabs = [...state.tabs];
  if (!tabs.some((t) => t.path === path)) {
    const slot = tabs.findIndex((t) => t.path === state.active && !t.pinned);
    const tab = { path, pinned: false };
    if (separate || slot < 0) tabs.push(tab);
    else tabs[slot] = tab;
  }
  const visits = { ...state.visits, [path]: { count: (state.visits[path]?.count ?? 0) + 1, last: now } };
  return { active: path, tabs, visits };
}

export function closeTab(state: TabState, path: string, others: boolean): TabState {
  const index = state.tabs.findIndex((t) => t.path === path);
  if (index < 0) return state;
  const tabs = others ? [state.tabs[index]!] : state.tabs.filter((t) => t.path !== path);
  const active = others ? path : state.active !== path ? state.active : tabs[Math.min(index, tabs.length - 1)]?.path ?? null;
  return { ...state, tabs, active };
}

export function suggestions<T extends { path: string; recent: number }>(items: T[], visits: Visits) {
  return [...items].sort((a, b) => {
    const x = visits[a.path], y = visits[b.path];
    return (y?.count ?? 0) - (x?.count ?? 0) || (y?.last ?? b.recent) - (x?.last ?? a.recent);
  }).slice(0, 6);
}
