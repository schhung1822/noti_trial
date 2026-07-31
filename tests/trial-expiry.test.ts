// Gói DÙNG THỬ 7 ngày: đang trong hạn thì giữ quyền như Pro, HẾT hạn thì tự rơi về free
// (không cần cron). Kho dữ liệu được mock trong bộ nhớ — không chạm .data thật.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Subscription } from '@/lib/billing/subscription';

const state = vi.hoisted(() => ({ store: {} as Record<string, Subscription> }));

// Ép driver FILE (không Prisma) rồi mock luôn lớp đọc/ghi JSON.
vi.mock('@/lib/data/repos', () => ({ storageDriver: () => 'file' }));
vi.mock('@/lib/data/json-store', () => ({
  readJson: async () => state.store,
  mutateJson: async (
    _file: string,
    _fallback: unknown,
    fn: (cur: Record<string, Subscription>) => [Record<string, Subscription>, unknown],
  ) => {
    const [next, out] = fn(state.store);
    state.store = next;
    return out;
  },
}));

import { getSubscription, listSubscriptions, startTrial } from '@/lib/billing/subscription';

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

beforeEach(() => {
  state.store = {};
});

describe('startTrial khi tài khoản được kích hoạt', () => {
  it('tài khoản mới → dùng thử 7 ngày, quyền gói trial', async () => {
    const s = await startTrial('u_new');
    expect(s.plan).toBe('trial');
    expect(s.status).toBe('trialing');
    const left = Date.parse(s.trialEndsAt!) - Date.now();
    expect(left).toBeGreaterThan(6.9 * DAY);
    expect(left).toBeLessThanOrEqual(7 * DAY);
  });

  it('gọi lại KHÔNG gia hạn dùng thử (idempotent)', async () => {
    const first = await startTrial('u_new');
    const second = await startTrial('u_new');
    expect(second.trialEndsAt).toBe(first.trialEndsAt);
  });

  it('KHÔNG hạ gói của người đang trả phí', async () => {
    state.store.u_paid = {
      userId: 'u_paid',
      plan: 'enterprise',
      status: 'active',
      billingCycle: 'yearly',
      currentPeriodEnd: new Date(Date.now() + 200 * DAY).toISOString(),
      updatedAt: ago(1),
    };
    const s = await startTrial('u_paid');
    expect(s.plan).toBe('enterprise');
    expect(s.status).toBe('active');
  });
});

describe('hết hạn dùng thử', () => {
  it('còn hạn → vẫn là trial', async () => {
    state.store.u = {
      userId: 'u',
      plan: 'trial',
      status: 'trialing',
      billingCycle: 'monthly',
      trialEndsAt: new Date(Date.now() + 2 * DAY).toISOString(),
      updatedAt: ago(5),
    };
    expect((await getSubscription('u')).plan).toBe('trial');
  });

  it('quá 7 ngày → tự về free (cả getSubscription lẫn listSubscriptions)', async () => {
    state.store.u = {
      userId: 'u',
      plan: 'trial',
      status: 'trialing',
      billingCycle: 'monthly',
      trialEndsAt: ago(1),
      updatedAt: ago(8),
    };
    const s = await getSubscription('u');
    expect(s.plan).toBe('free');
    expect(s.status).toBe('free');
    expect((await listSubscriptions())[0].plan).toBe('free');
  });

  it('chưa có bản ghi → lần đọc đầu tiên tạo luôn dùng thử', async () => {
    const s = await getSubscription('u_lazy');
    expect(s).toMatchObject({ plan: 'trial', status: 'trialing' });
    expect(state.store.u_lazy?.plan).toBe('trial'); // đã ghi lại kho
  });
});
