// Quote-form handler for noworriesfix.com.
// Only /api/* reaches this code (see run_worker_first in wrangler.jsonc); every
// other path is served straight from the static site with no Worker cost.
//
// POST /api/quote      → stores photos in KV for 48h, creates a Lead Intake row in Airtable
// GET  /api/photo/:key → serves a stored photo so Airtable can copy it into the row
//
// Secrets/vars (set in Cloudflare → Worker → Settings → Variables and Secrets, never in code):
//   AIRTABLE_TOKEN  personal access token with data.records:write on the NWHI OS base
//   AIRTABLE_API    optional override of the Airtable API origin (used by local tests)

const BASE_ID = "app6notXDAuIhLpEG";
const TABLE_ID = "tblsb67lmpmK0e47B"; // Lead Intake
const F = {
  name: "fldUTONLNcuOco8Gy",
  phone: "fldH8DW8THLkCdQST",
  email: "fldjZCSPPa1eazLMS",
  address: "fldR5Q8zuzQvFT3Ik",
  job: "fldc02HUzub51d4pK",
  photos: "fldnbw3xbvt49hAyD",
  notes: "fldARv9wuglkRnaB0",
  source: "fldzRboPSv3xsopy2",
  contact: "fldekn3wzWfrSu7qw",
};
const CONTACT_CHOICES = ["Text", "Call", "Email"];
const MAX_PHOTOS = 6;
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const PHOTO_TTL_SECONDS = 48 * 60 * 60;
const MIN_FILL_MS = 3000; // faster than this is a bot

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === "www.noworriesfix.com") {
      url.hostname = "noworriesfix.com";
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname === "/api/quote" && request.method === "POST") return handleQuote(request, env, url);
    if (url.pathname.startsWith("/api/photo/") && request.method === "GET") return servePhoto(url, env);
    if (url.pathname.startsWith("/api/")) return new Response("Not found", { status: 404 });
    return env.ASSETS.fetch(request);
  },
};

async function handleQuote(request, env, url) {
  const wantsJson = (request.headers.get("accept") || "").includes("application/json");
  const fail = (status, message) =>
    wantsJson
      ? Response.json({ ok: false, error: message }, { status })
      : Response.redirect(`${url.origin}/get-a-quote?error=1`, 303);

  let form;
  try {
    form = await request.formData();
  } catch {
    return fail(400, "We couldn't read that submission. Please try again.");
  }

  // Spam traps: a hidden field people never see, and a minimum time on the page.
  const started = Number(form.get("t") || 0);
  if (String(form.get("company") || "").trim() !== "" || (started && Date.now() - started < MIN_FILL_MS)) {
    return wantsJson ? Response.json({ ok: true }) : Response.redirect(`${url.origin}/quote-sent`, 303);
  }

  const text = (k, max) => String(form.get(k) || "").trim().slice(0, max);
  const name = text("name", 120);
  const phone = text("phone", 40);
  const email = text("email", 200);
  const address = text("address", 300);
  const job = text("job", 2000);
  const notes = text("notes", 2000);
  const contact = CONTACT_CHOICES.includes(text("contact", 10)) ? text("contact", 10) : "Text";

  if (!name || !job || !address) return fail(400, "Please fill in your name, the job and your address or ZIP.");
  if (phone.replace(/\D/g, "").length < 10) return fail(400, "Please enter a 10-digit mobile number.");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(400, "That email address doesn't look right.");

  const files = form.getAll("photos").filter((f) => f && typeof f === "object" && f.size > 0);
  if (files.length === 0) return fail(400, "Please add at least one photo of the job.");
  if (files.length > MAX_PHOTOS) return fail(400, `Please send ${MAX_PHOTOS} photos or fewer.`);
  for (const f of files) {
    if (!String(f.type).startsWith("image/")) return fail(400, "Photos need to be image files.");
    if (f.size > MAX_PHOTO_BYTES) return fail(400, "One of the photos is too large. Try a smaller one.");
  }

  if (!env.AIRTABLE_TOKEN) return fail(503, "The form isn't connected yet. Please text your photos instead.");

  const attachments = [];
  for (const [i, f] of files.entries()) {
    const ext = (f.type.split("/")[1] || "jpg").replace("jpeg", "jpg").replace(/[^a-z0-9]/g, "");
    const key = `${crypto.randomUUID()}.${ext}`;
    await env.PHOTOS.put(key, await f.arrayBuffer(), {
      expirationTtl: PHOTO_TTL_SECONDS,
      metadata: { type: f.type },
    });
    attachments.push({ url: `${url.origin}/api/photo/${key}`, filename: `photo-${i + 1}.${ext}` });
  }

  const fields = {
    [F.name]: name,
    [F.phone]: phone,
    [F.address]: address,
    [F.job]: job,
    [F.contact]: contact,
    [F.source]: "Website form",
    [F.photos]: attachments,
  };
  if (email) fields[F.email] = email;
  if (notes) fields[F.notes] = notes;

  const api = env.AIRTABLE_API || "https://api.airtable.com";
  const res = await fetch(`${api}/v0/${BASE_ID}/${TABLE_ID}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.AIRTABLE_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ records: [{ fields }], typecast: true }),
  });
  if (!res.ok) {
    console.error("Airtable create failed", res.status, (await res.text()).slice(0, 500));
    return fail(502, "Something went wrong on our end. Please text your photos to (540) 412-8122.");
  }

  return wantsJson ? Response.json({ ok: true }) : Response.redirect(`${url.origin}/quote-sent`, 303);
}

async function servePhoto(url, env) {
  const key = url.pathname.slice("/api/photo/".length);
  if (!/^[0-9a-f-]{36}\.[a-z0-9]{2,5}$/.test(key)) return new Response("Not found", { status: 404 });
  const { value, metadata } = await env.PHOTOS.getWithMetadata(key, { type: "arrayBuffer" });
  if (!value) return new Response("Not found", { status: 404 });
  return new Response(value, {
    headers: {
      "Content-Type": metadata?.type || "image/jpeg",
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex",
    },
  });
}
