// Supabase Edge Function: notify-flagged-issue
// Called by the app when someone flags a maintenance issue.
// Emails everyone in the notification_recipients table using Resend.
//
// Secrets it needs (set in Supabase → Edge Functions → Secrets):
//   RESEND_API_KEY   – from resend.com
//   EMAIL_FROM       – e.g. "Duty Handover <alerts@yourdomain.co.uk>"
//   APP_URL          – the GitHub Pages address of the app
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided automatically.

import { createClient } from "jsr:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const AREA: Record<string, string> = {
  gym_floor: "Gym Floor", pools: "Pools", spa: "Spa", courts: "Courts",
  changing_rooms: "Changing Rooms", cafe: "Café", plant_room: "Plant Room", other: "Other",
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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  try {
    // 1. Make sure the caller is a logged-in, active member of staff.
    const authHeader = req.headers.get("Authorization") ?? "";
    const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return json({ error: "Not signed in" }, 401);

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    const { data: caller } = await admin.from("profiles").select("full_name, active").eq("id", user.id).single();
    if (!caller?.active) return json({ error: "Account not active" }, 403);

    // 2. Load the issue and check it really is flagged.
    const { issue_id } = await req.json();
    if (!issue_id) return json({ error: "issue_id is required" }, 400);

    const { data: issue, error: issueErr } = await admin
      .from("maintenance_issues")
      .select("*, reporter:profiles!maintenance_issues_reported_by_fkey(full_name), flagger:profiles!maintenance_issues_flagged_by_fkey(full_name)")
      .eq("id", issue_id)
      .single();
    if (issueErr || !issue) return json({ error: "Issue not found" }, 404);
    if (!issue.flagged) return json({ error: "Issue is not flagged" }, 400);

    // 3. Who to email.
    const { data: recipients } = await admin.from("notification_recipients").select("name, email").eq("active", true);
    const to = (recipients ?? []).map((r) => r.email);
    if (to.length === 0) {
      await admin.from("notification_log").insert({ issue_id, recipients: [], success: false, detail: "No active recipients set up" });
      return json({ error: "No email recipients have been set up yet" }, 400);
    }

    // 4. Build and send the email.
    const appUrl = Deno.env.get("APP_URL") ?? "";
    const link = appUrl ? `${appUrl.replace(/\/$/, "")}/#/maintenance/${issue.id}` : "";
    const subject = `⚑ Flagged maintenance issue: ${issue.title} (${AREA[issue.area] ?? issue.area}, ${issue.priority.toUpperCase()})`;

    const row = (label: string, value: string) =>
      `<tr><td style="padding:6px 12px 6px 0;color:#555;vertical-align:top;white-space:nowrap"><strong>${label}</strong></td><td style="padding:6px 0">${value}</td></tr>`;

    const html = `
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#1a1a1a;max-width:600px">
        <h2 style="margin:0 0 4px">Maintenance issue flagged</h2>
        <p style="margin:0 0 16px;color:#555">Flagged by ${esc(issue.flagger?.full_name || caller.full_name || "a member of staff")} on ${ukDateTime(issue.flagged_at ?? new Date().toISOString())}</p>
        <table style="border-collapse:collapse">
          ${row("Issue", esc(issue.title))}
          ${row("Area", esc(AREA[issue.area] ?? issue.area))}
          ${issue.location ? row("Location", esc(issue.location)) : ""}
          ${row("Priority", esc(issue.priority.toUpperCase()))}
          ${row("Status", esc(issue.status.replace("_", " ")))}
          ${issue.flag_reason ? row("Why flagged", esc(issue.flag_reason)) : ""}
          ${issue.description ? row("Details", esc(issue.description).replace(/\n/g, "<br>")) : ""}
          ${row("Reported by", esc(issue.reporter?.full_name ?? ""))}
        </table>
        ${link ? `<p style="margin-top:20px"><a href="${link}" style="background:#1f4e79;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">View issue</a></p>` : ""}
      </div>`;

    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: Deno.env.get("EMAIL_FROM"), to, subject, html }),
    });
    const detail = await res.text();

    await admin.from("notification_log").insert({ issue_id, recipients: to, success: res.ok, detail: detail.slice(0, 500) });

    if (!res.ok) return json({ error: "Email could not be sent", detail }, 502);
    return json({ sent_to: to });
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
