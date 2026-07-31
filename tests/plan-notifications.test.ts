// Thông báo vòng đời GÓI CƯỚC (chuông trong app): kích hoạt sau thanh toán, sắp hết hạn, đã hết hạn.
// KHÔNG chạm file dữ liệu thật: phần quyết định là hàm thuần, phần I/O được mock.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Subscription } from '@/lib/billing/subscription';

// ─── Mock lớp I/O: 2 biz thuộc cùng một chủ, kho thông báo trong bộ nhớ ───
const state = vi.hoisted(() => ({
  subs: [] as Subscription[],
  notifs: [] as Array<{ bizId: string; userId: string; type: string; planId?: string; expiresAt?: string }>,
  currentBiz: '',
}));

vi.mock('@/lib/billing/subscription', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/billing/subscription')>()),
  listSubscriptions: async () => state.subs,
}));

vi.mock('@/lib/store/biz', () => ({
  listBizesOwnedBy: async (ownerId: string) =>
    ownerId === 'u_owner' ? [{ id: 'biz_a', ownerId }, { id: 'biz_b', ownerId }] : [],
}));

vi.mock('@/lib/biz/context', () => ({
  runWithBiz: async (ctx: { bizId: string }, fn: () => Promise<unknown>) => {
    state.currentBiz = ctx.bizId;
    return fn();
  },
}));

vi.mock('@/lib/store/notifications', () => ({
  addNotif: async (userId: string, input: { type: string; planId?: string; expiresAt?: string }) => {
    state.notifs.push({ bizId: state.currentBiz, userId, ...input });
  },
  hasNotifForExpiry: async (userId: string, type: string, expiresAt: string) =>
    state.notifs.some(
      (n) => n.bizId === state.currentBiz && n.userId === userId && n.type === type && n.expiresAt === expiresAt,
    ),
}));

import {
  EXPIRY_WARN_DAYS,
  notifyPlanActivated,
  planNoticeFor,
  scanPlanExpiryNotifications,
} from '@/lib/billing/plan-notifications';

const DAY = 86_400_000;
const NOW = Date.parse('2026-07-27T00:00:00.000Z');
const at = (days: number) => new Date(NOW + days * DAY).toISOString();

function sub(p: Partial<Subscription>): Subscription {
  return {
    userId: 'u_owner',
    plan: 'pro',
    status: 'active',
    billingCycle: 'monthly',
    updatedAt: at(-30),
    ...p,
  };
}

beforeEach(() => {
  state.subs = [];
  state.notifs = [];
  state.currentBiz = '';
});

describe('planNoticeFor — quyết định có bắn thông báo hay không', () => {
  it('gói active hết hạn trong cửa sổ nhắc → planExpiring', () => {
    const n = planNoticeFor(sub({ currentPeriodEnd: at(3) }), NOW);
    expect(n).toEqual({ type: 'planExpiring', expiresAt: at(3) });
  });

  it('gói active còn xa hơn cửa sổ nhắc → không bắn', () => {
    expect(planNoticeFor(sub({ currentPeriodEnd: at(EXPIRY_WARN_DAYS + 1) }), NOW)).toBeNull();
  });

  it('đúng biên cửa sổ nhắc (= warnDays) → vẫn bắn', () => {
    expect(planNoticeFor(sub({ currentPeriodEnd: at(EXPIRY_WARN_DAYS) }), NOW)?.type).toBe('planExpiring');
  });

  it('gói past_due (đã quá hạn, còn trong ân hạn) → planExpired', () => {
    const n = planNoticeFor(sub({ status: 'past_due', currentPeriodEnd: at(-1) }), NOW);
    expect(n).toEqual({ type: 'planExpired', expiresAt: at(-1) });
  });

  it('bản dùng thử sắp hết → planExpiring theo trialEndsAt', () => {
    const n = planNoticeFor(sub({ status: 'trialing', trialEndsAt: at(2), currentPeriodEnd: undefined }), NOW);
    expect(n).toEqual({ type: 'planExpiring', expiresAt: at(2) });
  });

  it('gói free / không có mốc hết hạn / mốc dị dạng → không bắn', () => {
    expect(planNoticeFor(sub({ plan: 'free', currentPeriodEnd: at(1) }), NOW)).toBeNull();
    expect(planNoticeFor(sub({ currentPeriodEnd: undefined }), NOW)).toBeNull();
    expect(planNoticeFor(sub({ currentPeriodEnd: 'không-phải-ngày' }), NOW)).toBeNull();
  });

  it('gói đã bị hạ về free sau ân hạn (status free) → không bắn nữa', () => {
    expect(planNoticeFor(sub({ plan: 'free', status: 'free', currentPeriodEnd: at(-10) }), NOW)).toBeNull();
  });
});

