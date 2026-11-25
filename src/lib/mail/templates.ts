import type { Mail } from "./send";

/** docs/12 §6a — the platform's emails. Plain, blue on white, one button; every value is escaped. */
const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function layout(title: string, paras: string[], button: { label: string; url: string } | null, foot: string): string {
  return `<!doctype html><html><body style="margin:0;background:#f3f6fb;font-family:Segoe UI,Arial,sans-serif;color:#1f2937">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fff;border:1px solid #dbe3ef;border-radius:10px">
<tr><td style="background:#1d4ed8;border-radius:10px 10px 0 0;padding:16px 24px;color:#fff;font-size:18px;font-weight:600">Quikpair</td></tr>
<tr><td style="padding:24px">
<h1 style="margin:0 0 14px;font-size:19px;color:#111827">${esc(title)}</h1>
${paras.map((p) => `<p style="margin:0 0 12px;font-size:14px;line-height:1.55">${p}</p>`).join("\n")}
${button ? `<p style="margin:20px 0"><a href="${esc(button.url)}" style="display:inline-block;background:#1d4ed8;color:#fff;text-decoration:none;font-weight:600;font-size:14px;padding:10px 18px;border-radius:6px">${esc(button.label)}</a></p>
<p style="margin:0 0 12px;font-size:12px;color:#6b7280">Or open this link: <a href="${esc(button.url)}" style="color:#1d4ed8">${esc(button.url)}</a></p>` : ""}
</td></tr>
<tr><td style="padding:14px 24px;border-top:1px solid #e5eaf2;font-size:12px;color:#6b7280">${foot}</td></tr>
</table></td></tr></table></body></html>`;
}

const text = (lines: string[]) => lines.filter((l) => l !== null).join("\n");

export function welcomeMail(o: { to: string; ownerName: string; businessName: string; loginUrl: string; planName: string | null; trialEnds: string | null }): Mail {
  const plan = o.planName ? (o.trialEnds ? `Your plan is <b>${esc(o.planName)}</b>, free until <b>${esc(o.trialEnds)}</b>.` : `Your plan is <b>${esc(o.planName)}</b>.`) : null;
  return {
    to: o.to, toName: o.ownerName,
    subject: `Welcome to Quikpair — ${o.businessName} is ready`,
    html: layout(`Welcome, ${o.ownerName}`, [
      `<b>${esc(o.businessName)}</b> is set up and ready to use.`,
      `Sign in with this email address (<b>${esc(o.to)}</b>) and the password you were given. You can change it after signing in, or use “Forgot password?” on the sign-in page.`,
      ...(plan ? [plan] : []),
    ], { label: "Sign in", url: o.loginUrl }, "You get this email because a Quikpair account was created for your business."),
    text: text([`Welcome, ${o.ownerName}`, "", `${o.businessName} is set up and ready to use.`, `Sign in with ${o.to} and the password you were given: ${o.loginUrl}`,
      ...(o.planName ? [o.trialEnds ? `Your plan is ${o.planName}, free until ${o.trialEnds}.` : `Your plan is ${o.planName}.`] : [])]),
  };
}

export function expiryMail(o: { to: string; ownerName: string; businessName: string; planName: string; daysLeft: number; endsOn: string; trial: boolean; url: string }): Mail {
  const what = o.trial ? "free trial" : "subscription";
  const when = o.daysLeft <= 0 ? "ends today" : o.daysLeft === 1 ? "ends tomorrow" : `ends in ${o.daysLeft} days`;
  return {
    to: o.to, toName: o.ownerName,
    subject: `${o.businessName}: your ${what} ${when}${o.daysLeft > 0 ? ` (${o.endsOn})` : ""}`,
    html: layout(`Your ${what} ${when}`, [
      `Hello ${esc(o.ownerName)},`,
      `The <b>${esc(o.planName)}</b> ${what} of <b>${esc(o.businessName)}</b> ${o.daysLeft <= 0 ? "ends" : "runs until"} <b>${esc(o.endsOn)}</b>.`,
      `To keep billing without a break, renew before then — reply to this email or contact Quikpair. Your data is kept either way.`,
    ], { label: "Open Quikpair", url: o.url }, `Reminders go out 30, 15, 7, 5, 3, 2 and 1 days before, and on the day.`),
    text: text([`Hello ${o.ownerName},`, "", `The ${o.planName} ${what} of ${o.businessName} ${when} (${o.endsOn}).`, "To keep billing without a break, renew before then — reply to this email or contact Quikpair. Your data is kept either way.", o.url]),
  };
}

export function resetMail(o: { to: string; name: string | null; url: string; minutes: number }): Mail {
  return {
    to: o.to, toName: o.name,
    subject: "Reset your Quikpair password",
    html: layout("Reset your password", [
      `${o.name ? `Hello ${esc(o.name)}, s` : "S"}omeone asked to reset the password for <b>${esc(o.to)}</b>.`,
      `The link works once, for ${o.minutes} minutes. If you didn't ask for this, ignore this email — your password stays as it is.`,
    ], { label: "Choose a new password", url: o.url }, "For your safety, Quikpair never asks for your password by email."),
    text: text([`Someone asked to reset the password for ${o.to}.`, `Choose a new password (works once, for ${o.minutes} minutes): ${o.url}`, "If you didn't ask for this, ignore this email."]),
  };
}

export function testMail(to: string): Mail {
  return { to, subject: "Quikpair test email", html: layout("Email works", ["This test came from Super admin › Integrations. Welcome mails, plan reminders and password resets will be sent the same way."], null, "Sent by Quikpair."), text: "Email works. This test came from Super admin › Integrations." };
}
