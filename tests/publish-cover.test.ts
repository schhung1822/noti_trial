// Ảnh bìa khi đăng lên WordPress: phải thành ảnh đại diện (featured_media), kể cả khi ảnh bìa là URL
// ngoài; không đặt được thì báo coverNotFeatured. Chỉ giả lập tầng HTTP, không gọi site thật.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runWithBiz } from '@/lib/biz/context';
import { env } from '@/lib/env';
import { runPublish } from '@/lib/publish/run';
import { safeFetch, safeFetchBuffer } from '@/lib/security/safe-fetch';
import { createConnection } from '@/lib/store/connections';

vi.mock('@/lib/security/safe-fetch', async (orig) => ({
  ...(await orig<typeof import('@/lib/security/safe-fetch')>()),
  safeFetch: vi.fn(),
  safeFetchBuffer: vi.fn(),
}));

const ctx = { userId: 'u_t', bizId: 'biz_publishcovertest' };
const FILE = '/generated/zz-publish-cover-test.jpg';
const posts: Array<Record<string, unknown>> = [];
const media: string[] = [];
let mediaStatus = 201;

vi.mocked(safeFetch).mockImplementation(async (url, init) => {
  if (url.endsWith('/media')) {
    media.push(String((init?.headers as Record<string, string>)['Content-Disposition']));
    return new Response(JSON.stringify({ id: 55, source_url: 'https://wp.test/up/c.jpg' }), { status: mediaStatus });
  }
  posts.push(JSON.parse(String(init?.body)));
  return new Response(JSON.stringify({ id: 9, slug: 's', status: 'draft', link: 'https://wp.test/s' }), { status: 201 });
});

let jpg: Buffer;
let connectionId = '';

beforeAll(async () => {
  jpg = await sharp({ create: { width: 40, height: 20, channels: 3, background: '#888' } }).jpeg().toBuffer();
  await fs.writeFile(path.join(process.cwd(), 'public', FILE), jpg);
  const conn = await runWithBiz(ctx, () =>
    createConnection({ provider: 'wordpress', label: 'WP', baseUrl: 'https://wp.test', locale: 'vi', credentials: { username: 'u', appPassword: 'p' } }),
  );
  connectionId = conn.id;
});

afterAll(async () => {
  await fs.rm(path.join(process.cwd(), 'public', FILE), { force: true });
  await fs.rm(path.join(process.cwd(), '.data', 'biz', ctx.bizId), { recursive: true, force: true });
  env.appUrl = undefined;
});

beforeEach(() => {
  posts.length = 0;
  media.length = 0;
  mediaStatus = 201;
  env.appUrl = undefined;
  vi.mocked(safeFetchBuffer).mockResolvedValue({ buffer: jpg, contentType: 'image/jpeg' });
});

const publish = (coverImageUrl: string) =>
  runWithBiz(ctx, () =>
    runPublish({ connectionId, article: { title: 'T', slug: 's', contentHtml: '<p>Body</p>', status: 'draft', coverImageUrl } }),
  );

describe('ảnh bìa trên WordPress', () => {
  it('ảnh của app → tải lên Media, đặt làm ảnh đại diện', async () => {
    const r = await publish(FILE);
    expect(posts[0].featured_media).toBe(55);
    expect(String(posts[0].content)).not.toMatch(/^<img/);
    expect(r.coverNotFeatured).toBe(false);
  });

  it('ảnh bìa là URL ngoài → tải về, đưa lên Media, đặt làm ảnh đại diện', async () => {
    const r = await publish('https://cdn.test/anh-bia.jpg?w=1200');
    expect(media[0]).toContain('filename="anh-bia.jpg"');
    expect(posts[0].featured_media).toBe(55);
    expect(r.coverNotFeatured).toBe(false);
  });

  it('URL ngoài không phải ảnh → không tải lên, báo coverNotFeatured', async () => {
    vi.mocked(safeFetchBuffer).mockResolvedValue({ buffer: Buffer.from('<html></html>'), contentType: 'text/html' });
    const r = await publish('https://cdn.test/trang.html');
    expect(media).toHaveLength(0);
    expect(posts[0].featured_media).toBeUndefined();
    expect(r.coverNotFeatured).toBe(true);
  });

  it('WordPress từ chối tải ảnh (403) → chèn ảnh vào đầu bài và báo coverNotFeatured', async () => {
    mediaStatus = 403;
    env.appUrl = 'https://app.public.test';
    const r = await publish(FILE);
    expect(posts[0].featured_media).toBeUndefined();
    expect(String(posts[0].content)).toMatch(/^<img src="https:\/\/app\.public\.test\/generated\//);
    expect(r.coverNotFeatured).toBe(true);
  });

  it('không có ảnh bìa → không báo gì', async () => {
    const r = await runWithBiz(ctx, () =>
      runPublish({ connectionId, article: { title: 'T', slug: 's', contentHtml: '<p>Body</p>', status: 'draft' } }),
    );
    expect(r.coverNotFeatured).toBe(false);
  });
});
