/** Record a canvas while `frame` animates it. Silent on purpose. */
export const videoType = () => ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'].find((t) => window.MediaRecorder?.isTypeSupported(t));

export function film(canvas: HTMLCanvasElement, ms: number, frame: (t: number) => void): { stop: () => void; done: Promise<{ blob: Blob; ext: string } | null> } {
  const type = videoType()!; const chunks: Blob[] = []; let keep = false; let raf = 0;
  const stream = canvas.captureStream(30); const media = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 10_000_000 });
  const stop = () => { cancelAnimationFrame(raf); if (media.state !== 'inactive') media.stop(); };
  const done = new Promise<{ blob: Blob; ext: string } | null>((ok) => {
    media.ondataavailable = (e) => chunks.push(e.data);
    media.onstop = () => { stream.getTracks().forEach((t) => t.stop()); ok(keep ? { blob: new Blob(chunks, { type: type.split(';')[0] }), ext: type.includes('mp4') ? 'mp4' : 'webm' } : null); };
  });
  const t0 = performance.now();
  const tick = (now: number) => {
    const t = Math.max(0, now - t0); frame(Math.min(t, ms));
    if (t < ms) raf = requestAnimationFrame(tick); else { keep = true; stop(); }
  };
  frame(0); media.start(1000); raf = requestAnimationFrame(tick);
  return { stop, done };
}
