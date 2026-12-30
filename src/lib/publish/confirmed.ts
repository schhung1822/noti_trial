// Đăng bài 2 BƯỚC cho đường không có giao diện (MCP): dựng bản xem trước + mã xác nhận, rồi chỉ
// đăng khi mã khớp ĐÚNG nội dung đã xem (CLAUDE.md §2, §7). Chạy trong runWithBiz. Server-only.
//
// LƯU Ý: mã xác nhận chứng minh "đã xem trước và nội dung không đổi", KHÔNG chứng minh con người đã
// đồng ý. Sự đồng ý đến từ người dùng trong trợ lý AI (và hộp xin phép tool của client đó).
import { createHash } from 'node:crypto';
import { htmlToMarkdown, isRealImageSrc } from '../content/markdown';
import { countPlaceholders } from '../content/article-images';
import { toCmsHtml } from '../content/to-cms-html';
import { decrypt, encrypt } from '../crypto';
import { activeBizId } from '../data/biz-path';
import { env } from '../env';
import { getArticle, upsertArticle, type ArticleRecord } from '../store/articles';
import { adapterFromConnection, type ConnectionRecord } from '../store/connections';
import { createJob, listJobs, updateJob } from '../store/publish-jobs';
import type { CmsAdapter, CmsPost } from '../cms/types';
import { isPublicBase, runPublish, type PublishArticle } from './run';

export interface PublishRequest {
  articleId: string;
  connectionId: string;
  status: 'draft' | 'publish';
  categories?: string[];
}

export interface PublishPlan {
  request: PublishRequest;
  article: ArticleRecord;
  connection: ConnectionRecord;
  adapter: CmsAdapter;
  payload: PublishArticle; // đúng những gì sẽ gửi đi
  mode: 'create' | 'update';
  current: CmsPost | null; // bài đang có trên site (khi update)
  images: Array<{ alt: string; url: string }>;
  warnings: string[];
  blockers: string[]; // khác rỗng → không cấp mã, không đăng
  digest: string;
}

const CONFIRM_TTL_MS = 15 * 60_000;
const CONFIRM_PURPOSE = 'publish-confirm';
const IMAGE_RE = /!\[([^\]]*)\]\(([^)]+)\)/g;

// Bỏ "# Tiêu đề" ở đầu bài nếu trùng tiêu đề (theme CMS đã tự hiện tiêu đề).
function stripTitleHeading(markdown: string, title: string): string {
  const m = /^\s*#\s+(.+?)\s*(\n|$)/.exec(markdown);
  return m && m[1].trim().toLowerCase() === title.trim().toLowerCase()
    ? markdown.slice(m[0].length)
    : markdown;
}

// Bài đã đăng lên site này chưa: theo liên kết trên bài, hoặc lịch sử đăng (bài đăng nhiều site chỉ
// lưu được 1 liên kết trên bản ghi → tra job để không tạo bài trùng).
async function findPostId(article: ArticleRecord, connectionId: string): Promise<string | undefined> {
  if (article.connectionId === connectionId && article.cmsPostId) return article.cmsPostId;
  const jobs = await listJobs({ status: 'done' }); // mới nhất trước
  return jobs.find((j) => j.articleId === article.id && j.connectionId === connectionId && j.resultPostId)
    ?.resultPostId;
}

