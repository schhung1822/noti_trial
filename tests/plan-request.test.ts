// Yêu cầu ĐĂNG KÝ GÓI: payload đẩy sang webhook + quy tắc bật/tắt URL.
// Không chạm DB: phần lưu là store dual-driver đã được kiểu hóa; ở đây khóa lại HỢP ĐỒNG dữ liệu
// gửi RA NGOÀI (webhook của đội sales) — thay đổi nó sẽ làm hỏng luồng n8n bên kia.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_PLAN_REQUEST_WEBHOOK,
  notifyPlanRequest,
  planRequestPayload,
  planRequestWebhookUrl,
} from '@/lib/billing/plan-request-notify';
import type { PlanRequest } from '@/lib/billing/plan-requests';

const REQ: PlanRequest = {
  id: 'prq_abc',
  userId: 'u_1',
  userEmail: 'chu@congty.vn',
  plan: 'enterprise',
  months: 6,
  priceVnd: 14_900_000,
  contactName: 'Nguyễn Văn A',
  contactEmail: 'a@congty.vn',
  phone: '0900000000',
  company: 'Công ty A',
  website: 'https://congty.vn',
  note: 'Cần tư vấn thêm',
  status: 'new',
  utm: { source: 'facebook' },
  locale: 'vi',
  createdAt: '2026-07-30T03:00:00.000Z',
};

afterEach(() => {
  delete process.env.PLAN_REQUEST_WEBHOOK_URL;
  vi.unstubAllGlobals();
});

describe('URL webhook', () => {
  it('không cấu hình → dùng webhook mặc định', () => {
    expect(planRequestWebhookUrl()).toBe(DEFAULT_PLAN_REQUEST_WEBHOOK);
    expect(DEFAULT_PLAN_REQUEST_WEBHOOK).toBe(
      'https://nextg.nextgency.vn/webhook/tool-content-ai/noti',
    );
  });

  it('đặt rỗng = TẮT gửi (không gọi fetch)', async () => {
    process.env.PLAN_REQUEST_WEBHOOK_URL = '';
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(planRequestWebhookUrl()).toBe('');
    await expect(notifyPlanRequest(REQ)).resolves.toEqual({ sent: false, skipped: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('đặt URL khác → gửi tới đó', () => {
    process.env.PLAN_REQUEST_WEBHOOK_URL = 'https://hook.test/noti';
    expect(planRequestWebhookUrl()).toBe('https://hook.test/noti');
  });
});

describe('payload gửi webhook', () => {
  it('đủ thông tin liên hệ + gói + giá dạng chữ', () => {
    expect(planRequestPayload(REQ, 'https://app.test')).toEqual({
      event: 'plan_request.created',
      id: 'prq_abc',
      createdAt: '2026-07-30T03:00:00.000Z',
      plan: 'enterprise',
      months: 6,
      priceVnd: 14_900_000,
      priceText: '14.900.000đ',
      contact: {
        name: 'Nguyễn Văn A',
        email: 'a@congty.vn',
        phone: '0900000000',
        company: 'Công ty A',
        website: 'https://congty.vn',
        note: 'Cần tư vấn thêm',
      },
      account: { userId: 'u_1', email: 'chu@congty.vn' },
      locale: 'vi',
      utm: { source: 'facebook' },
      appUrl: 'https://app.test',
    });
  });

  it('trường tùy chọn thiếu → null, KHÔNG bịa dữ liệu', () => {
    const p = planRequestPayload({
      ...REQ,
      company: undefined,
      website: undefined,
      note: undefined,
      utm: undefined,
      locale: undefined,
    });
    expect(p.contact.company).toBeNull();
    expect(p.contact.website).toBeNull();
    expect(p.contact.note).toBeNull();
    expect(p.utm).toBeNull();
    expect(p.locale).toBeNull();
    expect(p.appUrl).toBeNull();
  });
});

describe('gửi webhook', () => {
  it('2xx → sent', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
    await expect(notifyPlanRequest(REQ)).resolves.toEqual({ sent: true });
  });

  it('lỗi HTTP → báo lỗi nhưng KHÔNG ném (đăng ký vẫn thành công)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 500 })));
    await expect(notifyPlanRequest(REQ)).resolves.toEqual({ sent: false, error: 'webhook 500' });
  });

  it('mạng lỗi/timeout → trả error, không ném', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('timeout');
      }),
    );
    await expect(notifyPlanRequest(REQ)).resolves.toEqual({ sent: false, error: 'timeout' });
  });

  it('gửi đúng phương thức + JSON body', async () => {
    const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await notifyPlanRequest(REQ);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(DEFAULT_PLAN_REQUEST_WEBHOOK);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body)).id).toBe('prq_abc');
  });
});
