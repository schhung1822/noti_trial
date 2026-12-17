import { baseUrlFromHeaders } from '@/lib/base-url';
import { protectedResourceMetadata } from '@/lib/oauth/config';
import { corsPreflight, oauthJson } from '@/lib/oauth/http';

export const dynamic = 'force-dynamic';

// RFC 9728. Phục vụ qua rewrite ở next.config: /.well-known/oauth-protected-resource[/api/mcp].
export async function GET(req: Request) {
  return oauthJson(protectedResourceMetadata(baseUrlFromHeaders(req.headers)));
}

export const OPTIONS = corsPreflight;
