// Luồng ảnh + đăng bài qua MCP: client MCP thật, adapter CMS thật, CHỈ giả lập tầng HTTP.
// Không gọi ra mạng, không đụng site thật.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runWithBiz } from '@/lib/biz/context';
import { env } from '@/lib/env';
import { createMcpServer } from '@/lib/mcp/server';
import { SafeFetchNetworkError, safeFetch, safeFetchBuffer } from '@/lib/security/safe-fetch';
import { saveArticleConfig } from '@/lib/store/article-config';
import { getArticle, upsertArticle } from '@/lib/store/articles';
import { createConnection } from '@/lib/store/connections';

vi.mock('@/lib/security/safe-fetch', async (orig) => ({
  ...(await orig<typeof import('@/lib/security/safe-fetch')>()),
  safeFetch: vi.fn(),
  safeFetchBuffer: vi.fn(),
}));
vi.mock('@/lib/oauth/authorize', () => ({ bizEligibility: async () => 'ok' }));
// Không bao giờ gọi AI thật: coi như hệ thống chưa có key tạo ảnh.
vi.mock('@/lib/ai/images', async (orig) => ({
  ...(await orig<typeof import('@/lib/ai/images')>()),
  imageProviderAvailable: async () => false,
  generateImageB64: async () => {
    throw new Error('không được gọi AI trong test');
  },
}));

const BIZ = 'biz_mcppublishtest';
const ctx = { userId: 'u_test', bizId: BIZ };
const APP = 'https://app.example.test';
const generated: string[] = [];

// ─── Website giả ───
const writes: Array<{ method: string; url: string; body: Record<string, unknown> }> = [];
let stored: Record<string, unknown> = {};
let failNextWrite = false; // giả lập máy chủ không ra được mạng ở lần ghi kế tiếp

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

vi.mocked(safeFetch).mockImplementation(async (url, init) => {
  const method = init?.method ?? 'GET';
  if (url.startsWith('https://api.pexels.com/')) {
    return json({
      photos: [{ width: 1600, height: 900, url: 'https://pexels.test/p/1', alt: 'coffee', photographer: 'A', src: { original: 'https://img.test/1.jpg' } }],
    });
  }
  if (method === 'GET') {
    return /\/api\/news\/\d+$/.test(url) ? json({ data: stored }) : json({ data: [], total: 0 });
  }
  if (failNextWrite) {
    failNextWrite = false;
    throw new SafeFetchNetworkError('Máy chủ không kết nối được tới site.test: ENETUNREACH 2001:db8::1:443', true);
  }
  const body = JSON.parse(String(init?.body));
  writes.push({ method, url, body });
  stored = {
    ...stored,
    id: 7,
    title: body.title,
    slug: body.slug || 'ca-phe',
    status: body.status,
    url: 'https://site.test/news/ca-phe-7',
    content: 'Nội dung cũ trên site',
  };
  return json({ data: stored }, method === 'POST' ? 201 : 200);
});

async function png(): Promise<Buffer> {
  return sharp({ create: { width: 32, height: 18, channels: 3, background: '#336699' } }).png().toBuffer();
}

type ToolOut = { isError?: boolean; structuredContent?: Record<string, any>; content: { type: string; text?: string }[] }; // payload tool tùy ý

let client: Client;
let connectionId = '';
let articleId = '';

const call = async (name: string, args: Record<string, unknown>) =>
  (await client.callTool({ name, arguments: args })) as ToolOut;
const errorText = (r: ToolOut) => (r.isError ? (r.content[0]?.text ?? '') : '');
const track = async () => {
  const a = await runWithBiz(ctx, () => getArticle(articleId));
  generated.push(...(a?.markdown.match(/\/generated\/[\w.-]+/g) ?? []), ...(a?.coverImageUrl ? [a.coverImageUrl] : []));
  return a!;
};

beforeAll(async () => {
  vi.mocked(safeFetchBuffer).mockImplementation(async () => ({ buffer: await png(), contentType: 'image/png' }));
  const server = createMcpServer(ctx);
  client = new Client({ name: 'test', version: '0.0.0' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(st), client.connect(ct)]);

  const conn = await runWithBiz(ctx, () =>
    createConnection({ provider: 'nextgency', label: 'Site thử', baseUrl: 'https://site.test', locale: 'vi', credentials: { apiKey: 'k' } }),
  );
  connectionId = conn.id;
  const created = await call('create_draft_article', {
    title: 'Cà phê phin',
    locale: 'vi',
    slug: 'ca-phe',
    metaDescription: 'Cách pha.',
    markdown: '# Cà phê phin\n\nMở bài.\n\n## Pha\n\nĐoạn pha.\n\n## Hạt\n\nĐoạn hạt.',
  });
  articleId = created.structuredContent!.article.id;
});

