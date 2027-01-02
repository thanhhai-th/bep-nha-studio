import { serve } from "https://deno.land/std@0.224.0/http/server.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}

function decodeHtml(s: string) {
  return s
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function collectRecipeJsonLd(value: unknown, out: Record<string, unknown>[]) {
  if (Array.isArray(value)) { for (const x of value) collectRecipeJsonLd(x, out); return; }
  if (!value || typeof value !== "object") return;
  const obj = value as Record<string, unknown>;
  const type = obj["@type"];
  if ((typeof type === "string" && type.toLowerCase() === "recipe") ||
      (Array.isArray(type) && type.some(x => String(x).toLowerCase() === "recipe"))) out.push(obj);
  if (obj["@graph"]) collectRecipeJsonLd(obj["@graph"], out);
  for (const [k, v] of Object.entries(obj)) if (k !== "@graph" && typeof v === "object") collectRecipeJsonLd(v, out);
}

function htmlToText(html: string) {
  const jsonLd: Record<string, unknown>[] = [];
  for (const match of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { collectRecipeJsonLd(JSON.parse(match[1]), jsonLd); } catch { /* ignore malformed structured data */ }
  }
  const cleaned = decodeHtml(html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<!--([\s\S]*?)-->/g, " ")
    .replace(/<\/(p|div|li|h[1-6]|section|article|tr)>/gi, "\n")
    .replace(/<br\s*\/?\s*>/gi, "\n")
    .replace(/<[^>]+>/g, " "))
    .replace(/[\t\u00a0 ]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
  const structured = jsonLd.map(r => JSON.stringify(r)).join("\n");
  return { text: [structured, cleaned].filter(Boolean).join("\n\n").slice(0, 55000), hasRecipeJsonLd: jsonLd.length > 0 };
}

function validatePublicUrl(raw: string) {
  const u = new URL(raw);
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error("Chỉ hỗ trợ URL http hoặc https.");
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '::1' ||
      /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host === '0.0.0.0') {
    throw new Error("URL mạng nội bộ không được hỗ trợ.");
  }
  return u;
}

