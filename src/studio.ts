/** The share card dialog: pick a design, make it yours, save a picture or a short video. */
import { RUN_STYLES, SIZES, YEAR_STYLES, factsFor, paint, ready, type Back, type Card, type Size, type Style } from './share';
import { saveBlob, type Run } from './data';
import { film, videoType } from './film';
import { mapped } from './map';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('cardCanvas'); const dialog = $<HTMLDialogElement>('cardDialog');
const DRAW = 6000; const HOLD = 1800; // ms

const card: Card = { style: 'wall', size: 'post', back: 'dark', photo: null, title: '', facts: [], yaw: null, runs: [], p: 1, spin: 0 };
const kept = { run: { style: 'wall' as Style, facts: ['miles', 'pace', 'change', 'range'] }, year: { style: 'wheel' as Style, facts: ['runs', 'miles', 'range', 'longest'] } };
let link: string | null = null;
let kind: 'run' | 'year' = 'run'; let name = ''; let stop: (() => void) | null = null; let queued = 0; let angle = 0;

const note = (s: string) => { $('cardNote').textContent = s; };
const fileName = (ext: string) => `t1dmap-${name}-${card.style}.${ext}`;

function draw() {
  const [w, h] = SIZES[card.size];
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  angle = paint(canvas, card);
}
const later = () => { queued ||= requestAnimationFrame(() => { queued = 0; draw(); }); };

function controls() {
  const styles = kind === 'year' ? YEAR_STYLES : RUN_STYLES.filter(([s]) => mapped(card.runs[0]) || (s !== 'wall' && s !== 'route')); // no route to draw
  $('cardStyles').replaceChildren(...styles.map(([style, label]) => {
    const b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-pressed', String(style === card.style));
    const c = document.createElement('canvas'); c.width = 216; c.height = 270; paint(c, { ...card, style, size: 'post', yaw: null, title: card.title });
    b.append(c, label); b.onclick = () => { card.style = kept[kind].style = style; refresh(); $('cardStyles').querySelectorAll('button')[styles.findIndex(([s]) => s === style)].focus(); };
    return b;
  }));
  $('cardHint').textContent = styles.find(([s]) => s === card.style)![2];
  const all = factsFor(card.runs, kind === 'run');
  card.facts = kept[kind].facts.filter((k) => all.some(([f]) => f === k));
  $('cardFacts').replaceChildren(...all.map(([key, label]) => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
    const on = card.facts.includes(key); b.setAttribute('aria-pressed', String(on)); b.disabled = !on && card.facts.length >= 4;
    b.onclick = () => {
      const next = on ? card.facts.filter((k) => k !== key) : [...card.facts, key];
      kept[kind].facts = all.map(([k]) => k).filter((k) => next.includes(k)); refresh();
      [...$('cardFacts').querySelectorAll('button')].find((q) => q.textContent === label)?.focus();
    };
    return b;
  }));
  canvas.className = [card.style === 'wall' ? 'spin' : '', card.back === 'clear' ? 'clear' : ''].join(' ').trim();
  canvas.tabIndex = card.style === 'wall' ? 0 : -1;
  canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', `Preview: ${card.title}${card.style === 'wall' ? '. Left and right arrows turn it.' : ''}`);
  $<HTMLSelectElement>('cardSize').value = card.size; $<HTMLSelectElement>('cardBack').value = card.back;
  $<HTMLButtonElement>('cardVideo').disabled = card.back === 'clear' || !videoType();
  $('cardVideo').title = card.back === 'clear' ? "Video can't be transparent" : '';
}
function refresh() { note(''); controls(); draw(); }

export async function openStudio(o: { runs: Run[]; single: boolean; title: string; name: string; link: string | null }) {
  await ready(); link = o.link; $('cardLink').hidden = !link;
  kind = o.single ? 'run' : 'year'; name = o.name;
  Object.assign(card, { runs: o.runs, title: o.title, style: kept[kind].style, yaw: null, p: 1, spin: 0 });
  $<HTMLInputElement>('cardTitle').value = o.title;
  $('cardShare').hidden = !navigator.canShare?.({ files: [new File([], 'a.png', { type: 'image/png' })] });
  if (o.single && !mapped(o.runs[0]) && (card.style === 'wall' || card.style === 'route')) card.style = 'ring';
  refresh(); dialog.showModal(); $('cardForm').scrollTop = 0;
}