export async function buildPublishPlan(request: PublishRequest): Promise<PublishPlan> {
  const article = await getArticle(request.articleId);
  if (!article) throw new Error(`Không tìm thấy bài "${request.articleId}" trong biz này.`);
  const loaded = await adapterFromConnection(request.connectionId);
  if (!loaded) throw new Error(`Không tìm thấy kết nối "${request.connectionId}" trong biz này.`);
  const { adapter, record } = loaded;

  const cmsPostId = await findPostId(article, request.connectionId);
  const markdown = stripTitleHeading(article.markdown, article.title);
  const payload: PublishArticle = {
    cmsPostId,
    title: article.title,
    slug: article.slug,
    contentHtml: toCmsHtml(markdown),
    metaDescription: article.metaDescription || undefined,
    status: request.status,
    categories: request.categories ?? article.categories,
    tags: article.tags,
    coverImageUrl: article.coverImageUrl,
  };
  const images = [...markdown.matchAll(IMAGE_RE)]
    .filter((m) => isRealImageSrc(m[2]))
    .map((m) => ({ alt: m[1], url: m[2] }));

  const warnings: string[] = [];
  const blockers: string[] = [];
  if (!markdown.trim()) blockers.push('Bài chưa có nội dung.');

  const publicBase = Boolean(env.appUrl && isPublicBase(env.appUrl));
  const localInline = images.some((i) => i.url.startsWith('/generated/'));
  if (!publicBase && record.provider !== 'wordpress') {
    if (localInline && record.provider === 'nextgency') {
      blockers.push('Ảnh trong bài nằm trên app, mà APP_URL chưa phải địa chỉ công khai → ảnh sẽ vỡ trên website.');
    } else if (localInline || article.coverImageUrl?.startsWith('/generated/')) {
      warnings.push('APP_URL chưa công khai: ảnh nào không upload được lên CMS sẽ bị vỡ.');
    }
  }

  if (!article.coverImageUrl) warnings.push('Chưa có ảnh bìa (thumbnail).');
  if (!images.length) warnings.push('Thân bài chưa có ảnh.');
  const placeholders = countPlaceholders(markdown);
  if (placeholders) warnings.push(`${placeholders} ô ảnh trống sẽ bị bỏ khi đăng.`);
  if (!article.metaDescription) warnings.push('Chưa có meta description.');
  if (/\[CẦN KIỂM CHỨNG\]/i.test(markdown)) {
    warnings.push('Bài còn đánh dấu [CẦN KIỂM CHỨNG] - đăng lên người đọc sẽ thấy nguyên văn.');
  }
  if (article.locale !== record.locale) {
    warnings.push(`Ngôn ngữ bài (${article.locale}) khác ngôn ngữ của site (${record.locale}).`);
  }

  // Update: phải đọc được bản hiện tại để so sánh và lưu Revision.
  let current: CmsPost | null = null;
  if (cmsPostId) {
    try {
      current = await adapter.getPost(cmsPostId);
    } catch (e) {
      blockers.push(
        `Bài này đã liên kết với bài #${cmsPostId} trên site nhưng không đọc được bản hiện tại ` +
          `(${e instanceof Error ? e.message : 'lỗi'}). Hãy kiểm tra trong app.`,
      );
    }
    if (current) {
      if (!current.contentHtml) warnings.push('Không đọc được nội dung cũ - không khôi phục được sau khi ghi đè.');
      if (current.status === 'publish' && request.status === 'draft') {
        warnings.push('Bài đang công khai sẽ bị chuyển về NHÁP.');
      }
      if (current.slug && payload.slug && current.slug !== payload.slug) {
        warnings.push(`Đường dẫn bài sẽ đổi: ${current.slug} → ${payload.slug} (link cũ có thể hỏng).`);
      }
    }
  }

  const digest = createHash('sha256')
    .update(JSON.stringify([request.articleId, request.connectionId, payload]))
    .digest('hex');

  return {
    request,
    article,
    connection: record,
    adapter,
    payload,
    mode: cmsPostId ? 'update' : 'create',
    current,
    images,
    warnings,
    blockers,
    digest,
  };
}

// Khác biệt theo DÒNG giữa bản trên site và bản sắp đăng (bài dài vẫn đọc được).
export function lineChanges(currentHtml: string, nextHtml: string, max = 20) {
  const lines = (html: string) =>
    htmlToMarkdown(html)
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
  const before = lines(currentHtml);
  const after = lines(nextHtml);
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  const removed = before.filter((l) => !afterSet.has(l));
  const added = after.filter((l) => !beforeSet.has(l));
  return {
    removedCount: removed.length,
    addedCount: added.length,
    removed: removed.slice(0, max),
    added: added.slice(0, max),
  };
}

export function issueConfirmToken(digest: string): { token: string; expiresAt: string } {
  const exp = Date.now() + CONFIRM_TTL_MS;
  return {
    token: encrypt(JSON.stringify({ p: CONFIRM_PURPOSE, b: activeBizId(), d: digest, e: exp })),
    expiresAt: new Date(exp).toISOString(),
  };
}

export function isConfirmTokenValid(token: string, digest: string): boolean {
  try {
    const v = JSON.parse(decrypt(token)) as { p?: string; b?: string; d?: string; e?: number };
    return v.p === CONFIRM_PURPOSE && v.b === activeBizId() && v.d === digest && (v.e ?? 0) > Date.now();
  } catch {
    return false;
  }
}

// Chặn 2 lệnh đăng cùng bài lên cùng site chạy song song (client gọi lại khi chờ lâu).
const inFlight = new Set<string>();

export async function executePublishPlan(plan: PublishPlan) {
  const { article, payload } = plan;
  const { connectionId } = plan.request;
  const key = `${activeBizId()}:${article.id}:${connectionId}`;
  if (inFlight.has(key)) throw new Error('Bài này đang được đăng lên site đó. Chờ lệnh trước xong.');
  inFlight.add(key);

  // maxAttempts 0: đường này không được để worker tự đăng lại mà người dùng không xác nhận.
  const record = async (status: 'done' | 'error', patch: Parameters<typeof updateJob>[1]) => {
    const job = await createJob({
      connectionId,
      article: payload,
      alternates: [],
      articleId: article.id,
      status,
      maxAttempts: 0,
    });
    await updateJob(job.id, { attempts: 1, ...patch });
  };

  try {
    let result;
    try {
      result = await runPublish({ connectionId, article: payload });
    } catch (e) {
      await record('error', { lastError: e instanceof Error ? e.message : 'Lỗi khi đăng' }).catch(() => {});
      throw e;
    }
    const { post } = result;
    // Đã lên site rồi: lỗi ghi sổ phía app không được biến thành "đăng thất bại" (dễ đăng trùng).
    await record('done', { resultPostId: post.id, resultUrl: post.url }).catch((e) =>
      console.error('[mcp publish] không ghi được lịch sử đăng:', e),
    );
    await upsertArticle({
      id: article.id,
      title: article.title,
      locale: article.locale,
      connectionId,
      cmsPostId: post.id,
      publishedUrl: post.url,
      ...(payload.status === 'publish' ? { status: 'published' as const } : {}),
    }).catch((e) => console.error('[mcp publish] không cập nhật được bản ghi bài:', e));
    return result;
  } finally {
    inFlight.delete(key);
  }
}
