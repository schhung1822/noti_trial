// POST /api/billing/plan-request → khách gửi form "Đăng ký gói" (gói Liên hệ) ở /billing.
// Luồng: validate → LƯU DB → đẩy webhook thông báo cho đội sales (lỗi webhook không làm hỏng
// việc lưu, chỉ ghi notifyError). KHÔNG kích hoạt gói ở đây: sales chốt xong mới lên đơn.
//
// GET → yêu cầu gần nhất của chính người dùng (để UI hiện "đang chờ liên hệ").
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { guard } from '@/lib/auth/current';
import { notifyPlanRequest } from '@/lib/billing/plan-request-notify';
import {
  createPlanRequest,
  getLastPlanRequest,
  markPlanRequestNotified,
} from '@/lib/billing/plan-requests';
import { findContactCycle } from '@/lib/billing/plans';
import { clientIp, rateLimit } from '@/lib/security/rate-limit';

export const dynamic = 'force-dynamic';

const Schema = z.object({
  // Chỉ gói Liên hệ (enterprise) mở form này; các gói khác đã bỏ khỏi bảng giá.
  plan: z.literal('enterprise').optional(),
  months: z.union([z.literal(3), z.literal(6), z.literal(12)]),
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email().max(254),
  phone: z.string().trim().min(6).max(30),
  company: z.string().trim().max(160).optional(),
  website: z.string().trim().max(300).optional(),
  note: z.string().trim().max(2000).optional(),
  locale: z.string().trim().max(20).optional(),
  utm: z
    .object({
      source: z.string().max(120).optional(),
      medium: z.string().max(120).optional(),
      campaign: z.string().max(120).optional(),
      content: z.string().max(120).optional(),
      term: z.string().max(120).optional(),
    })
    .optional(),
});

export async function POST(req: Request) {
  const g = await guard();
  if ('response' in g) return g.response;

  const rl = rateLimit(`plan-request:${clientIp(req)}`, 5, 60_000);
  if (!rl.ok) {
    return NextResponse.json(
      { error: `Quá nhiều yêu cầu. Thử lại sau ${rl.retryAfter}s.`, code: 'errRateLimited' },
      { status: 429 },
    );
  }

  const parsed = Schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Tham số không hợp lệ', code: 'errInvalidParams' }, { status: 400 });
  }
  const d = parsed.data;

  // Giá lấy từ bảng giá SERVER theo chu kỳ — không tin số tiền do client gửi.
  const cycle = findContactCycle(d.months);
  if (!cycle) {
    return NextResponse.json({ error: 'Chu kỳ không hợp lệ', code: 'errInvalidParams' }, { status: 400 });
  }

  const request = await createPlanRequest({
    userId: g.user.id,
    userEmail: g.user.email,
    plan: d.plan ?? 'enterprise',
    months: cycle.months,
    priceVnd: cycle.priceVnd,
    contactName: d.name,
    contactEmail: d.email,
    phone: d.phone,
    company: d.company || undefined,
    website: d.website || undefined,
    note: d.note || undefined,
    locale: d.locale || undefined,
    utm: d.utm,
  });

  // Đợi webhook (có timeout riêng) để trả về đúng trạng thái đã thông báo hay chưa; thất bại vẫn
  // coi là ĐĂNG KÝ THÀNH CÔNG vì dữ liệu đã nằm trong DB.
  const notify = await notifyPlanRequest(request);
  if (!notify.skipped) {
    await markPlanRequestNotified(request.id, notify.sent ? undefined : (notify.error ?? 'webhook failed'));
    if (!notify.sent) console.warn('[plan-request] webhook failed', { id: request.id, error: notify.error });
  }

  return NextResponse.json({
    ok: true,
    request: { id: request.id, months: request.months, priceVnd: request.priceVnd, createdAt: request.createdAt },
    notified: notify.sent,
  });
}

export async function GET() {
  const g = await guard();
  if ('response' in g) return g.response;
  const last = await getLastPlanRequest(g.user.id);
  return NextResponse.json({
    request: last
      ? { id: last.id, months: last.months, priceVnd: last.priceVnd, status: last.status, createdAt: last.createdAt }
      : null,
  });
}
