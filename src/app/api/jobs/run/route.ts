import { createHash, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { guard } from '@/lib/auth/current';
import { scanPlanExpiryNotifications } from '@/lib/billing/plan-notifications';
import { runDueJobs, runDueJobsAllBiz } from '@/lib/publish/runner';
import { runDueGenJobsAllBiz } from '@/lib/gen/runner';

export const dynamic = 'force-dynamic';

// So sánh HẰNG THỜI GIAN (chống dò secret theo thời gian phản hồi). Hash sha256 hai chuỗi trước
// rồi mới timingSafeEqual → hai digest luôn cùng 32 byte (không cần guard độ dài, không lộ độ dài).
function safeEqual(a: string, b: string): boolean {
  const da = createHash('sha256').update(a).digest();
  const db = createHash('sha256').update(b).digest();
  return timingSafeEqual(da, db);
}

// POST /api/jobs/run → chạy các job đăng đến hạn (lịch đăng / retry).
// Cho phép gọi từ:
//  • Worker/cron: header x-cron-secret khớp env CRON_SECRET (không cần đăng nhập).
//  • Người dùng đã đăng nhập có quyền content:publish (nút "Chạy ngay").
export async function POST(req: Request) {
  const secret = process.env.CRON_SECRET;
  const provided = req.headers.get('x-cron-secret');
  const viaCron = !!secret && !!provided && safeEqual(provided, secret);
  if (!viaCron) {
    // Người dùng bấm "Chạy ngay": guard nạp ngữ cảnh biz đang hoạt động (cookie sg_biz) →
    // runDueJobs() chỉ quét job của CHÍNH biz đó.
    const g = await guard('content:publish');
    if ('response' in g) return g.response;
    const result = await runDueJobs({ limit: 25 });
    return NextResponse.json(result);
  }
  // Cron/worker: KHÔNG có ngữ cảnh biz → phải quét job của MỌI biz (nếu không sẽ đọc file .data
  // gốc rỗng và bỏ sót toàn bộ job hẹn giờ của các tenant).
  const result = await runDueJobsAllBiz({ limit: 25 });
  // Đồng thời rút hàng đợi TẠO BÀI hàng loạt (mỗi biz vài job/lần quét để không chạy quá lâu).
  const gen = await runDueGenJobsAllBiz(3);
  // Thông báo gói cước sắp/đã hết hạn. Idempotent (chống trùng theo mốc hết hạn) nên quét mỗi lần
  // cron chạy là an toàn. Lỗi ở đây KHÔNG được làm hỏng lượt chạy job đăng.
  const planNotices = await scanPlanExpiryNotifications().catch((e) => {
    console.warn('[jobs/run] plan expiry scan failed', e);
    return { expiring: 0, expired: 0 };
  });
  return NextResponse.json({ ...result, gen, planNotices });
}
