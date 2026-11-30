// Photos from phones are large; they are reduced in the browser before upload (longest side 1600 px, JPEG 0.82).
export async function downscale(file: File, maxSide = 1600, quality = 0.82): Promise<Blob> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return file;      // the server refuses anything else with a clear message
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return file;
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && file.size < 1_500_000) return file;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b ?? file), 'image/jpeg', quality));
}

/** Uploads one image as the raw request body. */
export async function uploadPhoto(path: string, file: File, params: Record<string, string> = {}) {
  const blob = await downscale(file);
  const name = blob === file ? file.name : file.name.replace(/\.\w+$/, '') + '.jpg';
  const qs = new URLSearchParams({ filename: name, ...params });
  const res = await fetch(`/api${path}?${qs}`, {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': blob.type || file.type, 'x-sp-csrf': '1' }, body: blob,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) { const { ApiError } = await import('./api'); throw new ApiError(res.status, data); }
  return data;
}
