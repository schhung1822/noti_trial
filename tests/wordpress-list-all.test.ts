// CANH GÁC giới hạn phân trang của WordPress `listPosts({ all: true })`.
//
// Bối cảnh (bug 07-2026 làm /audit treo): vòng lặp quét tới 50 trang × 100 bài, mỗi trang chờ tới
// WP_READ_TIMEOUT = 60s → tối đa ~50 phút cho MỘT request. Trang audit chỉ cần 500 bài đầu nhưng
// không có cách nào bảo adapter dừng sớm. `maxItems` sinh ra để chặn đúng chỗ đó.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/security/safe-fetch', () => ({
  safeFetch: vi.fn(),
  safeFetchBuffer: vi.fn(),
}));
import { safeFetch } from '../src/lib/security/safe-fetch';
import { WordPressAdapter } from '../src/lib/cms/wordpress';

const mockFetch = safeFetch as unknown as ReturnType<typeof vi.fn>;

const cfg = {
  baseUrl: 'https://site.example',
  locale: 'vi',
  pathStrategy: 'subdir' as const,
  credentials: { username: 'u', appPassword: 'p' },
};

const qs = (url: string, key: string, dflt: number): number => {
  const m = new RegExp(`[?&]${key}=(\\d+)`).exec(url);
  return m ? Number(m[1]) : dflt;
};

const wpOk = (batch: unknown[]) =>
  Promise.resolve({
    ok: true,
    status: 200,
    json: async () => batch,
    headers: new Headers(),
  } as unknown as Response);

const post = (n: number) => ({
  id: n,
  slug: `bai-${n}`,
  title: { rendered: 'Bài' },
  content: { rendered: '<p>x</p>' },
  status: 'publish',
});

// Giả lập một site có RẤT nhiều bài: mọi trang đều trả đầy, không bao giờ tự hết.
function endlessSite() {
  mockFetch.mockImplementation((url: string) => {
    const per = qs(url, 'per_page', 100);
    const page = qs(url, 'page', 1);
    return wpOk(Array.from({ length: per }, (_, i) => post((page - 1) * per + i + 1)));
  });
}

const pagesRequested = () => mockFetch.mock.calls.length;

beforeEach(() => mockFetch.mockReset());

describe('WordPressAdapter.listPosts({ all: true })', () => {
  it('có maxItems → DỪNG sớm, không quét hết 50 trang', async () => {
    endlessSite();
    const posts = await new WordPressAdapter(cfg).listPosts({ all: true, maxItems: 500 });
    expect(posts).toHaveLength(500);
    expect(pagesRequested()).toBe(5); // 500 / per_page 100
  });

  it('maxItems nhỏ hơn 1 trang → chỉ gọi ĐÚNG 1 lượt', async () => {
    endlessSite();
    const posts = await new WordPressAdapter(cfg).listPosts({ all: true, maxItems: 20 });
    expect(posts).toHaveLength(20);
    expect(pagesRequested()).toBe(1);
  });

  it('không có maxItems → giữ nguyên hành vi cũ (chặn cứng 50 trang)', async () => {
    endlessSite();
    const posts = await new WordPressAdapter(cfg).listPosts({ all: true });
    expect(posts).toHaveLength(5000);
    expect(pagesRequested()).toBe(50);
  });

  it('site hết bài sớm → dừng ngay, không gọi thừa', async () => {
    mockFetch.mockImplementation((url: string) =>
      wpOk(qs(url, 'page', 1) === 1 ? [post(1)] : []),
    );
    const posts = await new WordPressAdapter(cfg).listPosts({ all: true, maxItems: 500 });
    expect(posts).toHaveLength(1);
    expect(pagesRequested()).toBe(1); // batch < per_page → hết bài
  });

  it('WP trả 400 (vượt số trang) → coi là hết, không ném lỗi', async () => {
    mockFetch.mockImplementation((url: string) => {
      if (qs(url, 'page', 1) > 1) {
        return Promise.resolve({
          ok: false,
          status: 400,
          headers: new Headers(),
        } as unknown as Response);
      }
      return wpOk(Array.from({ length: 100 }, (_, i) => post(i + 1)));
    });
    const posts = await new WordPressAdapter(cfg).listPosts({ all: true, maxItems: 500 });
    expect(posts).toHaveLength(100);
  });
});
