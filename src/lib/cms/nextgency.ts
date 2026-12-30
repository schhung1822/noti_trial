// Adapter Nextgency News - API đăng tin tức của website nextgency.vn (dự án nextgencyvite,
// tài liệu: nextgencyvite/docs/news-api.md). baseUrl = https://nextgency.vn; credentials = { apiKey }.
// KHÁC các CMS khác:
// - Nội dung lưu dạng MARKDOWN: gửi `contentHtml` (server tự chuyển), đọc về `content` (markdown → HTML).
// - Ảnh đại diện là URL (`thumbnail`) hoặc base64 kèm bài (`thumbnailUpload`). Không có thư viện media
//   riêng → uploadMedia (ảnh trong bài) chỉ nhận URL công khai.
// - Chuyên mục/tag là TÊN (không có ID) → listCategories/listTags trả id = tên.
// - Trạng thái chỉ có `published` | `draft` (lịch đăng do worker của app xử lý).
// - Mỗi lần ghi = 1 commit GitHub + Vercel build lại → bài hiện trên web sau ~1-2 phút.
// - API KHÔNG chống trùng → createPost lỗi mạng/timeout thì tra lại theo tiêu đề trước khi báo lỗi.
import { markdownToHtml } from '../content/markdown';
import { safeFetch } from '../security/safe-fetch';
import type {
  CmsAdapter,
  CmsConnectionConfig,
  CmsPost,
  CmsPostInput,
  CmsTaxonomyTerm,
  ListPostsOpts,
} from './types';

const PAGE_MAX = 100; // limit tối đa API cho phép
const WRITE_TIMEOUT_MS = 60_000; // ghi = commit GitHub, chậm hơn đọc

interface NewsItem {
  id: number;
  title?: string;
  slug?: string;
  description?: string;
  thumbnail?: string;
  date?: string;
  status?: 'published' | 'draft';
  categories?: string[];
  tags?: string[];
  url?: string;
  content?: string;
}

interface NewsList {
  data?: NewsItem[];
  total?: number;
}

// Lấy thông điệp lỗi từ body {"error": {"code", "message"}} của API.
async function readErrorMessage(res: Response): Promise<string> {
  try {
    const json = (await res.json()) as { error?: { message?: string } };
    return json.error?.message ?? '';
  } catch {
    return '';
  }
}

async function nextgencyError(res: Response, label: string): Promise<Error> {
  const detail = await readErrorMessage(res);
  if (res.status === 401) {
    return new Error('Xác thực thất bại (401). Kiểm tra lại API key (biến NEWS_API_KEY trên Vercel của website).');
  }
  if (res.status === 503) {
    return new Error(
      `Website chưa bật API đăng tin (503)${detail ? `: ${detail}` : ''}. ` +
        'Cần cấu hình NEWS_API_KEY và GitHub trên Vercel.',
    );
  }
  if (res.status === 404 && label === 'test') {
    return new Error('Không tìm thấy /api/news (404). Kiểm tra URL website, vd https://nextgency.vn.');
  }
  console.error(`[Nextgency] ${label} ${res.status}: ${detail}`);
  return new Error(`Nextgency ${label} lỗi (HTTP ${res.status})${detail ? `: ${detail}` : ''}`);
}

// Ngày YYYY-MM-DD (hoặc ISO) có nằm trong khoảng after/before không.
function inRange(date: string | undefined, after?: string, before?: string): boolean {
  if (!after && !before) return true;
  const t = date ? Date.parse(date) : NaN;
  if (Number.isNaN(t)) return false;
  if (after && t <= Date.parse(after)) return false;
  if (before && t >= Date.parse(before)) return false;
  return true;
}

// Bỏ phần không có nghĩa trên trang tĩnh markdown: JSON-LD <script>, thẻ hreflang <link>, comment.
// (Server cũng tự loại <script>, làm sạch ở đây để markdown lưu trên GitHub gọn.)
function cleanHtml(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<link\b[^>]*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();
}

