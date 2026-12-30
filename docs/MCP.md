# MCP server

App có sẵn một **MCP server** (Model Context Protocol) để các trợ lý AI như Claude (Claude Code,
Claude Desktop, claude.ai), Cursor, ChatGPT… làm việc trực tiếp với dữ liệu nội dung của một biz.

- **Endpoint:** `POST {APP_URL}/api/mcp`, transport *Streamable HTTP*, chế độ stateless, trả JSON.
- **Xác thực:** header `Authorization: Bearer ...`, nhận 2 loại token. Gói của biz phải có tính năng
  **API**; biz hạ gói thì mọi token ngừng hoạt động ngay.
  - **OAuth 2.1** (`sgo_...`): dành cho connector của Claude (claude.ai / Claude Desktop), ChatGPT, Cursor.
    Người dùng chỉ dán URL `https://<domain>/api/mcp`, bấm Connect, đăng nhập và chọn biz. Xem mục *OAuth* bên dưới.
  - **API token của biz** (`sg_...`, tạo ở Biz → API token, giống `/api/v1`): cho Claude Code, curl, script.
- **Phạm vi dữ liệu:** chỉ biz sở hữu token. Mỗi tool chạy trong `runWithBiz` của token.
- **Giới hạn tần suất:** 120 request/phút cho mỗi token + IP. Body tối đa 12 MB (để `upload_image` nhận ảnh ≤ 8 MB).
- Code: [src/lib/mcp/server.ts](../src/lib/mcp/server.ts) (tool), [src/app/api/mcp/route.ts](../src/app/api/mcp/route.ts) (HTTP + auth),
  [src/lib/oauth/](../src/lib/oauth/) (OAuth).

## Tool

| Tool | Loại | Việc |
|------|------|------|
| `list_articles` | đọc | Liệt kê bài (lọc `status`, `locale`, `query`; phân trang `limit`/`offset`) kèm 3 điểm |
| `get_article` | đọc | Đọc đầy đủ một bài (markdown, meta, slug, keyword, điểm, trạng thái duyệt) |
| `score_content` | tính | Chấm SEO/AEO/GEO cho markdown bất kỳ, không lưu gì |
| `score_article` | tính | Chấm lại một bài đã lưu theo nội dung hiện tại |
| `create_draft_article` | ghi | Tạo bài **mới** ở trạng thái `draft`, tự chấm điểm. Không ghi đè bài có sẵn |
| `list_keyword_sets` / `get_keyword_set` | đọc | Bộ từ khóa đã nghiên cứu (lọc theo cluster, `seo`/`geo`) |
| `list_content_plans` / `get_content_plan` | đọc | Content plan và các bài dự kiến |
| `list_connections` | đọc | Site CMS đã kết nối. **Không bao giờ trả credential** |
| `search_images` | đọc | Tìm ảnh giấy phép tự do (Pexels / Openverse) |
| `upload_image` | ghi* | Nhận 1 file ảnh base64 từ trợ lý AI vào thư viện của biz, không tốn hạn mức AI |
| `generate_image` | ghi** | Tạo ảnh AI bằng key AI của hệ thống, tính vào hạn mức AI của biz |
| `set_article_images` | ghi* | Đặt ảnh bìa, chèn tối đa 6 ảnh vào bài (lưu Revision trước) |
| `preview_publish` | ghi* (bước 1) | Bản xem trước, cảnh báo, khác biệt với bài trên site, `confirmToken` |
| `publish_article` | ghi* (bước 2) | Đăng / cập nhật lên site thật bằng đúng `confirmToken` |

`*` Chỉ chạy khi biz bật quyền ghi (xem dưới). `**` Cần bật thêm quyền dùng key AI của hệ thống.

Chấm điểm dùng đúng `buildScoreInput` + `scoreSeo`/`scoreAeo`/`scoreGeo` của app, nên điểm khớp với editor.

### Quyền ghi (mặc định TẮT)

