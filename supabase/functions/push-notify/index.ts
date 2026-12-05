// Supabase Edge Function: push-notify
// Sends phone/desktop notifications (Web Push).
//
// Started two ways:
//   * by the database when an issue is flagged, a handover is written or an important
//     notice is posted, with the internal secret in the x-internal-secret header
//   * by "Send a test" in My account, with the person's session token (goes only to their devices)
// The database decides what to say and who gets it. No admin key is used.
//
// Secrets it needs (Supabase → Edge Functions → Secrets):
//   VAPID_PRIVATE_KEY – made on the Email alerts page by an admin
//   VAPID_SUBJECT     – optional, defaults to mailto:alerts@nbymanagementhub.com
// Deploy with "Verify JWT" OFF.

import webpush from "npm:web-push@3.6.7";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const secret = req.headers.get("x-internal-secret");
    const body = await req.json().catch(() => ({}));
    const token: string | undefined = body.token;
    if (!secret && !token) return json({ error: "Not signed in" }, 401);

    const apikey = req.headers.get("apikey") ?? Deno.env.get("SUPABASE_ANON_KEY") ?? "";
    const rpc = async (fn: string, args: Record<string, unknown>) => {
      const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/rpc/${fn}`, {
        method: "POST", headers: { apikey, "Content-Type": "application/json" }, body: JSON.stringify(args),
      });
      return { ok: r.ok, body: await r.json().catch(() => null) };
    };

    const t = token
      ? await rpc("app_push_test", { p_token: token })
      : await rpc("app_push_targets", { p_secret: secret, p_kind: body.kind, p_id: body.id });
    if (!t.ok) {
      const msg = String(t.body?.message ?? "");
      if (msg.includes("not_signed_in")) return json({ error: "Not signed in" }, 401);
      if (msg.includes("push_not_set_up")) return json({ error: "Phone notifications aren't turned on yet" }, 400);
      return json({ error: "Could not work out who to notify", detail: msg }, msg.includes("forbidden") ? 403 : 500);
    }
    if (t.body.skip) return json({ skipped: t.body.skip });

    const privateKey = Deno.env.get("VAPID_PRIVATE_KEY");
    if (!privateKey) return json({ error: "VAPID_PRIVATE_KEY secret isn't set in Supabase yet" }, 500);
    webpush.setVapidDetails(
      Deno.env.get("VAPID_SUBJECT") || "mailto:alerts@nbymanagementhub.com",
      t.body.public_key, privateKey.trim(),
    );

    const subs: { endpoint: string; keys: { p256dh: string; auth: string } }[] = t.body.subs ?? [];
    if (!subs.length) return json({ sent: 0, note: "No devices to notify" });

    const payload = JSON.stringify(t.body.message);
    const ok: string[] = [], gone: string[] = [], failed: string[] = [];
    await Promise.all(subs.map(async (s) => {
      try {
        await webpush.sendNotification(s, payload, { TTL: 60 * 60 * 12, urgency: "high" });
        ok.push(s.endpoint);
      } catch (e: any) {
        if (e?.statusCode === 404 || e?.statusCode === 410) gone.push(s.endpoint);
        else failed.push(`${e?.statusCode ?? ""} ${String(e?.body ?? e?.message ?? e).slice(0, 160)}`);
      }
    }));

    await rpc("app_push_result", token
      ? { p_secret: null, p_token: token, p_ok: ok, p_gone: gone }
      : { p_secret: secret, p_token: null, p_ok: ok, p_gone: gone });

    if (token && !ok.length) return json({ error: `Couldn't reach this device${failed[0] ? `: ${failed[0]}` : ""}`, gone: gone.length }, 502);
    return json({ sent: ok.length, gone: gone.length, failed });
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