export class NextgencyAdapter implements CmsAdapter {
  private base: string;
  private apiKey: string;

  constructor(config: CmsConnectionConfig) {
    const raw = (config.baseUrl || '').trim().replace(/\/+$/, '');
    this.base = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    this.apiKey = (config.credentials.apiKey || '').trim();
  }

  private headers(): HeadersInit {
    return { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' };
  }

  private url(path: string, params?: URLSearchParams): string {
    const qs = params?.toString();
    return `${this.base}/api/news${path}${qs ? `?${qs}` : ''}`;
  }

  async testConnection(): Promise<boolean> {
    const res = await safeFetch(this.url('', new URLSearchParams({ limit: '1' })), { headers: this.headers() });
    if (res.ok) return true;
    throw await nextgencyError(res, 'test');
  }

  private async fetchPage(params: URLSearchParams): Promise<NewsList> {
    const res = await safeFetch(this.url('', params), { headers: this.headers() });
    if (!res.ok) throw await nextgencyError(res, 'listPosts');
    return (await res.json()) as NewsList;
  }

  async listPosts(opts: ListPostsOpts = {}): Promise<CmsPost[]> {
    const params = new URLSearchParams();
    // Mặc định chỉ bài đã đăng; 'any' → không lọc.
    const status = opts.status ?? 'publish';
    if (status !== 'any') params.set('status', status === 'publish' ? 'published' : 'draft');
    if (opts.search) params.set('q', opts.search);

    // API không lọc theo ngày → có after/before thì quét hết rồi lọc tại chỗ.
    const scanAll = opts.all || Boolean(opts.after || opts.before);
    if (!scanAll) {
      const limit = Math.min(Math.max(opts.perPage ?? 20, 1), PAGE_MAX);
      params.set('limit', String(limit));
      params.set('offset', String(Math.max((opts.page ?? 1) - 1, 0) * limit));
      const page = await this.fetchPage(params);
      return (page.data ?? []).map((item) => this.toCmsPost(item));
    }

    const items: NewsItem[] = [];
    params.set('limit', String(PAGE_MAX));
    for (let offset = 0; ; offset += PAGE_MAX) {
      params.set('offset', String(offset));
      const page = await this.fetchPage(params);
      const data = page.data ?? [];
      items.push(...data);
      if (data.length < PAGE_MAX || items.length >= (page.total ?? 0)) break;
    }
    return items.filter((i) => inRange(i.date, opts.after, opts.before)).map((item) => this.toCmsPost(item));
  }

  async getPost(id: string): Promise<CmsPost> {
    const res = await safeFetch(this.url(`/${encodeURIComponent(id)}`), { headers: this.headers() });
    if (!res.ok) throw await nextgencyError(res, 'getPost');
    const json = (await res.json()) as { data: NewsItem };
    return this.toCmsPost(json.data);
  }

  async createPost(input: CmsPostInput): Promise<CmsPost> {
    let res: Response;
    try {
      res = await safeFetch(this.url(''), {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(this.toBody(input)),
        timeoutMs: WRITE_TIMEOUT_MS,
      });
    } catch (err) {
      // Timeout/đứt mạng: có thể server ĐÃ commit xong → tra lại trước khi báo lỗi, tránh đăng trùng.
      const existing = await this.findJustCreated(input).catch(() => null);
      if (existing) return existing;
      throw err;
    }
    if (!res.ok) throw await nextgencyError(res, 'createPost');
    const json = (await res.json()) as { data: NewsItem };
    return this.toCmsPost(json.data);
  }

  async updatePost(id: string, input: Partial<CmsPostInput>): Promise<CmsPost> {
    const res = await safeFetch(this.url(`/${encodeURIComponent(id)}`), {
      method: 'PATCH',
      headers: this.headers(),
      body: JSON.stringify(this.toBody(input)),
      timeoutMs: WRITE_TIMEOUT_MS,
    });
    if (!res.ok) throw await nextgencyError(res, 'updatePost');
    const json = (await res.json()) as { data: NewsItem };
    return this.toCmsPost(json.data);
  }

  async uploadMedia(file: { url?: string; data?: Buffer; filename: string }): Promise<{ id?: string; url: string }> {
    if (file.url) return { id: file.url, url: file.url };
    // API chỉ nhận ảnh base64 kèm bài (thumbnailUpload), không có endpoint media riêng
    // → báo lỗi để publish fallback sang URL công khai {APP_URL}/generated/... .
    throw new Error('Nextgency: không hỗ trợ tải bytes ảnh riêng lẻ (dùng URL công khai).');
  }

  async listCategories(): Promise<CmsTaxonomyTerm[]> {
    return this.collectTerms('categories');
  }

  async listTags(): Promise<CmsTaxonomyTerm[]> {
    return this.collectTerms('tags');
  }

  // Link bài dạng {base}/news/{slug}-{id} → id là số cuối.
  async findPostByUrl(url: string): Promise<string | null> {
    try {
      const m = new URL(url, this.base).pathname.match(/\/news\/(?:[^/]*-)?(\d+)\/?$/);
      return m ? m[1] : null;
    } catch {
      return null;
    }
  }

  // API không có endpoint chuyên mục/tag → gom từ toàn bộ bài (kể cả nháp). id = tên.
  private async collectTerms(field: 'categories' | 'tags'): Promise<CmsTaxonomyTerm[]> {
    const posts = await this.listPosts({ all: true, status: 'any' });
    const names = new Set<string>();
    for (const p of posts) for (const n of p[field] ?? []) if (n.trim()) names.add(n.trim());
    return [...names].sort((a, b) => a.localeCompare(b)).map((name) => ({ id: name, name }));
  }

  // Bài vừa tạo: cùng tiêu đề, cùng slug (nếu có gửi) và ngày đăng = hôm nay (giờ VN, mặc định của API).
  private async findJustCreated(input: CmsPostInput): Promise<CmsPost | null> {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());
    const page = await this.fetchPage(new URLSearchParams({ q: input.title, limit: '10' }));
    const hit = (page.data ?? []).find(
      (i) => i.title === input.title && (!input.slug || i.slug === input.slug) && i.date === today,
    );
    return hit ? this.getPost(String(hit.id)) : null;
  }