// ----------------------------------------------------------------- wiring

$('cardForm').onsubmit = (e) => e.preventDefault();
$<HTMLInputElement>('cardTitle').oninput = (e) => { card.title = (e.target as HTMLInputElement).value; later(); };
$<HTMLSelectElement>('cardSize').onchange = (e) => { card.size = (e.target as HTMLSelectElement).value as Size; refresh(); };
$<HTMLSelectElement>('cardBack').onchange = (e) => {
  const v = (e.target as HTMLSelectElement).value as Back;
  if (v === 'photo') { $<HTMLSelectElement>('cardBack').value = card.back; $('cardPhoto').click(); return; } // switch once there is a photo
  card.back = v; refresh();
};
$<HTMLInputElement>('cardPhoto').onchange = async (e) => {
  const input = e.target as HTMLInputElement; const f = input.files?.[0]; input.value = '';
  if (!f) return;
  try { const next = await createImageBitmap(f); card.photo?.close(); card.photo = next; card.back = 'photo'; refresh(); note('Your photo stays on this device.'); }
  catch { note("This browser can't open that photo. Try a JPG or PNG."); }
};

let grab: { x: number; yaw: number } | null = null;
/** The angle on screen now: the automatic one until someone turns it. */
const yawNow = () => card.yaw ?? (card.yaw = angle);
canvas.onpointerdown = (e) => { if (card.style !== 'wall' || stop) return; canvas.setPointerCapture(e.pointerId); grab = { x: e.clientX, yaw: yawNow() }; };
canvas.onpointermove = (e) => { if (grab) { card.yaw = grab.yaw + ((e.clientX - grab.x) / canvas.clientWidth) * Math.PI * 1.5; later(); } };
canvas.onpointerup = canvas.onpointercancel = () => { grab = null; };
canvas.onkeydown = (e) => {
  const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
  if (d && card.style === 'wall' && !stop) { e.preventDefault(); card.yaw = yawNow() + d * 0.12; later(); }
};

const png = () => new Promise<Blob>((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('empty'))), 'image/png'));
$('cardSave').onclick = async () => { saveBlob(await png(), fileName('png')); note(`Saved ${fileName('png')}`); };
$('cardCopy').onclick = async () => {
  try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': png() })]); note('Copied'); }
  catch { note("This browser wouldn't copy the image. Download it instead."); }
};
$('cardLink').onclick = async () => {
  try { await navigator.clipboard.writeText(link!); note('Link copied'); } catch { note(link!); }
};
$('cardShare').onclick = async () => {
  try { await navigator.share({ files: [new File([await png()], fileName('png'), { type: 'image/png' })] }); }
  catch (e) { if ((e as Error).name !== 'AbortError') note("Sharing didn't work here. Download the image instead."); }
};

$('cardVideo').onclick = () => {
  if (stop) { stop(); return; }
  const locked = [...$('cardForm').querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>('button, input, select')].filter((q) => q.id !== 'cardVideo' && !('close' in q.dataset) && !q.disabled);
  locked.forEach((q) => { q.disabled = true; });
  $('cardVideo').textContent = 'Stop'; note('Recording. Keep this tab open for 8 seconds.');
  const take = film(canvas, DRAW + HOLD, (t) => { card.p = Math.min(1, t / DRAW); card.spin = 1 - (1 - Math.min(1, t / (DRAW + HOLD * 0.4))) ** 2; draw(); });
  stop = take.stop;
  void take.done.then((v) => {
    locked.forEach((q) => { q.disabled = false; });
    $('cardVideo').textContent = 'Download video'; stop = null; card.p = 1; card.spin = 0; draw();
    if (v) { saveBlob(v.blob, fileName(v.ext)); note(`Saved ${fileName(v.ext)}`); } else note('');
  });
};
dialog.addEventListener('close', () => stop?.());
if (import.meta.env.DEV) (window as unknown as { __card: unknown }).__card = { card, draw, refresh, factsFor };
