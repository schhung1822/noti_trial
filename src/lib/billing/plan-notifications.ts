// Thông báo TRONG APP (chuông) về vòng đời GÓI CƯỚC:
//   • planActivated — thanh toán thành công, gói đã kích hoạt (gọi từ orders.applyPaidSideEffects).
//   • planExpiring  — gói sắp hết hạn (cron quét, mặc định trước 7 ngày).
//   • planExpired   — gói đã hết hạn (cron quét trong thời gian ân hạn, lúc status = past_due).
//
// AI NHẬN: CHỦ biz (người sở hữu subscription — billing là việc của chủ tài khoản). Thông báo
// được ghi vào MỌI biz mà họ sở hữu, vì chuông chỉ hiện thông báo của biz đang hoạt động.
//
// Email đã có kênh riêng (sendPlatformEvent 'paymentReceived'/'trialEnding') — lớp này chỉ lo
// thông báo trong app, không gửi email.
import { runWithBiz } from '../biz/context';
import { listBizesOwnedBy } from '../store/biz';
import { addNotif, hasNotifForExpiry, type NotifType } from '../store/notifications';
import type { PlanId } from './plans';
import { listSubscriptions, type Subscription } from './subscription';

// Số ngày trước khi hết hạn thì bắt đầu nhắc.
export const EXPIRY_WARN_DAYS = 7;

const DAY = 86_400_000;

// Ghi 1 thông báo cho chủ biz ở mọi biz họ sở hữu. `dedupe` = chỉ ghi khi chưa có thông báo cùng
// loại cho cùng mốc hết hạn (dùng cho cron chạy lặp). Trả về số biz đã ghi.
async function notifyOwner(
  userId: string,
  type: NotifType,
  planId: PlanId,
  expiresAt: string | undefined,
  opts: { dedupe: boolean },
): Promise<number> {
  if (!userId) return 0;
  const bizes = await listBizesOwnedBy(userId);
  let written = 0;
  for (const b of bizes) {
    await runWithBiz({ userId, bizId: b.id }, async () => {
      if (opts.dedupe && expiresAt && (await hasNotifForExpiry(userId, type, expiresAt))) return;
      await addNotif(userId, { type, planId, expiresAt });
      written += 1;
    });
  }
  return written;
}

// Thanh toán thành công → gói đã kích hoạt. Không dedupe: mỗi đơn là một sự kiện đáng báo riêng
// (gia hạn liên tiếp phải hiện đủ), và applyPaidSideEffects vốn đã chỉ chạy một lần mỗi đơn.
export async function notifyPlanActivated(
  userId: string,
  planId: PlanId,
  currentPeriodEnd?: string,
): Promise<void> {
  await notifyOwner(userId, 'planActivated', planId, currentPeriodEnd, { dedupe: false });
}

export interface PlanExpiryScanResult {
  expiring: number; // số thông báo "sắp hết hạn" đã tạo
  expired: number; // số thông báo "đã hết hạn" đã tạo
}

export interface PlanNotice {
  type: Extract<NotifType, 'planExpiring' | 'planExpired'>;
  expiresAt: string; // mốc hết hạn của kỳ — vừa để hiển thị, vừa là khóa chống trùng
}

// QUYẾT ĐỊNH thuần (không I/O): một subscription tại thời điểm `nowMs` có đáng bắn thông báo không.
// Tách riêng để test được mà không phải đụng file dữ liệu toàn cục.
//
//  • sắp hết hạn — đang active/trialing và mốc kết thúc rơi vào [now, now + warnDays].
//  • đã hết hạn  — status 'past_due': `effective()` gán trạng thái này khi đã quá hạn nhưng còn
//    trong thời gian ân hạn, lúc đó plan + currentPeriodEnd VẪN còn nguyên. Qua ân hạn thì gói rơi
//    về free và mất thông tin, nên đây là cửa sổ duy nhất để báo (cron chạy mỗi phút nên bắt kịp).
export function planNoticeFor(
  sub: Subscription,
  nowMs: number,
  warnDays = EXPIRY_WARN_DAYS,
): PlanNotice | null {
  if (sub.plan === 'free') return null; // gói free không có kỳ hạn để nhắc
  const endIso = sub.status === 'trialing' ? sub.trialEndsAt : sub.currentPeriodEnd;
  if (!endIso) return null;
  const end = Date.parse(endIso);
  if (!Number.isFinite(end)) return null;

  if ((sub.status === 'active' || sub.status === 'trialing') && end > nowMs) {
    return end <= nowMs + warnDays * DAY ? { type: 'planExpiring', expiresAt: endIso } : null;
  }
  if (sub.status === 'past_due' && end <= nowMs) return { type: 'planExpired', expiresAt: endIso };
  return null;
}

// Quét toàn bộ subscription và bắn thông báo sắp/đã hết hạn. Idempotent (chống trùng theo mốc hết
// hạn) — gọi được mỗi lần cron chạy. Quyết định nằm ở planNoticeFor(); hàm này chỉ lo I/O.
export async function scanPlanExpiryNotifications(
  warnDays = EXPIRY_WARN_DAYS,
): Promise<PlanExpiryScanResult> {
  const res: PlanExpiryScanResult = { expiring: 0, expired: 0 };
  const now = Date.now();

  for (const sub of await listSubscriptions()) {
    const notice = planNoticeFor(sub, now, warnDays);
    if (!notice) continue;
    const written = await notifyOwner(sub.userId, notice.type, sub.plan, notice.expiresAt, { dedupe: true });
    if (notice.type === 'planExpiring') res.expiring += written;
    else res.expired += written;
  }
  return res;
}
