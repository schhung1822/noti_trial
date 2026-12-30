// Tìm ảnh có giấy phép dùng tự do để chèn vào bài. Server-only.
//  - Pexels (ưu tiên, cần PEXELS_API_KEY - miễn phí): ảnh đẹp, dùng thương mại được.
//  - Openverse (dự phòng, không cần key): CHỈ lấy CC0 / Public Domain để khỏi phải ghi công.
//    Tài khoản ẩn danh bị giới hạn rất thấp (vài chục lượt/ngày trở xuống) nên chỉ để chữa cháy.
import { env } from '../env';
import { safeFetch } from '../security/safe-fetch';

export type StockOrientation = 'landscape' | 'portrait' | 'square';

export interface StockImage {
  url: string; // bản đủ lớn để đưa lên web
  previewUrl: string;
  width: number;
  height: number;
  alt: string; // mô tả do nguồn ảnh cung cấp
  author: string;
  license: string;
  sourceUrl: string; // trang gốc của ảnh
}

export interface StockSearchResult {
  provider: 'pexels' | 'openverse';
  images: StockImage[];
}

interface SearchOpts {
  query: string;
  count: number;
  orientation: StockOrientation;
}

export async function searchStockImages(opts: SearchOpts): Promise<StockSearchResult> {
  return env.pexelsKey ? searchPexels(opts, env.pexelsKey) : searchOpenverse(opts);
}

async function searchPexels(opts: SearchOpts, key: string): Promise<StockSearchResult> {
  const params = new URLSearchParams({
    query: opts.query,
    per_page: String(opts.count),
    orientation: opts.orientation,
  });
  const res = await safeFetch(`https://api.pexels.com/v1/search?${params}`, {
    headers: { Authorization: key },
  });
  if (!res.ok) {
    throw new Error(
      res.status === 401
        ? 'Pexels từ chối API key. Kiểm tra biến PEXELS_API_KEY.'
        : `Tìm ảnh Pexels lỗi (HTTP ${res.status}).`,
    );
  }
  const data = (await res.json()) as {
    photos?: Array<{
      width: number;
      height: number;
      url: string;
      alt?: string;
      photographer?: string;
      src: { large2x?: string; large?: string; original: string; medium?: string };
    }>;
  };
  return {
    provider: 'pexels',
    images: (data.photos ?? []).map((p) => ({
      url: p.src.large2x ?? p.src.large ?? p.src.original,
      previewUrl: p.src.medium ?? p.src.large ?? p.src.original,
      width: p.width,
      height: p.height,
      alt: p.alt ?? '',
      author: p.photographer ?? '',
      license: 'Pexels License',
      sourceUrl: p.url,
    })),
  };
}

const OPENVERSE_RATIO: Record<StockOrientation, string> = {
  landscape: 'wide',
  portrait: 'tall',
  square: 'square',
};

async function searchOpenverse(opts: SearchOpts): Promise<StockSearchResult> {
  const params = new URLSearchParams({
    q: opts.query,
    page_size: String(opts.count),
    license: 'cc0,pdm',
    mature: 'false',
    aspect_ratio: OPENVERSE_RATIO[opts.orientation],
  });
  const res = await safeFetch(`https://api.openverse.org/v1/images/?${params}`);
  if (!res.ok) {
    throw new Error(
      res.status === 429
        ? 'Đã hết lượt tìm ảnh miễn phí của Openverse. Đặt PEXELS_API_KEY trên máy chủ, hoặc dùng generate_image.'
        : `Tìm ảnh Openverse lỗi (HTTP ${res.status}).`,
    );
  }
  const data = (await res.json()) as {
    results?: Array<{
      url: string;
      thumbnail?: string;
      width?: number;
      height?: number;
      title?: string;
      creator?: string;
      license?: string;
      foreign_landing_url?: string;
    }>;
  };
  return {
    provider: 'openverse',
    images: (data.results ?? []).map((r) => ({
      url: r.url,
      previewUrl: r.thumbnail ?? r.url,
      width: r.width ?? 0,
      height: r.height ?? 0,
      alt: r.title ?? '',
      author: r.creator ?? '',
      license: r.license === 'cc0' ? 'CC0' : 'Public Domain',
      sourceUrl: r.foreign_landing_url ?? r.url,
    })),
  };
}