describe('scanPlanExpiryNotifications — ghi thông báo, chống trùng', () => {
  // scanPlanExpiryNotifications đọc Date.now() thật, còn các mốc trong test tính từ NOW cố định →
  // phải GIẢ đồng hồ, không thì test tự hỏng khi ngày thật đi qua NOW. Chỉ giả Date (setTimeout,
  // promise… vẫn thật) để không ảnh hưởng await.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('ghi thông báo vào MỌI biz mà chủ tài khoản sở hữu', async () => {
    state.subs = [sub({ currentPeriodEnd: at(2) })];
    const res = await scanPlanExpiryNotifications();
    expect(res).toEqual({ expiring: 2, expired: 0 });
    expect(state.notifs.map((n) => n.bizId).sort()).toEqual(['biz_a', 'biz_b']);
    expect(state.notifs[0]).toMatchObject({ type: 'planExpiring', planId: 'pro', expiresAt: at(2) });
  });

  it('chạy lại KHÔNG tạo thêm bản trùng (cron quét mỗi phút)', async () => {
    state.subs = [sub({ currentPeriodEnd: at(2) })];
    await scanPlanExpiryNotifications();
    const res2 = await scanPlanExpiryNotifications();
    expect(res2).toEqual({ expiring: 0, expired: 0 });
    expect(state.notifs).toHaveLength(2); // vẫn chỉ 2 (mỗi biz 1)
  });

  it('sang KỲ MỚI (mốc hết hạn khác) thì được nhắc lại', async () => {
    state.subs = [sub({ currentPeriodEnd: at(2) })];
    await scanPlanExpiryNotifications();
    state.subs = [sub({ currentPeriodEnd: at(32) })]; // đã gia hạn
    await scanPlanExpiryNotifications(40); // nới cửa sổ để mốc mới lọt vào
    expect(state.notifs.filter((n) => n.expiresAt === at(32))).toHaveLength(2);
  });

  it('đếm riêng sắp hết hạn và đã hết hạn', async () => {
    state.subs = [
      sub({ currentPeriodEnd: at(2) }),
      sub({ userId: 'u_other', status: 'past_due', currentPeriodEnd: at(-1) }), // không sở hữu biz nào
    ];
    const res = await scanPlanExpiryNotifications();
    expect(res).toEqual({ expiring: 2, expired: 0 }); // u_other không có biz → không ghi được
  });
});

describe('notifyPlanActivated — sau khi thanh toán thành công', () => {
  it('ghi planActivated vào mọi biz của chủ, KHÔNG chống trùng (mỗi lần gia hạn là 1 sự kiện)', async () => {
    await notifyPlanActivated('u_owner', 'pro', at(30));
    await notifyPlanActivated('u_owner', 'pro', at(30));
    expect(state.notifs).toHaveLength(4);
    expect(state.notifs.every((n) => n.type === 'planActivated' && n.planId === 'pro')).toBe(true);
  });

  it('userId rỗng → không ghi gì', async () => {
    await notifyPlanActivated('', 'pro', at(30));
    expect(state.notifs).toHaveLength(0);
  });
});
