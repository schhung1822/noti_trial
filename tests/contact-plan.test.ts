// Bảng giá GÓI LIÊN HỆ (gói duy nhất bán ở /billing) + gói DÙNG THỬ 7 ngày.
// Giá là số bán hàng chốt cứng → test khóa lại đúng con số, tránh ai đó "tính lại" cho lệch.
import { describe, expect, it } from 'vitest';
import {
  CONTACT_BASE_MONTHLY_VND,
  contactCycle,
  contactCycles,
  DEFAULT_PLANS,
  findContactCycle,
  PLAN_ORDER,
  TRIAL_DAYS,
} from '@/lib/billing/plans';
import { newTrialSubscription } from '@/lib/billing/subscription';

describe('bảng giá gói Liên hệ', () => {
  it('đúng 3 chu kỳ 3/6/12 tháng với giá niêm yết', () => {
    expect(contactCycles().map((c) => [c.months, c.priceVnd])).toEqual([
      [3, 9_000_000],
      [6, 14_900_000],
      [12, 23_900_000],
    ]);
  });

  it('3 tháng = giá chuẩn (không giảm), 3tr/tháng', () => {
    const c = findContactCycle(3)!;
    expect(c.savePct).toBe(0);
    expect(c.perMonthVnd).toBe(3_000_000);
    expect(c.listPriceVnd).toBe(9_000_000);
    expect(c.featured).toBeUndefined();
  });

  it('6 tháng = gói chủ lực, ~2.48tr/tháng, tiết kiệm ~17%', () => {
    const c = findContactCycle(6)!;
    expect(c.featured).toBe(true);
    expect(c.perMonthVnd).toBe(2_483_000);
    expect(c.savePct).toBe(17);
    expect(c.listPriceVnd).toBe(18_000_000);
  });

  it('12 tháng ~1.99tr/tháng, tiết kiệm ~34%', () => {
    const c = findContactCycle(12)!;
    expect(c.perMonthVnd).toBe(1_992_000);
    expect(c.savePct).toBe(34);
    expect(c.listPriceVnd).toBe(36_000_000);
  });

  it('giá chuẩn dùng làm gốc tính tiết kiệm = 3tr/tháng', () => {
    expect(CONTACT_BASE_MONTHLY_VND).toBe(3_000_000);
    // Không giảm → savePct = 0 dù chu kỳ nào.
    expect(contactCycle({ months: 12, priceVnd: CONTACT_BASE_MONTHLY_VND * 12 }).savePct).toBe(0);
  });

  it('chu kỳ không có trong bảng → null (server không nhận số tháng lạ)', () => {
    expect(findContactCycle(1)).toBeNull();
    expect(findContactCycle(24)).toBeNull();
  });
});

describe('gói dùng thử 7 ngày', () => {
  it('hạn mức & tính năng y như Pro nhưng miễn phí', () => {
    const trial = DEFAULT_PLANS.trial;
    const pro = DEFAULT_PLANS.pro;
    expect(trial.articlesPerMonth).toBe(pro.articlesPerMonth);
    expect(trial.socialReportsPerMonth).toBe(pro.socialReportsPerMonth);
    expect(trial.maxSeats).toBe(pro.maxSeats);
    expect(trial.maxCmsConnections).toBe(pro.maxCmsConnections);
    expect(trial.models).toBe(pro.models);
    expect(trial.features).toEqual(pro.features);
    expect(trial.trialDays).toBe(7);
    expect(trial.priceVndMonthly).toBe(0);
    expect(trial.priceUsdMonthly).toBe(0);
  });

  it('KHÔNG nằm trong bậc gói bán (PLAN_ORDER) — dùng thử không phải gói để mua', () => {
    expect(PLAN_ORDER).not.toContain('trial');
  });

  it('bản ghi mới: trialing + hết hạn sau đúng 7 ngày', () => {
    const now = Date.parse('2026-07-30T10:00:00.000Z');
    const s = newTrialSubscription('u_1', now);
    expect(s).toMatchObject({ userId: 'u_1', plan: 'trial', status: 'trialing' });
    expect(s.trialEndsAt).toBe(new Date(now + TRIAL_DAYS * 86_400_000).toISOString());
    expect(TRIAL_DAYS).toBe(7);
  });
});
