import { NextResponse } from 'next/server';
import { guard } from '@/lib/auth/current';
import { findById } from '@/lib/auth/users';
import { memberRole } from '@/lib/store/biz';
import { listGrantsForBiz, revokeGrant } from '@/lib/oauth/store';

export const dynamic = 'force-dynamic';

// Ứng dụng đã kết nối qua OAuth (Claude, ChatGPT, Cursor...) - CHỈ chủ/quản trị xem & ngắt kết nối,
// giống quản lý API token.
async function requireManager(bizId: string) {
  const g = await guard();
  if ('response' in g) return { error: g.response as NextResponse };
  const role = await memberRole(bizId, g.user.id);
  if (role !== 'owner' && role !== 'admin') {
    return { error: NextResponse.json({ error: 'Không đủ quyền.' }, { status: 403 }) };
  }
  return { userId: g.user.id };
}

export async function GET(_req: Request, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const chk = await requireManager(id);
  if ('error' in chk) return chk.error;
  const grants = await listGrantsForBiz(id);
  const names = new Map<string, string>();
  for (const uid of new Set(grants.map((g) => g.userId))) {
    const u = await findById(uid);
    names.set(uid, u ? u.name || u.email : '');
  }
  return NextResponse.json({
    grants: grants.map((g) => ({ ...g, userName: names.get(g.userId) ?? '' })),
  });
}

// DELETE ?grantId=... → ngắt kết nối (thu hồi access + refresh token của grant đó).
export async function DELETE(req: Request, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const chk = await requireManager(id);
  if ('error' in chk) return chk.error;
  const grantId = new URL(req.url).searchParams.get('grantId');
  if (!grantId) return NextResponse.json({ error: 'Thiếu grantId' }, { status: 400 });
  const ok = await revokeGrant(id, grantId);
  if (!ok) return NextResponse.json({ error: 'Không tìm thấy kết nối' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
