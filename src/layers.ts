/**
 * Full-window views stack over the map: race page, duel, recap, replay, dialogs.
 * This keeps the keyboard inside the top one, gives focus back when it closes,
 * and makes the browser's Back button close it instead of leaving the site.
 */
const el = (id: string) => document.getElementById(id)!;
const app = document.querySelector<HTMLElement>('main.app')!;
/** Bottom to top. The replay flies over the page's own map, so it only covers the rest of it. */
const VIEWS: [id: string, close: string][] = [['racePageView', '[data-do="close"]'], ['replay', '[data-rp="Close"]'], ['recap', '#recapClose'], ['duel', '#duelClose']];

const openViews = () => VIEWS.filter(([id]) => !el(id).hidden);
const dialog = () => [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1);
export const covered = () => openViews().length > 0;

const lastFocus = new Map<HTMLElement, HTMLElement>();
let front: HTMLElement = app;
addEventListener('focusin', (e) => {
  const t = e.target as HTMLElement; const home = VIEWS.map(([id]) => el(id)).find((v) => v.contains(t)) ?? (app.contains(t) ? app : null);
  if (home) lastFocus.set(home, t);
});

/** One extra history entry exists while anything is open, for Back to use up. */
export function guard() { if (!history.state?.open) history.pushState({ open: true }, ''); }

function settle() {
  const views = openViews(); const next = views.length ? el(views[views.length - 1][0]) : app;
  if (views.length) guard();
  const held = document.activeElement as HTMLElement; if (next !== front && front.contains(held)) lastFocus.set(front, held);
  app.inert = next !== app && next.id !== 'replay';
  for (const [id] of VIEWS) el(id).inert = el(id) !== next;
  if (next === front) return;
  const rising = next !== app && !lastFocus.get(next)?.isConnected; front = next;
  if (next.contains(document.activeElement)) return;
  const to = rising ? next.querySelector<HTMLElement>(VIEWS.find(([id]) => id === next.id)![1]) : lastFocus.get(next);
  if (to?.isConnected) to.focus({ preventScroll: true });
}

/** `rest`: whatever can be open besides these views, which is a picked run. */
export function watchLayers(rest: { open(): boolean; close(): void; address(): void }) {
  history.replaceState({ base: true }, '');
  const see = new MutationObserver(settle);
  for (const [id] of VIEWS) see.observe(el(id), { attributes: true, attributeFilter: ['hidden'] });
  const seeDialogs = new MutationObserver(() => { if (dialog()) guard(); });
  document.querySelectorAll('dialog').forEach((d) => seeDialogs.observe(d, { attributes: true, attributeFilter: ['open'] }));
  addEventListener('popstate', () => {
    if (!history.state?.base) return;
    const d = dialog(); const top = openViews().at(-1);
    if (d) d.close();
    else if (top) el(top[0]).querySelector<HTMLElement>(top[1])!.click();
    else if (rest.open()) rest.close();
    else { history.back(); return; } // nothing to close: they do want to leave
    if (!covered()) rest.address(); // Back also brought back an older address
    if (dialog() || covered() || rest.open()) guard();
  });
}