afterAll(async () => {
  await fs.rm(path.join(process.cwd(), '.data', 'biz', BIZ), { recursive: true, force: true });
  for (const u of new Set(generated)) await fs.rm(path.join(process.cwd(), 'public', u), { force: true });
  env.appUrl = undefined;
  env.pexelsKey = undefined;
});

const args = () => ({ articleId, connectionId });

describe('quyền ghi mặc định TẮT', () => {
  it('chèn ảnh, tạo ảnh, xem trước, đăng đều bị từ chối', async () => {
    for (const [name, a] of [
      ['set_article_images', { id: articleId, cover: { url: 'https://img.test/c.png', alt: 'bìa' } }],
      ['generate_image', { purpose: 'cover', description: 'ly cà phê' }],
      ['upload_image', { purpose: 'cover', data: 'iVBORw0KGgoAAAANSUhEUg==' }],
      ['preview_publish', args()],
      ['publish_article', { ...args(), confirmToken: 'x' }],
    ] as const) {
      expect(errorText(await call(name, a)), name).toContain('chưa cho phép');
    }
    expect(writes).toHaveLength(0);
    expect(safeFetchBuffer).not.toHaveBeenCalled();
  });
});

describe('sau khi biz bật quyền', () => {
  beforeAll(async () => {
    await runWithBiz(ctx, () => saveArticleConfig({ mcpActions: true }));
  });

  it('search_images trả ảnh từ Pexels', async () => {
    env.pexelsKey = 'test-key';
    const r = await call('search_images', { query: 'coffee' });
    expect(r.structuredContent).toMatchObject({ provider: 'pexels', count: 1 });
    expect(r.structuredContent!.images[0].url).toBe('https://img.test/1.jpg');
  });

  it('set_article_images tải ảnh về thư viện, đặt bìa và chèn đúng mục', async () => {
    const r = await call('set_article_images', {
      id: articleId,
      cover: { url: 'https://img.test/cover.png', alt: 'bìa' },
      images: [{ url: 'https://img.test/inline.png', alt: 'hạt cà phê', afterHeading: 'Hạt' }],
    });
    expect(errorText(r)).toBe('');
    const a = await track();
    expect(a.coverImageUrl).toMatch(/^\/generated\/.+\.jpg$/);
    expect(a.markdown).toMatch(/Đoạn hạt\.\n\n!\[hạt cà phê\]\(\/generated\/.+\.webp\)/);
  });

  it('từ chối SVG và ảnh không thuộc thư viện của biz', async () => {
    vi.mocked(safeFetchBuffer).mockResolvedValueOnce({
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'),
      contentType: 'image/svg+xml',
    });
    const svg = await call('set_article_images', { id: articleId, cover: { url: 'https://img.test/x.svg', alt: 'x' } });
    expect(errorText(svg)).toContain('Không phải ảnh được hỗ trợ');
    const foreign = await call('set_article_images', { id: articleId, cover: { url: '/generated/cua-biz-khac.webp', alt: 'x' } });
    expect(errorText(foreign)).toContain('không có trong thư viện');
  });

  it('generate_image bị chặn khi biz không cho dùng key AI của hệ thống (mặc định)', async () => {
    const r = await call('generate_image', { purpose: 'cover', description: 'ly cà phê' });
    expect(errorText(r)).toContain('key AI của hệ thống');
    // Bật lên thì qua được bước chặn, tới bước kiểm tra key (test không có key nào).
    await runWithBiz(ctx, () => saveArticleConfig({ mcpSystemAi: true }));
    try {
      expect(errorText(await call('generate_image', { purpose: 'cover', description: 'ly cà phê' }))).toContain(
        'Chưa có API key tạo ảnh',
      );
    } finally {
      await runWithBiz(ctx, () => saveArticleConfig({ mcpSystemAi: false }));
    }
  });

  it('upload_image lưu ảnh trợ lý gửi lên vào thư viện, dùng được làm ảnh bìa', async () => {
    const dataUrl = `data:image/png;base64,${(await png()).toString('base64')}`;
    const up = await call('upload_image', { purpose: 'cover', data: dataUrl, name: 'Bìa cà phê' });
    expect(errorText(up)).toBe('');
    const url = up.structuredContent!.url as string;
    generated.push(url);
    expect(url).toMatch(/^\/generated\/.+\.jpg$/);
    const set = await call('set_article_images', { id: articleId, cover: { url, alt: 'bìa' } });
    expect(errorText(set)).toBe('');
    expect((await track()).coverImageUrl).toBe(url);

    const notImage = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');
    expect(errorText(await call('upload_image', { purpose: 'inline', data: notImage }))).toContain(
      'Không phải ảnh được hỗ trợ',
    );
    expect(errorText(await call('upload_image', { purpose: 'inline', data: 'không phải base64!!' }))).toContain(
      'base64',
    );
  });

  it('APP_URL chưa công khai → chặn đăng ảnh vỡ lên Nextgency', async () => {
    env.appUrl = undefined;
    const r = await call('preview_publish', args());
    expect(r.structuredContent!.blockers[0]).toContain('APP_URL');
    expect(r.structuredContent!.confirmToken).toBeNull();
  });

  it('lỗi kết nối khi tạo bài → báo rõ nguyên nhân và bài CHƯA được tạo', async () => {
    env.appUrl = APP;
    const preview = await call('preview_publish', args());
    failNextWrite = true;
    const r = await call('publish_article', { ...args(), confirmToken: preview.structuredContent!.confirmToken });
    expect(errorText(r)).toContain('ENETUNREACH');
    expect(errorText(r)).toContain('CHƯA được tạo');
    expect(writes).toHaveLength(0);
    expect((await track()).status).not.toBe('published');
  });

  it('đăng chỉ chạy với đúng confirmToken, gửi ảnh bìa và ảnh trong bài', async () => {
    env.appUrl = APP;
    const preview = await call('preview_publish', args());
    const token = preview.structuredContent!.confirmToken as string;
    expect(preview.structuredContent!.preview.action).toBe('Tạo bài mới');
    expect(writes).toHaveLength(0);

    expect(errorText(await call('publish_article', { ...args(), confirmToken: 'sai' }))).toContain('confirmToken');
    // Token của bản "publish" không dùng được cho lệnh khác tham số.
    expect(errorText(await call('publish_article', { ...args(), status: 'draft', confirmToken: token }))).toContain('confirmToken');
    expect(writes).toHaveLength(0);

    const done = await call('publish_article', { ...args(), confirmToken: token });
    expect(done.structuredContent).toMatchObject({ published: true, postId: '7', imagesNotUploaded: 0 });
    expect(writes).toHaveLength(1);
    const { body } = writes[0];
    expect(body.thumbnailUpload).toMatchObject({ contentType: 'image/jpeg' });
    expect(body.thumbnail).toBeUndefined();
    expect(body.contentHtml).toContain(`<img src="${APP}/generated/`);
    expect(body.contentHtml).not.toContain('<h1>');
    const a = await track();
    expect(a).toMatchObject({ status: 'published', cmsPostId: '7', connectionId });

    // Gọi lại cùng token (client retry) → không tạo bài thứ hai.
    expect(errorText(await call('publish_article', { ...args(), confirmToken: token }))).toContain('confirmToken');
    expect(writes).toHaveLength(1);
  });

  it('lần sau là CẬP NHẬT có khác biệt; bài đổi sau khi xem trước thì token hết hiệu lực', async () => {
    const preview = await call('preview_publish', args());
    expect(preview.structuredContent!.preview.action).toContain('#7');
    expect(preview.structuredContent!.preview.changes.removed).toContain('Nội dung cũ trên site');
    const token = preview.structuredContent!.confirmToken as string;

    const a = await track();
    await runWithBiz(ctx, () => upsertArticle({ id: a.id, title: a.title, locale: a.locale, markdown: a.markdown + '\n\nThêm.' }));
    expect(errorText(await call('publish_article', { ...args(), confirmToken: token }))).toContain('confirmToken');
    expect(writes).toHaveLength(1);

    const again = await call('preview_publish', args());
    const done = await call('publish_article', { ...args(), confirmToken: again.structuredContent!.confirmToken });
    expect(errorText(done)).toBe('');
    expect(writes[1].method).toBe('PATCH');
  });
});