Chủ/quản trị bật tại **Biz → API token → “Cho phép trợ lý AI (MCP) tạo ảnh và đăng bài”**. Áp cho cả token
`sg_` lẫn ứng dụng OAuth của biz. Mặc định tắt để những token / ứng dụng cấp quyền trước đây không tự có thêm
quyền. Mỗi lần gọi còn kiểm: người cấp token vẫn là chủ/quản trị, biz không bị khóa, gói còn API.

Ô thứ hai **“Cho phép MCP dùng API key AI của hệ thống để tạo ảnh”** (cũng mặc định tắt, chỉ bật được khi ô
trên đang bật) mở `generate_image`. Khi tắt, mọi việc qua MCP đều không tốn hạn mức AI của biz: trợ lý tự viết
bài, tự lo ảnh (`search_images`, `upload_image` hoặc link ảnh công khai đưa thẳng vào `set_article_images`).

### Ảnh

- `search_images`: dùng Pexels khi máy chủ có `PEXELS_API_KEY` (key miễn phí). Không có key → Openverse
  (chỉ CC0 / Public Domain), **giới hạn rất thấp** (khoảng 10 lượt tìm/ngày cho mỗi IP).
- `upload_image`: trợ lý gửi file ảnh dạng base64 (có hoặc không có tiền tố `data:image/...;base64,`), tối đa
  8 MB, chỉ JPEG/PNG/WebP/GIF/AVIF. Ảnh bìa lưu JPEG, ảnh trong bài lưu WebP. Chỉ client đọc được file ảnh
  (Claude Code, Claude Desktop, Cursor...) mới gửi được; ảnh chỉ hiện trong khung chat thường không có bytes để
  gửi. Reverse proxy phải cho body ≥ 12 MB (nginx `client_max_body_size`, mặc định chỉ 1m).
- `generate_image`: cần bật quyền dùng key AI của hệ thống, và API key OpenAI, Gemini hoặc Kie.ai; dùng cấu
  hình "Cài đặt ảnh AI" của biz.
- `set_article_images`: ảnh ngoài được tải về thư viện của biz (từ chối SVG). Ảnh lấp vào ô ảnh trống trước,
  hoặc đặt theo `afterHeading`, còn lại rải đều các mục H2/H3.
- Khi đăng: WordPress nhận ảnh vào Media; Nextgency nhận ảnh bìa qua `thumbnailUpload`, còn **ảnh trong bài
  được trỏ về `{APP_URL}/generated/...`** nên `APP_URL` phải công khai (nếu không sẽ bị chặn đăng).

### Đăng bài: 2 bước

1. `preview_publish` - không ghi gì; trả nội dung sắp gửi, cảnh báo, khác biệt theo dòng khi cập nhật, và
   `confirmToken` (sống 15 phút).
2. `publish_article` - chỉ chạy khi token khớp đúng nội dung, site và trạng thái đã xem. Bài hoặc tham số đổi
   → phải xem trước lại. Gọi lại cùng token sau khi đã đăng không tạo bài thứ hai.

Token chứng minh "đã xem trước và nội dung không đổi", **không chứng minh con người đã đồng ý**: sự đồng ý đến
từ người dùng trong trợ lý AI và hộp xin phép tool của client. Đừng đặt "luôn cho phép" cho `publish_article`.

Tạo ảnh AI có thể mất hơn 60 giây: nếu chạy sau nginx, tăng `proxy_read_timeout` cho `/api/mcp`.

### Cố ý KHÔNG có

- **Sửa chữ / xóa bài:** làm trong app (ghi đè bài phải tạo Revision và duyệt diff, CLAUDE.md §5).
- **Viết bài / nghiên cứu từ khóa bằng AI của app:** trợ lý AI tự viết rồi gọi `create_draft_article`.

## OAuth

Theo đặc tả *MCP Authorization*: RFC 9728, RFC 8414, RFC 7591 (Dynamic Client Registration), PKCE S256
bắt buộc, RFC 7009 (revoke). Không cần cấu hình gì thêm ngoài **`APP_URL`** đúng domain công khai (vd
`https://app.nextgency.vn`): issuer và mọi URL trong metadata lấy từ biến này.

