// Đưa 1 ảnh (URL ngoài hoặc ảnh đã có trong thư viện) thành ảnh CỦA BIZ ở /generated/...
// để lúc đăng bài app tự upload lên CMS, không hotlink site người khác. Server-only.
import sharp from 'sharp';
import { saveGeneratedImage } from '../ai/image-store';
import { env } from '../env';
import { safeFetchBuffer } from '../security/safe-fetch';
import { listImages } from '../store/image-library';

const MAX_BYTES = 15 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 30_000;
// KHÔNG nhận SVG: file phục vụ từ chính domain app, SVG có thể chứa script.
const RASTER = new Set(['jpeg', 'png', 'webp', 'gif', 'heif']); // heif = avif

export async function importArticleImage(
  url: string,
  opts: { hint: string; kind: 'cover' | 'inline' },
): Promise<string> {
  const local = localPath(url);
  if (local) {
    // Chỉ ảnh trong thư viện của biz hiện tại.
    const owned = (await listImages()).some((i) => i.url === local);
    if (!owned) throw new Error(`Ảnh ${local} không có trong thư viện ảnh của biz này.`);
    return local;
  }
  if (!/^https?:\/\//i.test(url)) throw new Error(`URL ảnh không hợp lệ: ${url}`);

  const { buffer } = await safeFetchBuffer(url, { timeoutMs: DOWNLOAD_TIMEOUT_MS }, MAX_BYTES);
  return saveImageBuffer(buffer, { ...opts, source: url });
}

// Lưu ảnh (bytes) vào thư viện của biz. Chỉ nhận ảnh raster; `source` chỉ để ghi vào thông báo lỗi.
export async function saveImageBuffer(
  buffer: Buffer,
  opts: { hint: string; kind: 'cover' | 'inline'; source: string },
): Promise<string> {
  const meta = await sharp(buffer)
    .metadata()
    .catch(() => null);
  if (!meta?.format || !RASTER.has(meta.format)) {
    throw new Error(`Không phải ảnh được hỗ trợ (JPEG, PNG, WebP, GIF, AVIF): ${opts.source}`);
  }
  // Ảnh bìa lưu JPEG (mạng xã hội render chắc chắn), ảnh trong bài lưu WebP cho nhẹ.
  return saveGeneratedImage(buffer.toString('base64'), opts.hint, {
    format: opts.kind === 'cover' ? 'jpeg' : 'webp',
    kind: 'upload',
  });
}

// "/generated/x" hoặc "{APP_URL}/generated/x" → "/generated/x"; còn lại → null.
function localPath(url: string): string | null {
  const rest = env.appUrl && url.startsWith(env.appUrl) ? url.slice(env.appUrl.length) : url;
  return /^\/generated\/[A-Za-z0-9_.-]+$/.test(rest) ? rest : null;
}
