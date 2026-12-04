// 채팅 알림: 내가 방금 보낸 메시지를 연결된 상대의 기기들로 웹 푸시.
// 배포: supabase secrets set VAPID_JWK_B64=<개인키> VAPID_SUBJECT=<사이트 주소>  &&  supabase functions deploy notify
// 공개키는 docs/config.js 의 VAPID_PUBLIC_KEY. 개인키는 서버 비밀값에만 둠.
import { createClient } from "npm:@supabase/supabase-js@2.119.0";
import { sendPush, unb64u } from "./webpush.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "content-type": "application/json" } });
const env = (k: string) => Deno.env.get(k) ?? "";
// 구독 주소는 사용자가 저장한 값이라, 알려진 푸시 서버로만 보냄 (서버가 아무 주소로나 요청하지 않게)
const PUSH_HOST = /^https:\/\/(web\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com)\//;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const admin = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer /, "");
  const { data: { user } } = await admin.auth.getUser(jwt);
  if (!user) return json({ error: "unauthorized" }, 401);
  let id: unknown;
  try { id = (await req.json())?.id; } catch { return json({ error: "bad_request" }, 400); }
  if (!Number.isSafeInteger(id)) return json({ error: "bad_request" }, 400);

  // 내가 방금 보낸 메시지만 (남의 메시지나 옛 메시지로 알림을 다시 보내지 못하게)
  const { data: msg } = await admin.from("messages").select("couple_id,sender,body,created_at").eq("id", id).maybeSingle();
  if (!msg || msg.sender !== user.id || Date.now() - new Date(msg.created_at).getTime() > 120_000) return json({ error: "not_found" }, 404);
  const { data: members } = await admin.from("couple_members").select("user_id").eq("couple_id", msg.couple_id);
  const partners = (members ?? []).map((m) => m.user_id).filter((u) => u !== user.id);
  if (!partners.length) return json({ sent: 0 });
  const [{ data: subs }, { data: me }] = await Promise.all([
    admin.from("push_subs").select("endpoint,p256dh,auth").in("user_id", partners),
    admin.from("profiles").select("nickname").eq("id", user.id).maybeSingle(),
  ]);

  const jwk = JSON.parse(new TextDecoder().decode(unb64u(env("VAPID_JWK_B64"))));
  const payload = JSON.stringify({ title: me?.nickname || "새 메시지", body: msg.body ? msg.body.slice(0, 120) : "사진을 보냈어요" });
  let sent = 0;
  await Promise.all((subs ?? []).filter((s) => PUSH_HOST.test(s.endpoint)).map(async (s) => {
    try {
      const r = await sendPush(s, payload, jwk, env("VAPID_SUBJECT"));
      if (r.ok) sent++;
      else if (r.status === 404 || r.status === 410) await admin.from("push_subs").delete().eq("endpoint", s.endpoint); // 알림을 끄거나 앱을 지운 기기
      else console.error("push", r.status, await r.text());
    } catch (e) { console.error(e); }
  }));
  return json({ sent });
});