| Endpoint | Việc |
|----------|------|
| `GET /.well-known/oauth-protected-resource[/api/mcp]` | Metadata resource: authorization server nào cấp token cho `/api/mcp` |
| `GET /.well-known/oauth-authorization-server` | Metadata authorization server |
| `POST /api/oauth/register` | Client tự đăng ký (giới hạn 20 lần/giờ/IP) |
| `GET /oauth/authorize` | Trang đồng ý: đăng nhập → chọn biz → Cho phép / Từ chối |
| `POST /api/oauth/token` | Đổi mã (kèm `code_verifier`) hoặc refresh token lấy access token |
| `POST /api/oauth/revoke` | Client thu hồi token |

- `/api/mcp` trả `401` kèm `WWW-Authenticate: Bearer resource_metadata="..."` khi thiếu/sai token → client tự
  khám phá và mở trang đăng nhập.
- Chỉ **chủ hoặc quản trị** của biz có gói API mới cấp quyền được (giống tạo API token). Quyền được kiểm
  lại ở mỗi request: bị hạ quyền / xóa khỏi biz / biz bị khóa / hạ gói → token hết tác dụng ngay.
- Access token sống 1 giờ; refresh token 30 ngày, **xoay vòng** mỗi lần làm mới. Refresh cũ bị dùng lại
  → coi là bị đánh cắp, thu hồi cả kết nối. Mã cấp quyền sống 10 phút, dùng 1 lần.
- Chỉ lưu **hash** của client secret / mã / token, trong `oauth-clients.json`, `oauth-codes.json`,
  `oauth-grants.json` (toàn cục, qua json-store nên chạy cả driver file lẫn prisma).
- redirect_uri: `https://`, `http://localhost|127.0.0.1` (đổi cổng được, RFC 8252) hoặc scheme app native
  (vd `cursor://`). Phải khớp chính xác URI đã đăng ký.
- Quản lý: **Biz → API token → Ứng dụng đã kết nối (OAuth)** liệt kê app đã cấp quyền, bấm *Ngắt kết nối* để
  thu hồi ngay.

## Kết nối

### Claude (claude.ai, Claude Desktop) - custom connector

Settings → Connectors → *Add custom connector* → URL `https://<domain>/api/mcp`. **Để trống** OAuth Client
ID / Client Secret trong Advanced settings (Claude tự đăng ký). Bấm *Connect* → đăng nhập → chọn biz →
*Cho phép*. ChatGPT, Cursor làm tương tự.

### Claude Code (repo này)

File [.mcp.json](../.mcp.json) đã khai báo server `seo-geo`. Đặt biến môi trường trước khi chạy `claude`:

```powershell
$env:SEO_GEO_MCP_TOKEN = 'sg_...'
$env:SEO_GEO_MCP_URL = 'https://app.example.com/api/mcp'   # bỏ qua = http://localhost:3000/api/mcp
```

Hoặc thêm cho mọi dự án:

```bash
claude mcp add --transport http seo-geo https://app.example.com/api/mcp --header "Authorization: Bearer sg_..."
```

### Client khác không có OAuth

Khai báo server HTTP với URL `https://<domain>/api/mcp` và header `Authorization: Bearer sg_...`.
Client chỉ hỗ trợ stdio thì dùng cầu nối `npx mcp-remote https://<domain>/api/mcp` (tự chạy OAuth).

### Kiểm tra nhanh bằng curl

```bash
curl -s https://app.example.com/api/mcp \
  -H "Authorization: Bearer sg_..." \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Thêm tool mới

1. Đăng ký trong `createMcpServer` ở `src/lib/mcp/server.ts` bằng `server.registerTool`, input là
   schema Zod, bọc thân hàm trong `inBiz(...)` khi chạm dữ liệu của biz.
2. Đặt `annotations` đúng (`readOnlyHint`, `destructiveHint`…).
3. Không trả secret; trả bản rút gọn khi dữ liệu lớn.
4. Thêm test vào `tests/mcp-server.test.ts` và cập nhật bảng ở trên.
