import { baseUrlFromHeaders } from '@/lib/base-url';
import { authorizationServerMetadata } from '@/lib/oauth/config';
import { corsPreflight, oauthJson } from '@/lib/oauth/http';

export const dynamic = 'force-dynamic';

// RFC 8414. Phục vụ qua rewrite ở next.config: /.well-known/oauth-authorization-server[/...].
export async function GET(req: Request) {
  return oauthJson(authorizationServerMetadata(baseUrlFromHeaders(req.headers)));
}

export const OPTIONS = corsPreflight;
