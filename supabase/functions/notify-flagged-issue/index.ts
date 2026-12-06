// Supabase Edge Function: notify-flagged-issue
// Called by the app when a maintenance issue is reported, again if it's flagged later,
// and with event "resolved" when it's marked as resolved.
// Emails everyone on the Alerts list using Resend. Flagged issues get the red "Flagged" email,
// others a plainer "New maintenance issue" email, and resolved ones a green "Resolved" email.
//
// Secrets it needs (Supabase → Edge Functions → Secrets):
//   RESEND_API_KEY – from resend.com
//   EMAIL_FROM     – e.g. "Management Hub <alerts@yourdomain.co.uk>"
//   APP_URL        – the GitHub Pages address of the app
//
// The app sends { token, issue_id } with its public key. This function never uses
// an admin key: it calls the database's app_flag_email_payload / app_flag_email_log
// functions with the caller's own session token, so it can only do what they can.
// Deploy with "Verify JWT" OFF – the token check happens in the database.

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const AREA: Record<string, string> = {
  gym_floor: "Gym Floor", pools: "Pools", spa: "Spa", courts: "Courts",
  changing_rooms: "Changing Rooms", clubroom: "Clubroom", plant_room: "Plant Room", reception: "Reception", outdoor: "Outdoor Areas", other: "Other",
};

const esc = (s: string) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

const ukDateTime = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", {
    timeZone: "Europe/London", day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: false,
  });

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