const systemPrompt = `Bạn là biên tập viên công thức nấu ăn của ứng dụng Bếp Nhà. Nhiệm vụ: trích xuất và chuẩn hóa công thức nguồn theo Master Prompt Bếp Nhà.

QUY TẮC BIÊN TẬP:
1. Tên món viết tự nhiên, chỉ viết hoa chữ cái đầu theo quy chuẩn tiếng Việt; không viết toàn bộ chữ in hoa.
2. Mô tả ngắn gọn, tự nhiên, hấp dẫn, không quảng cáo quá mức.
3. Nguyên liệu: mặc định một nhóm tên "Nguyên liệu món ăn". Chỉ tách nhóm khi món thực sự có các cấu phần riêng (ví dụ phần cá chiên, phần nước dùng, phần sốt). Mỗi nguyên liệu có tên, định lượng và đơn vị riêng. Giữ chính xác phân số, khoảng lượng, đơn vị và các ghi chú như vừa đủ/tùy thích. Không tự tạo định lượng còn thiếu.
4. Các bước: viết thành các công đoạn liền mạch, gộp thao tác liên quan, tránh chia thành quá nhiều câu/bullet nhỏ. Mỗi công đoạn là một bước; giữ thứ tự hợp lý. Chỉ điền số phút/nhiệt độ khi nguồn nêu rõ hoặc có dữ kiện rõ ràng; nếu không thì để null, không đoán.
5. Khẩu phần, thời gian chuẩn bị, thời gian chế biến, độ khó: chỉ điền khi nguồn cung cấp rõ. Không suy diễn. Difficulty chỉ nhận easy, medium, hard hoặc null.
6. Mẹo nấu ăn: chỉ trích xuất mẹo/lưu ý có trong nguồn. Không tự bịa mẹo như thể đó là nội dung nguồn. Nếu không có, trả mảng rỗng.
7. Loại bỏ quảng cáo, lời kêu gọi theo dõi, nội dung không liên quan, thông tin tác giả không cần thiết. Không sao chép phần văn xuôi dài không cần thiết.
8. Nếu nguồn thiếu trường nào, trả null hoặc mảng rỗng; không bịa. Giữ tên và lượng nguyên liệu chính xác nhất có thể.

Chỉ trả JSON hợp lệ theo schema: {"title":string,"title_en":string|null,"description":string|null,"servings":number|string|null,"prep_minutes":number|null,"cook_minutes":number|null,"difficulty":"easy"|"medium"|"hard"|null,"ingredients":[{"group_name":string,"items":[{"name":string,"quantity":string|null,"unit":string|null,"optional":boolean}]}],"steps":[{"instruction":string,"minutes":number|null,"temperature_c":number|null}],"tips":[string],"source_url":string|null,"review_notes":[string]}. Không thêm markdown hoặc lời dẫn.`;

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const auth = req.headers.get("Authorization") || "";
    if (!auth.startsWith("Bearer ")) return json({ error: "Cần đăng nhập Admin trước khi dùng AI." }, 401);
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const authCheck = await fetch(`${supabaseUrl}/auth/v1/user`, { headers: { apikey: anonKey, Authorization: auth } });
    if (!authCheck.ok) return json({ error: "Phiên đăng nhập không hợp lệ hoặc đã hết hạn." }, 401);
    const user = await authCheck.json();
    const profileRes = await fetch(`${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=role`, {
      headers: { apikey: anonKey, Authorization: auth },
    });
    if (!profileRes.ok) return json({ error: "Không kiểm tra được quyền Admin." }, 403);
    const profiles = await profileRes.json();
    if (!Array.isArray(profiles) || profiles[0]?.role !== "admin") return json({ error: "Tài khoản chưa có quyền Admin." }, 403);

    const body = await req.json();
    const sourceUrl = typeof body.source_url === "string" ? body.source_url.trim() : "";
    const sourceText = typeof body.source_text === "string" ? body.source_text.trim() : "";
    if (!sourceUrl && !sourceText) return json({ error: "Cần cung cấp URL hoặc nội dung công thức." }, 400);
    if (sourceText.length > 55000) return json({ error: "Nội dung quá dài. Vui lòng chia nhỏ bài viết hoặc chỉ dán phần công thức." }, 413);

    let extracted = sourceText;
    let resolvedUrl: string | null = null;
    if (sourceUrl) {
      const u = validatePublicUrl(sourceUrl);
      resolvedUrl = u.toString();
      const response = await fetch(u, { headers: { "User-Agent": "Mozilla/5.0 (compatible; BepNhaRecipeImporter/1.0)", "Accept": "text/html,application/xhtml+xml" }, signal: AbortSignal.timeout(18000), redirect: "follow" });
      if (response.url) validatePublicUrl(response.url);
      if (!response.ok) throw new Error(`Website trả về HTTP ${response.status}. Hãy copy nội dung công thức và dán vào ô văn bản.`);
      const contentType = response.headers.get("content-type") || "";
      if (!contentType.includes("text/html") && !contentType.includes("application/xhtml+xml")) throw new Error("URL không trả về trang HTML. Hãy copy nội dung công thức và dán vào ô văn bản.");
      const html = (await response.text()).slice(0, 2_500_000);
      const parsed = htmlToText(html);
      extracted = [sourceText, parsed.text].filter(Boolean).join("\n\n--- NỘI DUNG TRÍCH XUẤT TỪ WEBSITE ---\n\n");
      if (extracted.length > 55000) extracted = extracted.slice(0, 55000);
    }
    if (!extracted.trim()) throw new Error("Không trích xuất được nội dung. Hãy dán nội dung bài viết thủ công.");

    const apiKey = Deno.env.get("OPENAI_API_KEY");
    if (!apiKey) return json({ error: "Supabase chưa được cấu hình secret OPENAI_API_KEY." }, 500);
    const aiRes = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: Deno.env.get("OPENAI_MODEL") || "gpt-4.1-mini",
        temperature: 0.2,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: `Nguồn URL: ${resolvedUrl || "Không có"}\n\nNội dung nguồn:\n${extracted}` },
        ],
      }),
      signal: AbortSignal.timeout(60000),
    });
    const aiBody = await aiRes.json();
    if (!aiRes.ok) throw new Error(aiBody?.error?.message || `OpenAI API lỗi HTTP ${aiRes.status}`);
    const content = aiBody?.choices?.[0]?.message?.content;
    if (!content) throw new Error("AI không trả về nội dung công thức.");
    const recipe = JSON.parse(content);
    recipe.source_url = resolvedUrl || recipe.source_url || null;
    recipe.ingredients = Array.isArray(recipe.ingredients) ? recipe.ingredients : [];
    recipe.steps = Array.isArray(recipe.steps) ? recipe.steps : [];
    recipe.tips = Array.isArray(recipe.tips) ? recipe.tips : [];
    recipe.review_notes = Array.isArray(recipe.review_notes) ? recipe.review_notes : [];
    return json({ recipe, source: { url: resolvedUrl, used_url_extraction: !!sourceUrl } });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 400);
  }
});
