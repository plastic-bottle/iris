// Preparing a pasted or dropped image for the AI: scaled down to what the model reads (2576 px on the long
// edge, 3.75 megapixels) and encoded as PNG, or as JPEG when a PNG would be too large to send.

const MAX_EDGE = 2576;
const MAX_PIXELS = 3_750_000;
/** Base64 adds a third, and the API takes images of up to 5 MB. */
const MAX_BYTES = 3_600_000;

export interface PreparedImage {
  mediaType: "image/png" | "image/jpeg";
  /** Base64, without the data: prefix. */
  data: string;
  /** A data: URL, for showing it. */
  url: string;
  width: number;
  height: number;
  /** Its size before it was scaled down. */
  originalWidth: number;
  originalHeight: number;
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't encode the image."))), type, quality));

const toDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error("Couldn't read the image."));
    r.readAsDataURL(blob);
  });

export async function prepareImage(file: Blob): Promise<PreparedImage> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("This image can't be read. Use a PNG, JPEG, GIF or WebP image.");
  }
  const { width, height } = bitmap;
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(bitmap, 0, 0, w, h);
  let blob = await toBlob(canvas, "image/png");
  if (blob.size > MAX_BYTES) {
    // JPEG has no transparency: put the image on white.
    ctx.globalCompositeOperation = "destination-over";
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, w, h);
    blob = await toBlob(canvas, "image/jpeg", 0.9);
  }
  bitmap.close();
  const url = await toDataUrl(blob);
  return {
    mediaType: blob.type === "image/jpeg" ? "image/jpeg" : "image/png",
    data: url.slice(url.indexOf(",") + 1),
    url,
    width: w,
    height: h,
    originalWidth: width,
    originalHeight: height,
  };
}

/** The first image among pasted or dropped items, if any. */
export function imageIn(data: DataTransfer | null): File | null {
  if (!data) return null;
  for (const f of Array.from(data.files)) if (f.type.startsWith("image/")) return f;
  for (const item of Array.from(data.items)) {
    if (item.kind === "file" && item.type.startsWith("image/")) return item.getAsFile();
  }
  return null;
}