  private toBody(input: Partial<CmsPostInput>): Record<string, unknown> {
    const body: Record<string, unknown> = {};
    if (input.title !== undefined) body.title = input.title;
    if (input.slug) body.slug = input.slug;
    if (input.contentHtml !== undefined) body.contentHtml = cleanHtml(input.contentHtml);
    if (input.metaDescription !== undefined) body.description = input.metaDescription;
    // Có bytes ảnh → gửi thẳng cho website tự lưu, không phụ thuộc app còn host ảnh hay không.
    if (input.coverUpload) body.thumbnailUpload = input.coverUpload;
    else if (input.coverImageUrl) body.thumbnail = input.coverImageUrl;
    // Chỉ đặt khi truyền rõ ràng. 'scheduled' không có trên site → để nháp (worker của app tự đăng đúng giờ).
    if (input.status) body.status = input.status === 'publish' ? 'published' : 'draft';
    if (input.categories !== undefined) body.categories = input.categories;
    if (input.tags !== undefined) body.tags = input.tags;
    return body;
  }

  private toCmsPost(item: NewsItem): CmsPost {
    return {
      id: String(item.id),
      title: item.title ?? '',
      slug: item.slug ?? '',
      contentHtml: item.content ? markdownToHtml(item.content) : '',
      excerpt: item.description,
      metaDescription: item.description,
      status: item.status === 'draft' ? 'draft' : 'publish',
      url: item.url,
      date: item.date,
      tags: item.tags,
      categories: item.categories,
    };
  }
}
