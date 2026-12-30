// Tool MCP cho ẢNH và ĐĂNG BÀI. Mọi tool GHI (gửi ảnh, chèn ảnh, tạo ảnh AI, xem trước + đăng) chỉ
// chạy khi chủ/quản trị biz bật "cho trợ lý AI tạo ảnh và đăng bài" và người cấp token còn là chủ/quản
// trị. Riêng generate_image (dùng key AI của hệ thống) còn cần bật thêm mcpSystemAi.
// Đăng bài luôn 2 bước: preview_publish → người dùng đồng ý → publish_article (src/lib/publish/confirmed.ts).
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import sharp from 'sharp';
import { z } from 'zod';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { saveGeneratedImage } from '@/lib/ai/image-store';
import {
  buildCoverPrompt,
  buildIllustrationPrompt,
  generateImageB64,
  imageProviderAvailable,
} from '@/lib/ai/images';
import { runWithBiz, type BizContext } from '@/lib/biz/context';
import { addImagesToMarkdown } from '@/lib/content/article-images';
import { markdownToHtml } from '@/lib/content/markdown';
import { env } from '@/lib/env';
import { importArticleImage, saveImageBuffer } from '@/lib/images/import';
import { searchStockImages } from '@/lib/images/stock';
import { fail, ok } from '@/lib/mcp/result';
import { bizEligibility } from '@/lib/oauth/authorize';
import {
  buildPublishPlan,
  executePublishPlan,
  isConfirmTokenValid,
  issueConfirmToken,
  lineChanges,
  type PublishPlan,
} from '@/lib/publish/confirmed';
import { PublishError } from '@/lib/publish/run';
import { scoreAeo } from '@/lib/aeo/score';
import { scoreGeo } from '@/lib/geo/score';
import { buildScoreInput } from '@/lib/scoring/types';
import { rateLimit } from '@/lib/security/rate-limit';
import { scoreSeo } from '@/lib/seo/score';
import { getArticleConfig } from '@/lib/store/article-config';
import { getArticle, upsertArticle, type ArticleRecord } from '@/lib/store/articles';
import { getImageConfig } from '@/lib/store/image-config';
import { saveRevision } from '@/lib/store/revisions';

const DISABLED =
  'Biz chưa cho phép trợ lý AI tạo ảnh và đăng bài. Chủ/quản trị vào Biz → API token và bật quyền này trong app.';
const SYSTEM_AI_DISABLED =
  'Biz không cho MCP dùng API key AI của hệ thống để tạo ảnh. Hãy dùng search_images, hoặc tự tạo ảnh rồi gửi lên bằng upload_image (hay đưa link ảnh công khai vào set_article_images). Chủ/quản trị có thể bật "Cho phép MCP dùng API key AI của hệ thống" ở Biz → API token.';
// Ảnh gửi lên qua upload_image (sau khi giải base64). Body MCP tối đa 12 MB (src/app/api/mcp/route.ts).
const UPLOAD_MAX_BYTES = 8 * 1024 * 1024;

const articleId = z.string().min(1).max(100).describe('ID bài (art_...)');
const imageRef = z.object({
  url: z
    .string()
    .min(1)
    .max(2000)
    .describe('URL từ search_images / upload_image / generate_image, hoặc link ảnh công khai bất kỳ'),
  alt: z.string().max(300).describe('Mô tả ảnh, cùng ngôn ngữ với bài'),
});
const publishInput = {
  articleId,
  connectionId: z.string().min(1).max(100).describe('ID kết nối (conn_...) từ list_connections'),
  status: z.enum(['draft', 'publish']).default('publish').describe('publish = công khai; draft = lưu nháp trên site'),
  categories: z.array(z.string().max(200)).max(20).optional().describe('ID chuyên mục (xem availableCategories)'),
};

const absolute = (url: string) => (url.startsWith('/') && env.appUrl ? env.appUrl + url : url);

async function actionsBlocked(ctx: BizContext): Promise<string | null> {
  if (!(await getArticleConfig()).mcpActions) return DISABLED;
  if ((await bizEligibility(ctx.bizId, ctx.userId)) !== 'ok') {
    return 'Người cấp token không còn quyền chủ/quản trị, biz bị khóa, hoặc gói không còn hỗ trợ API.';
  }
  return null;
}

function tooMany(key: string, limit: number): string | null {
  const rl = rateLimit(key, limit, 60_000);
  return rl.ok ? null : `Quá nhiều yêu cầu. Thử lại sau ${rl.retryAfter}s.`;
}

function scores(a: ArticleRecord, markdown: string) {
  const input = buildScoreInput({ ...a, markdown, inTranslationGroup: Boolean(a.translationGroupId) });
  return { seoScore: scoreSeo(input).score, aeoScore: scoreAeo(input).score, geoScore: scoreGeo(input).score };
}

