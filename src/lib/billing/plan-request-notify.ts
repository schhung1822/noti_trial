// Đẩy THÔNG BÁO "có yêu cầu đăng ký gói" sang webhook của đội sales (n8n).
// URL mặc định là webhook nội bộ đang dùng; đặt PLAN_REQUEST_WEBHOOK_URL để trỏ nơi khác
// (staging/self-host). Đặt rỗng = TẮT gửi.
//
// Nguyên tắc: webhook lỗi KHÔNG được làm hỏng việc đăng ký — yêu cầu đã lưu vào DB rồi. Hàm này
// không bao giờ ném, chỉ trả về kết quả để ghi lại (markPlanRequestNotified).
import type { PlanRequest } from './plan-requests';

export const DEFAULT_PLAN_REQUEST_WEBHOOK =
  'https://nextg.nextgency.vn/webhook/tool-content-ai/noti';

const TIMEOUT_MS = 8_000;

export function planRequestWebhookUrl(): string {
  const raw = process.env.PLAN_REQUEST_WEBHOOK_URL;
  // Vắng mặt = dùng mặc định; đặt rỗng = tắt có chủ đích.
  return raw === undefined ? DEFAULT_PLAN_REQUEST_WEBHOOK : raw.trim();
}

// Payload gửi đi. Thuần (không I/O) để test được và để thấy rõ ta gửi những gì ra ngoài —
// KHÔNG kèm bất cứ thứ gì ngoài dữ liệu khách vừa tự nhập + gói họ chọn.
export function planRequestPayload(r: PlanRequest, appUrl?: string) {
  return {
    event: 'plan_request.created',
    id: r.id,
    createdAt: r.createdAt,
    plan: r.plan,
    months: r.months,
    priceVnd: r.priceVnd,
    // Số tiền dạng chữ cho tiện đọc trong thông báo (Telegram/Slack qua n8n).
    priceText: `${r.priceVnd.toLocaleString('vi-VN')}đ`,
    contact: {
      name: r.contactName,
      email: r.contactEmail,
      phone: r.phone,
      company: r.company ?? null,
      website: r.website ?? null,
      note: r.note ?? null,
    },
    account: { userId: r.userId, email: r.userEmail },
    locale: r.locale ?? null,
    utm: r.utm ?? null,
    appUrl: appUrl ?? null,
  };
}

export interface NotifyResult {
  sent: boolean;
  skipped?: boolean; // chưa cấu hình URL → coi như tắt
  error?: string;
}

export async function notifyPlanRequest(r: PlanRequest): Promise<NotifyResult> {
  const url = planRequestWebhookUrl();
  if (!url) return { sent: false, skipped: true };
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(planRequestPayload(r, process.env.APP_URL)),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    });
    if (!res.ok) return { sent: false, error: `webhook ${res.status}` };
    return { sent: true };
  } catch (e) {
    return { sent: false, error: e instanceof Error ? e.message : 'webhook failed' };
  }
}
