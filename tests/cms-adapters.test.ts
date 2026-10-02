import { beforeEach, describe, expect, it, vi } from 'vitest';

// Mock safeFetch (adapter dùng để gọi API) — kiểm URL/header/body dựng đúng + parse phản hồi.
vi.mock('../src/lib/security/safe-fetch', () => ({ safeFetch: vi.fn(), safeFetchBuffer: vi.fn() }));
import { safeFetch } from '../src/lib/security/safe-fetch';
import { HaravanAdapter } from '../src/lib/cms/haravan';
import { SapoAdapter } from '../src/lib/cms/sapo';
import { NextgencyAdapter } from '../src/lib/cms/nextgency';

const mockFetch = safeFetch as unknown as ReturnType<typeof vi.fn>;

function ok(json: unknown) {
  return { ok: true, status: 200, json: async () => json, text: async () => JSON.stringify(json) } as unknown as Response;
}

beforeEach(() => {
  mockFetch.mockReset();
});

function lastPost(): { url: string; init: RequestInit } {
  const calls = mockFetch.mock.calls as Array<[string, RequestInit]>;
  const post = [...calls].reverse().find((c) => (c[1]?.method ?? 'GET') === 'POST');
  if (!post) throw new Error('no POST call');
  return { url: post[0], init: post[1] };
}

describe('HaravanAdapter', () => {
  const cfg = {
    baseUrl: 'https://my-shop.myharavan.com',
    locale: 'vi',
    pathStrategy: 'subdir' as const,
    credentials: { accessToken: 'tok_123' },
  };

  it('createPost: đúng host /web, Bearer, body_html/handle/published/tags', async () => {
    mockFetch.mockImplementation((url: string) => {
      if (url.includes('/blogs.json')) return Promise.resolve(ok({ blogs: [{ id: 1, handle: 'tin-tuc' }] }));
      return Promise.resolve(ok({ article: { id: 10, title: 'T', handle: 'bai-viet', body_html: '<p>x</p>', published: true, published_at: '2026-01-01T00:00:00Z', tags: 'a, b' } }));
    });
    const a = new HaravanAdapter(cfg);
    const post = await a.createPost({ title: 'T', slug: 'bai-viet', contentHtml: '<p>x</p>', status: 'publish', tags: ['a', 'b'] });

    const { url, init } = lastPost();
    expect(url).toBe('https://apis.haravan.com/web/blogs/1/articles.json');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok_123');
    const body = JSON.parse(init.body as string).article;
    expect(body.body_html).toBe('<p>x</p>');
    expect(body.handle).toBe('bai-viet');
    expect(body.published).toBe(true);
    expect(body.tags).toBe('a, b');

    expect(post.id).toBe('10');
    expect(post.slug).toBe('bai-viet');
    expect(post.status).toBe('publish');
    expect(post.url).toBe('https://my-shop.myharavan.com/blogs/tin-tuc/bai-viet');
    expect(post.tags).toEqual(['a', 'b']);
  });

  it('status draft → published=false', async () => {
    mockFetch.mockImplementation((url: string) => {
      if (url.includes('/blogs.json')) return Promise.resolve(ok({ blogs: [{ id: 1, handle: 'h' }] }));
      return Promise.resolve(ok({ article: { id: 2, title: 'T', handle: 'h2', published: false } }));
    });
    const a = new HaravanAdapter(cfg);
    await a.createPost({ title: 'T', slug: 'h2', contentHtml: 'x', status: 'draft' });
    expect(JSON.parse(lastPost().init.body as string).article.published).toBe(false);
  });

  it('testConnection ném lỗi rõ ràng khi 401', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 401, text: async () => 'no' } as unknown as Response);
    await expect(new HaravanAdapter(cfg).testConnection()).rejects.toThrow(/401/);
  });
});

