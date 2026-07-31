// YÊU CẦU ĐĂNG KÝ GÓI — khách bấm "Đăng ký gói" ở /billing rồi điền form liên hệ.
// Đây KHÔNG phải đơn hàng (chưa thanh toán, chưa kích hoạt gói): chỉ là lead để đội sales gọi lại.
// Hai driver như các store khác: Prisma (STORAGE_DRIVER=prisma) hoặc file .data/plan-requests.json.
import { randomBytes } from 'node:crypto';
import { globalFile } from '../data/biz-path';
import { mutateJson, readJson } from '../data/json-store';
import { storageDriver } from '../data/repos';
import { prisma } from '../prisma';
import type { PlanId } from './plans';

export type PlanRequestStatus = 'new' | 'contacted' | 'won' | 'lost';

export interface PlanRequestUtm {
  source?: string;
  medium?: string;
  campaign?: string;
  content?: string;
  term?: string;
}

export interface PlanRequest {
  id: string;
  userId: string;
  userEmail: string; // email của TÀI KHOẢN gửi yêu cầu
  plan: PlanId;
  months: number;
  priceVnd: number; // giá niêm yết lúc gửi (chốt lại, giá bảng có thể đổi sau)
  contactName: string;
  contactEmail: string; // email LIÊN HỆ khách nhập (có thể khác userEmail)
  phone: string;
  company?: string;
  website?: string;
  note?: string;
  status: PlanRequestStatus;
  utm?: PlanRequestUtm;
  locale?: string;
  notifiedAt?: string;
  notifyError?: string;
  createdAt: string;
}

type Store = Record<string, PlanRequest>;
const FILE = globalFile('plan-requests.json');
const isDb = () => storageDriver() === 'prisma';

type Row = {
  id: string;
  userId: string;
  userEmail: string;
  plan: string;
  months: number;
  priceVnd: number;
  contactName: string;
  contactEmail: string;
  phone: string;
  company: string | null;
  website: string | null;
  note: string | null;
  status: string;
  utm: unknown;
  locale: string | null;
  notifiedAt: Date | null;
  notifyError: string | null;
  createdAt: Date;
};

function out(r: Row): PlanRequest {
  return {
    id: r.id,
    userId: r.userId,
    userEmail: r.userEmail,
    plan: r.plan as PlanId,
    months: r.months,
    priceVnd: r.priceVnd,
    contactName: r.contactName,
    contactEmail: r.contactEmail,
    phone: r.phone,
    company: r.company ?? undefined,
    website: r.website ?? undefined,
    note: r.note ?? undefined,
    status: r.status as PlanRequestStatus,
    utm: (r.utm as PlanRequestUtm | null) ?? undefined,
    locale: r.locale ?? undefined,
    notifiedAt: r.notifiedAt?.toISOString(),
    notifyError: r.notifyError ?? undefined,
    createdAt: r.createdAt.toISOString(),
  };
}

function data(r: PlanRequest) {
  return {
    userId: r.userId,
    userEmail: r.userEmail,
    plan: r.plan,
    months: r.months,
    priceVnd: r.priceVnd,
    contactName: r.contactName,
    contactEmail: r.contactEmail,
    phone: r.phone,
    company: r.company ?? null,
    website: r.website ?? null,
    note: r.note ?? null,
    status: r.status,
    utm: (r.utm as object | undefined) ?? undefined,
    locale: r.locale ?? null,
    notifiedAt: r.notifiedAt ? new Date(r.notifiedAt) : null,
    notifyError: r.notifyError ?? null,
    createdAt: new Date(r.createdAt),
  };
}

export type NewPlanRequest = Omit<
  PlanRequest,
  'id' | 'status' | 'createdAt' | 'notifiedAt' | 'notifyError'
>;

export async function createPlanRequest(input: NewPlanRequest): Promise<PlanRequest> {
  const req: PlanRequest = {
    ...input,
    id: 'prq_' + randomBytes(8).toString('hex'),
    status: 'new',
    createdAt: new Date().toISOString(),
  };
  if (isDb()) await prisma.planRequest.create({ data: { id: req.id, ...data(req) } });
  else
    await mutateJson<Store, void>(FILE, {}, (cur) => {
      cur[req.id] = req;
      return [cur, undefined];
    });
  return req;
}

// Ghi kết quả đẩy webhook. Không ném lỗi: yêu cầu đã lưu xong, đây chỉ là dấu vết vận hành.
export async function markPlanRequestNotified(id: string, error?: string): Promise<void> {
  const notifiedAt = error ? null : new Date();
  if (isDb()) {
    await prisma.planRequest
      .update({ where: { id }, data: { notifiedAt, notifyError: error ?? null } })
      .catch(() => {});
    return;
  }
  await mutateJson<Store, void>(FILE, {}, (cur) => {
    const r = cur[id];
    if (r) {
      if (error) {
        r.notifyError = error;
        delete r.notifiedAt;
      } else {
        r.notifiedAt = new Date().toISOString();
        delete r.notifyError;
      }
      cur[id] = r;
    }
    return [cur, undefined];
  });
}

export async function listPlanRequests(): Promise<PlanRequest[]> {
  if (isDb())
    return (await prisma.planRequest.findMany({ orderBy: { createdAt: 'desc' } })).map(out);
  const store = await readJson<Store>(FILE, {});
  return Object.values(store).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

// Yêu cầu GẦN NHẤT của một tài khoản — để /billing hiện "đã gửi yêu cầu, đang chờ liên hệ".
export async function getLastPlanRequest(userId: string): Promise<PlanRequest | null> {
  if (isDb()) {
    const row = await prisma.planRequest.findFirst({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
    return row ? out(row) : null;
  }
  return (await listPlanRequests()).find((r) => r.userId === userId) ?? null;
}