function previewView(plan: PublishPlan) {
  const { payload, connection, article, current } = plan;
  const text = payload.contentHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return {
    site: { id: connection.id, label: connection.label, provider: connection.provider, url: connection.baseUrl },
    action: plan.mode === 'update' ? `Cập nhật bài #${payload.cmsPostId}` : 'Tạo bài mới',
    status: payload.status,
    title: payload.title,
    slug: payload.slug,
    metaDescription: payload.metaDescription ?? null,
    categories: payload.categories ?? [],
    tags: payload.tags ?? [],
    coverImage: payload.coverImageUrl ? absolute(payload.coverImageUrl) : null,
    inlineImages: plan.images.map((i) => ({ alt: i.alt, url: absolute(i.url) })),
    wordCount: text.split(' ').filter(Boolean).length,
    excerpt: text.slice(0, 600),
    scores: { seo: article.seoScore, aeo: article.aeoScore, geo: article.geoScore },
    changes: current
      ? {
          currentTitle: current.title,
          currentStatus: current.status,
          currentUrl: current.url ?? null,
          ...lineChanges(current.contentHtml, payload.contentHtml),
        }
      : null,
  };
}

export function registerPublishTools(server: McpServer, ctx: BizContext): void {
  const inBiz = <T>(fn: () => Promise<T>) => runWithBiz(ctx, fn);

  // ---------------------------------------------------------------- Tìm ảnh
  server.registerTool(
    'search_images',
    {
      title: 'Tìm ảnh cho bài viết',
      description:
        'Tìm ảnh giấy phép tự do (Pexels hoặc Openverse) để làm ảnh bìa / ảnh trong bài. Miễn phí, không lưu gì. Dùng từ khóa TIẾNG ANH cụ thể. Chọn ảnh khớp nội dung rồi gọi set_article_images.',
      inputSchema: {
        query: z.string().min(2).max(200),
        orientation: z.enum(['landscape', 'portrait', 'square']).default('landscape'),
        count: z.number().int().min(1).max(10).default(6),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (args) =>
      inBiz(async () => {
        const limited = tooMany(`mcp-search:${ctx.bizId}`, 30);
        if (limited) return fail(limited);
        const r = await searchStockImages(args);
        return ok({ provider: r.provider, count: r.images.length, images: r.images });
      }),
  );

  // ---------------------------------------------------------------- Tạo ảnh AI
  server.registerTool(
    'generate_image',
    {
      title: 'Tạo ảnh bằng AI',
      description:
        'Tạo 1 ảnh AI theo mô tả bằng API key AI CỦA HỆ THỐNG (tính vào hạn mức / chi phí AI của biz). Chỉ chạy khi biz bật "cho MCP dùng API key AI của hệ thống"; nếu không, tự tạo ảnh rồi dùng upload_image. Chỉ dùng khi search_images không có ảnh phù hợp hoặc người dùng muốn ảnh AI. Trả URL để đưa vào set_article_images và ảnh xem trước.',
      inputSchema: {
        purpose: z.enum(['cover', 'inline']).describe('cover = ảnh bìa; inline = ảnh trong bài'),
        description: z.string().min(5).max(1000).describe('Cảnh cần vẽ, bám nội dung bài'),
        title: z.string().max(300).optional().describe('Tiêu đề bài (đặt tên file và định hướng ảnh bìa)'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ purpose, description, title }) =>
      inBiz(async () => {
        const blocked = await actionsBlocked(ctx);
        if (blocked) return fail(blocked);
        if (!(await getArticleConfig()).mcpSystemAi) return fail(SYSTEM_AI_DISABLED);
        const limited = tooMany(`mcp-image:${ctx.bizId}`, 8);
        if (limited) return fail(limited);
        if (!(await imageProviderAvailable())) {
          return fail('Chưa có API key tạo ảnh (OpenAI, Gemini hoặc Kie.ai). Nhập trong app hoặc dùng search_images.');
        }
        const config = await getImageConfig();
        const prompt =
          purpose === 'cover'
            ? await buildCoverPrompt({ title: title ?? description, sceneBrief: description, config })
            : await buildIllustrationPrompt(description, config);
        const { b64 } = await generateImageB64({
          prompt,
          size: purpose === 'cover' ? config.size : '1536x1024',
          provider: config.imageProvider,
          model: config.imageModel,
        });
        const url = await saveGeneratedImage(b64, title ?? description, {
          format: purpose === 'cover' ? 'jpeg' : 'webp',
        });
        const result = ok({ url, publicUrl: absolute(url), purpose });
        try {
          const preview = await sharp(await fs.readFile(path.join(process.cwd(), 'public', url)))
            .resize({ width: 512, withoutEnlargement: true })
            .jpeg({ quality: 70 })
            .toBuffer();
          result.content.push({ type: 'image', data: preview.toString('base64'), mimeType: 'image/jpeg' });
        } catch {
          /* không dựng được ảnh xem trước - URL vẫn dùng được */
        }
        return result;
      }),
  );

  // ---------------------------------------------------------------- Ảnh do trợ lý gửi lên
  server.registerTool(
    'upload_image',
    {
      title: 'Gửi ảnh lên thư viện của biz',
      description:
        'Gửi 1 file ảnh (JPEG, PNG, WebP, GIF hoặc AVIF, tối đa 8 MB) dạng base64 vào thư viện ảnh của biz - vd ảnh bạn (trợ lý) tự tạo hoặc file người dùng đưa. Không tốn hạn mức AI của biz. Trả URL để đưa vào set_article_images. Nếu ảnh đã có link công khai thì đưa thẳng link vào set_article_images, không cần tool này.',
      inputSchema: {
        purpose: z.enum(['cover', 'inline']).describe('cover = ảnh bìa (lưu JPEG); inline = ảnh trong bài (lưu WebP)'),
        data: z
          .string()
          .min(16)
          .max(12_000_000)
          .describe('Nội dung ảnh mã hóa base64, có hoặc không có tiền tố "data:image/...;base64,"'),
        name: z.string().max(300).optional().describe('Tên gợi ý cho file, vd tiêu đề bài'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ purpose, data, name }) =>
      inBiz(async () => {
        const blocked = (await actionsBlocked(ctx)) ?? tooMany(`mcp-upload:${ctx.bizId}`, 20);
        if (blocked) return fail(blocked);
        const b64 = data.replace(/^data:[^,]*;base64,/i, '').replace(/\s+/g, '');
        if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(b64)) return fail('data không phải chuỗi base64 hợp lệ.');
        const buffer = Buffer.from(b64, b64.includes('-') || b64.includes('_') ? 'base64url' : 'base64');
        if (buffer.length === 0) return fail('Ảnh rỗng.');
        if (buffer.length > UPLOAD_MAX_BYTES) return fail('Ảnh quá lớn (tối đa 8 MB).');
        try {
          const url = await saveImageBuffer(buffer, {
            hint: name?.trim() || (purpose === 'cover' ? 'cover' : 'image'),
            kind: purpose,
            source: 'ảnh gửi lên',
          });
          return ok({ url, publicUrl: absolute(url), purpose });
        } catch (err) {
          return fail(err instanceof Error ? err.message : 'Không lưu được ảnh.');
        }
      }),
  );

  // ---------------------------------------------------------------- Gắn ảnh vào bài
  server.registerTool(
    'set_article_images',
    {
      title: 'Gắn ảnh bìa và ảnh trong bài',
      description:
        'Đặt ảnh bìa (thumbnail) và/hoặc chèn tối đa 6 ảnh vào thân một bài trong app. Ảnh ngoài được tải về thư viện của biz. Không sửa chữ, không đụng site đã đăng.',
      inputSchema: {
        id: articleId,
        cover: imageRef.optional(),
        images: z
          .array(imageRef.extend({ afterHeading: z.string().max(300).optional().describe('Chèn trong mục H2/H3 có tiêu đề này') }))
          .max(6)
          .optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ id, cover, images }) =>
      inBiz(async () => {
        const blocked = (await actionsBlocked(ctx)) ?? tooMany(`mcp-setimg:${ctx.bizId}`, 20);
        if (blocked) return fail(blocked);
        if (!cover && !images?.length) return fail('Cần ít nhất ảnh bìa (cover) hoặc 1 ảnh trong bài (images).');
        const article = await getArticle(id);
        if (!article) return fail(`Không tìm thấy bài "${id}" trong biz này.`);

        const coverImageUrl = cover
          ? await importArticleImage(cover.url, { hint: cover.alt || article.title, kind: 'cover' })
          : undefined;
        const local = [];
        for (const img of images ?? []) {
          const url = await importArticleImage(img.url, { hint: img.alt || article.title, kind: 'inline' });
          local.push({ ...img, url, alt: img.alt || article.title });
        }
        const next = addImagesToMarkdown(article.markdown, local);
        const markdown = next.placed ? next.markdown : article.markdown;

        // Lưu bản trước khi ghi đè (CLAUDE.md §5).
        if (next.placed) {
          await saveRevision({
            connectionId: 'local',
            cmsPostId: article.id,
            title: article.title,
            contentHtml: markdownToHtml(article.markdown),
            metaDescription: article.metaDescription,
            snapshotOk: true,
            reason: 'pre-mcp-images',
          });
        }
        const updated = await upsertArticle({
          id: article.id,
          title: article.title,
          locale: article.locale,
          markdown,
          coverImageUrl,
          // Bài đổi thì phải duyệt lại (giống lưu từ trình soạn bài).
          approved: false,
          ...scores(article, markdown),
        });
        return ok({
          id: updated.id,
          coverImage: updated.coverImageUrl ? absolute(updated.coverImageUrl) : null,
          inserted: next.placed,
          scores: { seo: updated.seoScore, aeo: updated.aeoScore, geo: updated.geoScore },
        });
      }),
  );

  // ---------------------------------------------------------------- Đăng bài: bước 1
  server.registerTool(
    'preview_publish',
    {
      title: 'Xem trước khi đăng bài',
      description:
        'BƯỚC 1 để đăng bài lên site đã kết nối (WordPress, Nextgency...). Không ghi gì lên site. Trả bản xem trước, cảnh báo và confirmToken. PHẢI trình bày cho người dùng và chờ họ đồng ý trước khi gọi publish_article.',
      inputSchema: publishInput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (args) =>
      inBiz(async () => {
        const blocked = (await actionsBlocked(ctx)) ?? tooMany(`mcp-preview:${ctx.bizId}`, 20);
        if (blocked) return fail(blocked);
        const plan = await buildPublishPlan(args);
        const availableCategories = plan.adapter.listCategories
          ? await plan.adapter.listCategories().catch(() => [])
          : [];
        const confirm = plan.blockers.length ? null : issueConfirmToken(plan.digest);
        return ok({
          preview: previewView(plan),
          warnings: plan.warnings,
          blockers: plan.blockers,
          availableCategories: availableCategories.slice(0, 50),
          confirmToken: confirm?.token ?? null,
          expiresAt: confirm?.expiresAt ?? null,
          next: confirm
            ? 'Cho người dùng xem bản trên + cảnh báo. CHỈ gọi publish_article (cùng tham số + confirmToken) sau khi họ đồng ý rõ ràng.'
            : 'Xử lý các mục trong blockers rồi xem trước lại.',
        });
      }),
  );

  // ---------------------------------------------------------------- Đăng bài: bước 2
  server.registerTool(
    'publish_article',
    {
      title: 'Đăng bài lên site',
      description:
        'BƯỚC 2: đăng hoặc cập nhật bài lên site thật. Chỉ gọi sau khi người dùng đã xem preview_publish và đồng ý. Cần đúng tham số đã xem trước và confirmToken (hết hạn sau 15 phút, mất hiệu lực nếu bài thay đổi).',
      inputSchema: { ...publishInput, confirmToken: z.string().min(1).max(2000) },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async ({ confirmToken, ...args }) =>
      inBiz(async () => {
        const blocked = (await actionsBlocked(ctx)) ?? tooMany(`mcp-publish:${ctx.bizId}`, 10);
        if (blocked) return fail(blocked);
        const plan = await buildPublishPlan(args);
        if (plan.blockers.length) return fail(plan.blockers.join(' '));
        if (!isConfirmTokenValid(confirmToken, plan.digest)) {
          return fail(
            'confirmToken không hợp lệ, đã hết hạn, hoặc nội dung đã thay đổi từ lúc xem trước. Gọi preview_publish lại và cho người dùng xem.',
          );
        }
        let result: Awaited<ReturnType<typeof executePublishPlan>>;
        try {
          result = await executePublishPlan(plan);
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Lỗi khi đăng';
          // Nói rõ bài đã lên site chưa để trợ lý / người dùng không đăng trùng.
          const state =
            plan.mode === 'update'
              ? 'Đây là lệnh cập nhật bài có sẵn nên gọi lại không tạo bài trùng.'
              : err instanceof PublishError && err.notSent
                ? 'Bài CHƯA được tạo trên site (lỗi ngay lúc kết nối). Sửa lỗi kết nối rồi gọi preview_publish và publish_article lại.'
                : 'KHÔNG chắc bài đã được tạo trên site hay chưa. Nhờ người dùng kiểm tra trên site (theo tiêu đề / slug) trước khi đăng lại, tránh đăng trùng.';
          return fail(`Đăng thất bại: ${msg} ${state}`);
        }
        const { post, imagesNotUploaded, coverNotFeatured } = result;
        return ok({
          published: true,
          status: plan.payload.status,
          postId: post.id,
          url: post.url ?? null,
          imagesNotUploaded,
          coverNotFeatured,
          note: coverNotFeatured
            ? 'WordPress không nhận ảnh bìa làm ảnh đại diện (thường do plugin bảo mật hoặc tài khoản thiếu quyền tải ảnh lên); ảnh đã được chèn vào đầu bài. Báo người dùng kiểm tra.'
            : plan.connection.provider === 'nextgency'
              ? 'Website build lại, bài hiện sau khoảng 1-2 phút.'
              : null,
        });
      }),
  );
}