describe('SapoAdapter', () => {
  const cfg = {
    baseUrl: 'my-shop.mysapo.net',
    locale: 'vi',
    pathStrategy: 'subdir' as const,
    credentials: { apiKey: 'key', apiSecret: 'secret' },
  };

  it('createPost: đúng host /admin, Basic auth, field content + published_on', async () => {
    mockFetch.mockImplementation((url: string) => {
      if (url.includes('/blogs.json')) return Promise.resolve(ok({ blogs: [{ id: 5, handle: 'blog' }] }));
      return Promise.resolve(ok({ article: { id: 20, title: 'T', alias: 'bai', content: '<p>y</p>', published_on: '2026-02-02T00:00:00Z', tags: 'x' } }));
    });
    const a = new SapoAdapter(cfg);
    const post = await a.createPost({ title: 'T', slug: 'bai', contentHtml: '<p>y</p>', status: 'publish', tags: ['x'] });

    const { url, init } = lastPost();
    expect(url).toBe('https://my-shop.mysapo.net/admin/blogs/5/articles.json');
    const expectedAuth = 'Basic ' + Buffer.from('key:secret').toString('base64');
    expect((init.headers as Record<string, string>).Authorization).toBe(expectedAuth);
    const body = JSON.parse(init.body as string).article;
    expect(body.content).toBe('<p>y</p>'); // Sapo dùng `content`, KHÔNG phải body_html
    expect(body.body_html).toBeUndefined();
    expect(typeof body.published_on).toBe('string'); // publish → ISO
    expect(body.tags).toBe('x');

    expect(post.id).toBe('20');
    expect(post.contentHtml).toBe('<p>y</p>');
    expect(post.slug).toBe('bai');
    expect(post.status).toBe('publish');
    expect(post.url).toBe('https://my-shop.mysapo.net/blogs/blog/bai');
  });

  it('status draft → published_on=null', async () => {
    mockFetch.mockImplementation((url: string) => {
      if (url.includes('/blogs.json')) return Promise.resolve(ok({ blogs: [{ id: 5 }] }));
      return Promise.resolve(ok({ article: { id: 21, title: 'T', content: 'z', published_on: null } }));
    });
    const a = new SapoAdapter(cfg);
    const post = await a.createPost({ title: 'T', slug: 'z', contentHtml: 'z', status: 'draft' });
    expect(JSON.parse(lastPost().init.body as string).article.published_on).toBeNull();
    expect(post.status).toBe('draft');
  });

  it('testConnection ném lỗi rõ ràng khi 403', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 403, text: async () => 'no' } as unknown as Response);
    await expect(new SapoAdapter(cfg).testConnection()).rejects.toThrow(/403/);
  });
});

