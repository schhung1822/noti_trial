// MCP server: danh sách tool, chấm điểm khớp app, tạo nháp, và CÔ LẬP TENANT (token biz A không thấy
// dữ liệu biz B). Chạy qua client MCP thật nối bằng InMemoryTransport.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, describe, expect, it } from 'vitest';
import { createMcpServer } from '@/lib/mcp/server';
import { scoreSeo } from '@/lib/seo/score';
import { buildScoreInput } from '@/lib/scoring/types';

const BIZ_A = 'biz_mcptestA';
const BIZ_B = 'biz_mcptestB';
const DATA = path.join(process.cwd(), '.data', 'biz');

async function connect(bizId: string) {
  const server = createMcpServer({ userId: `u_${bizId}`, bizId });
  const client = new Client({ name: 'test', version: '0.0.0' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(st), client.connect(ct)]);
  return client;
}

type ToolOut = { isError?: boolean; structuredContent?: Record<string, unknown>; content: { type: string; text?: string }[] };
async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  return (await client.callTool({ name, arguments: args })) as ToolOut;
}

const MD = `Cà phê phin là cách pha truyền thống của Việt Nam.

## Cà phê phin là gì?

Cà phê phin dùng một chiếc phin nhôm nhỏ đặt trên ly. [Xem thêm](/huong-dan)

## FAQ

### Pha cà phê phin mất bao lâu?

Khoảng 4-5 phút.`;

afterAll(async () => {
  await fs.rm(path.join(DATA, BIZ_A), { recursive: true, force: true });
  await fs.rm(path.join(DATA, BIZ_B), { recursive: true, force: true });
});

describe('MCP server', () => {
  it('liệt kê đủ tool, không có tool sửa chữ/xóa bài', async () => {
    const client = await connect(BIZ_A);
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(
      [
        'create_draft_article',
        'generate_image',
        'preview_publish',
        'publish_article',
        'search_images',
        'set_article_images',
        'upload_image',
        'get_article',
        'get_content_plan',
        'get_keyword_set',
        'list_articles',
        'list_connections',
        'list_content_plans',
        'list_keyword_sets',
        'score_article',
        'score_content',
      ].sort(),
    );
    expect(names.some((n) => /update|delete|edit/.test(n))).toBe(false);
  });

  it('score_content cho điểm khớp với bộ chấm của app', async () => {
    const client = await connect(BIZ_A);
    const args = { title: 'Cà phê phin là gì', markdown: MD, locale: 'vi', targetKeyword: 'cà phê phin' };
    const r = await call(client, 'score_content', args);
    expect(r.isError).toBeFalsy();
    const out = r.structuredContent as { seo: { score: number }; aeo: { score: number }; geo: { score: number } };
    expect(out.seo.score).toBe(scoreSeo(buildScoreInput(args)).score);
    for (const s of [out.seo, out.aeo, out.geo]) {
      expect(s.score).toBeGreaterThanOrEqual(0);
      expect(s.score).toBeLessThanOrEqual(100);
    }
  });

  it('từ chối locale không hỗ trợ', async () => {
    const client = await connect(BIZ_A);
    const r = await call(client, 'score_content', { title: 'x', markdown: 'y', locale: 'xx' });
    expect(r.isError).toBe(true);
  });

  it('create_draft_article lưu nháp có điểm; biz khác không thấy được', async () => {
    const a = await connect(BIZ_A);
    const b = await connect(BIZ_B);

    const created = await call(a, 'create_draft_article', {
      title: 'Cà phê phin là gì',
      locale: 'vi',
      markdown: MD,
      targetKeyword: 'cà phê phin',
    });
    expect(created.isError).toBeFalsy();
    const art = (created.structuredContent as { article: { id: string; status: string; seoScore: number } }).article;
    expect(art.status).toBe('draft');
    expect(art.seoScore).toBeGreaterThan(0);

    const listA = (await call(a, 'list_articles')).structuredContent as { articles: { id: string }[] };
    expect(listA.articles.map((x) => x.id)).toContain(art.id);

    const got = await call(a, 'get_article', { id: art.id });
    expect((got.structuredContent as { article: { markdown: string } }).article.markdown).toBe(MD);

    // Cô lập tenant: biz B không liệt kê, không đọc, không chấm được bài của biz A.
    const listB = (await call(b, 'list_articles')).structuredContent as { articles: { id: string }[] };
    expect(listB.articles.map((x) => x.id)).not.toContain(art.id);
    expect((await call(b, 'get_article', { id: art.id })).isError).toBe(true);
    expect((await call(b, 'score_article', { id: art.id })).isError).toBe(true);
  });

  it('list_articles lọc theo status và query', async () => {
    const a = await connect(BIZ_A);
    const drafts = (await call(a, 'list_articles', { status: 'published' })).structuredContent as { total: number };
    expect(drafts.total).toBe(0);
    const q = (await call(a, 'list_articles', { query: 'PHIN' })).structuredContent as { total: number };
    expect(q.total).toBeGreaterThanOrEqual(1);
  });
});