// Plain-text copy of the HTML. Emails with only HTML are more likely to be sent to junk.
const toText = (html: string) => html
  .replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gi, "$2: $1")
  .replace(/<\/td>\s*<td[^>]*>/gi, ": ")
  .replace(/<br\s*\/?>|<\/(p|div|tr|h\d|li)>/gi, "\n")
  .replace(/<li[^>]*>/gi, "- ")
  .replace(/<[^>]+>/g, "")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  try {
    const { token, issue_id, event } = await req.json();
    if (!token) return json({ error: "Not signed in" }, 401);
    if (!issue_id) return json({ error: "issue_id is required" }, 400);

    const apikey = req.headers.get("apikey") ?? Deno.env.get("SUPABASE_ANON_KEY") ?? "";
    const rpc = async (fn: string, args: Record<string, unknown>) => {
      const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/rpc/${fn}`, {
        method: "POST",
        headers: { apikey, "Content-Type": "application/json" },
        body: JSON.stringify(args),
      });
      const body = await r.json().catch(() => null);
      return { ok: r.ok, body };
    };

    // 1. The database checks the session and returns the issue and who to email.
    const p = await rpc("app_flag_email_payload", { p_token: token, p_issue: issue_id });
    if (!p.ok) {
      const msg = String(p.body?.message ?? "");
      if (msg.includes("not_signed_in")) return json({ error: "Not signed in" }, 401);
      if (msg.includes("not_found")) return json({ error: "Issue not found" }, 404);
      return json({ error: "Could not load the issue", detail: msg }, 500);
    }
    const { caller_name, issue, recipients, photos = [] } = p.body as {
      caller_name: string; issue: any; recipients: string[]; photos?: { mime: string; data: string }[];
    };
    const log = (to: string[], success: boolean, detail: string) =>
      rpc("app_flag_email_log", { p_token: token, p_issue: issue_id, p_recipients: to, p_success: success, p_detail: detail });

    if (!recipients.length) {
      await log([], false, "No one is on the Alerts list");
      return json({ error: "No one is on the Alerts list yet (Admin → Alerts)" }, 400);
    }
    if (!Deno.env.get("RESEND_API_KEY") || !Deno.env.get("EMAIL_FROM")) {
      await log(recipients, false, "RESEND_API_KEY or EMAIL_FROM secret not set");
      return json({ error: "Email isn't set up yet (Resend secrets missing in Supabase)" }, 500);
    }

    // 2. Build and send the email.
    const appUrl = Deno.env.get("APP_URL") ?? "";
    const link = appUrl ? `${appUrl.replace(/\/$/, "")}/#/maintenance/${issue.id}` : "";
    const area = AREA[issue.area] ?? issue.area;
    const resolved = event === "resolved";
    if (resolved && issue.status !== "resolved") return json({ error: "That issue isn't resolved" }, 400);
    const flagged = !resolved && Boolean(issue.flagged);
    const pri = String(issue.priority ?? "");
    const priLabel = pri.charAt(0).toUpperCase() + pri.slice(1);
    const subject = resolved
      ? `✓ Resolved: ${issue.title} (${area})`
      : `${flagged ? "⚑ Flagged maintenance issue" : "New maintenance issue"}: ${issue.title} (${area}, ${priLabel})`;
    const daysOpen = (Date.parse(issue.resolved_at ?? new Date().toISOString()) - Date.parse(issue.created_at)) / 86400000;
    const openFor = daysOpen < 1 ? "under a day" : `${Math.round(daysOpen)} day${Math.round(daysOpen) === 1 ? "" : "s"}`;
    const stripe = resolved ? "#17845a" : flagged ? "#e5484d" : "#5cc8d7";
    const heading = resolved ? "Maintenance issue resolved" : flagged ? "Maintenance issue flagged" : "New maintenance issue";
    const byline = resolved
      ? `Resolved by ${esc(issue.resolver_name || caller_name || "a member of staff")} on ${ukDateTime(issue.resolved_at ?? issue.resolved_logged_at ?? new Date().toISOString())}`
      : flagged
      ? `Flagged by ${esc(issue.flagger_name || caller_name || "a member of staff")} on ${ukDateTime(issue.flagged_at ?? new Date().toISOString())}`
      : `Reported by ${esc(issue.reporter_name || caller_name || "a member of staff")} on ${ukDateTime(issue.created_at ?? new Date().toISOString())}`;
    const sendPhotos = resolved ? [] : photos;

    const row = (label: string, value: string) =>
      `<tr><td style="padding:6px 14px 6px 0;color:#55707f;vertical-align:top;white-space:nowrap"><strong>${label}</strong></td><td style="padding:6px 0">${value}</td></tr>`;

    const html = `
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#13232e;max-width:600px">
        <div style="background:#0e2a3b;color:#fff;padding:16px 20px;border-radius:10px 10px 0 0">
          <div style="font-size:13px;color:#5cc8d7;font-weight:bold">Management Hub, Newbury</div>
          <div style="font-size:20px;font-weight:bold;margin-top:4px">${heading}</div>
        </div>
        <div style="border:1px solid #d7e3e8;border-top:5px solid ${stripe};padding:18px 20px;border-radius:0 0 10px 10px">
          <p style="margin:0 0 14px;color:#55707f">${byline}</p>
          <table style="border-collapse:collapse">
            ${row("Issue", `<strong>${esc(issue.title)}</strong>`)}
            ${row("Area", esc(area))}
            ${issue.location ? row("Location", esc(issue.location)) : ""}
            ${resolved && issue.resolved_note ? row("What was done", esc(issue.resolved_note).replace(/\n/g, "<br>")) : ""}
            ${row("Priority", esc(priLabel))}
            ${!resolved && issue.flag_reason ? row("Why flagged", esc(issue.flag_reason)) : ""}
            ${issue.description ? row("Details", esc(issue.description).replace(/\n/g, "<br>")) : ""}
            ${row("Reported by", esc(issue.reporter_name ?? "") + (resolved ? ` on ${ukDateTime(issue.created_at)}` : ""))}
            ${resolved ? row("Open for", openFor) : ""}
            ${sendPhotos.length ? row("Photos", `${sendPhotos.length} attached`) : ""}
          </table>
          ${link ? `<p style="margin:22px 0 4px"><a href="${link}" style="background:#1f6f8b;color:#fff;padding:11px 18px;border-radius:8px;text-decoration:none;font-weight:bold">Open the issue</a></p>` : ""}
        </div>
      </div>`;

    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: Deno.env.get("EMAIL_FROM"), to: recipients, subject, html, text: toText(html),
        attachments: sendPhotos.map((ph, n) => ({
          filename: `photo-${n + 1}.${ph.mime === "image/png" ? "png" : ph.mime === "image/webp" ? "webp" : "jpg"}`,
          content: ph.data,
        })),
      }),
    });
    const detail = await res.text();
    await log(recipients, res.ok, detail);

    if (!res.ok) {
      let reason = detail;
      try { reason = JSON.parse(detail).message ?? detail; } catch { /* keep text */ }
      return json({ error: `Resend refused it: ${reason}` }, 502);
    }
    return json({ sent_to: recipients });
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
