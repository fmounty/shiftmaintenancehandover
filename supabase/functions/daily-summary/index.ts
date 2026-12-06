// Supabase Edge Function: daily-summary
// Sends the 07:00 "yesterday at the club" email to everyone on the Alerts
// list who has Daily summary switched on.
//
// Started two ways:
//   * by the database's schedule (pg_cron), with the internal secret in the
//     x-internal-secret header
//   * by an admin pressing "Send it now" on the Alerts page, with their session token
// Either way the database checks who's asking. No admin key is used.
// Uses the same secrets as notify-flagged-issue: RESEND_API_KEY, EMAIL_FROM, APP_URL.
// Deploy with "Verify JWT" OFF.

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const AREA: Record<string, string> = {
  gym_floor: "Gym Floor", pools: "Pools", spa: "Spa", courts: "Courts",
  changing_rooms: "Changing Rooms", clubroom: "Clubroom", plant_room: "Plant Room", reception: "Reception", outdoor: "Outdoor Areas", other: "Other",
};
const PRI: Record<string, string> = { low: "Low", medium: "Medium", high: "High", urgent: "Urgent" };
const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const ukDate = (d: string) => { const [y, m, dd] = String(d).slice(0, 10).split("-"); return `${dd}/${m}/${y}`; };
const longDate = (d: string) =>
  new Date(`${String(d).slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" });
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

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
    const secret = req.headers.get("x-internal-secret");
    const { token } = await req.json().catch(() => ({}));
    if (!secret && !token) return json({ error: "Not signed in" }, 401);

    const apikey = req.headers.get("apikey") ?? Deno.env.get("SUPABASE_ANON_KEY") ?? "";
    const rpc = async (fn: string, args: Record<string, unknown>) => {
      const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/rpc/${fn}`, {
        method: "POST", headers: { apikey, "Content-Type": "application/json" }, body: JSON.stringify(args),
      });
      return { ok: r.ok, body: await r.json().catch(() => null) };
    };
    const who = token ? { p_secret: null, p_token: token } : { p_secret: secret, p_token: null };

    const p = await rpc("app_daily_summary", who);
    if (!p.ok) {
      const msg = String(p.body?.message ?? "");
      if (msg.includes("not_signed_in")) return json({ error: "Not signed in" }, 401);
      if (msg.includes("forbidden")) return json({ error: "Only admins can send the summary" }, 403);
      return json({ error: "Could not build the summary", detail: msg }, 500);
    }
    const d = p.body;
    if (d.skip) return json({ skipped: d.skip });

    const recipients: string[] = d.recipients ?? [];
    const log = (success: boolean, detail: string) =>
      rpc("app_daily_summary_log", { ...who, p_recipients: recipients, p_success: success, p_detail: detail });

    if (!recipients.length) {
      await log(false, "No one has Daily summary switched on");
      return json({ error: "No one has Daily summary switched on (Admin → Alerts)" }, 400);
    }
    if (!Deno.env.get("RESEND_API_KEY") || !Deno.env.get("EMAIL_FROM")) {
      await log(false, "RESEND_API_KEY or EMAIL_FROM secret not set");
      return json({ error: "Email isn't set up yet (Resend secrets missing in Supabase)" }, 500);
    }

    const app = (Deno.env.get("APP_URL") ?? "").replace(/\/$/, "");
    const link = (path: string) => (app ? `${app}/#${path}` : "");
    const a = (path: string, text: string) =>
      app ? `<a href="${link(path)}" style="color:#1f6f8b;text-decoration:none;font-weight:bold">${text}</a>` : text;

    // --- headline numbers
    const open = d.open ?? {};
    const tiles = [
      [open.flagged ?? 0, "flagged", open.flagged ? "#e5484d" : "#13232e"],
      [open.total ?? 0, "open issues", "#13232e"],
      [d.resolved.length, "fixed", d.resolved.length ? "#17845a" : "#13232e"],
      [d.pm_overdue.length, "jobs overdue", d.pm_overdue.length ? "#c27a12" : "#13232e"],
    ];
    const tileHtml = `<table role="presentation" width="100%" style="border-collapse:collapse;margin:4px 0 8px"><tr>${tiles.map(([n, label, colour]) => `
      <td style="width:25%;padding:12px 8px;text-align:center;border:1px solid #d7e3e8;background:#f3f7f8">
        <div style="font-size:26px;font-weight:bold;color:${colour}">${n}</div>
        <div style="font-size:12px;color:#55707f">${label}</div></td>`).join("")}</tr></table>`;

    const section = (title: string, body: string) => `
      <h2 style="font-size:16px;margin:26px 0 8px;color:#0e2a3b;border-bottom:2px solid #d7e3e8;padding-bottom:6px">${title}</h2>${body}`;
    const list = (items: string[]) =>
      `<ul style="margin:0;padding-left:18px">${items.map((i) => `<li style="margin:0 0 7px">${i}</li>`).join("")}</ul>`;
    const none = (text: string) => `<p style="margin:0;color:#55707f">${text}</p>`;

    const handovers = d.handovers.length ? d.handovers.map((h: any) => `
      <div style="margin:0 0 12px;padding:12px 14px;border-left:4px solid #5cc8d7;background:#f3f7f8">
        <div style="font-size:13px;color:#55707f">${esc(h.author)}, ${ukDate(h.shift_date)}${h.shift_start ? `, ${String(h.shift_start).slice(0, 5)}–${String(h.shift_end ?? "").slice(0, 5)}` : ""}</div>
        <div style="margin:4px 0">${esc(h.summary) || "<em>No summary written.</em>"}</div>
        <div style="font-size:13px;color:#55707f">${[
          h.mx_score != null ? `Member experience <b>${h.mx_score}%</b>` : "",
          h.incidents ? "<b style=\"color:#c27a12\">Health & safety noted</b>" : "",
          h.first_aid ? "<b style=\"color:#c27a12\">First aid given</b>" : "",
          h.open_actions ? plural(h.open_actions, "open action") : "",
          `read by ${plural(h.acks, "person", "people")}`,
        ].filter(Boolean).join(", ")}. ${a(`/handovers/${h.id}`, "Open")}</div>
      </div>`).join("") : none("No handovers were written in the last 24 hours.");

    const issueLine = (i: any, extra = "") =>
      `${i.flagged ? '<b style="color:#e5484d">Flagged:</b> ' : ""}${a(`/maintenance/${i.id}`, esc(i.title))} <span style="color:#55707f">(${AREA[i.area] ?? i.area}${i.priority ? `, ${PRI[i.priority]}` : ""}${extra})</span>`;

    const attention = d.attention.length
      ? list(d.attention.map((i: any) => issueLine(i, i.days_open ? `, open ${plural(i.days_open, "day")}` : ", reported today")))
      : none("Nothing flagged, urgent or high priority.");

    const reported = d.reported.length ? list(d.reported.map((i: any) => issueLine(i, `, by ${esc(i.by)}`))) : none("No new issues reported.");
    const resolved = d.resolved.length
      ? list(d.resolved.map((i: any) => `${a(`/maintenance/${i.id}`, esc(i.title))} <span style="color:#55707f">(${AREA[i.area] ?? i.area}, fixed in ${i.days < 1 ? "under a day" : plural(Math.round(i.days), "day")})</span>`))
      : "";

    const planned = d.pm_overdue.length
      ? list(d.pm_overdue.map((t: any) => `${a(`/planned/${t.id}`, esc(t.title))} <span style="color:#55707f">(${AREA[t.area] ?? t.area}, was due ${ukDate(t.next_due)})</span>`))
      : none(`Nothing overdue.${d.pm_today ? ` ${plural(d.pm_today, "job")} due today.` : ""}`);

    const notices = d.notices.length
      ? list(d.notices.map((n: any) => `${n.important ? '<b style="color:#e5484d">Important:</b> ' : ""}${esc(n.title)} <span style="color:#55707f">(${esc(n.author)})</span>`))
      : "";

    const ukTimeOf = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).replace(",", "");
    const keysOut = (d.keys_out ?? []).length
      ? list(d.keys_out.map((k: any) => `${k.overdue ? '<b style="color:#e5484d">Overdue:</b> ' : ""}<b>${esc(k.key)}</b>${k.tag ? ` (${esc(k.tag)})` : ""} with ${esc(k.contractor)}${k.company ? `, ${esc(k.company)}` : ""} <span style="color:#55707f">(out since ${ukTimeOf(k.issued_at)}, due back ${ukTimeOf(k.due_back)})</span>`))
      : "";

    const actionsLine = `${plural(d.actions_open, "handover action")} still open${d.actions_new ? `, ${d.actions_new} added` : ""}${d.actions_done ? `, ${d.actions_done} done` : ""} in the last 24 hours.`;

    const html = `
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.45;color:#13232e;max-width:640px">
        <div style="background:#0e2a3b;color:#fff;padding:18px 20px;border-radius:10px 10px 0 0">
          <div style="font-size:13px;color:#5cc8d7;font-weight:bold">Management Hub, Newbury</div>
          <div style="font-size:21px;font-weight:bold;margin-top:4px">Daily summary for ${longDate(d.today)}</div>
          <div style="font-size:13px;color:#b9d3dc;margin-top:4px">What happened in the last 24 hours</div>
        </div>
        <div style="height:5px;background:linear-gradient(90deg,#e5484d 0 33%,#5cc8d7 33% 66%,#1f6f8b 66%)"></div>
        <div style="border:1px solid #d7e3e8;border-top:0;padding:16px 20px 22px;border-radius:0 0 10px 10px">
          ${tileHtml}
          ${section("Needs attention", attention)}
          ${section(`Handovers (${d.handovers.length})`, handovers)}
          ${section("Maintenance", `<p style="margin:0 0 6px;font-weight:bold">Reported</p>${reported}${resolved ? `<p style="margin:12px 0 6px;font-weight:bold">Fixed</p>${resolved}` : ""}`)}
          ${section("Planned jobs", `${planned}${d.pm_done ? `<p style="margin:8px 0 0;color:#55707f">${plural(d.pm_done, "job")} ticked off yesterday.</p>` : ""}`)}
          ${keysOut ? section("Contractor keys still out", keysOut) : ""}
          ${notices ? section("New notices", notices) : ""}
          <p style="margin:22px 0 0;color:#55707f">${actionsLine}</p>
          ${app ? `<p style="margin:20px 0 0"><a href="${app}/" style="background:#1f6f8b;color:#fff;padding:11px 18px;border-radius:8px;text-decoration:none;font-weight:bold">Open Management Hub</a></p>` : ""}
          <p style="margin:22px 0 0;font-size:12px;color:#55707f">You get this because Daily summary is switched on for you in Management Hub (Admin, Alerts).</p>
        </div>
      </div>`;

    const flaggedBit = open.flagged ? `${open.flagged} flagged, ` : "";
    const subject = `Daily summary ${ukDate(d.today)}: ${flaggedBit}${plural(open.total ?? 0, "open issue")}, ${plural(d.handovers.length, "handover")}`;

    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: Deno.env.get("EMAIL_FROM"), to: recipients, subject, html, text: toText(html) }),
    });
    const detail = await res.text();
    await log(res.ok, detail);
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
