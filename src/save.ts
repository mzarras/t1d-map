/**
 * Save a picture or video. A download on an iPhone lands in Files, so there we open the
 * share sheet, whose "Save Image" and "Save Video" put it straight in Photos.
 * Android keeps the download: its gallery finds those, and its share sheet has no save.
 */
import { saveBlob } from './data';

const iOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const canSend = (f: File) => !!navigator.canShare?.({ files: [f] });
/** True where saving goes through the share sheet. */
export const toPhotos = iOS && canSend(new File([], 'a.png', { type: 'image/png' }));

const dialog = document.getElementById('saveDialog') as HTMLDialogElement;
const go = document.getElementById('saveGo') as HTMLButtonElement;
// Escape and arrows belong to this dialog, not to the view under it.
dialog.addEventListener('keydown', (e) => e.stopPropagation());

/** The share sheet only opens from a fresh tap, and a recording outlasts the tap that began it. So ask for one. */
function ask(file: File): Promise<string> {
  const video = file.type.startsWith('video');
  document.getElementById('saveTitle')!.textContent = video ? 'Your video is ready' : 'Your image is ready';
  document.getElementById('saveHow')!.textContent = `Tap the button, then choose ${video ? 'Save Video' : 'Save Image'} to put it in Photos.`;
  return new Promise((ok) => {
    let result = '';
    go.onclick = async () => {
      try { await navigator.share({ files: [file] }); result = 'Done'; dialog.close(); }
      catch (e) {
        if ((e as Error).name === 'AbortError') return; // they closed the sheet: leave the file here to try again
        saveBlob(file, file.name); result = `Downloaded ${file.name}`; dialog.close();
      }
    };
    dialog.addEventListener('close', () => { go.onclick = null; ok(result); }, { once: true });
    dialog.showModal(); go.focus();
  });
}

/** Resolves to what to tell them; empty if they backed out. */
export async function save(blob: Blob, name: string): Promise<string> {
  const file = new File([blob], name, { type: blob.type });
  if (!toPhotos || !canSend(file)) { saveBlob(blob, name); return `Saved ${name}`; }
  if (blob.type.startsWith('video')) return ask(file);
  try { await navigator.share({ files: [file] }); return 'Done'; }
  catch (e) { return (e as Error).name === 'AbortError' ? '' : ask(file); }
}
