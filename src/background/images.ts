/** Image helpers usable in the service worker (OffscreenCanvas). */

export async function blobToDataUrl(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return `data:${blob.type || 'application/octet-stream'};base64,${btoa(bin)}`;
}

export async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  return (await fetch(dataUrl)).blob();
}

/** re-encode as jpeg, longest side <= maxSide */
export async function normalizeImage(blob: Blob, maxSide = 1280, quality = 0.7): Promise<{ dataUrl: string; width: number; height: number }> {
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * k));
  const h = Math.max(1, Math.round(bmp.height * k));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const out = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  return { dataUrl: await blobToDataUrl(out), width: w, height: h };
}

/** small thumbnail for the activity feed / approvals / file tiles */
export async function thumbnail(dataUrl: string, maxSide = 360): Promise<string> {
  try {
    return (await normalizeImage(await dataUrlToBlob(dataUrl), maxSide, 0.6)).dataUrl;
  } catch {
    return '';
  }
}
