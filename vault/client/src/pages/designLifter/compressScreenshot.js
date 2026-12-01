// Shrinks a Design Lifter screenshot in the browser before upload: at most 1600 px wide (a high-resolution screen's 2880 px screenshot
// halves, which quarters the pixels; Design Lifter reads pages at 1440), re-encoded as high-quality WebP. WebP and canvases have a size
// ceiling (16383 px a side in Chrome), so a very tall picture is scaled down further to fit. Any failure, or a result no smaller than
// the original, sends the original file unchanged.

const MAX_WIDTH = 1600;
const MAX_SIDE = 16383;
const MAX_AREA = 120_000_000; // stay well under the browser's canvas memory limit
const QUALITY = 0.9;

export async function compressScreenshot(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;
    const scale = Math.min(1, MAX_WIDTH / width, MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(MAX_AREA / (width * height)));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', QUALITY));
    if (!blob || blob.type !== 'image/webp' || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.webp', { type: 'image/webp' });
  } catch {
    return file;
  } finally {
    if (bitmap && bitmap.close) bitmap.close();
  }
}