describe('NextgencyAdapter', () => {
  const cfg = {
    baseUrl: 'nextgency.vn/',
    locale: 'vi',
    pathStrategy: 'subdir' as const,
    credentials: { apiKey: 'key_12345678901234567890' },
  };
  const item = {
    id: 16,
    title: 'T',
    slug: 'bai-viet',
    description: 'Mô tả',
    thumbnail: 'https://cdn.example.com/a.webp',
    date: '2026-10-02',
    status: 'published',
    categories: ['AI'],
    tags: ['SEO'],
    url: 'https://nextgency.vn/news/bai-viet-16',
    content: '## Mở đầu\n\nNội dung **đậm**.',
  };

  it('createPost: đúng URL, Bearer, map field + bỏ script/link/comment khỏi HTML', async () => {
    mockFetch.mockResolvedValue(ok({ data: item, commit: 'abc' }));
    const a = new NextgencyAdapter(cfg);
    const post = await a.createPost({
      title: 'T',
      slug: 'bai-viet',
      contentHtml: '<h2>A</h2><p>x</p>\n<!-- hreflang -->\n<link rel="alternate" hreflang="vi" href="u" /><script type="application/ld+json">{}</script>',
      metaDescription: 'Mô tả',
      coverImageUrl: 'https://cdn.example.com/a.webp',
      status: 'publish',
      categories: ['AI'],
      tags: ['SEO'],
    });

    const { url, init } = lastPost();
    expect(url).toBe('https://nextgency.vn/api/news');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer key_12345678901234567890');
    const body = JSON.parse(init.body as string);
    expect(body).toEqual({
      title: 'T',
      slug: 'bai-viet',
      contentHtml: '<h2>A</h2><p>x</p>',
      description: 'Mô tả',
      thumbnail: 'https://cdn.example.com/a.webp',
      status: 'published',
      categories: ['AI'],
      tags: ['SEO'],
    });

    expect(post.id).toBe('16');
    expect(post.status).toBe('publish');
    expect(post.url).toBe('https://nextgency.vn/news/bai-viet-16');
    expect(post.contentHtml).toContain('<h2>Mở đầu</h2>');
    expect(post.contentHtml).toContain('<strong>đậm</strong>');
  });

  it('updatePost: PATCH /api/news/{id}, chỉ gửi trường có mặt, draft → "draft"', async () => {
    mockFetch.mockResolvedValue(ok({ data: { ...item, status: 'draft' } }));
    const post = await new NextgencyAdapter(cfg).updatePost('16', { title: 'Mới', status: 'draft' });
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://nextgency.vn/api/news/16');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body as string)).toEqual({ title: 'Mới', status: 'draft' });
    expect(post.status).toBe('draft');
  });

  it('listPosts: tham số limit/offset/status/q', async () => {
    mockFetch.mockResolvedValue(ok({ data: [{ ...item, content: undefined }], total: 1 }));
    const posts = await new NextgencyAdapter(cfg).listPosts({ perPage: 10, page: 2, search: 'ai' });
    const url = new URL((mockFetch.mock.calls[0] as [string])[0]);
    expect(url.pathname).toBe('/api/news');
    expect(url.searchParams.get('status')).toBe('published');
    expect(url.searchParams.get('q')).toBe('ai');
    expect(url.searchParams.get('limit')).toBe('10');
    expect(url.searchParams.get('offset')).toBe('10');
    expect(posts[0].contentHtml).toBe('');
  });

  it('listPosts all: phân trang tới hết + lọc theo ngày', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({ ...item, id: i + 1, date: '2026-01-01' }));
    const page2 = [{ ...item, id: 101, date: '2026-09-01' }];
    mockFetch
      .mockResolvedValueOnce(ok({ data: page1, total: 101 }))
      .mockResolvedValueOnce(ok({ data: page2, total: 101 }));
    const posts = await new NextgencyAdapter(cfg).listPosts({ after: '2026-06-01', status: 'any' });
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(new URL((mockFetch.mock.calls[1] as [string])[0]).searchParams.get('offset')).toBe('100');
    expect(new URL((mockFetch.mock.calls[0] as [string])[0]).searchParams.has('status')).toBe(false);
    expect(posts.map((p) => p.id)).toEqual(['101']);
  });

  it('createPost timeout nhưng server đã tạo bài → trả bài đó, không ném lỗi', async () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());
    mockFetch
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(ok({ data: [{ ...item, date: today }], total: 1 }))
      .mockResolvedValueOnce(ok({ data: { ...item, date: today } }));
    const post = await new NextgencyAdapter(cfg).createPost({ title: 'T', slug: 'bai-viet', contentHtml: '<p>x</p>' });
    expect(post.id).toBe('16');
  });

  it('createPost timeout và không thấy bài → ném lỗi gốc', async () => {
    mockFetch
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(ok({ data: [{ ...item, date: '2020-01-01' }], total: 1 }));
    await expect(
      new NextgencyAdapter(cfg).createPost({ title: 'T', slug: 'bai-viet', contentHtml: '<p>x</p>' }),
    ).rejects.toThrow(/timeout/);
  });

  it('findPostByUrl: lấy id cuối của /news/{slug}-{id}', async () => {
    const a = new NextgencyAdapter(cfg);
    expect(await a.findPostByUrl('https://nextgency.vn/news/5-xu-huong-ai-2026-16')).toBe('16');
    expect(await a.findPostByUrl('https://nextgency.vn/about')).toBeNull();
  });

  it('listCategories: gom tên chuyên mục từ mọi bài, id = tên', async () => {
    mockFetch.mockResolvedValue(
      ok({ data: [{ ...item, categories: ['Marketing', 'AI'] }, { ...item, id: 2, categories: ['AI'] }], total: 2 }),
    );
    expect(await new NextgencyAdapter(cfg).listCategories()).toEqual([
      { id: 'AI', name: 'AI' },
      { id: 'Marketing', name: 'Marketing' },
    ]);
  });

  it('testConnection: 401 và 503 báo lỗi rõ ràng', async () => {
    const fail = (status: number) =>
      ({ ok: false, status, json: async () => ({ error: { message: 'm' } }) }) as unknown as Response;
    mockFetch.mockResolvedValueOnce(fail(401));
    await expect(new NextgencyAdapter(cfg).testConnection()).rejects.toThrow(/401.*API key/);
    mockFetch.mockResolvedValueOnce(fail(503));
    await expect(new NextgencyAdapter(cfg).testConnection()).rejects.toThrow(/503.*NEWS_API_KEY/);
  });
});
