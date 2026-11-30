// v1.12.1 — 2026-07-18: mcp_calls hard-cap message shows the effective limit
//                       (gk_meter effective_limit, honoring limit_override) instead of
//                       the static MCP_CALLS_LIMIT constant. Display-only.
// v1.12.0 — 2026-07-18: Metering enforcement — write tools (everything not in
//                       READ_ONLY_TOOLS) are metered as mcp_calls via gk_meter before
//                       dispatch; over-limit blocks with an upgrade message (reads free,
//                       fails open on meter error). READ_ONLY_TOOLS lifted to module
//                       scope (shared by tools/list + tools/call). discoverSimilar gains
//                       a shortlist_size param (selective-enrich cost control).
// v1.11.1 — 2026-07-18: discoverSimilar description — documented Hunter's exact
//                       filter sub-shapes (headquarters_location include:[{country:ISO2}],
//                       keywords {include,match}, industry {include,exclude}, headcount
//                       bucket enum) so agents pass them correctly. Description-only.
// v1.11.0 — 2026-07-18: Added discoverSimilar tool (Lookalike-Discovery). Thin
//                       wrapper over the n8n-proxy enrichment engine
//                       (provider:'enrichment', action:'discover_similar'); passes
//                       through mode/seed/filters/score/limit and returns the ranked
//                       candidates 1:1 (similarity_to_seed / canonical_icp_score /
//                       divergence / classification / already_in_crm). Read-only.
//                       mode='account' (Hunter similar_to) needs a Hunter Premium key.
// v1.10.0 — 2026-06-30: Playbook prompt bodies moved to private Edge (n8n-embed
//                       get_prompt) behind growth/pro plan-gate. Worker keeps only
//                       prompt metadata for prompts/list; prompts/get fetches body.
// v1.9.0 — 2026-06-23: Fixed reminders tools (user_token column removed → resolve to user_id
//                       via resolve_user_token). Added task_id link on createReminder + listReminders filter.
// v1.8.0 — 2026-04-29: Added updateCampaignLead tool (Task 8). Whitelist-based
//                       partial update with shallow metadata merge. lifecycle_stage='rejected'
//                       requires rejected_reason. Routes to n8n-embed action update_campaign_lead.
// v1.7.0 — 2026-04-28: Added working memory tools (setWorkingMemory, getWorkingMemory)
//                       for Session Working Memory System (Roadmap Task 6). Routes via
//                       n8n-embed actions working_memory_set / working_memory_get. The
//                       clear and list_active actions are intentionally NOT exposed —
//                       Build Messages calls them directly.
// v1.6.1 — 2026-04-27: Campaign tools route via n8n-embed (was: direct REST + n8n-router).
// v1.6.0 — 2026-04-27: Added campaign tools (createCampaign, listCampaigns,
//                       getCampaign, updateCampaign, addCampaignLeads,
//                       getCampaignLeadFields, listCampaignLeads). Custom
//                       fields auto-route to metadata jsonb via n8n-router.
// v1.5.0 — 2026-04-24: Removed deprecated gmail_send_message tool
//                       (use email_compose instead). Supabase-side
//                       gmail-send Edge Function wrapper stays until
//                       2026-05-21 for any direct callers.
// v1.4.0 — 2026-04-24: Added email_compose tool (draft + send via provider-agnostic dispatch).

// ── Server identity — single source of truth (see CLAUDE.md sync invariants) ──
// Referenced by the initialize response, GET /, and the public MCP Server Card at
// /.well-known/mcp/server-card.json. Never hardcode these four values again.
const SERVER_NAME      = "growthkit-mcp";   // MCP serverInfo.name (wire identity)
const SERVER_VERSION   = "1.12.2";          // == server.json version
const PROTOCOL_VERSION = "2025-11-25";
const MCP_ENDPOINT     = "/";               // streamable-http endpoint path
// Registry identity for the public Server Card — mirrors server.json (kept in sync
// manually per CLAUDE.md; the Worker can't import server.json at runtime).
const REGISTRY_NAME      = "tools.growthkit/revenue-intelligence";
const SERVER_DESCRIPTION = "Sales intelligence for B2B SMEs — lead scoring, ICP fit, CRM enrichment & writeback.";

// Read-only tools (MCP readOnlyHint + free from mcp_calls metering). Module-scoped so
// BOTH tools/list (annotation) and tools/call (write metering) share one source of
// truth. Enrichment/discover tools live here too — they're read-only-hint and already
// metered by their own metrics (enrichments / discover_searches), so mcp_calls skips them.
const READ_ONLY_TOOLS = new Set([
  "searchMemory", "listMemories", "countMemories", "getChapterOverview",
  "listDocuments", "getDocument", "listReminders", "getHistory", "listDeleted",
  "listTeam", "checkNotifications",
  "crmSearchCompany", "crmGetCompany", "crmGetCompanyDeals", "crmGetCompanyContacts",
  "crmSearchContact", "crmListCompanies", "crmListPeople", "crmGetContact",
  "crmGetPipelines", "crmGetDeal", "crmCheckConnection",
  "enrichCompany", "enrichPerson", "findContacts", "findEmail", "verifyEmail", "discoverSimilar",
  "getTopLeads", "listCampaigns", "getCampaign", "getCampaignLeadFields", "listCampaignLeads",
  "getCampaignLead", "show_callable_leads",
  // pipelineStatus/listLeadSignals lesen nur. pipelineRun NICHT — er schreibt und
  // verbraucht Credits, in `reveal` (3/Lead, 13 mit Telefon) UND in `resolve`
  // (1/Lead, enrich_company). Die frueher hier stehende Kurzform "nur reveal"
  // stimmte nicht: schaetzeCredits() in _shared/pipeline-stages.ts gibt fuer
  // resolve anzahl * 1 zurueck, und das Gate greift bei jeder Schaetzung > 0.
  "pipelineStatus", "listLeadSignals",
  "getWorkingMemory", "listTasks", "getOpenTasks",
  "getSeoReport", "getAeoReport",
]);
// ── Enrichment-Rueckschreibpfad (SPEC-enrichment-persistiert-im-chat, T1) ────
// Bis zum 21.09.2026 gab der Chat-Pfad sein Ergebnis NUR als Text zurueck:
// `enrichment_data`, `enrichment_provider` und `enriched_at` hatten null
// Schreibvorkommen im ganzen Functions-Baum, 512 von 512 Leads trugen `{}`.
// Geschrieben wird jetzt ueber denselben Weg, den campaign-pipeline schon
// benutzt — update_campaign_lead an n8n-embed, mit `mode: "enrichment"`.
//
// ⚠️ `verifyEmail` steht ABSICHTLICH NICHT hier. Es liefert ein Urteil ueber
// eine Adresse, keine neuen Kontaktdaten; campaign-pipeline schreibt nach der
// Verifikation ebenfalls die Felder des Aufrufs, der die Daten geliefert hat
// (find_contacts), nicht die der Verifikation. Die Spec nennt es in T1 mit —
// was ein Verify schreiben soll, ist aber eine eigene Entscheidung (Statusfeld?
// Kandidat?), und sie ist hier nicht getroffen.
const ENRICH_WRITE_BACK = new Set(["enrichCompany", "enrichPerson", "findContacts", "findEmail"]);

// Ein Text, vier Tools. Vier Kopien waeren vier Stellen, die auseinanderlaufen
// (§7a) — und ausgerechnet dieser Text traegt die Warnung vor der falschen id.
// SPEC-score-fit-sichtbar.md §2. Ein Satz, fuenf Tools — vier Kopien waeren
// vier Stellen, die auseinanderlaufen (§7a).
//
// ANLASS: am 21.09.2026 viermal dieselbe Verwechslung an einem Tag (zweimal
// Desktop, zweimal der Chat-Agent): `score` mit der Gate-Schwelle verglichen
// und Leads als "unter Gate" gemeldet, die drin sind. `score` ist bei kalten
// Leads strukturell niedrig (12-44), weil noch keine Signale da sind — wer ihn
// gegen 50 oder 60 haelt, bekommt ein falsches Ergebnis, das plausibel aussieht.
const GATE_SATZ = " The fit gate decides on `score_fit` against `fit_gate_min` (default 60), never on `score`: `score` is the composite that ranks leads INSIDE the gate and is structurally low for cold leads, so comparing it with the threshold is always wrong.";

const ZIEL_LEAD_BESCHREIBUNG = "Optional. The `id` of a lead from listCampaignLeads (that is campaign_leads.id). Pass it whenever you enrich a lead that is already in a campaign: the result is then written back onto that lead. Contact fields are only filled where they are empty \u2014 a hand-curated e-mail is never overwritten, the rival candidate is kept in enrichment_data \u2014 while provider, timestamp and a short raw extract are always recorded, so `enriched_at` afterwards means 'this lead was enriched' instead of being a guess. Without it nothing is stored and you only get the result back, which is the right thing for a company that is not a lead yet. \u26a0 This is NOT the `lead_id` from pipelineStatus' top_10 or listLeadSignals: that one names the company row, and the write fails with lead_not_found. The reply carries `enrichment_write` with what happened.";

// Die drei Metadaten-Spalten eines erfolgreichen Enrichment-Writes.
//
// ⚠️ ZWEITE FASSUNG DESSELBEN KONTRAKTS, und das ist bewusst: die erste steht
// als `baueMeta` in supabase `_shared/enrichment/write-kontrakt.ts` und laeuft
// unter Deno — dieser Worker kann sie nicht importieren. Der Name ist deshalb
// derselbe, damit ein Grep ueber beide Repos beide findet. Aendert sich der
// Kontrakt drueben, gehoert er hier nachgezogen.
//
// ⚠️ NUR AUFRUFEN, WENN AUCH GESCHRIEBEN WIRD. Stuenden die Metadaten schon vor
// dem Feld-Guard da, waere `updates` nie leer, der Guard liefe ins Leere, und
// jeder erfolglose Lauf zaehlte als angereichert — `enriched_at` gesetzt, Daten
// keine.
function baueMeta({ provider, method, confidence, source_url, raw }) {
  const jetzt = new Date().toISOString();
  const daten = { method, retrieved_at: jetzt };
  if (confidence !== undefined && confidence !== null) daten.confidence = confidence;
  if (source_url) daten.source_url = source_url;
  if (raw && Object.keys(raw).length > 0) daten.raw = raw;
  return { enrichment_provider: provider, enriched_at: jetzt, enrichment_data: daten };
}

// Die Kandidaten einer find_contacts-Antwort, in EINER Form.
//
// ⚠️ ZWEITE FASSUNG von supabase `_shared/enrichment/kandidaten.ts` (#139).
// Gleicher Name, damit ein Grep ueber beide Repos beide findet — dieser Worker
// laeuft nicht unter Deno und kann das Modul nicht importieren. Dieselbe
// Abmachung wie bei `baueMeta` oben.
//
// ANLASS: bis zum 21.09.2026 stand hier
//
//     (data?.result?.contacts ?? data?.contacts ?? [])[0]
//
// mit den Feldern `name` / `title` / `linkedin_url`. KEIN Provider liefert
// `contacts`: Hunter gibt `emails[]` (n8n-proxy:4295), Apollo `people[]`
// (:4989). Der Rueckschreibpfad aus T1 hat deshalb nach findContacts NIE einen
// Kontakt extrahiert — `updates` blieb leer, und der Aufruf meldete
// `no_usable_fields`, also einen Nicht-Write, der wie ein Befund aussah.
//
// ⚠️ DER LISTENNAME WAR NICHT DER EINZIGE BRUCH. Auch die Feldnamen passten
// nicht: Hunter liefert `first_name`+`last_name` / `position` / `linkedin`.
// Selbst mit richtigem Listennamen waeren contact_name und contact_role
// `undefined` geblieben. Deshalb ein Normalisierer und kein Einzeiler.
//
// ⚠️ DER KOMMENTAR, DER HIER STAND, HAT DEN FEHLER MITGETRAGEN: er sagte, die
// Feldnamen seien „gelesen, nicht geraten — dieselben Pfade, die
// campaign-pipeline liest". Gelesen waren sie, geraten nicht — aber die Quelle
// war selbst falsch. Eine Herkunftsangabe belegt, WOHER ein Wert stammt, nicht
// dass er stimmt.
function normalisiereKandidaten(antwort) {
  if (!antwort || typeof antwort !== "object" || Array.isArray(antwort)) return [];
  const text = (v) => { const t = typeof v === "string" ? v.trim() : ""; return t.length > 0 ? t : null; };
  const zahl = (v) => (typeof v === "number" && isFinite(v) ? v : null);
  const liste = (v) => (Array.isArray(v) ? v : []);

  // ⚠️ DER `result`-ZWEIG IST ABSICHERUNG, KEIN BEFUND. n8n-proxy gibt das
  // Handler-Ergebnis flach zurueck (:272); eine `result`-Huelle ist nirgends
  // beobachtet. Der Zweig kostet ein `??` und darf nicht als Beleg gelesen
  // werden, dass es sie gibt.
  const huelle = (antwort.result && typeof antwort.result === "object" && !Array.isArray(antwort.result))
    ? antwort.result : antwort;
  // Ein Fehler oder ein ausdrueckliches found:false ist KEINE leere
  // Trefferliste mit Nebenwirkung — beides ergibt schlicht keine Kandidaten.
  if (huelle.error !== undefined && huelle.error !== null) return [];
  if (huelle.found === false) return [];

  const hunter = liste(huelle.emails);
  if (hunter.length > 0) {
    return hunter.map((roh) => {
      const e = roh ?? {};
      const first = text(e.first_name), last = text(e.last_name);
      const name = text(e.full_name) ?? ([first, last].filter(Boolean).join(" ") || null);
      const typ = text(e.type);
      return {
        name,
        first_name: first, last_name: last,
        // SPEC-generische-adressen-sind-keine-kontakte.md §1: ein Kandidat ist
        // nur dann ein KONTAKT, wenn er eine Person bezeichnet.
        type: typ,
        ist_person: typ === "personal" && !!name,
        title: text(e.position),
        email: text(e.email),
        seniority: text(e.seniority),
        department: text(e.department),
        linkedin: text(e.linkedin),
        phone: text(e.phone),
        // Apollo nennt es `email_status`, Hunter `verification_status` —
        // dasselbe Ding unter zwei Namen, die Entscheidung faellt hier einmal.
        verification_status: text(e.verification_status),
        confidence: zahl(e.confidence),   // Hunter: 0-100, nicht 0-1
        provider: "hunter",
      };
    });
  }
  const apollo = liste(huelle.people);
  if (apollo.length > 0) {
    return apollo.map((roh) => {
      const p = roh ?? {};
      const voll = text(p.name);
      // Apollo liefert nur `name`. Ein einzelnes Wort ist der Nachname, nicht
      // der Vorname.
      //
      // ⚠️ `first_name`/`last_name` LIEST IN DIESEM REPO NIEMAND — der
      // Rueckschreibpfad nimmt nur `name`. Drueben braucht sie der
      // reveal-Zweig, um an find_email und reveal_phone weiterzureichen. Sie
      // stehen hier, damit beide Fassungen dieselbe Form haben; gemessen am
      // 21.09.2026: eine Injektion, die die Zerlegung kaputt macht, bleibt
      // gruen, weil kein Test sie sehen kann. Wer sie hier benutzt, schreibt
      // die Assertion dazu.
      const teile = (voll ?? "").split(/\s+/).filter(Boolean);
      const abt = liste(p.departments).map(text).filter(Boolean);
      // ⚠️ APOLLO KENNT KEIN `type`. Sein `people[]` sind Personen per
      // Konstruktion — deshalb `personal` als Vorgabe, aber NUR als Vorgabe:
      // `ist_person` verlangt zusaetzlich einen Namen, und ein Eintrag ohne
      // Namen ist auch hier kein Kontakt.
      const typ = text(p.type) ?? "personal";
      return {
        name: voll,
        first_name: teile.length > 1 ? teile[0] : null,
        last_name: teile.length > 0 ? teile[teile.length - 1] : null,
        type: typ,
        ist_person: typ === "personal" && !!voll,
        title: text(p.title),
        email: text(p.email),
        seniority: text(p.seniority),
        department: abt.length > 0 ? abt[0] : null,
        linkedin: text(p.linkedin_url),
        phone: null,
        verification_status: text(p.email_status),
        confidence: null,
        provider: "apollo",
      };
    });
  }
  return [];
}

// Was aus einer Provider-Antwort auf den Lead darf.
//
// ⚠️ DIE FELDNAMEN GEGEN DIE ANTWORTEN GEPRUEFT, nicht gegen einen anderen
// Aufrufer: enrich_company gegen resolveUpdates UND die Provider-Antwort,
// find_contacts ueber normalisiereKandidaten oben (der Grund steht dort),
// enrich_person gegen `person` aus n8n-proxy. Beide Formen — mit und ohne
// `result`-Huelle —, weil der Zweig Absicherung ist und nichts kostet.
//
// ⚠️ `company_domain` schreibt dieser Pfad NICHT. resolveUpdates setzt sie nur,
// wenn der Lead noch keine hat; diese Entscheidung braucht den Ist-Wert der
// Zeile, und den sieht der Worker nicht. Eine gepflegte Domain still zu
// ersetzen waere schlimmer als sie nicht zu setzen. Sie steht im Rohauszug.
function enrichUpdates(action, data) {
  const updates = {};
  const setze = (schluessel, wert) => { if (wert !== undefined && wert !== null && wert !== "") updates[schluessel] = wert; };
  let confidence = null;
  // Gesetzt, wenn der Provider geliefert hat, aber nichts davon ein Kontakt
  // ist. Das ist ein anderer Fall als "der Provider hat nichts geliefert".
  let befund = null;
  if (action === "enrich_company") {
    const c = data?.company ?? data?.result?.company ?? {};
    setze("company_industry", c.industry);
    if (c.employees !== undefined && c.employees !== null) updates.company_employees = c.employees;
    setze("company_country", c.country);
    setze("company_linkedin", c.linkedin_url);
  } else if (action === "find_contacts") {
    // Reihenfolge bleibt, wie geliefert: Hunter sortiert nach `confidence`,
    // und „der beste" ist deshalb der erste PERSOENLICHE. Ein Ranking nach
    // Persona-Naehe waere eine zweite Entscheidung im selben Diff.
    //
    // ⚠️ NICHT [0], SONDERN DER ERSTE MIT `ist_person`. Gemessen am 21.09.2026
    // an einem MedTech-KMU: Hunter lieferte drei Treffer, alle `type:
    // "generic"` (info@, jobs@, verkauf@) mit Namen `null`. Geschrieben wurde
    // `contact_email = info@…`, `contact_name = null` — der Lead trug danach
    // `has_email = true` und wurde vom reveal uebersprungen. Eine echte Person
    // waere dort nie mehr gesucht worden. Kleine Firmen liefern bei Hunter
    // haeufig NUR generische Postfaecher.
    const alle = normalisiereKandidaten(data);
    const k = alle.find((x) => x.ist_person);
    if (!k && alle.length > 0) {
      // Kein Kontakt-Write — aber der Versuch bleibt nachvollziehbar, und die
      // generischen Adressen sind fuer den Telefon-/Zentrale-Pfad etwas wert.
      befund = {
        ergebnis: "nur_generisch",
        generische: alle.map((x) => x.email).filter(Boolean),
        kandidaten_anzahl: alle.length,
      };
    }
    if (k) {
      setze("contact_name", k.name);
      setze("contact_role", k.title);
      setze("contact_seniority", k.seniority);
      setze("contact_linkedin", k.linkedin);
      setze("contact_email", k.email);
      setze("contact_phone", k.phone);
      confidence = k.confidence;
    }
  } else if (action === "find_email") {
    setze("contact_email", data?.result?.email ?? data?.email);
    const c = data?.result?.confidence ?? data?.confidence;
    if (c !== undefined) confidence = c;
  } else if (action === "enrich_person") {
    const p = data?.person ?? data?.result?.person ?? {};
    const name = p.name ?? [p.first_name, p.last_name].filter(Boolean).join(" ");
    setze("contact_name", name);
    setze("contact_role", p.title ?? p.job_title);
    setze("contact_seniority", p.seniority);
    setze("contact_linkedin", p.linkedin_url);
    setze("contact_email", p.email);
  }
  return { updates, confidence, befund };
}

// Interim monthly cap for mcp_calls (write tools). Real tier limits arrive with
// packaging (c366dcab) via usage_counters/gk_meter's p_limit. TUNE.
const MCP_CALLS_LIMIT = 100000;

// service_role → sb_secret_ Migration: Key nur auf apikey, kein Bearer (sonst PostgREST "Invalid JWT").
// Legacy-JWT (eyJ…) behält Bearer, damit der Übergang ohne gesetztes Secret nicht bricht.
function sbHeaders(env, extra = {}) {
  const key = env.SUPABASE_SECRET_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY;
  return key.startsWith("eyJ")
    ? { apikey: key, Authorization: `Bearer ${key}`, ...extra }   // Legacy-JWT: apikey + Bearer
    : { apikey: key, ...extra };                                  // sb_secret_: NUR apikey
}

// ── MCP-Client-Erkennung aus redirect_uri ──────────────────────────────
// Nur der Client ist aus dem OAuth-Request ableitbar (nicht das Directory).
// ⚠️ NACH HOSTNAME, NICHT NACH TEILSTRING. Das Label steht in der Ueberschrift
// der Consent-Seite; es darf nur dann "Claude" sagen, wenn die Weiterleitung
// auch dorthin geht. Ein Teilstring der ganzen URI traf jeden Pfad, der den
// Namen enthaelt. Custom Schemes zaehlen nach dem Scheme selbst. Die
// Rueckgabewerte bleiben dieselben — sie werden als mcp_client in oauth_codes
// und oauth_tokens weitergeschrieben.
function detectMcpClient(redirectUri) {
  let u;
  try { u = new URL(String(redirectUri || "")); } catch { return "other"; }
  if (u.protocol === "cursor:") return "cursor";
  if (u.protocol === "vscode:" || u.protocol === "vscode-insiders:") return "vscode";
  if (u.protocol === "claude:") return "claude";
  if (u.protocol !== "https:" && u.protocol !== "http:") return "other";
  const host = u.hostname.toLowerCase();
  const ist = (d) => host === d || host.endsWith("." + d);
  if (ist("claude.ai") || ist("claude.com")) return "claude";
  if (ist("chatgpt.com") || ist("openai.com")) return "chatgpt";
  if (host === "localhost" || host === "127.0.0.1") return "inspector";
  return "other";
}

const MCP_CLIENT_LABELS = {
  claude: "Claude",
  chatgpt: "ChatGPT",
  cursor: "Cursor",
  cline: "Cline",
  vscode: "VS Code",
  inspector: "the MCP Inspector",
  other: "your AI client",
};

// ── OAuth: Client-Bindung, PKCE, Registrierungs-Metadaten ──────────────
// /authorize nimmt nur registrierte Clients an, und die redirect_uri muss
// EXAKT einer ihrer registrierten redirect_uris entsprechen — kein Praefix,
// keine Normalisierung (RFC 6749 §3.1.2.3). Scheitert eine Pruefung, gibt es
// eine Fehlerseite und NIE eine Weiterleitung (RFC 6749 §4.1.2.1). PKCE mit
// S256 ist Pflicht.
function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// Nur diese Parameter wandern in die Hidden-Fields und den Wiederholungslink.
const ALLOWED_AUTHORIZE_PARAMS = ["response_type", "client_id", "redirect_uri", "state", "scope", "code_challenge", "code_challenge_method", "resource"];

const OAUTH_CLIENT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Laedt einen registrierten Client. Nur UUID-Form wird ueberhaupt
// nachgeschlagen — alles andere ist ohne Backend-Aufruf unbekannt.
// client_id ist kein Geheimnis und darf im Query-String stehen; die
// Transportregel aus supabase#124 gilt Codes und Tokens.
// Fail-closed: jeder Fehler ergibt null, also "unbekannter Client".
async function loadClient(env, clientId) {
  if (!OAUTH_CLIENT_ID_RE.test(String(clientId || ""))) return null;
  try {
    const r = await fetch(
      `${env.SUPABASE_URL}/rest/v1/oauth_clients?client_id=eq.${encodeURIComponent(clientId)}&select=client_id,client_name,redirect_uris`,
      { headers: sbHeaders(env) },
    );
    if (!r.ok) return null;
    const rows = await r.json();
    return Array.isArray(rows) && rows.length ? rows[0] : null;
  } catch {
    return null;
  }
}

function redirectAllowed(client, uri) {
  return !!client && Array.isArray(client.redirect_uris) && client.redirect_uris.includes(uri);
}

function redirectHost(uri) {
  try { return new URL(String(uri || "")).host; } catch { return ""; }
}

// Fehlerseite fuer /authorize. Leitet NIE weiter. `x-gk-oauth-error` traegt
// den Grund maschinenlesbar (tests/oauth-transport.sh, tests/auth-paths.sh).
function errorPage(status, code, msg) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>GrowthKit — authorization error</title></head><body style="font-family:system-ui,sans-serif;max-width:420px;margin:48px auto;padding:0 16px;color:#2a1438"><h1 style="font-size:18px">Authorization not possible</h1><p>${escapeHtml(msg)}</p></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "x-gk-oauth-error": code } },
  );
}

// Die Pruefungen, die GET und POST /authorize teilen. Erst die Form der
// Anfrage — ohne Backend-Aufruf —, dann Client und redirect_uri.
async function pruefeAuthorize(env, p) {
  if (p.response_type !== "code") {
    return { status: 400, code: "invalid_request", msg: "Only response_type=code is supported." };
  }
  if (!p.code_challenge || p.code_challenge_method !== "S256") {
    return { status: 400, code: "invalid_request", msg: "PKCE with code_challenge_method=S256 is required." };
  }
  const client = await loadClient(env, p.client_id);
  if (!client) return { status: 400, code: "invalid_client", msg: "Unknown client." };
  if (!redirectAllowed(client, p.redirect_uri)) {
    return { status: 400, code: "invalid_redirect_uri", msg: "The redirect_uri is not registered for this client." };
  }
  return { client };
}

function logAuthorizeAbgelehnt(pruefung, p) {
  console.log(`[authorize] rejected reason=${pruefung.code} client_id=${String(p.client_id || "").slice(0, 64)} redirect_host=${redirectHost(p.redirect_uri)}`);
}

// /register: redirect_uris muessen plausibel sein. https immer, http nur auf
// dem eigenen Rechner, Custom Schemes nur aus dieser Liste; kein Fragment.
const REGISTER_CUSTOM_SCHEMES = ["cursor:", "vscode:", "vscode-insiders:", "claude:"];
function pruefeRedirectUris(uris) {
  if (!Array.isArray(uris) || uris.length === 0) return "redirect_uris must be a non-empty array.";
  if (uris.length > 10) return "At most 10 redirect_uris are allowed.";
  for (const roh of uris) {
    if (typeof roh !== "string" || roh.length > 2000) return "Each redirect_uri must be a string of at most 2000 characters.";
    let u;
    try { u = new URL(roh); } catch { return "Each redirect_uri must be an absolute URL."; }
    if (roh.includes("#")) return "A redirect_uri must not contain a fragment.";
    if (u.protocol === "https:") continue;
    if (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1")) continue;
    if (REGISTER_CUSTOM_SCHEMES.includes(u.protocol)) continue;
    return "redirect_uri scheme is not allowed.";
  }
  return null;
}

// Steuerzeichen (C0, DEL, C1) raus, dann auf 100 Zeichen kuerzen — gezaehlt
// in Code-Points, damit kein Surrogatpaar halbiert wird. Ueber Code-Points
// statt Regex: deno lint (no-control-regex) laesst eine Zeichenklasse aus
// Steuerzeichen nicht zu, und der Schuldschein darf nicht wachsen.
function bereinigeClientName(n) {
  if (typeof n !== "string") return "";
  const zeichen = [...n].filter((z) => {
    const c = z.codePointAt(0);
    return !(c < 0x20 || (c >= 0x7f && c <= 0x9f));
  });
  return zeichen.slice(0, 100).join("");
}

// ── Client-Identitaet fuer die Rate-Limits ────────────────────────────
// Der Demo-Shim (growthkit-mcp-demo) ruft diesen Worker per fetch() auf; hier
// kommt als CF-Connecting-IP dann immer die Cloudflare-Egress-IP an, und alle
// Shim-Nutzer teilten sich einen Bucket. Der Shim reicht deshalb die echte IP
// als X-Gk-Client-IP durch — vertraut wird ihr NUR mit gueltigem
// X-Gk-Shim-Secret. Ohne gesetztes env.GK_SHIM_SECRET oder bei falschem
// Secret wird der Header ignoriert (sonst koennte jeder Client sich per
// Header einen frischen Bucket verschaffen).
async function shimSecretGueltig(env, request) {
  const erwartet = env.GK_SHIM_SECRET;
  const gesendet = request.headers.get("X-Gk-Shim-Secret");
  if (!erwartet || !gesendet) return false;
  // Konstantzeitig: beide Seiten erst hashen, damit die Laengen gleich sind
  // (timingSafeEqual wirft bei ungleicher Laenge).
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(erwartet)),
    crypto.subtle.digest("SHA-256", enc.encode(gesendet)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}
async function clientIdentity(request, env) {
  const direkt = request.headers.get("CF-Connecting-IP") || "unknown";
  const weitergereicht = request.headers.get("X-Gk-Client-IP");
  if (!weitergereicht) return direkt;
  let gueltig;
  try {
    gueltig = await shimSecretGueltig(env, request);
  } catch (e) {
    // Nur die Meldung, kein Stack: der Fallback bleibt CF-Connecting-IP.
    console.error(JSON.stringify({ evt: "client_identity_error", msg: String(e?.message ?? e) }));
    return direkt;
  }
  if (gueltig) return weitergereicht.trim().slice(0, 64);
  // Header gesendet, Secret passt nicht. Nur Booleans, keine Werte, keine
  // IPs — so wird ein Secret-Unterschied zwischen Shim und mcp in den Workers
  // Logs sichtbar, ohne etwas preiszugeben.
  console.warn(JSON.stringify({
    evt: "client_identity_rejected",
    secret_present: Boolean(request.headers.get("X-Gk-Shim-Secret")),
    secret_env_present: Boolean(env.GK_SHIM_SECRET),
  }));
  return direkt;
}

// Registrierungen pro Client-Identitaet: 5 pro Minute (Rate-Limiting-Binding;
// period kennt nur 10 oder 60 s, das fruehere 20/Stunde ist nicht abbildbar).
// Fail-open: fehlt das Binding oder wirft es, laeuft die Registrierung.
// Gezaehlt wird erst NACH der Metadaten-Pruefung — abgelehnte Anfragen
// zaehlen nicht.
async function registrierungErlaubt(env, request) {
  if (!env.REGISTER_RL_LIMITER) return true;
  try {
    const { success } = await env.REGISTER_RL_LIMITER.limit({ key: await clientIdentity(request, env) });
    return success;
  } catch (e) {
    console.error("register rate-limit binding error (failing open):", e);
    return true;
  }
}

// ── Demo-Rate-Limit (Rate-Limiting-Binding, per Client, 30/min) ─────────
// Nur für Demo-Sessions. Limit und Periode stehen in wrangler.toml
// (DEMO_RL_LIMITER). Fail-OPEN: Binding fehlt/fehlerhaft → Demo läuft weiter
// (lieber unbeschränkt als kaputt). Kostentreiber ist nur das
// searchMemory-Embedding (Cent-Bruchteile).
async function checkDemoRateLimit(env, request) {
  if (!env.DEMO_RL_LIMITER) return { allowed: true }; // Binding fehlt → fail open
  try {
    const { success } = await env.DEMO_RL_LIMITER.limit({ key: await clientIdentity(request, env) });
    return { allowed: success };
  } catch (e) {
    console.error("demo rate-limit binding error (failing open):", e);
    return { allowed: true };
  }
}

// ── Brand favicon (inlined; served via /favicon.svg + /favicon.ico) ────
const FAVICON_SVG = `<svg version="1.1" id="Layer_1" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" x="0px" y="0px"
	 width="100%" viewBox="0 0 1667 1667" enable-background="new 0 0 1667 1667" xml:space="preserve">
<path fill="#4A1E60" opacity="1.000000" stroke="none"
	d="
M1058.000000,1668.000000
	C705.333435,1668.000000 353.166870,1668.000000 1.000236,1668.000000
	C1.000157,1112.333618 1.000157,556.667236 1.000079,1.000609
	C556.666199,1.000406 1112.332397,1.000406 1667.999023,1.000203
	C1667.999268,556.666077 1667.999268,1112.332153 1667.999634,1667.999023
	C1464.833374,1668.000000 1261.666626,1668.000000 1058.000000,1668.000000
M791.108337,152.605713
	C779.224121,163.789764 766.799683,174.457870 755.544983,186.243073
	C691.107056,253.718506 647.260193,333.233215 619.036987,421.738037
	C602.729126,472.877411 592.721313,525.272949 589.397949,578.820740
	C588.089722,599.898499 587.590088,621.145447 588.621033,642.222473
	C590.304321,676.636841 593.485107,710.979675 596.211426,745.338684
	C596.504822,749.036621 595.469482,751.608582 592.979126,754.169861
	C572.889343,774.831909 552.553040,795.268616 532.940247,816.376526
	C510.166016,840.886780 487.559418,865.587891 465.785461,890.982544
	C444.238312,916.112610 431.998566,945.228027 431.740997,978.982422
	C431.451447,1016.925842 430.073181,1054.863525 430.024353,1092.804932
	C430.000214,1111.587524 431.472778,1130.408081 433.039978,1149.146973
	C434.695618,1168.943115 456.685272,1179.156860 473.274872,1168.413818
	C521.632080,1137.098999 570.654236,1106.916504 622.832092,1082.246704
	C636.779907,1075.651978 651.011902,1069.658447 666.086487,1062.956421
	C668.909302,1070.286621 671.294556,1076.955322 674.032349,1083.476196
	C677.887939,1092.659668 681.786316,1101.838501 686.092163,1110.814941
	C688.658997,1116.166016 693.062927,1118.324707 699.458984,1118.306396
	C775.121399,1118.088867 850.784729,1118.169067 926.447815,1118.164429
	C941.600830,1118.163452 956.753845,1118.102417 971.906738,1118.136597
	C977.425354,1118.149170 981.025208,1115.630615 982.927002,1110.486816
	C985.578979,1103.313965 988.270325,1096.155396 990.983826,1089.005615
	C993.696167,1081.858887 996.422729,1074.717285 999.210938,1067.599976
	C1000.456299,1064.421021 1002.412781,1063.389893 1005.737244,1065.260620
	C1008.914307,1067.048340 1012.367004,1068.343384 1015.686523,1069.881104
	C1071.132568,1095.565552 1126.162231,1121.967041 1175.874146,1158.120361
	C1182.780518,1163.142944 1190.730957,1167.116699 1198.736206,1170.160156
	C1215.065796,1176.368408 1227.109619,1171.015259 1232.855957,1154.567993
	C1235.594849,1146.728760 1236.571533,1137.995483 1236.836060,1129.619385
	C1237.882202,1096.500000 1239.008667,1063.356934 1238.765625,1030.232422
	C1238.599731,1007.628784 1236.841187,984.979675 1234.634644,962.464600
	C1232.537109,941.063721 1222.333374,922.530518 1210.532959,905.024109
	C1183.834351,865.415344 1149.923950,832.087341 1116.671997,798.212830
	C1102.788208,784.069092 1088.731812,770.093811 1074.673218,756.123047
	C1072.222412,753.687561 1071.457275,751.159607 1071.774048,747.682922
	C1075.523071,706.536804 1077.782715,665.333069 1077.242310,623.978821
	C1076.776123,588.291809 1074.336060,552.801514 1069.191895,517.478821
	C1059.496826,450.904968 1040.246338,387.388184 1008.777222,327.769836
	C976.928467,267.432312 938.331055,211.986618 888.701172,164.809738
	C877.779114,154.427490 865.729431,145.026810 853.288818,136.502350
	C839.971008,127.376755 825.557617,127.922722 812.016113,136.891006
	C804.956116,141.566757 798.416809,147.028763 791.108337,152.605713
M715.552612,1434.091797
	C723.837280,1439.271729 731.902405,1437.624756 739.497864,1432.783813
	C744.194580,1429.790527 748.384705,1426.002075 753.049011,1422.379028
	C753.727417,1424.314453 754.408569,1426.165527 755.027405,1428.037231
	C766.385925,1462.391479 779.549927,1495.980469 799.267944,1526.523071
	C804.445251,1534.542358 810.714233,1542.179443 817.754761,1548.594971
	C827.377625,1557.363647 838.137634,1557.228149 848.052551,1548.753174
	C853.921387,1543.736694 859.185974,1537.683716 863.550720,1531.296143
	C879.503357,1507.950317 891.101318,1482.346558 901.005981,1455.958008
	C905.139404,1444.945312 908.925476,1433.802246 912.821594,1422.853394
	C918.443604,1426.789185 923.552063,1431.082642 929.291504,1434.222656
	C938.923157,1439.492188 947.780762,1438.130493 955.092651,1430.086426
	C959.515869,1425.220215 963.572876,1419.692383 966.455811,1413.806152
	C992.729858,1360.161499 998.465149,1304.336670 981.802490,1246.886841
	C972.281616,1214.060669 953.549561,1187.605103 922.741882,1170.875000
	C916.322510,1167.389160 909.664185,1165.378540 902.355042,1164.997070
	C856.091614,1162.582520 809.826477,1162.408936 763.584290,1165.196045
	C757.616455,1165.555908 751.304749,1167.091431 745.956177,1169.718628
	C713.563660,1185.629639 694.810303,1212.898804 684.144226,1246.363037
	C675.166016,1274.531982 673.262512,1303.500977 676.163330,1332.791260
	C679.077454,1362.215210 686.355713,1390.486694 700.948669,1416.401245
	C704.537292,1422.773926 710.201843,1427.977539 715.552612,1434.091797
z"/>
<path fill="#BFFF00" opacity="1.000000" stroke="none"
	d="
M791.375366,152.370682
	C798.416809,147.028763 804.956116,141.566757 812.016113,136.891006
	C825.557617,127.922722 839.971008,127.376755 853.288818,136.502350
	C865.729431,145.026810 877.779114,154.427490 888.701172,164.809738
	C938.331055,211.986618 976.928467,267.432312 1008.777222,327.769836
	C1040.246338,387.388184 1059.496826,450.904968 1069.191895,517.478821
	C1074.336060,552.801514 1076.776123,588.291809 1077.242310,623.978821
	C1077.782715,665.333069 1075.523071,706.536804 1071.774048,747.682922
	C1071.457275,751.159607 1072.222412,753.687561 1074.673218,756.123047
	C1088.731812,770.093811 1102.788208,784.069092 1116.671997,798.212830
	C1149.923950,832.087341 1183.834351,865.415344 1210.532959,905.024109
	C1222.333374,922.530518 1232.537109,941.063721 1234.634644,962.464600
	C1236.841187,984.979675 1238.599731,1007.628784 1238.765625,1030.232422
	C1239.008667,1063.356934 1237.882202,1096.500000 1236.836060,1129.619385
	C1236.571533,1137.995483 1235.594849,1146.728760 1232.855957,1154.567993
	C1227.109619,1171.015259 1215.065796,1176.368408 1198.736206,1170.160156
	C1190.730957,1167.116699 1182.780518,1163.142944 1175.874146,1158.120361
	C1126.162231,1121.967041 1071.132568,1095.565552 1015.686523,1069.881104
	C1012.367004,1068.343384 1008.914307,1067.048340 1005.737244,1065.260620
	C1002.412781,1063.389893 1000.456299,1064.421021 999.210938,1067.599976
	C996.422729,1074.717285 993.696167,1081.858887 990.983826,1089.005615
	C988.270325,1096.155396 985.578979,1103.313965 982.927002,1110.486816
	C981.025208,1115.630615 977.425354,1118.149170 971.906738,1118.136597
	C956.753845,1118.102417 941.600830,1118.163452 926.447815,1118.164429
	C850.784729,1118.169067 775.121399,1118.088867 699.458984,1118.306396
	C693.062927,1118.324707 688.658997,1116.166016 686.092163,1110.814941
	C681.786316,1101.838501 677.887939,1092.659668 674.032349,1083.476196
	C671.294556,1076.955322 668.909302,1070.286621 666.086487,1062.956421
	C651.011902,1069.658447 636.779907,1075.651978 622.832092,1082.246704
	C570.654236,1106.916504 521.632080,1137.098999 473.274872,1168.413818
	C456.685272,1179.156860 434.695618,1168.943115 433.039978,1149.146973
	C431.472778,1130.408081 430.000214,1111.587524 430.024353,1092.804932
	C430.073181,1054.863525 431.451447,1016.925842 431.740997,978.982422
	C431.998566,945.228027 444.238312,916.112610 465.785461,890.982544
	C487.559418,865.587891 510.166016,840.886780 532.940247,816.376526
	C552.553040,795.268616 572.889343,774.831909 592.979126,754.169861
	C595.469482,751.608582 596.504822,749.036621 596.211426,745.338684
	C593.485107,710.979675 590.304321,676.636841 588.621033,642.222473
	C587.590088,621.145447 588.089722,599.898499 589.397949,578.820740
	C592.721313,525.272949 602.729126,472.877411 619.036987,421.738037
	C647.260193,333.233215 691.107056,253.718506 755.544983,186.243073
	C766.799683,174.457870 779.224121,163.789764 791.375366,152.370682
M892.803589,457.700470
	C868.643555,444.379761 842.918152,439.982178 815.638428,443.860046
	C747.877563,453.492249 700.856873,521.294495 715.551758,588.311462
	C729.587341,652.321716 788.973267,692.880493 854.029724,682.887634
	C908.868042,674.464294 953.280518,625.098694 954.863770,569.772217
	C956.266418,520.756165 935.350952,483.506165 892.803589,457.700470
M1059.017700,829.604065
	C1045.560791,890.470520 1032.103882,951.336975 1018.636719,1012.250061
	C1075.871094,1033.050659 1128.453369,1061.975220 1180.000244,1094.926758
	C1180.000244,1091.978760 1180.023315,1090.349121 1179.996582,1088.720215
	C1179.724365,1072.071167 1179.423096,1055.422485 1179.171265,1038.772949
	C1178.813721,1015.126709 1178.312622,991.480286 1178.248169,967.832947
	C1178.225098,959.346497 1176.331055,951.485535 1171.606567,944.704041
	C1163.628418,933.251953 1155.785400,921.547363 1146.489624,911.203308
	C1124.126709,886.318420 1100.995483,862.122131 1078.073242,837.742981
	C1073.750977,833.145996 1069.002563,828.943359 1064.349121,824.669556
	C1063.500122,823.889832 1062.158203,823.646790 1060.769653,823.035278
	C1060.118408,825.336731 1059.627441,827.071472 1059.017700,829.604065
M649.000000,1011.214783
	C648.883728,1010.396484 648.881042,1009.542236 648.634949,1008.765015
	C632.197754,956.846619 619.776184,903.944580 609.806091,850.440491
	C608.263367,842.161133 606.675110,833.890259 604.933594,824.695190
	C602.873413,826.075745 601.414795,826.766174 600.319580,827.830505
	C586.358154,841.398499 571.840210,854.459656 558.671082,868.761353
	C539.622620,889.447937 521.395752,910.902283 503.150269,932.311951
	C494.658752,942.276123 489.565399,954.023132 488.642273,967.255737
	C487.889893,978.040283 486.902405,988.846436 486.935669,999.640259
	C487.022919,1027.944946 487.614929,1056.248169 487.994171,1084.552002
	C488.035034,1087.602295 487.999664,1090.653687 487.999664,1094.498047
	C539.752014,1062.244019 591.762634,1032.403442 649.000000,1011.214783
z"/>
<path fill="#BEFE01" opacity="1.000000" stroke="none"
	d="
M715.232361,1433.905273
	C710.201843,1427.977539 704.537292,1422.773926 700.948669,1416.401245
	C686.355713,1390.486694 679.077454,1362.215210 676.163330,1332.791260
	C673.262512,1303.500977 675.166016,1274.531982 684.144226,1246.363037
	C694.810303,1212.898804 713.563660,1185.629639 745.956177,1169.718628
	C751.304749,1167.091431 757.616455,1165.555908 763.584290,1165.196045
	C809.826477,1162.408936 856.091614,1162.582520 902.355042,1164.997070
	C909.664185,1165.378540 916.322510,1167.389160 922.741882,1170.875000
	C953.549561,1187.605103 972.281616,1214.060669 981.802490,1246.886841
	C998.465149,1304.336670 992.729858,1360.161499 966.455811,1413.806152
	C963.572876,1419.692383 959.515869,1425.220215 955.092651,1430.086426
	C947.780762,1438.130493 938.923157,1439.492188 929.291504,1434.222656
	C923.552063,1431.082642 918.443604,1426.789185 912.821594,1422.853394
	C908.925476,1433.802246 905.139404,1444.945312 901.005981,1455.958008
	C891.101318,1482.346558 879.503357,1507.950317 863.550720,1531.296143
	C859.185974,1537.683716 853.921387,1543.736694 848.052551,1548.753174
	C838.137634,1557.228149 827.377625,1557.363647 817.754761,1548.594971
	C810.714233,1542.179443 804.445251,1534.542358 799.267944,1526.523071
	C779.549927,1495.980469 766.385925,1462.391479 755.027405,1428.037231
	C754.408569,1426.165527 753.727417,1424.314453 753.049011,1422.379028
	C748.384705,1426.002075 744.194580,1429.790527 739.497864,1432.783813
	C731.902405,1437.624756 723.837280,1439.271729 715.232361,1433.905273
M783.873718,1361.638916
	C786.287292,1366.006958 789.058044,1370.218018 791.056458,1374.768433
	C803.827515,1403.848022 816.428467,1433.002197 829.086060,1462.131592
	C830.230469,1464.765381 831.378723,1467.397705 832.994019,1471.107422
	C838.659546,1457.708008 843.598999,1445.397583 849.032593,1433.309448
	C859.523560,1409.969604 869.808716,1386.513794 881.207764,1363.618164
	C885.264587,1355.469727 891.621948,1348.116089 898.161072,1341.644287
	C906.049988,1333.836548 915.289185,1335.812622 921.134399,1345.306030
	C922.876648,1348.135498 924.160950,1351.259766 926.028137,1353.994141
	C926.942383,1355.332886 928.711365,1356.087891 930.093506,1357.107178
	C930.774475,1355.721436 931.931641,1354.379272 932.063416,1352.943115
	C933.521179,1337.053223 935.836182,1321.155640 935.942139,1305.246948
	C936.140442,1275.493530 927.235657,1248.454102 907.413391,1225.768677
	C904.111877,1221.990356 899.083130,1217.971069 894.437683,1217.392212
	C854.961243,1212.472046 815.387146,1212.729126 775.785339,1216.512695
	C767.558716,1217.298462 761.351929,1220.824707 757.091553,1227.330566
	C750.736145,1237.035400 743.789062,1246.648804 739.327576,1257.241943
	C726.006104,1288.871582 728.452515,1321.726440 734.075317,1354.570923
	C734.234680,1355.501709 735.205078,1356.850708 735.965820,1356.975342
	C736.852356,1357.120483 738.312927,1356.388916 738.844788,1355.586914
	C740.585083,1352.963013 742.034668,1350.144287 743.563965,1347.382690
	C750.437500,1334.970825 760.232422,1333.370239 770.095398,1343.687256
	C775.112488,1348.935303 779.051819,1355.213745 783.873718,1361.638916
z"/>
<path fill="#4A1F60" opacity="1.000000" stroke="none"
	d="
M893.130859,457.866638
	C935.350952,483.506165 956.266418,520.756165 954.863770,569.772217
	C953.280518,625.098694 908.868042,674.464294 854.029724,682.887634
	C788.973267,692.880493 729.587341,652.321716 715.551758,588.311462
	C700.856873,521.294495 747.877563,453.492249 815.638428,443.860046
	C842.918152,439.982178 868.643555,444.379761 893.130859,457.866638
M772.221436,575.052185
	C779.635620,606.480530 803.638367,626.231262 834.339111,626.166077
	C861.273376,626.108887 884.998230,609.068298 893.584351,583.612488
	C902.164368,558.174866 893.723694,530.289307 872.430481,513.726013
	C851.445068,497.402130 821.532471,495.995056 799.528137,511.051666
	C777.354614,526.224060 768.570435,547.650330 772.221436,575.052185
z"/>
<path fill="#4A1F60" opacity="1.000000" stroke="none"
	d="
M1059.077148,829.205139
	C1059.627441,827.071472 1060.118408,825.336731 1060.769653,823.035278
	C1062.158203,823.646790 1063.500122,823.889832 1064.349121,824.669556
	C1069.002563,828.943359 1073.750977,833.145996 1078.073242,837.742981
	C1100.995483,862.122131 1124.126709,886.318420 1146.489624,911.203308
	C1155.785400,921.547363 1163.628418,933.251953 1171.606567,944.704041
	C1176.331055,951.485535 1178.225098,959.346497 1178.248169,967.832947
	C1178.312622,991.480286 1178.813721,1015.126709 1179.171265,1038.772949
	C1179.423096,1055.422485 1179.724365,1072.071167 1179.996582,1088.720215
	C1180.023315,1090.349121 1180.000244,1091.978760 1180.000244,1094.926758
	C1128.453369,1061.975220 1075.871094,1033.050659 1018.636719,1012.250061
	C1032.103882,951.336975 1045.560791,890.470520 1059.077148,829.205139
z"/>
<path fill="#4A1F60" opacity="1.000000" stroke="none"
	d="
M648.763428,1011.536011
	C591.762634,1032.403442 539.752014,1062.244019 487.999664,1094.498047
	C487.999664,1090.653687 488.035034,1087.602295 487.994171,1084.552002
	C487.614929,1056.248169 487.022919,1027.944946 486.935669,999.640259
	C486.902405,988.846436 487.889893,978.040283 488.642273,967.255737
	C489.565399,954.023132 494.658752,942.276123 503.150269,932.311951
	C521.395752,910.902283 539.622620,889.447937 558.671082,868.761353
	C571.840210,854.459656 586.358154,841.398499 600.319580,827.830505
	C601.414795,826.766174 602.873413,826.075745 604.933594,824.695190
	C606.675110,833.890259 608.263367,842.161133 609.806091,850.440491
	C619.776184,903.944580 632.197754,956.846619 648.634949,1008.765015
	C648.881042,1009.542236 648.883728,1010.396484 648.763428,1011.536011
z"/>
<path fill="#4A1E60" opacity="1.000000" stroke="none"
	d="
M783.676025,1361.332642
	C779.051819,1355.213745 775.112488,1348.935303 770.095398,1343.687256
	C760.232422,1333.370239 750.437500,1334.970825 743.563965,1347.382690
	C742.034668,1350.144287 740.585083,1352.963013 738.844788,1355.586914
	C738.312927,1356.388916 736.852356,1357.120483 735.965820,1356.975342
	C735.205078,1356.850708 734.234680,1355.501709 734.075317,1354.570923
	C728.452515,1321.726440 726.006104,1288.871582 739.327576,1257.241943
	C743.789062,1246.648804 750.736145,1237.035400 757.091553,1227.330566
	C761.351929,1220.824707 767.558716,1217.298462 775.785339,1216.512695
	C815.387146,1212.729126 854.961243,1212.472046 894.437683,1217.392212
	C899.083130,1217.971069 904.111877,1221.990356 907.413391,1225.768677
	C927.235657,1248.454102 936.140442,1275.493530 935.942139,1305.246948
	C935.836182,1321.155640 933.521179,1337.053223 932.063416,1352.943115
	C931.931641,1354.379272 930.774475,1355.721436 930.093506,1357.107178
	C928.711365,1356.087891 926.942383,1355.332886 926.028137,1353.994141
	C924.160950,1351.259766 922.876648,1348.135498 921.134399,1345.306030
	C915.289185,1335.812622 906.049988,1333.836548 898.161072,1341.644287
	C891.621948,1348.116089 885.264587,1355.469727 881.207764,1363.618164
	C869.808716,1386.513794 859.523560,1409.969604 849.032593,1433.309448
	C843.598999,1445.397583 838.659546,1457.708008 832.994019,1471.107422
	C831.378723,1467.397705 830.230469,1464.765381 829.086060,1462.131592
	C816.428467,1433.002197 803.827515,1403.848022 791.056458,1374.768433
	C789.058044,1370.218018 786.287292,1366.006958 783.676025,1361.332642
z"/>
<path fill="#BEFE00" opacity="1.000000" stroke="none"
	d="
M772.153442,574.628418
	C768.570435,547.650330 777.354614,526.224060 799.528137,511.051666
	C821.532471,495.995056 851.445068,497.402130 872.430481,513.726013
	C893.723694,530.289307 902.164368,558.174866 893.584351,583.612488
	C884.998230,609.068298 861.273376,626.108887 834.339111,626.166077
	C803.638367,626.231262 779.635620,606.480530 772.153442,574.628418
z"/>
</svg>`;

// ── Demo-CTA in Tool-Responses (sanft, rotierend, kein Hard-Block) ─────
// Zaehler pro Access-Token im Speicher des Isolates (1 h TTL). Ungenau ueber
// Isolates hinweg — fuer die CTA-Taktung egal, und es kostet keine KV-Writes.
// Skip die ersten 2 Calls, danach jeder 3. → eine kontextabhängige Pricing-Zeile.
const DEMO_CTA_SKIP = 2;
const DEMO_CTA_EVERY = 3;
const DEMO_CTA_TTL_MS = 3600 * 1000;
const DEMO_CTA_SWEEP_THRESHOLD = 5000;
const demoCtaCounts = new Map(); // accessToken → { count, expires }
const DEMO_MEMORY_TOOLS = new Set(["searchMemory","listMemories","countMemories","getChapterOverview","getHistory"]);
const DEMO_PIPELINE_TOOLS = new Set(["listTasks","getOpenTasks","listCampaigns","getCampaign","getCampaignLeadFields","listCampaignLeads"]);
function maybeDemoCta(accessToken, toolName, client, lang) {
  if (!accessToken) return null;
  const now = Date.now();
  // Inline-Sweep, damit die Map nicht unbegrenzt waechst.
  if (demoCtaCounts.size > DEMO_CTA_SWEEP_THRESHOLD) {
    for (const [k, v] of demoCtaCounts) if (v.expires <= now) demoCtaCounts.delete(k);
  }
  let entry = demoCtaCounts.get(accessToken);
  if (!entry || entry.expires <= now) {
    entry = { count: 0, expires: now + DEMO_CTA_TTL_MS };
    demoCtaCounts.set(accessToken, entry);
  }
  entry.count += 1;
  entry.expires = now + DEMO_CTA_TTL_MS; // gleitend, wie das fruehere KV-put mit expirationTtl
  const count = entry.count;
  if (count <= DEMO_CTA_SKIP || count % DEMO_CTA_EVERY !== 0) return null;
  const url = `https://growthkit.tools/${lang || "en"}/pricing?utm_source=${encodeURIComponent(client || "other")}&utm_medium=mcp_demo&utm_campaign=tool_cta`;
  let msg;
  if (DEMO_MEMORY_TOOLS.has(toolName)) msg = `Demo workspace (read-only). Connect your own GTM memory: ${url}`;
  else if (DEMO_PIPELINE_TOOLS.has(toolName)) msg = `Demo data. See this on your real pipeline: ${url}`;
  else msg = `You're in the GrowthKit demo. Get your own workspace: ${url}`;
  return `\n\n— ${msg}`;
}

// ── MCP-Apps UI resource: interactive lead call card (SEP-1865) ───────────
// Served (mimeType text/html;profile=mcp-app) from resources/read at
// ui://growthkit/lead-call-card and referenced by the show_callable_leads tool via
// _meta.ui.resourceUri. The host renders this in a sandboxed iframe. The iframe is an
// MCP client speaking the MCP-Apps postMessage dialect (JSON-RPC 2.0 over
// window.parent.postMessage, no SDK):
//   • handshake — iframe sends ui/initialize request, then the
//     ui/notifications/initialized notification once the host replies;
//   • data in  — the host pushes ui/notifications/tool-result; the leads live in
//     params.structuredContent (the { leads: [...] } from show_callable_leads);
//   • action   — the ☎ button issues a tools/call request for the app-private
//     place_call tool, which the host proxies to the server (UWG §7: human-initiated
//     only). The bridge passes campaign_lead_id only; the gk_ session token is pulled
//     server-side, never from the iframe (sandbox);
//   • sizing   — the iframe emits ui/notifications/size-changed on content resize.
const LEAD_CALL_CARD_HTML = `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Leads anrufen</title>
<style>
  /* Design tokens mirrored inline from the chrome-extension styles.css (vc-* classes,
     read-only source of truth). The iframe can't import that stylesheet, so the values
     are copied here to keep the card visually identical to the extension "☎ Leads
     anrufen" card. GrowthKit brand look (single theme, matching the extension). */
  :root {
    --gk-accent: #BFFF00;
    --gk-accent-hover: #D4FF4D;
    --gk-accent-dim: rgba(191, 255, 0, 0.12);
    --bg-base: rgb(74, 30, 96);
    --vc-bg: linear-gradient(135deg, #2D1B4E 0%, #1A0F2E 100%);
    --vc-border: rgba(191, 255, 0, 0.08);
    --vc-title: #FFFFFF;
    --vc-badge: rgba(255, 255, 255, 0.5);
    --vc-item-bg: rgba(255, 255, 255, 0.04);
    --vc-item-border: rgba(255, 255, 255, 0.06);
    --vc-item-title: #FFFFFF;
    --vc-item-details: rgba(255, 255, 255, 0.5);
    --vc-ok: #BFFF00;
    --vc-err: #FF6B6B;
    /* Typography is coupled to the host font. applyHostStyles() mirrors the host's
       styles.variables (incl. --font-sans, the ONLY sans family key per SEP-1865) onto
       :root at runtime, so this resolves to Claude's own UI font in Web AND Desktop.
       Before the handshake / if the host sends no --font-sans, it falls back to a
       deliberate sans-only chain — NEVER a serif. Montserrat/Inter are intentionally
       gone (unavailable in the iframe; their absence let a serif default slip in). */
    --gk-font: var(--font-sans, system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 8px;
    background: var(--bg-base);
    font-family: var(--gk-font);
    font-size: 14px; -webkit-font-smoothing: antialiased;
  }
  .vc-card {
    background: var(--vc-bg); border: 1px solid var(--vc-border);
    border-radius: 12px; overflow: hidden;
    font-family: var(--gk-font);
  }
  .vc-card-header { display: flex; justify-content: space-between; align-items: center; padding: 14px 16px 0; }
  /* Same font-family as the body (host font); only heavier/left as-is via weight+size. */
  .vc-card-title { font-family: var(--gk-font); font-weight: 700; font-size: 14px; color: var(--vc-title); }
  .vc-card-badge { font-size: 11px; color: var(--vc-badge); font-weight: 500; }
  .vc-card-body { padding: 12px 16px 16px; }
  .vc-lead-list { display: flex; flex-direction: column; gap: 8px; }
  .vc-lead-row {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    background: var(--vc-item-bg); border: 1px solid var(--vc-item-border);
    border-radius: 10px; padding: 10px 12px;
  }
  .vc-lead-info { min-width: 0; flex: 1; }
  .vc-lead-name { display: flex; align-items: center; gap: 6px; font-weight: 600; font-size: 13px; color: var(--vc-item-title); }
  .vc-lead-meta { margin-top: 2px; font-size: 11.5px; color: var(--vc-item-details); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .vc-lead-phone { font-variant-numeric: tabular-nums; }
  .vc-lead-status { margin-top: 4px; font-size: 11.5px; min-height: 0; }
  .vc-lead-status.ok { color: var(--vc-ok); }
  .vc-lead-status.err { color: var(--vc-err); }
  .vc-action {
    font-family: var(--gk-font); font-size: 12px; font-weight: 600;
    color: var(--gk-accent); background: var(--gk-accent-dim); border: 1px solid var(--vc-border);
    border-radius: 8px; padding: 7px 12px; cursor: pointer;
    transition: background 0.15s, border-color 0.15s, color 0.15s;
  }
  .vc-action:hover:not(:disabled) { background: var(--gk-accent); border-color: var(--gk-accent); color: var(--bg-base); }
  .vc-action:disabled { opacity: 0.5; cursor: default; }
  .vc-lead-call .vc-action { flex-shrink: 0; white-space: nowrap; }
  .vc-action-loading { animation: vc-action-pulse 1s ease-in-out infinite; }
  @keyframes vc-action-pulse { 0%, 100% { opacity: 0.45; } 50% { opacity: 0.85; } }
  .vc-empty, .vc-loading { color: var(--vc-badge); padding: 14px 4px; text-align: center; font-size: 12.5px; }
  /* Guarantee a non-zero height so the host never collapses the mounted iframe to 0
     while the data handshake is still in flight. */
  #root { min-height: 44px; }
  /* ── Post-call panel (Block 2b): morphs the clicked lead row after place_call.
     Reuses the same brand tokens + host typography as the rest of the card. ── */
  .vc-lead-row { flex-wrap: wrap; }   /* lets the full-width panel wrap under info+btn */
  [hidden] { display: none !important; }
  .vc-postcall {
    flex-basis: 100%; margin-top: 10px; padding-top: 10px;
    border-top: 1px solid var(--vc-item-border);
    display: flex; flex-direction: column; gap: 8px;
  }
  .vc-note {
    width: 100%; box-sizing: border-box; min-height: 52px; resize: vertical;
    background: var(--vc-item-bg); border: 1px solid var(--vc-item-border); border-radius: 8px;
    color: var(--vc-item-title); font-family: var(--gk-font); font-size: 12.5px;
    padding: 8px 10px; outline: none;
  }
  .vc-note:focus { border-color: var(--gk-accent); }
  .vc-note::placeholder { color: var(--vc-item-details); }
  .vc-chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .vc-chip {
    font-family: var(--gk-font); font-size: 11.5px; font-weight: 600;
    color: var(--vc-item-details); background: var(--vc-item-bg);
    border: 1px solid var(--vc-item-border); border-radius: 999px;
    padding: 5px 10px; cursor: pointer;
    transition: background 0.15s, border-color 0.15s, color 0.15s;
  }
  .vc-chip:hover:not(.sel) { color: var(--vc-item-title); }
  .vc-chip.sel { color: var(--bg-base); background: var(--gk-accent); border-color: var(--gk-accent); }
  .vc-callback { display: flex; align-items: center; gap: 8px; font-size: 11.5px; color: var(--vc-item-details); }
  .vc-cb-date {
    background: var(--vc-item-bg); border: 1px solid var(--vc-item-border); border-radius: 8px;
    color: var(--vc-item-title); font-family: var(--gk-font); font-size: 12px;
    padding: 5px 8px; outline: none; color-scheme: dark;
  }
  .vc-cb-date:focus { border-color: var(--gk-accent); }
  .vc-postcall-actions { display: flex; align-items: center; gap: 10px; }
  .vc-save {
    font-family: var(--gk-font); font-size: 12px; font-weight: 600;
    color: var(--bg-base); background: var(--gk-accent); border: 1px solid var(--gk-accent);
    border-radius: 8px; padding: 7px 14px; cursor: pointer; transition: opacity 0.15s;
  }
  .vc-save:disabled { opacity: 0.45; cursor: default; }
  .vc-save-status { font-size: 11.5px; }
  .vc-save-status.ok { color: var(--vc-ok); }
  .vc-save-status.err { color: var(--vc-err); }
</style>
</head>
<body>
  <div class="vc-card vc-lead-call">
    <div class="vc-card-header">
      <span class="vc-card-title">&#9742; Leads anrufen</span>
      <span class="vc-card-badge" id="count"></span>
    </div>
    <div class="vc-card-body">
      <div id="root"><div class="vc-loading">Lade Leads&hellip;</div></div>
    </div>
  </div>
<script>
(function () {
  "use strict";
  // Session role injected server-side at resources/read (admin | team | view | demo).
  // view / demo are read-only → the ☎ button is disabled client-side (cosmetic);
  // place_call also hard-rejects view/demo server-side.
  var GK_ROLE = "__GK_ROLE__";
  var CAN_CALL = GK_ROLE !== "view" && GK_ROLE !== "demo";

  // ── MCP-Apps host bridge (SEP-1865): JSON-RPC 2.0 over postMessage, no SDK ──
  // The iframe is an MCP client talking to the host via window.parent.postMessage.
  // Requests carry an id (we await a matching response); notifications omit it.
  // CRITICAL ordering: we register the 'message' listener and fire ui/initialize
  // SYNCHRONOUSLY here — before any async gap — so a very early host notification is
  // never dropped. tool-result is applied on arrival AND buffered, so it sticks
  // whether it lands before or after the ui/initialize response. The function
  // declarations further down are hoisted, so this kickoff can reference them.
  var nextId = 1;
  var pending = {};
  var initialized = false;
  var bufferedResult = null; // tool-result seen before init resolved (race guard)
  var hostContext = null;    // McpUiInitializeResult.hostContext (theme/styles/dims)
  var toolInput = null;      // ui/notifications/tool-input arguments (e.g. campaign_id)

  // 1) Register the host→iframe message listener FIRST, before anything else.
  window.addEventListener("message", onHostMessage);

  // 2) The static skeleton (header + "Lade Leads…") is already in the DOM. Report its
  //    height immediately (host may ignore it until we send the initialized
  //    notification, but it is harmless), and keep reporting on every layout change.
  reportSize();
  if (window.ResizeObserver) {
    try { new ResizeObserver(function () { reportSize(); }).observe(document.body); } catch (e) {}
  }

  // 3) Fire the MCP-Apps handshake immediately (synchronously, no DOMContentLoaded).
  //    This mirrors the official ext-apps guest (App.connect / PostMessageTransport):
  //    the guest is the initiator — it sends ui/initialize straight to window.parent
  //    with no wait for any inbound "ready" signal (even behind claude.ai's
  //    cross-origin double-iframe proxy). params MUST be { appInfo, appCapabilities,
  //    protocolVersion }: protocolVersion is a REQUIRED string in the host's
  //    McpUiInitializeRequestSchema (z.string(), not optional) — omitting it makes the
  //    host's safeParse fail and the request is dropped, so the handshake hangs with
  //    no response. The value is ext-apps' own LATEST_PROTOCOL_VERSION.
  sendRequest("ui/initialize", {
    appInfo: { name: "growthkit-lead-call", version: "1.0.0" },
    appCapabilities: { availableDisplayModes: ["inline"] },
    protocolVersion: "2026-01-26"
  }).then(function (result) {
    initialized = true;
    hostContext = (result && result.hostContext) || null;
    // Only AFTER this notification does the host deliver tool-input / tool-result and
    // start honoring size-changed.
    sendNotification("ui/notifications/initialized", {});
    applyHostStyles(hostContext);   // couple typography to the host font
    applyHostContext(hostContext);
    reportSize();
    if (bufferedResult) { applyToolResult(bufferedResult); } // apply anything seen early
  }).catch(function () {
    // Even if the host never answers ui/initialize, still surface any buffered data.
    initialized = true;
    if (bufferedResult) { applyToolResult(bufferedResult); }
    reportSize();
  });

  function onHostMessage(ev) {
    // Do NOT hard-filter event.origin: host messages may arrive via a sandbox proxy
    // with a different origin. Validate by JSON-RPC shape instead.
    var d = (ev && ev.data) || {};
    if (!d || d.jsonrpc !== "2.0") return;
    // Response to one of our requests (ui/initialize, tools/call): has id, no method.
    if (d.id != null && pending[d.id]) {
      var p = pending[d.id]; delete pending[d.id];
      if (d.error) { p.reject(new Error((d.error && d.error.message) || "rpc_error")); }
      else { p.resolve(d.result); }
      return;
    }
    // Notifications: have method, no matching id. Dispatch by method.
    switch (d.method) {
      case "ui/notifications/tool-result":
        // params is a CallToolResult; the leads live in structuredContent. Buffer it
        // so a result that lands before ui/initialize resolves still sticks.
        bufferedResult = d.params;
        applyToolResult(d.params);
        break;
      case "ui/notifications/tool-input":
        toolInput = (d.params && d.params.arguments) || null;
        break;
      case "ui/notifications/host-context-changed":
        // params is a PARTIAL McpUiHostContext (only the changed fields; e.g. { theme }
        // on a theme toggle). Merge shallowly, then re-apply font + sizing.
        var patch = (d.params && d.params.hostContext) ? d.params.hostContext : d.params;
        hostContext = Object.assign({}, hostContext || {}, patch || {});
        applyHostStyles(hostContext);
        applyHostContext(hostContext);
        reportSize();
        break;
    }
  }

  function applyToolResult(params) {
    // params IS the CallToolResult (per SEP-1865 ui/notifications/tool-result); the
    // leads live in structuredContent.
    var leads = params && params.structuredContent && params.structuredContent.leads;
    render(Array.isArray(leads) ? leads : []);
  }

  // Couple typography to the host (mirrors the ext-apps applyHostStyleVariables +
  // applyHostFonts). Two channels live in hostContext.styles:
  //  • variables — CSS custom properties (incl. --font-sans / --font-mono, the only
  //    family keys per SEP-1865). Mirrored onto :root so the card's --gk-font
  //    (= var(--font-sans, <sans fallback>)) inherits Claude's UI font. Never a serif.
  //  • css.fonts — raw @font-face / @import rules that actually LOAD a self-hosted host
  //    font (e.g. "Anthropic Sans"); injected as a <style> so the family resolves.
  function applyHostStyles(ctx) {
    try {
      var styles = ctx && ctx.styles;
      if (!styles) return;
      var vars = styles.variables;
      if (vars) {
        for (var k in vars) {
          if (Object.prototype.hasOwnProperty.call(vars, k) && vars[k] != null) {
            try { document.documentElement.style.setProperty(k, String(vars[k])); } catch (e) {}
          }
        }
      }
      if (styles.css && styles.css.fonts) {
        var id = "__mcp-host-fonts";
        var el = document.getElementById(id);
        if (!el) { el = document.createElement("style"); el.id = id; (document.head || document.documentElement).appendChild(el); }
        el.textContent = String(styles.css.fonts);
      }
    } catch (e) {}
  }

  // Size behavior from hostContext.containerDimensions (per spec):
  //  • fixed height     → fill the container (100vh);
  //  • flexible maxHeight (or absent) → content-driven height, reported via size-changed.
  function applyHostContext(ctx) {
    try {
      var dims = ctx && ctx.containerDimensions;
      var fill = dims && typeof dims.height === "number";
      document.documentElement.style.height = fill ? "100vh" : "auto";
      document.body.style.height = fill ? "100vh" : "auto";
    } catch (e) {}
  }

  function sendRequest(method, params) {
    var id = nextId++;
    return new Promise(function (resolve, reject) {
      pending[id] = { resolve: resolve, reject: reject };
      try { window.parent.postMessage({ jsonrpc: "2.0", id: id, method: method, params: params || {} }, "*"); }
      catch (e) { delete pending[id]; reject(e); return; }
      setTimeout(function () { if (pending[id]) { delete pending[id]; reject(new Error("timeout")); } }, 30000);
    });
  }

  function sendNotification(method, params) {
    try { window.parent.postMessage({ jsonrpc: "2.0", method: method, params: params || {} }, "*"); } catch (e) {}
  }

  function reportSize() {
    try {
      var el = document.querySelector(".vc-card") || document.body;
      var r = el.getBoundingClientRect();
      sendNotification("ui/notifications/size-changed", { width: Math.ceil(r.width), height: Math.ceil(r.height) });
    } catch (e) {}
  }

  var ERR_MSG = {
    caller_id_not_verified: "Bitte zuerst Nummer verifizieren (Extension \\u203a Anrufe).",
    lead_has_no_phone: "Am Lead fehlt eine Nummer.",
    lead_not_found: "Lead nicht gefunden.",
    invalid_token: "Sitzung ung\\u00fcltig \\u2013 bitte neu verbinden.",
    call_initiation_failed: "Anruf konnte nicht gestartet werden."
  };

  // Pull the structuredContent out of a tools/call result — falling back to a JSON
  // payload carried in content[].text when structuredContent is absent.
  function readSc(res) {
    var sc = (res && res.structuredContent) || null;
    if (!sc && res && Array.isArray(res.content)) {
      for (var i = 0; i < res.content.length; i++) {
        var c = res.content[i];
        if (c && c.type === "text" && typeof c.text === "string") {
          try { var parsed = JSON.parse(c.text); if (parsed && typeof parsed === "object") { sc = parsed; break; } } catch (e) {}
        }
      }
    }
    return sc || {};
  }

  function interpret(res) {
    var sc = readSc(res);
    if (sc.ok === true || sc.call_log_id) return { ok: true, call_log_id: sc.call_log_id };
    return { ok: false, error: sc.error || "call_failed" };
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (ch) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch];
    });
  }

  function fmtDate(iso) {
    if (!iso) return null;
    var d = new Date(iso);
    if (isNaN(d.getTime())) return null;
    try { return d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" }); } catch (e) { return iso.slice(0, 10); }
  }

  function metaLine(l) {
    var parts = [];
    var n = Number(l.call_count || 0);
    parts.push(n === 1 ? "1 Anruf" : n + " Anrufe");
    var when = fmtDate(l.last_call_at);
    if (when) parts.push("zuletzt " + when + (l.last_call_status ? " (" + esc(l.last_call_status) + ")" : ""));
    return parts.join(" \\u00b7 ");
  }

  function onCall(btn, lead, statusEl, row) {
    if (!CAN_CALL) return; // hard client guard; server also rejects view/demo
    btn.disabled = true;
    btn.className = "vc-action vc-action-loading";
    var label = btn.textContent;
    btn.textContent = "ruft an\\u2026";
    statusEl.className = "vc-lead-status";
    statusEl.textContent = "";
    sendRequest("tools/call", { name: "place_call", arguments: { campaign_lead_id: lead.campaign_lead_id } }).then(function (res) {
      var r = interpret(res);
      btn.className = "vc-action";
      if (r.ok) {
        statusEl.className = "vc-lead-status ok";
        statusEl.textContent = "\\u2713 Dein Telefon klingelt gleich \\u2013 dann verbinden wir den Lead.";
        btn.textContent = "\\u2713 Anruf gestartet";
        // place_call returned a call_log_id → morph the row into the post-call panel.
        if (r.call_log_id) showPostCallPanel(row, lead, r.call_log_id);
      } else {
        statusEl.className = "vc-lead-status err";
        statusEl.textContent = ERR_MSG[r.error] || ("Fehler: " + r.error);
        btn.disabled = false;
        btn.textContent = label;
      }
    }).catch(function () {
      btn.className = "vc-action";
      statusEl.className = "vc-lead-status err";
      statusEl.textContent = "Verbindung zur App fehlgeschlagen. Bitte erneut versuchen.";
      btn.disabled = false;
      btn.textContent = label;
    });
  }

  // ── Post-call panel (Block 2b) ──────────────────────────────────────────────
  // After place_call resolves with a call_log_id, morph the clicked lead row into a
  // transient panel: note textarea + 6 single-select disposition chips + (callback-
  // only) date + Save. Save → app-private save_call_outcome tool. This is transient
  // iframe DOM state — it is NOT re-derived from the next tool-result.
  var DISPOSITIONS = [
    ["interested",   "Interessiert"],
    ["no_need",      "Kein Bedarf"],
    ["callback",     "R\\u00fcckruf"],
    ["voicemail",    "Mailbox"],
    ["wrong_number", "Falsche Nr."],
    ["dnc",          "Nicht kontaktieren"]
  ];
  var ERR_MSG_SAVE = {
    read_only_role: "Speichern ist f\\u00fcr deine Rolle nicht verf\\u00fcgbar.",
    invalid_input: "Ung\\u00fcltige Eingabe.",
    call_log_not_found: "Call nicht gefunden."
  };
  function dispLabel(v) {
    for (var i = 0; i < DISPOSITIONS.length; i++) { if (DISPOSITIONS[i][0] === v) return DISPOSITIONS[i][1]; }
    return v;
  }

  function showPostCallPanel(row, lead, callLogId) {
    if (!row || row.querySelector(".vc-postcall")) return; // guard: build once

    var panel = document.createElement("div");
    panel.className = "vc-postcall";

    var note = document.createElement("textarea");
    note.className = "vc-note";
    note.setAttribute("placeholder", "Notiz zum Call\\u2026");
    note.setAttribute("rows", "2");

    var chips = document.createElement("div");
    chips.className = "vc-chips";
    var selected = null;

    var callbackWrap = document.createElement("div");
    callbackWrap.className = "vc-callback";
    callbackWrap.hidden = true;
    var cbLabel = document.createElement("span");
    cbLabel.textContent = "R\\u00fcckruf am\\u2026";
    var cbDate = document.createElement("input");
    cbDate.type = "date";
    cbDate.className = "vc-cb-date";
    try { cbDate.min = new Date().toISOString().slice(0, 10); } catch (e) {}
    callbackWrap.appendChild(cbLabel);
    callbackWrap.appendChild(cbDate);

    var actions = document.createElement("div");
    actions.className = "vc-postcall-actions";
    var save = document.createElement("button");
    save.type = "button";
    save.className = "vc-save";
    save.textContent = "Speichern";
    save.disabled = true;
    var saveStatus = document.createElement("span");
    saveStatus.className = "vc-save-status";
    actions.appendChild(save);
    actions.appendChild(saveStatus);

    function refreshSave() {
      // Enabled as soon as a disposition OR a note is present.
      save.disabled = !(selected || note.value.trim().length > 0);
    }

    DISPOSITIONS.forEach(function (d) {
      var chip = document.createElement("button");
      chip.type = "button";
      chip.className = "vc-chip";
      chip.setAttribute("data-disp", d[0]);
      chip.textContent = d[1];
      chip.addEventListener("click", function () {
        if (selected === d[0]) {
          selected = null;
          chip.classList.remove("sel");
        } else {
          selected = d[0];
          var all = chips.querySelectorAll(".vc-chip");
          for (var i = 0; i < all.length; i++) all[i].classList.remove("sel");
          chip.classList.add("sel");
        }
        callbackWrap.hidden = selected !== "callback";
        refreshSave();
        reportSize();
      });
      chips.appendChild(chip);
    });

    note.addEventListener("input", refreshSave);

    save.addEventListener("click", function () {
      var disposition = selected || null;
      var notes = note.value.trim();
      var callArgs = { call_log_id: callLogId };
      if (disposition) callArgs.disposition = disposition;
      if (notes) callArgs.notes = notes;
      if (disposition === "callback" && cbDate.value) {
        var remindAt = cbDate.value;
        try { var dd = new Date(cbDate.value + "T09:00:00"); if (!isNaN(dd.getTime())) remindAt = dd.toISOString(); } catch (e) {}
        callArgs.next_action = { remind_at: remindAt, title: "R\\u00fcckruf: " + (lead.company_name || lead.contact_name || "Lead") };
      }
      save.disabled = true;
      save.textContent = "speichert\\u2026";
      saveStatus.className = "vc-save-status";
      saveStatus.textContent = "";
      sendRequest("tools/call", { name: "save_call_outcome", arguments: callArgs }).then(function (res) {
        var sc = readSc(res);
        if (sc.ok === true) {
          // Collapse the panel; badge the row (like the extension).
          var st = row.querySelector(".vc-lead-status");
          if (st) { st.className = "vc-lead-status ok"; st.textContent = disposition ? ("\\u2713 " + dispLabel(disposition)) : "\\u2713 Gespeichert"; }
          if (panel.parentNode) panel.parentNode.removeChild(panel);
          reportSize();
        } else {
          saveStatus.className = "vc-save-status err";
          saveStatus.textContent = ERR_MSG_SAVE[sc.error] || ("Fehler: " + (sc.error || "unbekannt"));
          save.disabled = false;
          save.textContent = "Speichern";
        }
      }).catch(function () {
        saveStatus.className = "vc-save-status err";
        saveStatus.textContent = "Speichern fehlgeschlagen. Bitte erneut versuchen.";
        save.disabled = false;
        save.textContent = "Speichern";
      });
    });

    panel.appendChild(note);
    panel.appendChild(chips);
    panel.appendChild(callbackWrap);
    panel.appendChild(actions);
    row.appendChild(panel);
    try { note.focus(); } catch (e) {}
    reportSize();
  }

  function render(leads) {
    var root = document.getElementById("root");
    var count = document.getElementById("count");
    root.innerHTML = "";
    if (!leads || !leads.length) {
      count.textContent = "";
      var e = document.createElement("div");
      e.className = "vc-empty";
      e.textContent = "Keine anrufbaren Leads (Leads brauchen eine Telefonnummer).";
      root.appendChild(e);
      reportSize();
      return;
    }
    count.textContent = leads.length === 1 ? "1 Lead" : leads.length + " Leads";
    var list = document.createElement("div");
    list.className = "vc-lead-list";
    leads.forEach(function (l) {
      var row = document.createElement("div");
      row.className = "vc-lead-row";
      var info = document.createElement("div");
      info.className = "vc-lead-info";
      var subBits = [];
      if (l.contact_role) subBits.push(esc(l.contact_role));
      if (l.company_name) subBits.push(esc(l.company_name));
      subBits.push('<span class="vc-lead-phone">' + esc(l.contact_phone) + '</span>');
      var note = CAN_CALL ? "" : '<div class="vc-lead-meta">Nur mit Anruf-Berechtigung</div>';
      info.innerHTML =
        '<div class="vc-lead-name">' + (esc(l.contact_name) || "Unbekannt") + '</div>' +
        '<div class="vc-lead-meta">' + subBits.join(" \\u00b7 ") + '</div>' +
        '<div class="vc-lead-meta">' + metaLine(l) + '</div>' +
        note +
        '<div class="vc-lead-status"></div>';
      var btn = document.createElement("button");
      btn.className = "vc-action";
      btn.type = "button";
      btn.textContent = "\\u260e Anrufen";
      if (!CAN_CALL) { btn.disabled = true; btn.title = "Nur mit Anruf-Berechtigung"; }
      var statusEl = info.querySelector(".vc-lead-status");
      btn.addEventListener("click", function () { onCall(btn, l, statusEl, row); });
      row.appendChild(info);
      row.appendChild(btn);
      list.appendChild(row);
    });
    root.appendChild(list);
    reportSize();
  }
})();
</script>
</body>
</html>`;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const BASE_URL = "https://mcp.growthkit.tools";

    // Read-only demo surface. ONLY these tools are exposed/allowed when a session
    // is is_demo. Quelle: llm-router DEMO_MODE_SUFFIX ("ERLAUBTE TOOLS — lesend,
    // echte Daten"), gemappt auf MCP-Tool-Namen. Bei Suffix-Änderung hier spiegeln.
    // Jedes Tool liefert im DIREKTEN Call (Playground, kein LLM/Router dazwischen)
    // echte Daten aus dem geseedeten Demo-Workspace ("ScaleUp Metrics", inkl.
    // Kampagne mit 9 gescorten Leads).
    // Deliberately EXCLUDED: alle Writes; getTopLeads/scoreLeads/show_callable_leads
    // und alle crm*/enrich*-Tools (im Suffix "VERBOTEN — STETS SIMULIEREN": designbedingt
    // LLM-simuliert, im Direkt-Call Sad-Path — leer/Fehler); listTasks/getOpenTasks
    // (leer im Demo-Workspace); email_compose, sendNotification.
    const DEMO_TOOLS = new Set([
      // Memory (Reads)
      "searchMemory", "listMemories", "countMemories", "getChapterOverview",
      "getHistory", "listDeleted", "getWorkingMemory",
      // Campaigns / Leads (Reads) — Wow-Träger: listCampaignLeads
      "listCampaigns", "getCampaign", "listCampaignLeads", "getCampaignLeadFields",
      // Documents / Team / Reminders (Reads)
      "listDocuments", "getDocument", "listTeam", "listReminders",
    ]);

    // Direct Edge Function URLs — no n8n webhook proxy
    const EDGE_EMBED_URL = `${env.SUPABASE_URL}/functions/v1/n8n-embed`;
    const EDGE_SEARCH_URL = `${env.SUPABASE_URL}/functions/v1/n8n-search`;
    const EDGE_PROXY_URL = `${env.SUPABASE_URL}/functions/v1/n8n-proxy`;
    const EDGE_SCORE_LEADS_URL   = `${env.SUPABASE_URL}/functions/v1/score-leads`;
    // Qualifizierungskette. Wie score-leads: verify_jwt=false, aber die Function
    // PRUEFT den N8N_AUTH_TOKEN-Bearer selbst — also ueber callEdge(), nicht wie
    // die beiden History-Endpunkte weiter unten.
    const EDGE_CAMPAIGN_PIPELINE_URL = `${env.SUPABASE_URL}/functions/v1/campaign-pipeline`;
    const EDGE_GET_TOP_LEADS_URL = `${env.SUPABASE_URL}/functions/v1/get-top-leads`;
    const EDGE_EMAIL_COMPOSE_URL = `${env.SUPABASE_URL}/functions/v1/email-compose`;
    // Weekly report history. NOTE: these two authenticate ONLY via body.user_token —
    // they are verify_jwt=false and their source says "NO N8N_AUTH_TOKEN path — that is
    // cron-only". They must NOT be called through callEdge(). See the tools/call handler.
    const EDGE_SEO_HISTORY_URL = `${env.SUPABASE_URL}/functions/v1/get-seo-history`;
    const EDGE_AEO_HISTORY_URL = `${env.SUPABASE_URL}/functions/v1/get-aeo-history`;

    console.log("==== INCOMING REQUEST ====");
    console.log("PATH:", url.pathname, "METHOD:", request.method);

    const CORS_HEADERS = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, MCP-Protocol-Version",
      "Access-Control-Max-Age": "86400",
    };

    // Set once per request in the tools/call demo path (C3). When present, the
    // next successful (non-error) tool result gets exactly one CTA text-block.
    let pendingDemoCta = null;
    function json(data, status = 200, extraHeaders = {}) {
      if (pendingDemoCta && data && data.result && Array.isArray(data.result.content) && !data.result.isError) {
        data.result.content.push({ type: "text", text: pendingDemoCta });
        pendingDemoCta = null; // append at most once
      }
      return new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS, ...extraHeaders },
      });
    }

    // Helper: call Edge Function directly
    async function callEdge(fnUrl, payload) {
      const res = await fetch(fnUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${env.N8N_AUTH_TOKEN}`,
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      return { data, ok: res.ok, status: res.status };
    }

    // Helper: direct PostgREST RPC call with service_role.
    // Mirrors the Reminders fetch pattern (apikey + Bearer service_role); the
    // RPC resolves/hashes the user token itself, so userToken is passed as a
    // plain p_token argument, never as an auth header.
    async function callRpc(fn, body) {
      const res = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/${fn}`, {
        method: "POST",
        headers: sbHeaders(env, { "Content-Type": "application/json" }),
        body: JSON.stringify(body),
      });
      let data;
      try { data = await res.json(); } catch { data = await res.text(); }
      return { data, ok: res.ok };
    }

    // Resolve a gk_ user token to its user_id (mirrors background.js resolveUserId).
    async function resolveUserId(tok) {
      const { data, ok } = await callRpc("resolve_user_token", { p_token: tok });
      return ok && typeof data === "string" ? data : null;
    }

    // Meter a metered ('write') action via gk_meter. Fails OPEN on any error so a
    // metering outage never blocks the product. Returns { over_limit, new_count, ok }.
    async function gkMeterMcp(userId, metric, limit, amount = 1) {
      try {
        const { data, ok } = await callRpc("gk_meter", { p_user: userId, p_metric: metric, p_limit: limit, p_amount: amount });
        if (!ok) return { over_limit: false, new_count: 0, effective_limit: limit, ok: false };
        const row = Array.isArray(data) ? data[0] : data;
        const eff = (row && row.effective_limit != null) ? row.effective_limit : limit;
        return { over_limit: !!(row && row.over_limit), new_count: (row && row.new_count) || 0, effective_limit: eff, ok: true };
      } catch { return { over_limit: false, new_count: 0, effective_limit: limit, ok: false }; }
    }

    // Helper: format search results into readable resource content
    function formatResourceContent(title, searchResponse) {
      const results = searchResponse?.results || [];
      if (results.length === 0) {
        return title + "\n\nNo data stored yet. Use the tools to save " + title.toLowerCase() + " information.";
      }
      let content = title + "\n" + "=".repeat(title.length) + "\n\n";
      for (const r of results) {
        const tags = r.metadata?.tags || "";
        content += r.content + "\n";
        if (tags) content += "[Tags: " + tags + "]\n";
        content += "\n---\n\n";
      }
      return content.trim();
    }

    // Helper: format chapter overview into readable content
    function formatChapterOverview(overviewResponse) {
      const chapters = overviewResponse?.chapters || {};
      const total = overviewResponse?.total || 0;
      const names = {
        icp: "ICP (Ideal Customer Profile)",
        strategy: "Strategy & Roadmap",
        campaigns: "Campaigns & Content",
        analytics: "Analytics & KPIs",
        brand: "Brand & Messaging",
        competitors: "Competitors & Battlecards",
        learnings: "Learnings & Insights",
        pipeline: "Pipeline & Deals",
        signals: "Signals & Intent",
        playbook: "Playbook & System Config",
        general: "General",
      };
      let content = "Memory Chapter Overview\n=======================\n\nTotal memories: " + total + "\n\n";
      for (const [key, name] of Object.entries(names)) {
        const count = chapters[key] || 0;
        content += name + ": " + count + " memories\n";
      }
      return content;
    }

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (url.pathname === "/favicon.svg" || url.pathname === "/favicon.ico") {
      return new Response(FAVICON_SVG, { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400" } });
    }

    // Glama Connector-Ownership-Verify. Statische, öffentliche Datei — kein Secret.
    // Glama crawlt /.well-known/glama.json und matcht die maintainer-Email gegen
    // die E-Mail des Glama-Accounts.
    if (request.method === "GET" && url.pathname === "/.well-known/glama.json") {
      return new Response(
        JSON.stringify({
          "$schema": "https://glama.ai/mcp/schemas/connector.json",
          maintainers: [{ email: "team@growthkit.tools" }],
        }),
        {
          headers: {
            "content-type": "application/json",
            "cache-control": "public, max-age=3600",
            ...CORS_HEADERS,
          },
        }
      );
    }

    // ── MCP Server Card (SEP-1649/2127) — public pre-connect discovery doc ──────
    // Lets MCP clients (Claude Desktop, Cursor, Cline ≥ v2.1) and the Cloudflare
    // agent-readiness scan discover this server before connecting. Driftfrei: values
    // come from the module-level consts (== initialize) + the mirrored registry
    // identity. tools:"dynamic" — never lists the tools (no drift, no write-tool leak).
    // $schema omitted (official URL 404s). OPTIONS preflight handled globally above.
    // Served on the canonical path and the legacy /.well-known/mcp.json (belt-and-braces).
    if (request.method === "GET" &&
        (url.pathname === "/.well-known/mcp/server-card.json" || url.pathname === "/.well-known/mcp.json")) {
      return new Response(
        JSON.stringify({
          name: REGISTRY_NAME,
          version: SERVER_VERSION,
          protocolVersion: PROTOCOL_VERSION,
          description: SERVER_DESCRIPTION,
          homepage: "https://growthkit.tools/en/mcp",
          documentationUrl: "https://growthkit.tools/en/mcp",
          iconUrl: "https://growthkit.tools/favicon.ico",
          serverUrl: BASE_URL + MCP_ENDPOINT,
          transport: { type: "streamable-http", endpoint: MCP_ENDPOINT },
          capabilities: { tools: { listChanged: false } },
          authentication: {
            required: true,
            schemes: ["oauth2", "bearer"],
            resourceMetadata: BASE_URL + "/.well-known/oauth-protected-resource",
          },
          tools: "dynamic",
        }),
        {
          headers: {
            "content-type": "application/json",
            "cache-control": "public, max-age=3600",
            ...CORS_HEADERS,
          },
        }
      );
    }

    async function sha256Hex(input) {
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
      return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
    }

    if (request.method === "GET" && url.pathname.startsWith("/px/") && url.pathname.endsWith(".gif")) {
      const tracking_id = url.pathname.slice(4, -4);
      const ip = request.headers.get("CF-Connecting-IP") || "";
      const user_agent = request.headers.get("User-Agent") || "";

      ctx.waitUntil((async () => {
        const ip_hash = await sha256Hex(ip + (env.PIXEL_SALT || ""));
        await fetch(`${env.SUPABASE_URL}/rest/v1/gmail_opens`, {
          method: "POST",
          headers: sbHeaders(env, { "Content-Type": "application/json", Prefer: "return=minimal" }),
          body: JSON.stringify({ tracking_id, ip_hash, user_agent }),
        }).catch(() => {});
      })());

      const GIF = new Uint8Array([
        0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00,
        0x80, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0x21,
        0xf9, 0x04, 0x01, 0x00, 0x00, 0x00, 0x00, 0x2c, 0x00, 0x00,
        0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44,
        0x01, 0x00, 0x3b,
      ]);
      return new Response(GIF, {
        status: 200,
        headers: {
          "Content-Type": "image/gif",
          "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
        },
      });
    }

    if (request.method === "GET" && url.pathname === "/") {
      return json({ name: SERVER_NAME, version: SERVER_VERSION, protocol: PROTOCOL_VERSION, status: "running" });
    }

    if (request.method === "POST" && url.pathname === "/") {
      const body = await request.json();
      const { method, params = {}, id } = body;

      const authHeader = request.headers.get("authorization");
      const token = authHeader?.startsWith("Bearer ") ? authHeader.substring(7) : null;
      const isInitialize = method === "initialize";
      const isInitialized = method === "initialized";
      // Discovery methods are public (no token) so registry/directory scanners
      // (Smithery, Glama, mcp.so, MCP-Inspector without login) can enumerate
      // capabilities without running the OAuth flow. Execution methods
      // (tools/call, prompts/get, resources/read) stay gated below.
      const PUBLIC_METHODS = new Set(["initialize", "initialized", "ping", "tools/list", "prompts/list", "resources/list"]);
      const requiresAuth = !PUBLIC_METHODS.has(method);

      // Point OAuth-capable clients at the resource metadata so they can find
      // the auth server when they hit a gated 401.
      const WWW_AUTH = { "WWW-Authenticate": `Bearer resource_metadata="${BASE_URL}/.well-known/oauth-protected-resource"` };

      if (requiresAuth && !token) {
        // data.path benennt den Aufloesungsweg, an dem die Ablehnung entstand.
        // "none" heisst: es lag gar kein verwertbarer Bearer an, es wurde kein
        // Weg betreten. Nur hier. Siehe den Kommentar am zweiten Ablehnungspunkt.
        return json({ jsonrpc: "2.0", id, error: { code: -32000, message: "Authentication required", data: { path: "none" } } }, 401, WWW_AUTH);
      }

      let userToken = null;
      let isDemo = false;
      let demoClient = "other", demoLang = "en";
      // Resolve the token whenever one is present (except on the handshake), so an
      // authenticated discovery call (e.g. tools/list) still gets role-based
      // filtering. A public method with a missing/invalid token falls through
      // unauthenticated; a gated method with an invalid token is rejected.
      if (token && !isInitialize && !isInitialized) {
        // Zwei Aufloesungswege, unterschieden am Token-Praefix. Der Bearer ist
        // entweder ein direkter gk_-API-Token (Tests, CI, Automatisierung) oder
        // wie bisher ein OAuth-Access-Token. Die Unterscheidung faellt VOR jedem
        // Backend-Aufruf, allein am Praefix.
        const isApiToken = token.startsWith("gk_");
        if (isApiToken) {
          // resolve_user_token hasht selbst und prueft is_active — kein OAuth,
          // kein Browser noetig. Das ist der ganze Zweck dieses Zweigs.
          //
          // Drei bewusste Nicht-Handlungen, die hier kommentiert stehen muessen,
          // weil sie sonst wie vergessene Faelle aussehen:
          //
          // (a) Die Rolle kommt aus dem gk_-PRAEFIX (Ableitung unten), nicht aus
          //     user_api_tokens.role. Die Spalte widerspricht dem Praefix
          //     (gk_team_-Token mit role='admin'); beide Auth-Pfade muessen sich
          //     identisch verhalten, also gilt hier wie dort das Praefix.
          // (b) isDemo bleibt IMMER false. user_api_tokens hat kein is_demo — ein
          //     gk_-Bearer kann nie eine Demo-Session sein. Demo laeuft
          //     ausschliesslich ueber OAuth. Absicht, kein vergessener Fall.
          // (c) last_used_at wird NICHT aktualisiert: resolve_user_token schreibt
          //     nicht (das macht nur use_api_token). Der Read-Pfad bleibt bewusst
          //     schreibfrei; ueber diesen Weg genutzte Tokens sehen in der Tabelle
          //     unbenutzt aus.
          //
          // try/catch wie im OAuth-Zweig: callRpc wirft bei Netz- oder
          // Config-Fehlern und resolveUserId faengt nichts. Ohne das wird aus
          // einer 401 eine 500.
          try {
            const uid = await resolveUserId(token);
            if (uid) userToken = token;
          } catch (e) { console.error("API token lookup error:", e); }
        } else {
          try {
            // ⚠️ RPC STATT PostgREST-FILTER. `?access_token=eq.<wert>` schrieb das
            // Credential in jede Gateway-Logzeile — gemessen 153 solche Aufrufe in
            // 24 Stunden (SPEC-geheimwerte-im-querystring.md). Die RPC nimmt den
            // Wert im POST-Body, und der Body wird nicht protokolliert.
            //
            // Sie gibt `refresh_token` bewusst NICHT zurueck: dieser Pfad liest ihn
            // nicht (nur expires_at, user_token, is_demo, mcp_client, lang), und wer
            // den access_token haelt, braucht das Refresh-Geheimnis hier nicht.
            //
            // ⚠️ expires_at ist `bigint` (Millisekunden), genau wie die Zeile
            // geschrieben wird. Kaeme dort ein Zeitstempel-String an, waere
            // Number() NaN — und JEDES Token gaelte still als abgelaufen.
            const { data: tokenRows, ok: lookupOk } = await callRpc("gk_oauth_token_by_access", { p_access_token: token });
            if (lookupOk && Array.isArray(tokenRows)) {
              if (tokenRows.length && Number(tokenRows[0].expires_at) > Date.now()) {
                userToken = tokenRows[0].user_token || null;
                isDemo = tokenRows[0].is_demo === true;
                demoClient = tokenRows[0].mcp_client || "other";
                demoLang   = tokenRows[0].lang || "en";
              }
            }
          } catch (e) { console.error("Token lookup error:", e); }
        }
        if (!userToken && requiresAuth) {
          // Beide Wege antworten mit derselben Meldung, und das bleibt so: sie
          // darf nicht verraten, ob ein Token unbekannt oder deaktiviert ist.
          // Damit ist die Meldung allein aber kein Beleg, WELCHER Weg lief —
          // deshalb der maschinenlesbare Diskriminator in data.path. Er sagt nur
          // das, nichts ueber das Token. tests/auth-paths.sh haengt daran.
          return json({ jsonrpc: "2.0", id, error: { code: -32000, message: "Invalid or expired token", data: { path: isApiToken ? "api_token" : "oauth" } } }, 401, WWW_AUTH);
        }
      }

      // Derive role from token prefix
      let userRole = "admin";
      if (userToken && userToken.startsWith("gk_team_")) userRole = "team";
      else if (userToken && userToken.startsWith("gk_view_")) userRole = "view";
      // is_demo wins over any prefix-derived role: a demo session is always read-only.
      if (isDemo) userRole = "demo";

      // Chapter-level permissions per role
      const chapterPerms = {
        admin: {
          read: ["icp", "strategy", "campaigns", "analytics", "brand", "competitors", "learnings", "general", "pipeline", "playbook"],
          write: ["icp", "strategy", "campaigns", "analytics", "brand", "competitors", "learnings", "general", "pipeline", "playbook"],
        },
        team: {
          read: ["icp", "strategy", "competitors", "campaigns", "analytics", "learnings", "general", "pipeline", "signals", "playbook"],
          write: ["competitors", "campaigns", "analytics", "learnings", "general", "pipeline", "signals"],
        },
        view: {
          read: ["icp", "strategy", "brand", "competitors", "campaigns", "analytics", "learnings"],
          write: [],
        },
        demo: {
          read: ["icp", "strategy", "campaigns", "analytics", "brand", "competitors", "learnings", "general", "pipeline", "signals", "playbook"],
          write: [],
        },
      };

      if (method === "initialize") {
        return json({
          jsonrpc: "2.0", id,
          result: {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: { prompts: { listChanged: false }, resources: { listChanged: false }, tools: { listChanged: false } },
            serverInfo: { name: SERVER_NAME, title: "GrowthKit Memory Assistant", version: SERVER_VERSION },
          },
        });
      }

      if (method === "initialized") {
        return new Response("", { status: 200, headers: CORS_HEADERS });
      }

      if (method === "ping") {
        return json({ jsonrpc: "2.0", id, result: {} });
      }

      // =========================================================
      // PROMPTS — Playbook System
      // =========================================================

      // Prompt-Metadaten (public-safe). Die eigentlichen Bodies liegen privat in der
      // Edge (n8n-embed action 'get_prompt') hinter einem growth/pro-Abo-Gate und
      // werden bei prompts/get live geladen.
      const PLAYBOOK_PROMPTS = {
        "onboarding": {
          name: "onboarding",
          title: "GrowthKit Onboarding \u2014 Set Up Your Marketing Memory",
          description: "1. Set up your marketing memory",
          arguments: [],
        },
        "icp-workshop": {
          name: "icp-workshop",
          title: "ICP Workshop \u2014 Define Your Ideal Customer",
          description: "2. Define or refine your ICP",
          arguments: [{ name: "mode", description: "Either create (start from scratch) or review (validate existing ICP). Default: auto-detect based on ICP chapter content.", required: false }],
        },
        "competitor-analysis": {
          name: "competitor-analysis",
          title: "Competitor Analysis \u2014 Research & Profile a Competitor",
          description: "3. Analyze a competitor",
          arguments: [{ name: "competitor_name", description: "Name of the competitor to analyze.", required: false }],
        },
        "campaign-brief": {
          name: "campaign-brief",
          title: "Campaign Brief \u2014 Data-Driven Campaign Planning",
          description: "4. Plan a data-driven campaign",
          arguments: [
            { name: "campaign_type", description: "Type of campaign: paid-ads, content, email, event, launch, social, or other.", required: false },
            { name: "goal", description: "Primary campaign goal: awareness, leads, pipeline, activation, retention.", required: false },
          ],
        },
        "content-brief": {
          name: "content-brief",
          title: "Content Brief \u2014 Create SEO/Thought Leadership Content",
          description: "5. Create a content brief",
          arguments: [
            { name: "content_type", description: "Type: blog-post, whitepaper, case-study, linkedin-post, newsletter, landing-page.", required: false },
            { name: "topic", description: "Topic or theme for the content.", required: false },
          ],
        },
        "weekly-review": {
          name: "weekly-review",
          title: "Weekly Review \u2014 Marketing Performance Check",
          description: "6. Weekly performance check-in",
          arguments: [],
        },
      };

      if (method === "prompts/list") {
        const roleFilter = {
          admin: () => true,
          team: (p) => ["onboarding", "campaign-brief", "content-brief", "weekly-review"].includes(p.name),
          view: () => false,
        };
        const filterFn = roleFilter[userRole] || (() => false); // demo/unbekannt → keine Prompts
        const promptList = Object.values(PLAYBOOK_PROMPTS)
          .filter(filterFn)
          .map(p => ({ name: p.name, title: p.title, description: p.description, arguments: p.arguments || [] }));
        // Omit nextCursor entirely (not null) — MCP spec treats it as an optional
        // string; strict parsers (Smithery) reject null. No pagination here.
        return json({ jsonrpc: "2.0", id, result: { prompts: promptList } });
      }

      if (method === "prompts/get") {
        // Defense-in-Depth: Demo sieht keine Prompts (prompts/list ist für Demo
        // ohnehin leer, aber ein direkter get soll auch nichts liefern).
        if (isDemo) {
          return json({ jsonrpc: "2.0", id, error: { code: -32000, message: "Prompts are not available in the GrowthKit demo." } });
        }

        const promptName = params.name;
        const prompt = PLAYBOOK_PROMPTS[promptName];
        if (!prompt) {
          return json({ jsonrpc: "2.0", id, error: { code: -32602, message: "Unknown prompt: " + promptName + ". Available: " + Object.keys(PLAYBOOK_PROMPTS).join(", ") } });
        }

        // Body privat aus der Edge holen (Abo-Gate dort: growth/pro bekommen die
        // Methodik, free einen Upgrade-Hinweis als Body — beides kommt als String).
        let bodyText;
        try {
          const { data, ok } = await callEdge(EDGE_EMBED_URL, {
            action: "get_prompt",
            user_token: userToken,
            prompt_name: promptName,
          });
          if (!ok || !data || typeof data.body !== "string") {
            return json({ jsonrpc: "2.0", id, error: { code: -32000, message: "Failed to load prompt body" } });
          }
          bodyText = data.body;
        } catch (e) {
          return json({ jsonrpc: "2.0", id, error: { code: -32000, message: "Prompt fetch error: " + e.message } });
        }

        // Platzhalter-Ersetzung bleibt im Worker (z. B. {{mode}}, {{competitor_name}}).
        if (params.arguments) {
          for (const [key, value] of Object.entries(params.arguments)) {
            bodyText = bodyText.replace(new RegExp("\\{\\{" + key + "\\}\\}", "g"), value);
          }
        }

        return json({
          jsonrpc: "2.0", id,
          result: {
            title: prompt.title,
            description: prompt.description,
            messages: [{ role: "user", content: { type: "text", text: bodyText } }],
          },
        });
      }

      // -------------------------------------------------------
      // tools/list
      // -------------------------------------------------------
      // ⚠️ DIESER BLOCK LAEUFT AUCH FUER tools/call, und dann nur bis zur
      // Schluessel-Map unten. Grund: `allTools` ist die EINZIGE Stelle, an der
      // steht, welche Argumente ein Tool hat — und die Allowlist in tools/call
      // braucht genau das. Die Alternative waere eine zweite Liste der Keys
      // gewesen, also eine Synchronisationspflicht ueber alle Tools (§7a).
      //
      // Das `katalog:`-Label ist kein Stilexperiment, sondern der Preis dafuer,
      // dass der Diff lesbar bleibt (§22): der Rest dieses Blocks — Rollenfilter,
      // Annotations, Demo-Allowlist, rund 145 Zeilen — gilt nur fuer tools/list
      // und muesste sonst eingerueckt werden, was jede Zeile davon im Diff
      // anfassen wuerde. `break katalog` verlaesst den Block, ohne aus fetch()
      // zurueckzukehren.
      let TOOL_ARG_KEYS = null;
      katalog: if (method === "tools/list" || method === "tools/call") {
        const CHAPTERS_INSTRUCTION =
          "IMPORTANT \u2014 Chapter System: Every memory MUST be classified into exactly one chapter via metadata.chapter. " +
          "Available chapters: icp, strategy, campaigns, analytics, brand, competitors, learnings, general, pipeline, signals, playbook. " +
          "Always analyze the content and pick the most specific chapter. Use general only as a last resort.";

        const PLAYBOOK_INSTRUCTION =
          " PLAYBOOK SYSTEM: Available playbooks: icp-workshop, onboarding, campaign-brief, weekly-review, competitor-analysis, content-brief. " +
          "When the user asks to do any of these tasks, use prompts/get to load the full playbook and follow its steps.";

        const AUTO_TAG_INSTRUCTION =
          " AUTO-TAGGING: Before saving ANY memory, search the playbook chapter for 'tag-taxonomy' to load the current tag taxonomy. " +
          "Then add 3-7 relevant tags as a comma-separated string in metadata.tags " +
          "(e.g. metadata: { chapter: 'campaigns', tags: 'saas,series-a,dach,linkedin,demand-gen' }). " +
          "Pick the most specific tags from the taxonomy. You may add 1-2 free-form tags if needed. " +
          "For batch embeds, tag each item individually.";

        // Shared output schema for the ICE task tools (listTasks / getOpenTasks).
        // Nullable columns use ["type","null"] unions; unlisted columns (steps,
        // timestamps, etc.) pass through as permitted additional properties.
        const TASK_ITEM_SCHEMA = {
          type: "object",
          properties: {
            id:                   { type: ["string", "number"] },
            title:                { type: "string" },
            status:               { type: "string", description: "open | in_progress | done | dropped." },
            bucket:               { type: ["string", "null"], description: "now | next | later | follow-up." },
            impact:               { type: ["integer", "null"] },
            confidence:           { type: ["number", "null"] },
            effort_constraint:    { type: ["integer", "null"] },
            effort_nonconstraint: { type: ["integer", "null"] },
            owner:                { type: ["string", "null"] },
            ice_score:            { type: ["number", "null"], description: "Computed ICE score (GENERATED column)." },
            detail:               { type: ["string", "null"] },
          },
          required: ["id", "title", "status"],
        };
        const TASK_LIST_OUTPUT_SCHEMA = {
          type: "object",
          properties: { tasks: { type: "array", description: "Tasks ranked by ICE (highest first).", items: TASK_ITEM_SCHEMA } },
          required: ["tasks"],
        };

        // Shared `domain` argument for the two weekly-report tools.
        //
        // The example slugs live in ONE list, and BOTH the machine-readable
        // `examples` and the prose description fall out of it — they cannot drift
        // apart, and a test can assert the format without parsing prose.
        //
        // Slug, not hostname: domainSlug() in weekly-seo-report normalises the GSC
        // property via .replace(/[^a-z0-9]+/g, "-"), so dots become hyphens. The
        // neighbouring domainLabel() keeps the dots — that is the pair these values
        // get confused with, and a wrong slug returns {} silently.
        const REPORT_DOMAIN_EXAMPLES = ["growthkit-tools", "growthkit-consulting"];
        const REPORT_DOMAIN_ARG = {
          type: "string",
          examples: REPORT_DOMAIN_EXAMPLES,
          description: "Optional. Domain SLUG, not the bare hostname — dots become hyphens, e.g. " +
            REPORT_DOMAIN_EXAMPLES.map(s => `'${s}'`).join(" or ") +
            ". Omit to return all domains. An unknown slug yields an empty result, not an error.",
        };

        const allTools = [
          {
            name: "embedMemory",
            title: "Save Memory",
            description: "Store knowledge into long-term memory. Supports single items and batch embedding (max 50). " + CHAPTERS_INSTRUCTION + " BEFORE STORING: Search target chapter first to check for duplicates. QUALITY: 50-300 words, specific and factual, one concept per memory." + AUTO_TAG_INSTRUCTION + PLAYBOOK_INSTRUCTION,
            inputSchema: {
              type: "object",
              properties: {
                content: { type: "string", description: "Text content to store (for single embed)." },
                items: { type: "array", description: "Batch embed: array of {content, metadata}. Max 50. Each MUST include metadata.chapter.", items: { type: "object", required: ["content"], properties: { content: { type: "string" }, metadata: { type: "object", additionalProperties: { type: "string" } } } } },
                metadata: { type: "object", description: "REQUIRED: Must include chapter key.", additionalProperties: { type: "string" } },
              },
            },
          },
          {
            name: "searchMemory",
            title: "Search Memory",
            description: "Search long-term memory using semantic similarity. ALWAYS SEARCH BEFORE ANSWERING marketing/strategy questions. Use short, specific keywords as queries. Available chapters: icp, strategy, campaigns, analytics, brand, competitors, learnings, general, pipeline, signals, playbook. TAG FILTERING: Memories are auto-tagged. Use metadata_filter with tags key to filter (e.g. metadata_filter: { chapter: 'campaigns', tags: 'linkedin' }).",
            inputSchema: {
              type: "object",
              required: ["query"],
              properties: {
                query: { type: "string", description: "Search keywords — short and specific." },
                metadata_filter: { type: "object", description: "Filter by metadata. Use chapter to search within a specific chapter.", additionalProperties: { type: "string" } },
                match_threshold: { type: "number", description: "Min similarity (0-1). Default: 0.5." },
                limit: { type: "integer", description: "Max results. Default: 10." },
              },
            },
          },
          {
            name: "listMemories",
            title: "List Memories",
            description: "List stored memories in stored order with pagination. Unlike searchMemory (semantic relevance ranking), use this to browse, enumerate, or audit a chapter — not to find the most relevant memory for a question. Filter by chapter via metadata_filter.chapter.",
            inputSchema: {
              type: "object",
              properties: {
                limit: { type: "integer", description: "Max results. Default: 50." },
                offset: { type: "integer", description: "Pagination offset. Default: 0." },
                metadata_filter: { type: "object", description: "Optional metadata filters. Use chapter to list within a specific chapter.", additionalProperties: { type: "string" } },
              },
            },
          },
          {
            name: "updateMemory",
            title: "Update Memory",
            description: "Update content or metadata of a stored memory. Use to enrich, fix, or reclassify. You MUST provide a change_reason explaining WHAT changed and WHY. The reason is stored in the version history audit log.",
            inputSchema: {
              type: "object",
              required: ["embedding_id", "change_reason"],
              properties: {
                embedding_id: { type: "string", description: "ID of the memory to update." },
                new_content: { type: "string", description: "Updated text content." },
                new_metadata: { type: "object", description: "Optional metadata to replace, e.g. chapter or tags.", additionalProperties: { type: "string" } },
                change_reason: { type: "string", description: "REQUIRED: Why this memory is being updated, e.g. 'Added Q2 metrics', 'Fixed company name', 'User requested update'. Stored in audit log." },
              },
            },
          },
          {
            name: "deleteMemories",
            title: "Delete Memories",
            description: "Delete memories by IDs. Always confirm with user first. You MUST provide a change_reason explaining WHY these memories should be deleted. The reason is stored in the version history audit log.",
            inputSchema: {
              type: "object",
              required: ["embedding_ids", "change_reason"],
              properties: {
                embedding_ids: { type: "array", description: "IDs of the memories to delete (from searchMemory/listMemories).", items: { type: "string" } },
                change_reason: { type: "string", description: "REQUIRED: Why these memories are being deleted, e.g. 'Outdated', 'Duplicate', 'User requested cleanup'. Stored in audit log." },
              },
            },
          },
          {
            name: "clearMemories",
            title: "Clear All Memories",
            description: "Delete ALL memories. Irreversible. Always ask for explicit confirmation. You MUST provide a change_reason.",
            inputSchema: {
              type: "object",
              required: ["change_reason"],
              properties: {
                change_reason: { type: "string", description: "REQUIRED: Why all memories should be cleared. Stored in audit log." },
              },
            },
          },
          {
            name: "countMemories",
            title: "Count Memories",
            description: "Return only counts, not content — use for overview/sizing (e.g. 'how many competitor memories exist?') before deciding whether to list or search. Optionally filter by chapter via metadata_filter.chapter. For a per-chapter breakdown in one call, prefer getChapterOverview.",
            inputSchema: {
              type: "object",
              properties: { metadata_filter: { type: "object", description: "Optional metadata filters. Use chapter to count within a specific chapter.", additionalProperties: { type: "string" } } },
            },
            outputSchema: {
              type: "object",
              properties: {
                count: { type: "integer", description: "Number of matching memories." },
                chapter: { type: "string", description: "Chapter the count was filtered to, if any." },
              },
              required: ["count"],
            },
          },
          {
            name: "getChapterOverview",
            title: "Chapter Overview",
            description: "Get memory count per chapter. Use as FIRST STEP in new conversations or reviews.",
            inputSchema: { type: "object", properties: {} },
            outputSchema: {
              type: "object",
              properties: {
                chapters: {
                  type: "array",
                  description: "Per-chapter memory counts (readable chapters only).",
                  items: {
                    type: "object",
                    properties: {
                      chapter: { type: "string" },
                      count: { type: "integer" },
                    },
                    required: ["chapter", "count"],
                  },
                },
                total: { type: "integer", description: "Total memory count across readable chapters." },
              },
              required: ["chapters"],
            },
          },
          {
            name: "uploadDocument",
            title: "Upload Document",
            description: "Upload a file to GrowthKit document storage. Optionally extracts text and embeds insights.",
            inputSchema: {
              type: "object",
              required: ["file_base64", "filename", "mime_type"],
              properties: {
                file_base64: { type: "string", description: "Base64-encoded file content." },
                filename: { type: "string", description: "Filename with extension." },
                mime_type: { type: "string", description: "MIME type." },
                category: { type: "string", enum: ["battlecards", "reports", "uploads", "exports", "templates", "presentations"], description: "Optional storage category." },
                title: { type: "string", description: "Optional document title. Defaults to the filename." },
                description: { type: "string", description: "Optional short description of the document." },
                chapter: { type: "string", description: "Optional memory chapter to associate extracted insights with." },
                extract_insights: { type: "boolean", description: "If true, extract text and embed insights into memory. Default: false." },
              },
            },
          },
          {
            name: "listDocuments",
            title: "List Documents",
            description: "List stored documents with optional filtering by category or chapter.",
            inputSchema: {
              type: "object",
              properties: {
                category: { type: "string", description: "Optional: filter by storage category." },
                chapter: { type: "string", description: "Optional: filter by associated memory chapter." },
                limit: { type: "integer", description: "Max results. Default: 50." },
                offset: { type: "integer", description: "Pagination offset. Default: 0." },
              },
            },
          },
          {
            name: "getDocument",
            title: "Get Document",
            description: "Get a specific document with fresh download URL and linked insights.",
            inputSchema: {
              type: "object",
              required: ["document_id"],
              properties: { document_id: { type: "string", description: "ID of the document (from listDocuments)." } },
            },
          },
          {
            name: "deleteDocument",
            title: "Delete Document",
            description: "Delete a document and its associated insights. Irreversible — always confirm with the user first.",
            inputSchema: {
              type: "object",
              required: ["document_id"],
              properties: { document_id: { type: "string", description: "ID of the document to delete (from listDocuments)." } },
            },
          },
          {
            name: "createReminder",
            title: "Create Reminder",
            description: "Schedule a reminder. Convert relative times to ISO 8601.",
            inputSchema: {
              type: "object",
              required: ["title", "remind_at"],
              properties: {
                title: { type: "string", description: "Short reminder title." },
                description: { type: "string", description: "Optional reminder details." },
                remind_at: { type: "string", description: "When to remind, ISO 8601 (convert relative times first)." },
                repeat: { type: "string", enum: ["none", "daily", "weekly", "monthly"], description: "Repeat interval: none | daily | weekly | monthly. Default: none." },
                channel: { type: "string", enum: ["email", "slack", "webhook"], description: "Delivery channel: email | slack | webhook." },
                channel_target: { type: "string", description: "Optional channel target, e.g. email address or webhook URL." },
                task_id: { type: "string", description: "Optional: link this reminder to a task (task UUID). Linked reminders are auto-cancelled when the task is marked done/dropped." },
              },
            },
          },
          {
            name: "listReminders",
            title: "List Reminders",
            description: "List reminders, ordered by remind_at ascending. By default returns only pending reminders; pass status=sent|cancelled|all to widen. Optionally scope to one task via task_id. Returns each reminder's id, title, remind_at, and status.",
            inputSchema: {
              type: "object",
              properties: {
                status: { type: "string", enum: ["pending", "sent", "cancelled", "all"], description: "Filter by status: pending | sent | cancelled | all. Default: pending." },
                limit: { type: "integer", description: "Max results. Default: 50." },
                task_id: { type: "string", description: "Optional: only reminders linked to this task." },
              },
            },
            outputSchema: {
              type: "object",
              properties: {
                reminders: {
                  type: "array",
                  description: "Matching reminders, ordered by remind_at ascending.",
                  items: {
                    type: "object",
                    properties: {
                      id: { type: ["string", "number"] },
                      title: { type: "string" },
                      remind_at: { type: "string", description: "ISO 8601 timestamp." },
                      status: { type: "string", description: "pending | sent | cancelled." },
                    },
                    required: ["id", "title", "remind_at", "status"],
                  },
                },
              },
              required: ["reminders"],
            },
          },
          {
            name: "cancelReminder",
            title: "Cancel Reminder",
            description: "Cancel a pending reminder by ID.",
            inputSchema: {
              type: "object",
              required: ["reminder_id"],
              properties: { reminder_id: { type: "string", description: "ID of the pending reminder to cancel (from listReminders)." } },
            },
          },
          // === NEW: Memory Versioning Tools ===
{
  name: "getHistory",
  title: "Memory Version History",
  description: "Get the version history of a specific memory. Shows all previous versions with timestamps and who made changes.",
  inputSchema: {
    type: "object",
    required: ["embedding_id"],
    properties: {
      embedding_id: { type: "string", description: "ID of the memory to get history for." },
    },
  },
},
{
  name: "restoreVersion",
  title: "Restore Memory Version",
  description: "Restore a memory to a previous version. Works for both existing and deleted memories. Use version_id from getHistory or listDeleted results.",
  inputSchema: {
    type: "object",
    required: ["version_id"],
    properties: {
      version_id: { type: "string", description: "The version ID (restore_id) to restore to. Get this from getHistory or listDeleted." },
    },
  },
},
{
  name: "listDeleted",
  title: "List Deleted Memories",
  description: "List recently deleted memories that can be restored. Shows content preview and deletion info.",
  inputSchema: {
    type: "object",
    properties: {
      limit: { type: "integer", description: "Max results. Default: 20." },
    },
  },
},
// === NEW: Team & Notification Tools ===
{
  name: "listTeam",
  title: "List Team Members",
  description: "List all team members (token holders) for your account. Shows display names, roles, and identifies which token is yours.",
  inputSchema: { type: "object", properties: {} },
},
{
  name: "sendNotification",
  title: "Send Notification",
  description: "Send a notification to a team member. First use listTeam to find the recipient. For 2-person teams, the recipient is auto-resolved.",
  inputSchema: {
    type: "object",
    required: ["message"],
    properties: {
      message: { type: "string", description: "The notification message to send." },
      to_prefix: { type: "string", description: "Recipient's token_prefix or display_name from listTeam." },
      context: { type: "object", description: "Optional context, e.g. {chapter: 'icp'}.", additionalProperties: { type: "string" } },
      broadcast: { type: "boolean", description: "If true, sends to ALL team members. Default: false." },
    },
  },
},
{
  name: "checkNotifications",
  title: "Check Notifications",
  description: "Check for unread notifications (direct messages and broadcasts).",
  inputSchema: { type: "object", properties: {} },
},
          // === CRM Tools (via n8n-proxy) ===
        {
          name: "crmSearchCompany",
          title: "CRM: Search Company",
          description: "Search CRM for a company by name. ALWAYS search before creating to avoid duplicates.",
          inputSchema: { type: "object", required: ["term"], properties: {
            term: { type: "string", description: "Company name or keyword to search for." },
            limit: { type: "integer", description: "Max results. Default: 10." },
          }},
        },
        {
          name: "crmGetCompany",
          title: "CRM: Get Company",
          description: "Get full company details by ID. Returns name, domain, industry, employees, address, CRM link.",
          inputSchema: { type: "object", required: ["id"], properties: {
            id: { type: "string", description: "Company ID from CRM." },
          }},
        },
        {
          name: "crmCreateCompany",
          title: "CRM: Create Company",
          description: "Create a new company. ALWAYS search first to avoid duplicates.",
          inputSchema: { type: "object", required: ["name"], properties: {
            name: { type: "string", description: "Company name." },
            address: { type: "string", description: "Company address." },
          }},
        },
        {
          name: "crmGetCompanyDeals",
          title: "CRM: Get Company Deals",
          description: "Get all deals linked to a company, by company ID. Use after crmSearchCompany or crmGetCompany to review that company's pipeline.",
          inputSchema: { type: "object", required: ["id"], properties: {
            id: { type: "string", description: "Company ID." },
          }},
        },
        {
          name: "crmGetCompanyContacts",
          title: "CRM: Get Company Contacts",
          description: "Get all contacts linked to a company, by company ID. Use to find who to reach at a known company.",
          inputSchema: { type: "object", required: ["id"], properties: {
            id: { type: "string", description: "Company ID." },
          }},
        },
        {
          name: "crmSearchContact",
          title: "CRM: Search Contact",
          description: "Search CRM for a contact by name or keyword (fuzzy match); returns the top matches. Use to look up one known person. For structured segment queries across the contact base (e.g. 'all CEOs in pipeline companies'), use crmListPeople instead.",
          inputSchema: { type: "object", required: ["term"], properties: {
            term: { type: "string", description: "Contact name or keyword." },
            limit: { type: "integer", description: "Max results. Default: 10." },
          }},
        },
        {
  name: "crmListCompanies",
  title: "CRM: List Companies",
  description: "List companies from CRM with structured filters. Use for segment queries like 'all pharma companies with 50-200 employees in DACH'. All filter fields optional. Returns companies with id, name, industry, employees, country, and pagination info. Unlike crmSearchCompany (which does fuzzy name search), this does precise structured filtering.",
  inputSchema: {
    type: "object",
    properties: {
      filter: {
        type: "object",
        description: "Filter object. All fields optional.",
        properties: {
          employees: {
            type: "object",
            properties: {
              min: { type: "integer", description: "Minimum employee count (inclusive)" },
              max: { type: "integer", description: "Maximum employee count (inclusive)" },
            },
          },
          industry: {
            type: "object",
            properties: {
              contains: { type: "string", description: "Substring match (case-insensitive)" },
              in: { type: "array", items: { type: "string" }, description: "Exact match on any value in list" },
            },
          },
          country: {
            type: "object",
            properties: {
              in: { type: "array", items: { type: "string" }, description: "ISO country codes, e.g. ['DE','AT','CH']" },
            },
          },
          city: {
            type: "object",
            properties: {
              in: { type: "array", items: { type: "string" } },
            },
          },
          name: {
            type: "object",
            properties: {
              contains: { type: "string" },
            },
          },
          has_deals: { type: "boolean" },
          limit: { type: "integer", description: "Max results (1-200). Default: 50" },
          offset: { type: "integer", description: "Pagination offset. Default: 0" },
          order_by: { type: "string", enum: ["name", "employees", "created_at", "updated_at"] },
          order_dir: { type: "string", enum: ["asc", "desc"] },
        },
      },
    },
  },
},
{
  name: "crmListPeople",
  title: "CRM: List People",
  description: "List people/contacts from CRM with structured filters. Use for segment queries like 'all CEOs in pipeline companies'. All filter fields optional. Unlike crmSearchContact (fuzzy lookup of one person by name), this does precise structured filtering across the contact base. Returns contacts with id, name, title, company, and pagination info.",
  inputSchema: {
    type: "object",
    properties: {
      filter: {
        type: "object",
        description: "Filter object. All fields optional.",
        properties: {
          job_title: {
            type: "object",
            properties: {
              contains: { type: "string" },
              in: { type: "array", items: { type: "string" } },
            },
          },
          seniority: {
            type: "object",
            properties: {
              in: { type: "array", items: { type: "string", enum: ["executive", "director", "manager", "senior", "individual"] } },
            },
          },
          company_id: { type: "string", description: "Filter to contacts of a specific company" },
          department: {
            type: "object",
            properties: {
              in: { type: "array", items: { type: "string" } },
            },
          },
          country: {
            type: "object",
            properties: {
              in: { type: "array", items: { type: "string" } },
            },
          },
          has_email: { type: "boolean" },
          limit: { type: "integer" },
          offset: { type: "integer" },
          order_by: { type: "string", enum: ["name", "created_at", "updated_at"] },
          order_dir: { type: "string", enum: ["asc", "desc"] },
        },
      },
    },
  },
},
        {
          name: "crmGetContact",
          title: "CRM: Get Contact",
          description: "Get full contact details by ID.",
          inputSchema: { type: "object", required: ["id"], properties: {
            id: { type: "string", description: "Contact ID." },
          }},
        },
        {
          name: "crmCreateContact",
          title: "CRM: Create Contact",
          description: "Create a new contact. ALWAYS pass company_id when the company exists.",
          inputSchema: { type: "object", required: ["name"], properties: {
            name: { type: "string", description: "Full name." },
            email: { type: "string", description: "Email address." },
            phone: { type: "string", description: "Phone number." },
            company_id: { type: "string", description: "Company ID. REQUIRED when company exists." },
          }},
        },
        {
          name: "crmGetPipelines",
          title: "CRM: Get Pipelines",
          description: "Get all pipelines with stages. ALWAYS call before creating deals to get valid stage_id.",
          inputSchema: { type: "object", properties: {} },
        },
        {
          name: "crmCreateDeal",
          title: "CRM: Create Deal",
          description: "Create a new deal. Requires title + stage_id. MUST call crmGetPipelines first.",
          inputSchema: { type: "object", required: ["title", "stage_id"], properties: {
            title: { type: "string", description: "Deal title." },
            stage_id: { type: "string", description: "Stage ID from crmGetPipelines." },
            value: { type: "number", description: "Deal value." },
            currency: { type: "string", description: "Currency code. Default: EUR." },
            company_id: { type: "string", description: "Company ID." },
            contact_id: { type: "string", description: "Contact ID." },
          }},
        },
        {
          name: "crmUpdateDeal",
          title: "CRM: Update Deal",
          description: "Update a deal. Use generic names: company_id, contact_id, expected_close.",
          inputSchema: { type: "object", required: ["id"], properties: {
            id: { type: "string", description: "Deal ID." },
            stage_id: { type: "string", description: "Optional new stage ID (from crmGetPipelines)." },
            value: { type: "number", description: "Optional new deal value." },
            title: { type: "string", description: "Optional new deal title." },
            expected_close: { type: "string", description: "Expected close date YYYY-MM-DD." },
          }},
        },
        {
          name: "crmGetDeal",
          title: "CRM: Get Deal",
          description: "Get the full record for one deal by ID. Use after a search or list returns a deal id when you need its complete details.",
          inputSchema: { type: "object", required: ["id"], properties: {
            id: { type: "string", description: "Deal ID." },
          }},
        },
        {
          name: "crmAddNote",
          title: "CRM: Add Note",
          description: "Add a note to a CRM record — a deal, company, or contact. Provide content (HTML supported) and at least one target id (deal_id, company_id, or contact_id). Use to log call summaries, context, or decisions against the record.",
          inputSchema: { type: "object", required: ["content"], properties: {
            content: { type: "string", description: "Note text — supports HTML." },
            deal_id: { type: "string", description: "Optional deal ID to attach the note to." },
            company_id: { type: "string", description: "Optional company ID to attach the note to." },
            contact_id: { type: "string", description: "Optional contact ID to attach the note to." },
          }},
        },
        {
          name: "crmCreateActivity",
          title: "CRM: Create Activity",
          description: "Create a follow-up activity on a CRM record. Provide a subject and set type (call | meeting | task | email | deadline; default task). Optionally link it to a deal, company, or contact and set a due_date (YYYY-MM-DD). Use to schedule next steps after an interaction.",
          inputSchema: { type: "object", required: ["subject"], properties: {
            subject: { type: "string", description: "Activity subject." },
            type: { type: "string", enum: ["call", "meeting", "task", "email", "deadline"], description: "Activity type. Default: task." },
            deal_id: { type: "string", description: "Optional deal ID to link the activity to." },
            company_id: { type: "string", description: "Optional company ID to link the activity to." },
            contact_id: { type: "string", description: "Optional contact ID to link the activity to." },
            due_date: { type: "string", description: "Due date YYYY-MM-DD." },
            note: { type: "string", description: "Optional note/body for the activity." },
          }},
        },
        {
          name: "crmCheckConnection",
          title: "CRM: Check Connection",
          description: "Check if CRM is connected and which provider is active.",
          inputSchema: { type: "object", properties: {} },
          outputSchema: {
            type: "object",
            properties: {
              connected: { type: "boolean", description: "Whether a CRM provider is connected." },
              provider: { type: ["string", "null"], description: "Active CRM provider, if connected." },
            },
            required: ["connected"],
          },
        },
        // === Enrichment Tools (via n8n-proxy) ===
        {
          name: "enrichCompany",
          title: "Enrich Company",
          description: "Get company info by domain or name. Returns industry, employees, revenue, location, technologies. Prefer `domain` \u2014 it is unambiguous; a name matches whatever the provider thinks it means. `domain_unresolved` is not a provider failure \u2014 no provider was called and no credit was spent. The reply carries `candidates` (up to five domains with titles): offer them to the user, or pass `country` / `industry` as hints and try again.",
          inputSchema: { type: "object", properties: {
            domain: { type: "string", description: "Company domain e.g. seeburger.de" },
            // ⚠️ HEISST `name`, NICHT `company_name`. Beide Provider-Zweige lesen
            // `name` (n8n-proxy: apolloEnrichCompany und hunterCompanyEnrich
            // destrukturieren `{ domain, name }`), und der Dispatch reicht die
            // Argumente unveraendert als `params` weiter. Mit `company_name` kam
            // beim Provider weder Domain noch Name an: ein Aufruf ohne Domain
            // endete in "domain or company name is required" statt in
            // Firmographics. Die anderen beiden Tools, die einen Firmennamen
            // schicken (findContacts, findEmail), heissen `company` und stimmen
            // mit ihrem Zweig ueberein — geprueft, nicht angenommen.
            name: { type: "string", description: "Company name (if the domain is unknown), e.g. 'Seeburger AG'." },
            // ⚠️ DEPRECATED ALIAS, ABSICHTLICH STEHENGELASSEN. Bis zum 03.09.2026
            // hiess der Parameter `company_name`; Clients cachen Tool-Listen und
            // schicken den alten Namen noch Wochen weiter. Ohne diesen Eintrag
            // wuerde die Allowlist aus #38 ihn stumm verwerfen — der Aufruf
            // kaeme dann ohne Namen an und liefe in "domain or company name is
            // required". Der Dispatch bildet ihn auf `name` ab; `name` gewinnt,
            // wenn beide gesetzt sind.
            company_name: { type: "string", description: "DEPRECATED — use `name`. Accepted as an alias for one more release so cached tool lists keep working; if both are given, `name` wins." },
            // Hinweise fuer Stufe 0 (Domain aus dem Namen aufloesen). Sie sind
            // der Grund, aus dem die Empfehlung in der Beschreibung ueberhaupt
            // befolgbar ist: n8n-proxy liest `params.country` und
            // `params.industry` und reicht sie an `loeseDomainAuf` weiter. Ohne
            // die beiden Properties verwirft die Allowlist sie, und "Land oder
            // Branche angeben, dann erneut" waere ein Rat, den niemand
            // ausfuehren kann.
            country: { type: "string", description: "Optional hint for resolving the domain from the name: country name or ISO code, e.g. 'CH'. Only used when `domain` is absent." },
            industry: { type: "string", description: "Optional hint for resolving the domain from the name, e.g. 'ERP software'. Only used when `domain` is absent." },
            campaign_lead_id: { type: "string", description: ZIEL_LEAD_BESCHREIBUNG },
          }},
        },
        {
          name: "enrichPerson",
          title: "Enrich Person",
          description: "Get person profile from email or LinkedIn URL.",
          inputSchema: { type: "object", properties: {
            email: { type: "string", description: "Person's email address." },
            linkedin_url: { type: "string", description: "Full LinkedIn profile URL." },
            linkedin_handle: { type: "string", description: "LinkedIn handle/slug (without the full URL)." },
            campaign_lead_id: { type: "string", description: ZIEL_LEAD_BESCHREIBUNG },
          }},
        },
        {
          name: "findContacts",
          title: "Find Contacts",
          description: "Find contacts at a company. Filter by seniority or department.",
          inputSchema: { type: "object", properties: {
            domain: { type: "string", description: "Company domain to find contacts at." },
            company: { type: "string", description: "Company name (if domain unknown)." },
            seniority: { type: "string", description: "junior, senior, or executive." },
            department: { type: "string", description: "sales, marketing, it, etc." },
            limit: { type: "integer", description: "Max results. Default: 10." },
            campaign_lead_id: { type: "string", description: ZIEL_LEAD_BESCHREIBUNG },
          }},
        },
        {
          name: "findEmail",
          title: "Find Email",
          description: "Find one person's email by name + domain.",
          inputSchema: { type: "object", properties: {
            domain: { type: "string", description: "Company domain to search the email at." },
            company: { type: "string", description: "Company name (if domain unknown)." },
            first_name: { type: "string", description: "Person's first name." },
            last_name: { type: "string", description: "Person's last name." },
            full_name: { type: "string", description: "Full name (alternative to first_name + last_name)." },
            campaign_lead_id: { type: "string", description: ZIEL_LEAD_BESCHREIBUNG },
          }},
        },
        {
          name: "verifyEmail",
          title: "Verify Email",
          description: "Check if an email is deliverable. Use before outreach.",
          inputSchema: { type: "object", required: ["email"], properties: {
            email: { type: "string", description: "Email address to verify for deliverability." },
          }},
        },
        {
          name: "discoverSimilar",
          title: "Discover Similar Companies",
          description: "Find lookalike companies for a seed and re-rank them by fit. mode='account' (seed={domain}) finds companies similar to that domain via Hunter similar_to; mode='icp' (no seed) discovers companies matching your saved ICP; mode='won_deals' is not yet implemented. Each candidate comes back with similarity_to_seed (0–100 firmographic closeness to the seed), canonical_icp_score (0–100 vs your global ICP; null if not on the Pro plan), divergence + divergence_flag (≥25 = seed diverges from ICP — a product signal), classification, and already_in_crm. Read-only — it never writes and never reveals emails/phones (do that per-lead separately). To control cost, only the top `shortlist_size` pre-ranked candidates are fully enriched + scored; the rest come back with enriched:false and null scores (candidates with enriched:false were NOT evaluated — null is 'not scored', not a low score). NOTE: mode='account' uses Hunter `similar_to`, which requires a Hunter Premium/Data-Platform key; without it, discovery automatically falls back to query/industry filters and says so in `warnings`.",
          inputSchema: { type: "object", properties: {
            mode: { type: "string", enum: ["account", "icp", "won_deals"], description: "account = similar to a seed domain (default); icp = match your saved ICP; won_deals = not yet implemented (returns not_implemented)." },
            seed: { type: "object", description: "Seed for mode='account', e.g. { domain: 'intertours.de' }. Leave empty for icp/won_deals.", properties: {
              domain: { type: "string", description: "Seed company domain." },
            }},
            filters: { type: "object", description: "Optional Hunter Discover filter overrides, passed straight through. Use Hunter's exact sub-shapes — a wrong shape is silently dropped (or 400s). headquarters_location: { include:[{ country:'DE' }], exclude:[...] } — country is ISO-3166 alpha-2; continent / business_region / state / city are also supported inside those objects (NOT { countries:[...] }). keywords: { include:[...], exclude:[...], match:'any'|'all' } (NOT a flat array — flat → HTTP 400 invalid_keywords). industry: { include:[...], exclude:[...] }. headcount: array of enum buckets ('1-10','11-50','51-200','201-500','501-1000','1001-5000','5001-10000','10001+')." },
            score: { type: "boolean", description: "Re-rank with canonical ICP scoring (calculate-alignment). Default true. similarity_to_seed is always returned regardless of this flag." },
            limit: { type: "integer", description: "Max candidates to return (hard-capped at 25). Default 25." },
            shortlist_size: { type: "integer", description: "How many top pre-ranked candidates get fully enriched + scored (default 10). Pre-ranking uses the free discover fields (geo, size, emails_count). Lower = cheaper (fewer enrichment credits); the rest are returned unevaluated (enriched:false, null scores)." },
          }},
        },
        // Lead Scoring Tools (Phase 1b)
        {
          name: "scoreLeads",
          title: "Lead Scoring: Run",
          description: "Trigger ICP lead scoring. Two independent modes — choose by WHERE the leads live, they do not overlap. (1) CAMPAIGN MODE — mode='campaign' plus campaign_id: scores the leads of one campaign (campaign_leads). Use this whenever the request is about a campaign, an imported/uploaded lead list, or leads that are not in a CRM. Needs no CRM connection and no Pro plan. Scores are written back onto the campaign's leads; read them via listCampaignLeads (score / completeness per lead). (2) CRM MODE — mode='full' | 'delta' | 'company_ids': scores this user's connected CRM companies. 'full' = every company (slow for >1k), 'delta' = only those new or changed since the last run (recommended for routine updates), 'company_ids' = a specific list. Persists to the lead_scores table; read results via getTopLeads. Requires a connected CRM and a Pro plan (active or trialing). If the user has no CRM or no Pro plan, campaign mode is the only mode that will work. Both modes score on the same 4 dimensions (industry 35%, employees 25%, geo 20%, seniority 20%) with missing-data renormalization and return counts plus a per-user summary. Write-operation — it persists scores.",
          inputSchema: {
            type: "object",
            required: ["mode"],
            properties: {
              mode: {
                type: "string",
                enum: ["campaign", "full", "delta", "company_ids"],
                description: "Which leads to score. 'campaign' scores the leads of one campaign and REQUIRES campaign_id — no CRM and no Pro plan needed. The other three target the connected CRM and require Pro: 'full' scores all CRM companies (slow for >1k), 'delta' only those updated since the last run or not yet scored (recommended for routine updates), 'company_ids' a specific list (requires company_ids).",
              },
              campaign_id: {
                type: "string",
                description: "UUID of the campaign whose leads to score. REQUIRED when mode='campaign'; ignored in the CRM modes. Get it from listCampaigns.",
              },
              company_ids: {
                type: "array",
                items: { type: "string" },
                description: "CRM company IDs to score. Required and only used when mode='company_ids'. Max 100 recommended per call.",
              },
            },
          },
        },
        {
          name: "getTopLeads",
          title: "Lead Scoring: Top Leads",
          description: "Retrieve the highest-scoring leads from the CRM, ranked by ICP fit. Returns company details, contact (if any), 4-dimension score breakdown, and qualitative reasons like 'Industry X — strong match to ICP'. By default filters out leads with <50% data completeness to avoid false-positives from data-sparse ICP matches (e.g. leads where only the contact's seniority matched but industry/employees/country are unknown). Override via filters.min_completeness if you want incomplete leads too. Requires scoreLeads to have been run at least once. Requires Pro plan. Read-only — does not trigger new scoring. Call scoreLeads first if your CRM has new companies or ICP has changed (check icp_version_hash in the response to detect staleness)." + GATE_SATZ,
          inputSchema: {
            type: "object",
            properties: {
              limit: {
                type: "integer",
                description: "Number of leads to return. Default 10, max 100.",
                minimum: 1,
                maximum: 100,
              },
              min_score: {
                type: "integer",
                description: "Minimum score 0-100 to include. Default 60.",
                minimum: 0,
                maximum: 100,
              },
              filters: {
                type: "object",
                description: "Optional result filters.",
                properties: {
                  enrichment_recommended: {
                    type: "boolean",
                    description: "If true, return only leads flagged for enrichment. If false, only leads with sufficient data. Omit for both.",
                  },
                  min_completeness: {
                    type: "number",
                    description: "Minimum data completeness 0-1. Default 0.5 (filters ghost leads). Set to 0 to include data-sparse matches.",
                    minimum: 0,
                    maximum: 1,
                  },
                },
              },
            },
          },
        },
        {
          name: "email_compose",
          title: "Compose or Draft an Email",
          description: "Compose an email via the user's connected email provider (currently Gmail; Microsoft 365 coming in Phase B). DEFAULT mode is 'draft' — creates a real draft in Gmail that the user can review before sending. Only use mode='send' when the user explicitly confirms sending with keywords like 'sende', 'schick raus', 'verschicken', 'send it', 'raus damit'. On 'draft' success, response includes draft_url the user can click to open the draft in Gmail. On 'send' success, response includes a tracking_id (1×1 pixel auto-injected for open-tracking). The From address is resolved server-side (5-level precedence: explicit from > user-token integration > user-token default > account default > account email) — do NOT fabricate a From address. Optional crm_deal_id links the message to a deal for future activity writeback. Requires active email provider OAuth connection.",
          inputSchema: {
            type: "object",
            required: ["mode", "to", "subject"],
            properties: {
              mode: {
                type: "string",
                enum: ["draft", "send"],
                description: "Default: 'draft'. Use 'send' only on explicit user confirmation.",
              },
              provider: {
                type: "string",
                enum: ["auto", "google", "microsoft"],
                description: "Default: 'auto'. Backend resolves from user's active integration.",
              },
              to: {
                type: "string",
                description: "Recipient email address.",
              },
              subject: {
                type: "string",
                description: "Email subject line.",
              },
              body_html: {
                type: "string",
                description: "HTML email body with <p>, <br>, <strong>, <a href> tags as needed. For send mode, an open-tracking pixel is auto-injected.",
              },
              body_text: {
                type: "string",
                description: "Optional plain-text fallback. If only one of body_html/body_text is provided, the other is auto-generated.",
              },
              from: {
                type: "string",
                description: "Optional From address override. Must be an address the user has authorized.",
              },
              thread_id: {
                type: "string",
                description: "Optional Gmail thread ID for replies in-thread.",
              },
              in_reply_to: {
                type: "string",
                description: "Optional Message-ID of the message being replied to.",
              },
              crm_deal_id: {
                type: "string",
                description: "Optional CRM deal UUID if this email relates to a specific deal.",
              },
            },
          },
        },
        {
          name: "createCampaign",
          title: "Campaign: Create Briefing",
          description: "Create a new campaign briefing. Use after collecting the 7 required fields via the campaign-briefing-playbook (search 'campaign-briefing-playbook' in playbook chapter to load the methodology). Sets status='draft'. Returns the created campaign id. NEVER call this without first running the playbook conversation — every campaign needs a complete briefing.",
          inputSchema: {
            type: "object",
            required: ["name", "icp_snapshot", "persona_snapshot", "offer", "pain_hypothesis", "messaging_angle", "channels", "start_date", "success_metric"],
            properties: {
              name: { type: "string", description: "Short campaign label, 3-200 chars. Include strategic axis (e.g. 'Q2-DACH-Maschinenbau-EU-AI-Act')." },
              description: { type: "string", description: "Optional free-text summary of the campaign." },
              product_snapshot: { type: "object", description: "Frozen product info at creation time. Schema: { name, description, value_props[], differentiators[], pricing_hint }." },
              icp_snapshot: { type: "object", description: "Frozen ICP at creation time. May be a NARROWED variant of the user's global ICP." },
              persona_snapshot: { type: "object", description: "Frozen target persona for this campaign." },
              offer: { type: "string", description: "The concrete CTA, NOT the product name. E.g. 'Free 30-day pilot', not 'Buy GrowthKit'." },
              pain_hypothesis: { type: "string", description: "ONE sentence stating the specific pain this campaign assumes the persona has." },
              messaging_angle: { type: "string", description: "The hook in the first email/message. The news/trend/insight that earns the read." },
              channels: { type: "array", description: "Outreach channels for this campaign: email | linkedin | event | paid | cold_call | referral | webinar.", items: { type: "string", enum: ["email", "linkedin", "event", "paid", "cold_call", "referral", "webinar"] } },
              start_date: { type: "string", description: "ISO date YYYY-MM-DD." },
              end_date: { type: "string", description: "Optional ISO date YYYY-MM-DD. Null = open-ended." },
              success_metric: { type: "object", description: "{ type: 'replies'|'demos'|'sqls'|'pipeline_eur', target: number }" },
              briefing_source: { type: "string", enum: ["wizard", "upload", "manual"], description: "Default 'wizard'." },
              source_document_id: { type: "string", description: "Optional documents.id if briefing was parsed from upload." },
              notes: { type: "string", description: "Optional internal notes about the campaign." },
            },
          },
        },
        {
          name: "listCampaigns",
          title: "Campaign: List",
          description: "List campaigns for the current user, optionally filtered by status. Returns campaign metadata plus per-stage lead counts.",
          inputSchema: {
            type: "object",
            properties: {
              status: { type: "string", enum: ["draft", "active", "paused", "completed", "archived"], description: "Optional: filter by status: draft | active | paused | completed | archived." },
              limit: { type: "integer", description: "Default 25, max 100." },
            },
          },
        },
        {
          name: "getCampaign",
          title: "Campaign: Get",
          description: "Get a single campaign with full briefing details and lead-stage counts.",
          inputSchema: {
            type: "object",
            required: ["campaign_id"],
            properties: { campaign_id: { type: "string", description: "ID of the campaign (from listCampaigns)." } },
          },
        },
        {
          name: "updateCampaign",
          title: "Campaign: Update",
          description: "Update fields on an existing campaign. Pass only the fields to change. Use `scoring` to give THIS campaign its own lead-scoring profile — without it the campaign is scored against the user's global ICP, which is wrong whenever the campaign targets a different market. A campaign with its own profile also re-scores automatically when the profile changes.",
          inputSchema: {
            type: "object",
            required: ["campaign_id"],
            properties: {
              campaign_id: { type: "string", description: "ID of the campaign to update (from listCampaigns)." },
              scoring: {
                // type schliesst null ein, weil die Beschreibung darunter
                // ausdruecklich `null` zum Loeschen anbietet und n8n-embed das
                // auch so liest (`roh === null` -> icp_snapshot.scoring
                // entfernen). Mit `type: "object"` allein waere der dokumentierte
                // Weg fuer jeden schema-pruefenden Client unbenutzbar.
                type: ["object", "null"],
                description: "Lead-scoring profile for THIS campaign, merged into icp_snapshot.scoring (the rest of icp_snapshot is left alone). Fill it only from what the user told you — never from general knowledge or another campaign; a wrong profile scores every lead wrongly and the numbers look plausible either way. Set employees.gate=false when company size is context rather than a criterion ('no hard cut-off', 'roughly', 'kein Gate'): the dimension then counts neither toward the score nor toward completeness. Pass null to remove the profile and fall back to the global ICP. Rejected with scoring_invalid if it names none of industries/employees/geo/seniority.roles.",
                properties: {
                  industries: { type: "array", items: { type: "string" }, description: "Target industries, free text in the user's own words." },
                  employees: {
                    type: "object",
                    description: "{ min, max, gate }. gate=true means a company outside the range is penalised; gate=false means the range is descriptive only.",
                    properties: {
                      min: { type: "integer" },
                      max: { type: "integer" },
                      gate: { type: "boolean" },
                    },
                  },
                  geo: {
                    type: ["array", "object"],
                    items: { type: "string" },
                    description: "ISO-3166-1 alpha-2 country codes. Two forms, both accepted: the plain list ['DE','AT','CH'], which is descriptive only, or { list: ['DE','AT'], gate: true } when a company outside the list should be penalised \u2014 same meaning as employees.gate. A plain list means gate=false.",
                  },
                  seniority: {
                    type: "object",
                    description: "{ roles: [string] } — job titles as the user names them, in their language. Common leadership synonyms (GF, CEO, Inhaber, Managing Director, …) are matched anyway and need not be listed.",
                    properties: { roles: { type: "array", items: { type: "string" } } },
                  },
                  weights: {
                    type: "object",
                    description: "Optional {industry, employees, geo, seniority} overriding the default 35/25/20/20. A weight of 0 still counts toward completeness — use employees.gate=false to drop a dimension entirely.",
                    properties: {
                      industry: { type: "integer" }, employees: { type: "integer" },
                      geo: { type: "integer" }, seniority: { type: "integer" },
                    },
                  },
                },
              },
              name: { type: "string", description: "Short campaign label, 3-200 chars." },
              offer: { type: "string", description: "The concrete CTA, NOT the product name. E.g. 'Free 30-day pilot'." },
              pain_hypothesis: { type: "string", description: "ONE sentence stating the specific pain this campaign assumes the persona has." },
              messaging_angle: { type: "string", description: "The hook in the first email/message — the news/trend/insight that earns the read." },
              channels: { type: "array", description: "Outreach channels for this campaign.", items: { type: "string" } },
              start_date: { type: "string", description: "ISO date YYYY-MM-DD." },
              end_date: { type: "string", description: "Optional ISO date YYYY-MM-DD. Null = open-ended." },
              success_metric: { type: "object", description: "{ type: 'replies'|'demos'|'sqls'|'pipeline_eur', target: number }" },
              status: { type: "string", enum: ["draft", "active", "paused", "completed", "archived"], description: "Campaign status: draft | active | paused | completed | archived." },
              // Nachzug zu supabase#118. Ohne diese Property verwirft die
              // Allowlist den Schluessel, bevor irgendein Handler ihn sieht —
              // das Gate war ueber den Chat setzbar und ueber MCP nicht.
              fit_gate_min_score: { type: ["integer", "null"], description: "Fit-gate threshold on score_fit for THIS campaign, 0 to 100. Default is 60 when unset \u2014 only change it when the user asks. Lower it when a documented signal decides suitability rather than the score: reveal then stops dropping leads that sit just below the default, which is the case this exists for. Pass null to put the campaign back on the default." },
              icp_snapshot: { type: "object", description: "Frozen ICP for this campaign. May be a narrowed variant of the global ICP." },
              persona_snapshot: { type: "object", description: "Frozen target persona for this campaign." },
              product_snapshot: { type: "object", description: "Frozen product info. Schema: { name, description, value_props[], differentiators[], pricing_hint }." },
              notes: { type: "string", description: "Optional internal notes about the campaign." },
            },
          },
        },
        {
          name: "addCampaignLeads",
          title: "Campaign: Add Leads",
          description: "Add one or more leads to a campaign. Standard fields (company_name, contact_email, etc.) go to typed columns. ANY OTHER FIELD you pass automatically gets stored in the metadata jsonb column — no schema migration needed for new fields. Examples of custom fields: booth_number, source_event, scanned_at, follow_up_priority, notes_from_call. Call getCampaignLeadFields first to discover what custom fields are already used in this campaign.",
          inputSchema: {
            type: "object",
            required: ["campaign_id", "leads"],
            properties: {
              campaign_id: { type: "string", description: "ID of the campaign (from listCampaigns)." },
              source: { type: "string", enum: ["manual", "apollo", "hunter", "enrichment", "mcp", "csv_upload"], description: "Default 'mcp'." },
              leads: {
                type: "array",
                description: "Array of lead objects. Standard fields go to columns; unknown keys go to metadata jsonb. Max 100 per call.",
                items: {
                  type: "object",
                  properties: {
                    company_name: { type: "string" },
                    company_domain: { type: "string" },
                    company_industry: { type: "string" },
                    company_country: { type: "string" },
                    company_employees: { type: "integer" },
                    contact_name: { type: "string" },
                    contact_email: { type: "string" },
                    contact_role: { type: "string" },
                    contact_seniority: { type: "string" },
                    contact_linkedin: { type: "string" },
                  },
                  additionalProperties: true,
                },
              },
            },
          },
        },
        {
          name: "getCampaignLeadFields",
          title: "Campaign: Discover Lead Fields",
          description: "Discover which fields are actually used in a campaign's leads. Returns standard columns with non-null values PLUS all metadata (custom) keys with usage counts and sample values. ALWAYS call this BEFORE asking the user about lead structure or before adding new custom fields — it tells you what's already established for this list.",
          inputSchema: {
            type: "object",
            required: ["campaign_id"],
            properties: { campaign_id: { type: "string", description: "ID of the campaign (from listCampaigns)." } },
          },
        },
        {
          name: "updateCampaignLead",
          title: "Campaign: Update Lead",
          description: "Update fields on an existing campaign lead. Pass lead_id (UUID from listCampaignLeads) and an updates object with only the fields to change. Use this to mark leads as rejected, manually correct enrichment data, or attach custom metadata. Setting lifecycle_stage='rejected' REQUIRES rejected_reason in the same call. The metadata field is shallow-merged into existing metadata jsonb — existing keys are preserved unless overwritten by the same key. Score/dim_*/icp_version_hash are NOT writable here (those come from scoreLeads). crm_external_id/crm_synced_at are NOT writable either (CRM-Sync owns those).",
          inputSchema: {
            type: "object",
            required: ["lead_id", "updates"],
            properties: {
              lead_id: { type: "string", description: "UUID of the campaign_lead to update" },
              updates: {
                type: "object",
                description: "Object with fields to change. metadata is shallow-merged.",
                properties: {
                  lifecycle_stage: { type: "string", enum: ["imported", "enriched", "scored", "crm_ready", "crm_synced", "rejected", "bounced"] },
                  rejected_reason: { type: "string", description: "REQUIRED when lifecycle_stage='rejected'" },
                  enrichment_status: { type: "string", enum: ["pending", "enriched", "failed", "skipped"] },
                  contact_name: { type: "string" },
                  contact_email: { type: "string" },
                  contact_role: { type: "string" },
                  contact_seniority: { type: "string" },
                  contact_linkedin: { type: "string" },
                  contact_phone: { type: "string" },
                  company_name: { type: "string" },
                  company_domain: { type: "string" },
                  company_industry: { type: "string" },
                  company_country: { type: "string" },
                  company_employees: { type: "integer" },
                  company_linkedin: { type: "string" },
                  metadata: { type: "object", description: "Shallow-merged into existing metadata. Pass {} to clear all keys." },
                },
              },
            },
          },
        },
        {
          name: "listCampaignLeads",
          title: "Campaign: List Leads",
          description: "List leads in a campaign, optionally filtered by lifecycle_stage or enrichment_status. Returns up to 100 per call. Compact rows by default \u2014 id, company name, domain, score, fit_gate, strong_signals, has_email, has_phone, lifecycle_stage \u2014 which is what you need to rank and to decide. The compact rows carry no contact. fields=full adds the contact (contact_name, contact_role, contact_email, contact_phone), enrichment_provider, enriched_at and enrichment_persona: why the enrichment picked this contact \u2014 persona_naehe (closeness of the contact's role to the campaign persona, 0 to 1), persona_treffer, gewaehlt, the alternativen it passed over, and getauscht when it replaced a contact who was already there; that previous contact is kept in metadata.vorheriger_kontakt. enrichment_persona is null when the lead was never enriched with a persona. For one lead's complete record \u2014 including kandidaten_liste, everyone the enrichment found \u2014 call getCampaignLead with the row's id." + GATE_SATZ,
          inputSchema: {
            type: "object",
            required: ["campaign_id"],
            properties: {
              campaign_id: { type: "string", description: "ID of the campaign (from listCampaigns)." },
              lifecycle_stage: { type: "string", enum: ["imported", "enriched", "scored", "crm_ready", "crm_synced", "rejected", "bounced"], description: "Optional: filter by lifecycle stage." },
              enrichment_status: { type: "string", enum: ["pending", "enriched", "failed", "skipped"], description: "Optional: filter by enrichment status." },
              limit: { type: "integer", description: "Default 50, max 100." },
              // ⚠️ OHNE DIESE PROPERTY WAERE DER PARAMETER TOT. Der Dispatcher
              // baut den Payload aus einer Whitelist, und die Allowlist aus #38
              // verwirft davor jeden Schluessel, der nicht im Schema steht —
              // dieselbe Klasse wie `country`/`industry` und `lang` in #41.
              fields: { type: "string", enum: ["compact", "full"], description: "compact for lists and ranking; full when you need contacts or the enrichment trail across the list. For a single lead prefer getCampaignLead. Default compact." },
            },
          },
        },
        {
          name: "getCampaignLead",
          title: "Campaign: Get Lead",
          description: "One campaign lead with everything stored about it: contact, company, score, lifecycle_stage, metadata and the complete enrichment_data. That is where you answer why a contact was chosen and who else was found: enrichment_data.persona holds the trail (persona_naehe, persona_treffer, gewaehlt, alternativen, getauscht), enrichment_data.kandidaten_liste the people the enrichment found, and metadata.vorheriger_kontakt the contact this one replaced. Read-only, spends no credits. \u26a0 campaign_lead_id is the `id` of a row from listCampaignLeads (campaign_leads.id). It is NOT the `lead_id` from pipelineStatus' top_10 or listLeadSignals: that one names the company row and answers lead_not_found \u2014 exactly as a lead from another workspace does.",
          inputSchema: {
            type: "object",
            required: ["campaign_lead_id"],
            properties: {
              campaign_lead_id: { type: "string", description: "The `id` of a row from listCampaignLeads (campaign_leads.id)." },
            },
          },
        },
        {
          name: "pipelineStatus",
          title: "Pipeline: Status",
          description: "Show where a campaign's leads stand in the qualification chain. Returns the funnel (how many leads have a domain, firmographics, a score, a signal, an email, a phone), how many candidates each stage currently has, and the top 10 leads by priority. Read-only, spends no credits. Call this FIRST whenever the user asks what to do with a campaign — the pending counts tell you which stage to run next. The gate_column field says which signal column the reveal gate uses; if it reads 'active_signals' the gate is softer than specified and weak signals still count. The reply carries `stages` \u2014 one entry per stage with its pending count and `label_de`/`label_en`. Use those labels when you name a stage to the user; the internal ids (resolve, reveal) are not words a user knows. `contacts` counts three states, not two: `passend`, `andere_rolle`, `fehlt` \u2014 the middle one is the common case that \"has an e-mail\" hides, a contact who is there but in the wrong role." + GATE_SATZ,
          inputSchema: {
            type: "object",
            required: ["campaign_id"],
            properties: {
              campaign_id: { type: "string", description: "ID of the campaign (from listCampaigns)." },
            },
          },
        },
        {
          name: "pipelineRun",
          title: "Pipeline: Run Stage",
          description: "Run ONE stage of the qualification chain for the next N candidates. Stages in order: resolve \u2192 score \u2192 signals \u2192 reveal \u2192 rescore; rerank follows reveal and re-judges the contacts that are already there. ALWAYS call with dry_run=true first and show the user the candidate count and estimated_credits; only after explicit confirmation call again with dry_run=false and confirm_credits set to the number you showed. reveal spends 3 credits per lead (13 with with_phone) and resolve spends 1 per lead; score, signals and rescore spend none \u2014 so resolve needs confirm_credits too, not just reveal. rerank calls no provider at all: it reads the stored candidate lists, and the only credit it can spend is one per contact it actually swaps (the new address is verified). That number is not knowable before the run, so its estimate is 0 \u2014 use rerank instead of a second reveal whenever the contacts are there but the wrong people. A stage with 0 candidates is not an error \u2014 it means the previous stage has to run first, and the reply then carries `why_zero` with per-condition `counts` and a finished sentence in `de` and `en`: report that reason, never invent one. `why_zero` is absent whenever there are candidates. Never run this against a demo campaign; it is refused with 403. The response ends with `next`: pending counts per stage (label_de/label_en, why_zero at 0) \u2014 base every next-step suggestion on it, never on chat history." + GATE_SATZ,
          inputSchema: {
            type: "object",
            required: ["campaign_id", "stage"],
            properties: {
              campaign_id: { type: "string", description: "ID of the campaign (from listCampaigns)." },
              stage: { type: "string", enum: ["resolve", "score", "signals", "reveal", "rescore", "rerank"], description: "resolve = find domain and firmographics. score = ICP fit. signals = why-now scan. reveal = persona, email and optionally phone (SPENDS CREDITS). rescore = second pass once seniority is known. rerank = re-check the contacts you already have against the persona, from the candidate lists reveal stored (0 credits, 1 per contact it actually swaps). Map user language: Firmendaten vervollstaendigen/ergaenzen/anreichern or complete company data = resolve; bewerten/priorisieren/einordnen or score/rank = score, use rescore if the campaign was scored before; Anlaesse/Signale/Trigger/Why-now suchen or find triggers = signals; Ansprechpartner/Kontakte finden, E-Mail/Telefon ermitteln or find contacts = reveal; Kontakte neu bewerten/Ansprechpartner neu pruefen/passt der Kontakt noch or re-check the contacts = rerank" },
              limit: { type: "integer", description: "How many candidates to process. Default 10, max 25." },
              min_score: { type: "integer", description: "Fit threshold for signals and reveal. Default 60." },
              require_signal: { type: "boolean", description: "reveal only: require an active why-now signal. Default true. Setting this to false widens who gets contacted \u2014 ask the user before you do it." },
              with_phone: { type: "boolean", description: "reveal only: also reveal a mobile number. Default false. A phone costs 10 credits per lead on top of the 3 for the email." },
              // Der gezielte Lauf (supabase fc84890, 23.09.2026). Wie bei `lang`
              // ist die Property die EINZIGE Stelle: der Dispatch spreadet
              // `...args`, und die Allowlist aus #38 verwirft davor alles, was
              // hier nicht steht. Kein zweiter Eintrag im Payload-Bau.
              lead_ids: { type: "array", items: { type: "string" }, description: "Optional: run only on these leads instead of letting the stage choose. Use it when the user names specific companies, for a first careful run on one lead, or to pick up after an aborted run. These are `leads.id` \u2014 the `lead_id` from this tool's own dry-run candidates, from pipelineStatus top_10 or from listLeadSignals. It is NOT the `id` from listCampaignLeads: that is the campaign membership (campaign_leads.id), and passing it is not refused \u2014 it simply matches nothing, and 0 candidates reads like 'nothing left to do'. Naming leads only NARROWS: whoever the gate excludes stays excluded. One exception, and it is the point of a second attempt: in the resolve stage a named lead is taken up again even inside the two retry windows." },
              dry_run: { type: "boolean", description: "true = report candidates and estimated_credits, change nothing. Always do this first." },
              // ⚠️ OHNE DIESE PROPERTY WAR DIE SPRACHE NICHT EINSTELLBAR.
              // campaign-pipeline liest `body.lang` und reicht es an
              // lead-signals-enrich weiter (Default "de"); die Allowlist aus
              // #38 verwirft aber jeden Schluessel, der hier nicht steht. Ein
              // Client konnte die Sprache also nicht setzen, und die Signale
              // waren immer deutsch — unabhaengig davon, in welcher Sprache
              // der Nutzer arbeitet.
              lang: { type: "string", enum: ["de", "en"], description: "Language for the signal sentences written by the `signals` stage. Default de. Other stages ignore it." },
              confirm_credits: { type: "integer", description: "Required for a paid stage when dry_run is false \u2014 reveal and resolve: the exact estimated_credits from the dry run. A mismatch is refused with 409 and a fresh number \u2014 the candidate set changed, so show the user the new figure instead of retrying with the old one. rerank is estimated at 0 and therefore runs without a confirmation, although a swap costs one credit; do the dry run anyway and tell the user how many contacts it would re-judge." },
            },
          },
        },
        {
          name: "listLeadSignals",
          title: "Campaign: List Lead Signals",
          description: "List the stored why-now signals for one lead or for a whole campaign: `id` (the signal_id that updateLeadSignal and deleteLeadSignal take), type (funding, hiring, job_change, leadership, acquisition, expansion, tech_change, regulatory, event, inbound, other), the one-sentence signal, its source URL, the observed date, a confidence, and `cite`. Read-only. When you use a signal in outreach, use `cite` VERBATIM as the source line \u2014 it is already formatted for the reader (\"ad-hoc-news, 27. August 2026\"). Never write \"observed\", \"observed_at\" or \"as observed on\": those are field names from our data model, not words a prospect should read. Never present a signal without its source and date.",
          inputSchema: {
            type: "object",
            properties: {
              lead_id: { type: "string", description: "UUID of the LEAD (leads.id), e.g. from pipelineStatus top_10. Either this, campaign_lead_id or campaign_id. Mixing the two lead UUIDs up is no longer a trap: whichever you pass is resolved to the right entity, and an unknown UUID returns 404 with an explanation instead of an empty list." },
              campaign_lead_id: { type: "string", description: "UUID of the CAMPAIGN MEMBERSHIP (campaign_leads.id) \u2014 the id from listCampaignLeads or from the pipelineRun candidate list. Resolves to the same signals as lead_id." },
              lang: { type: "string", enum: ["de", "en"], description: "Language of the `cite` line. Default de." },
              campaign_id: { type: "string", description: "All signals of a campaign (from listCampaigns). Either this or one of the lead UUIDs." },
              active_only: { type: "boolean", description: "Only signals inside their TTL. Default true \u2014 an expired signal is not a reason to call." },
              limit: { type: "integer", description: "Default 50, max 200." },
            },
          },
        },
        // Signal-Korrektur (supabase#116, n8n-embed v188). Anlass: zwei
        // Fehlzuordnungen an einem Tag, fuer die es ueber das Werkzeug keinen
        // Weg zurueck gab — `why_now: null` in updateCampaignLead laesst ALLE
        // manuellen Signale eines Leads ablaufen, nicht eines. Den Kontrakt
        // (Felder, expires_at-Regel, Codes) haelt n8n-embed; hier steht nur,
        // was ein Modell braucht, um ihn zu treffen.
        {
          name: "updateLeadSignal",
          title: "Campaign: Update Lead Signal",
          description: "Correct ONE stored why-now signal in place. signal_id is the `id` of a signal from listLeadSignals \u2014 call that with active_only=false to also see expired signals. updates carries only the fields to change: type, signal, source_url, source_label, observed_at, last_confirmed_at. Anything else is ignored and named in `ignored_fields`. The signal stays on its lead: lead_id is not writable, so a signal recorded on the wrong company is removed with deleteLeadSignal, not moved. Changing type, observed_at or last_confirmed_at makes the database recompute expires_at \u2014 the reply says so in `expires_at_neu_berechnet`; expires_at itself cannot be set. Setting last_confirmed_at to the date you re-checked the source revives a signal whose expiry has passed \u2014 for signals that describe an ongoing state (e.g. tech_change: the system is still in use). Event types (funding, hiring, \u2026) keep counting from observed_at, so for them last_confirmed_at extends nothing; check `signal.expires_at` in the reply. Errors: 404 signal_not_found (unknown id, or not in this workspace), 409 duplicate_source_url (this lead already has another signal with that URL \u2014 delete that one first or use a different source), 400 with code signal_too_short, signal_too_long, invalid_type or source_required.",
          inputSchema: {
            type: "object",
            required: ["signal_id", "updates"],
            properties: {
              signal_id: { type: "string", description: "UUID of the signal \u2014 the `id` field of a signal in listLeadSignals." },
              updates: {
                type: "object",
                description: "Only the fields to change. At least one of them.",
                properties: {
                  type: { type: "string", enum: ["funding", "acquisition", "hiring", "job_change", "tech_change", "expansion", "leadership", "regulatory", "event", "inbound", "other"] },
                  signal: { type: "string", description: "The one-sentence signal, 10 to 1000 characters." },
                  source_url: { type: "string", description: "Source URL, must start with http:// or https://. Unique per lead." },
                  source_label: { type: "string", description: "Readable source name. It takes precedence over the URL host in `cite`, which goes verbatim into outreach \u2014 so a publication or site name, never a colleague's name." },
                  observed_at: { type: "string", description: "YYYY-MM-DD \u2014 date of the source or event, not the date we saw it." },
                  last_confirmed_at: { type: "string", description: "YYYY-MM-DD \u2014 when the fact was last re-checked." },
                },
              },
            },
          },
        },
        {
          name: "deleteLeadSignal",
          title: "Campaign: Delete Lead Signal",
          description: "Permanently delete ONE why-now signal, e.g. one recorded on the wrong company. Always confirm with the user first: name the company, the signal sentence and its source, and wait for an explicit yes. There is no undo and no version history. signal_id is the `id` of a signal from listLeadSignals (active_only=false also lists expired ones). Only this signal is removed \u2014 the lead's other signals stay untouched. If the signal is right and only a detail is wrong, use updateLeadSignal instead. 404 signal_not_found means the id is unknown or not in this workspace.",
          inputSchema: {
            type: "object",
            required: ["signal_id"],
            properties: {
              signal_id: { type: "string", description: "UUID of the signal \u2014 the `id` field of a signal in listLeadSignals." },
            },
          },
        },
        {
          name: "show_callable_leads",
          title: "☎ Show Callable Leads",
          description: "Render an interactive call card of leads that have a phone number, each with a ☎ Anrufen button. The HUMAN user clicks a button to place a click-to-call from their own verified caller ID. This tool ONLY displays the card — it never places a call itself, and there is no model-callable call tool (UWG § 7: calls are human-initiated only). Optionally scope to one campaign_id; omit it to aggregate all callable leads across the user's campaigns. Use when the user asks to see or call leads (e.g. \"zeig mir anrufbare Leads\", \"welche Leads kann ich anrufen\")." + GATE_SATZ,
          _meta: { ui: { resourceUri: "ui://growthkit/lead-call-card", prefersBorder: true } },
          inputSchema: {
            type: "object",
            properties: {
              campaign_id: { type: "string", description: "Optional campaign UUID (from listCampaigns). Omit to aggregate callable leads across all campaigns." },
              limit: { type: "integer", description: "Max leads to render. Default 50, max 100." },
            },
          },
        },
        {
          // APP-PRIVATE (MCP-Apps SEP-1865). Declared in tools/list but marked
          // _meta.ui.visibility:["app"] so the host HIDES it from the model (it never
          // appears in the model's tool view) while still accepting the app's
          // tools/call from the lead-call-card iframe and proxying it here. This is
          // more robust than omitting the tool — an omitted tool can be rejected by
          // the host as "unknown" when the iframe calls it. No resourceUri (it renders
          // nothing). UWG § 7 still holds: the model cannot see or invoke this — only a
          // human ☎ click inside the card can, via the host bridge.
          name: "place_call",
          title: "Place Call (app-private)",
          description: "APP-PRIVATE: initiates a click-to-call to one lead from the user's own verified caller ID. Not model-callable (hidden via _meta.ui.visibility:[\"app\"]). Invoked only by the lead-call-card iframe when the human clicks ☎ Anrufen. The gk_ session token is taken server-side; the app passes campaign_lead_id only.",
          _meta: { ui: { visibility: ["app"] } },
          inputSchema: {
            type: "object",
            required: ["campaign_lead_id"],
            properties: {
              campaign_lead_id: { type: "string", description: "ID of the campaign lead to call (campaign_lead_id from show_callable_leads' structuredContent)." },
            },
          },
        },
        {
          // APP-PRIVATE (MCP-Apps SEP-1865), same visibility pattern as place_call —
          // hidden from the model, invoked only by the lead-call-card iframe's post-call
          // panel. Saves the disposition / note / next-action for a completed call.
          name: "save_call_outcome",
          title: "Save Call Outcome (app-private)",
          description: "APP-PRIVATE: saves the post-call disposition / note / next action for one call. Not model-callable (hidden via _meta.ui.visibility:[\"app\"]). Invoked only by the lead-call-card iframe after a call. The gk_ session token is taken server-side; the app passes call_log_id (from place_call) plus optional disposition / notes / next_action.",
          _meta: { ui: { visibility: ["app"] } },
          inputSchema: {
            type: "object",
            required: ["call_log_id"],
            properties: {
              call_log_id: { type: "string", description: "call_log_id returned by place_call in its structuredContent." },
              disposition: { type: "string", enum: ["interested", "no_need", "callback", "voicemail", "wrong_number", "dnc"], description: "Optional call disposition." },
              notes: { type: "string", description: "Optional free-text note about the call." },
              next_action: {
                type: "object",
                description: "Optional follow-up reminder (typically for a callback disposition).",
                required: ["remind_at"],
                properties: {
                  remind_at: { type: "string", description: "ISO timestamp for the reminder." },
                  title: { type: "string", description: "Optional reminder title." },
                },
              },
            },
          },
        },
        {
          name: "setWorkingMemory",
          title: "Working Memory: Set",
          description: "Store structured state for the current chat session. Use this to persist data that must survive history compression — wizard fields, suggestion lists, active entities. Three kinds: 'wizard' (multi-turn field collection), 'working_set' (ephemeral suggestion lists with TTL), 'pinned_entity' (durable context). Call this AFTER the user confirms a value, BEFORE moving to the next step. The state object replaces (not merges) — fetch first if you need to merge.",
          inputSchema: {
            type: "object",
            required: ["session_id", "kind", "key", "state"],
            properties: {
              session_id: {
                type: "string",
                description: "The current chat session_id. REQUIRED. Comes from the conversation context.",
              },
              kind: {
                type: "string",
                enum: ["wizard", "working_set", "pinned_entity"],
                description: "wizard = multi-turn field collection. working_set = ephemeral suggestion lists with TTL. pinned_entity = durable context across turns.",
              },
              key: {
                type: "string",
                description: "Logical identifier within a kind. Examples: 'campaign_briefing', 'lead_candidates', 'active_campaign'. Use snake_case.",
              },
              state: {
                type: "object",
                description: "The full state object to store. Replaces any previous state for this (kind, key). Schema is free-form but conventions: wizard = { fields, required, collected, current_step }; working_set = { items, context }; pinned_entity = { id, name, summary, ... }.",
              },
              ttl_turns: {
                type: "integer",
                description: "Optional TTL in user-turns. After this many turns, the record auto-expires. NULL/omit = permanent (typical for wizard and pinned_entity). Use 5 for working_set / suggestion lists.",
              },
              status: {
                type: "string",
                enum: ["active", "completed", "abandoned"],
                description: "Default 'active'. Set to 'completed' when a wizard finishes successfully (triggers completed_at timestamp).",
              },
            },
          },
        },
        {
          name: "getWorkingMemory",
          title: "Working Memory: Get",
          description: "Retrieve the current state for a (kind, key) in the current session. Returns null if not set. Use this when you need to merge into existing state or verify what's stored. NOTE: Active working memory entries are ALSO automatically injected into the system prompt by Build Messages — you usually don't need to call this manually. Only call when you need a specific record's full state on-demand.",
          inputSchema: {
            type: "object",
            required: ["session_id", "kind", "key"],
            properties: {
              session_id: {
                type: "string",
                description: "The current chat session_id. REQUIRED.",
              },
              kind: {
                type: "string",
                enum: ["wizard", "working_set", "pinned_entity"],
                description: "Which kind of state to retrieve: wizard | working_set | pinned_entity.",
              },
              key: {
                type: "string",
                description: "Logical identifier within the kind (same key used in setWorkingMemory).",
              },
            },
          },
        },
          {
            name: "createTask",
            title: "Create Task",
            description: "Create a prioritized task. Provide the four ICE inputs (impact, confidence, effort_constraint, effort_nonconstraint); the DB computes ice_score. Show the inputs to the user for confirmation before calling.",
            inputSchema: {
              type: "object",
              required: ["title"],
              properties: {
                title:  { type: "string", description: "Short task title." },
                detail: { type: "string", description: "Optional longer description of the task." },
                owner:  { type: "string", description: "Assignee (free text)" },
                bucket: { type: "string", enum: ["now", "next", "later", "follow-up"], description: "Time horizon: now | next | later | follow-up." },
                impact:               { type: "integer", minimum: 1, maximum: 10, description: "ICE impact, 1-10 (higher = more impact)." },
                confidence:           { type: "number",  minimum: 0, maximum: 1, description: "ICE confidence, 0-1 (probability the impact materializes)." },
                effort_constraint:    { type: "integer", minimum: 1, maximum: 10, description: "Effort on the bottleneck lane (see workspace label_constraint)" },
                effort_nonconstraint: { type: "integer", minimum: 1, maximum: 10, description: "Effort on the non-bottleneck lane" },
                related_memory_id:    { type: "string", description: "Optional ID of a related memory to link." },
                steps: {
                  type: "array",
                  description: "Optional checklist of sub-steps.",
                  items: {
                    type: "object",
                    required: ["text"],
                    properties: {
                      text: { type: "string" },
                      done: { type: "boolean" },
                    },
                  },
                },
              },
            },
          },
          {
            name: "listTasks",
            title: "List Tasks",
            description: "List tasks in the workspace, ranked by ICE (highest first). Optional filters.",
            inputSchema: {
              type: "object",
              properties: {
                status: { type: "string", enum: ["open", "in_progress", "done", "dropped"], description: "Optional: filter by status: open | in_progress | done | dropped." },
                bucket: { type: "string", enum: ["now", "next", "later", "follow-up"], description: "Optional: filter by bucket: now | next | later | follow-up." },
                owner:  { type: "string", description: "Optional: filter by assignee." },
                limit:  { type: "integer", description: "Max results. Default: 50." },
              },
            },
            outputSchema: TASK_LIST_OUTPUT_SCHEMA,
          },
          {
            name: "getOpenTasks",
            title: "Get Open Tasks",
            description: "Return the workspace's open/in-progress tasks ranked by ICE (highest priority first) plus the total open count. Call this at the START of any planning, prioritization, or 'what should I work on next' discussion to ground the conversation in current open tasks before advising.",
            inputSchema: {
              type: "object",
              properties: {
                limit: { type: "integer", description: "Max tasks to return. Default: 20." },
              },
            },
            outputSchema: TASK_LIST_OUTPUT_SCHEMA,
          },
          {
            name: "updateTask",
            title: "Update Task",
            description: "Update fields of a task. Partial update; status='done' sets done_at automatically. ice_score recomputes when impact/confidence/effort change.",
            inputSchema: {
              type: "object",
              required: ["id"],
              properties: {
                id:     { type: "string", description: "ID of the task to update (from listTasks)." },
                title:  { type: "string", description: "Optional new task title." },
                status: { type: "string", enum: ["open", "in_progress", "done", "dropped"], description: "New status: open | in_progress | done | dropped." },
                bucket: { type: "string", enum: ["now", "next", "later", "follow-up"], description: "Time horizon: now | next | later | follow-up." },
                impact:               { type: "integer", minimum: 1, maximum: 10, description: "ICE impact, 1-10 (higher = more impact)." },
                confidence:           { type: "number",  minimum: 0, maximum: 1, description: "ICE confidence, 0-1 (probability the impact materializes)." },
                effort_constraint:    { type: "integer", minimum: 1, maximum: 10, description: "Effort on the bottleneck lane (see workspace label_constraint)." },
                effort_nonconstraint: { type: "integer", minimum: 1, maximum: 10, description: "Effort on the non-bottleneck lane." },
                owner:  { type: "string", description: "Assignee (free text)." },
                detail: { type: "string", description: "Optional longer description of the task." },
                steps: {
                  type: "array",
                  description: "Replace the task's checklist. Omit to leave unchanged.",
                  items: {
                    type: "object",
                    required: ["text"],
                    properties: {
                      id:   { type: "string" },
                      text: { type: "string" },
                      done: { type: "boolean" },
                    },
                  },
                },
              },
            },
          },
          {
            name: "setTaskWeights",
            title: "Set Task Weights",
            description: "Set the workspace effort weights (constraint vs non-constraint lane) and optional display labels. Re-stamps open tasks so their ICE re-ranks.",
            inputSchema: {
              type: "object",
              required: ["w_constraint", "w_nonconstraint"],
              properties: {
                w_constraint:        { type: "number", minimum: 0, description: "Weight for the constraint (bottleneck) effort lane in the ICE score." },
                w_nonconstraint:     { type: "number", minimum: 0, description: "Weight for the non-constraint effort lane in the ICE score." },
                label_constraint:    { type: "string", description: "Optional display label for the constraint lane (e.g. 'Engineering')." },
                label_nonconstraint: { type: "string", description: "Optional display label for the non-constraint lane (e.g. 'Design')." },
              },
            },
          },
          {
            name: "toggleStep",
            title: "Toggle Step",
            description: "Check off or re-open a single step in a task's checklist. Provide the task `id` and the `step_id` of the step to toggle. Omit `done` to flip the step's current state; set done=true/false to force a specific state (idempotent). Use when the user completes or reopens a checklist item on a task that has steps.",
            inputSchema: {
              type: "object",
              required: ["id", "step_id"],
              properties: {
                id:      { type: "string", description: "Task UUID." },
                step_id: { type: "string", description: "ID of the step to toggle (from the task's steps)." },
                done:    { type: "boolean", description: "Omit to flip the current state." },
              },
            },
          },
          // Weekly Report Tools — read-only history of the SEO/AEO reports the cron
          // writes per week and domain. Plain model-visible read tools: no _meta (not
          // app-private), no required args. The worker hands the data through
          // unaggregated — interpretation is the model's job, not the worker's.
          {
            name: "getSeoReport",
            title: "SEO Report History",
            description: "Read the weekly SEO report history for this workspace's domains: Google Search Console clicks and impressions, average position, AI-referral sessions and content-brief counts — one data point per ISO week, oldest first. Returns { domains: { <domain-slug>: { series: [...], latest_card } } }. IMPORTANT: avg_position is null for a week with no data — null is NOT zero and must never be charted or averaged as zero. Omit domain to get every domain the workspace tracks. Use when the user asks how SEO, organic search or Search Console performance developed over time.",
            inputSchema: {
              type: "object",
              properties: {
                domain: REPORT_DOMAIN_ARG,
                weeks:  { type: "integer", minimum: 1, maximum: 52, description: "Optional. Number of most recent weeks. Default 12." },
              },
              required: [],
            },
          },
          {
            name: "getAeoReport",
            title: "AEO Report History",
            description: "Read the weekly AEO report history — how this workspace's brand shows up in AI answer engines. Per ISO week (field: period) and domain: visibility, share_of_voice and own_cited (all ratios 0..1, multiply by 100 to display a percentage), avg_position (1 = best; null = never mentioned that week, NOT zero), plus prompts_scored and attempted_but_no_data. Each series point also carries per_engine: one entry per answer engine with engine, prompts_scored, attempted_but_no_data, visibility, share_of_voice and avg_position. In per_engine, visibility/share_of_voice/avg_position are null (not 0) when that engine produced no data, and there is deliberately NO own_cited — that one exists only at the week level. Weeks before 2026-08-29 have their per_engine rebuilt from the stored by-engine metrics, so the per-engine trend has no gap. Returns { domains: { <domain-slug>: { series: [...], latest_card } } }. Omit domain to get every tracked domain. Use when the user asks about AI-search visibility, share of voice in LLM answers, or how often the brand gets cited.",
            inputSchema: {
              type: "object",
              properties: {
                domain: REPORT_DOMAIN_ARG,
                weeks:  { type: "integer", minimum: 1, maximum: 52, description: "Optional. Number of most recent weeks. Default 12." },
              },
              required: [],
            },
          },
        ];

        // Die Allowlist-Quelle: Toolname -> Set der deklarierten Property-Keys.
        // Ein Tool OHNE `properties` bekommt ein leeres Set und damit keine
        // Argumente — das ist die richtige Lesart, nicht eine Luecke: fuenf Tools
        // (getChapterOverview, listTeam, checkNotifications, crmGetPipelines,
        // crmCheckConnection) deklarieren bewusst keine, und kein Handler liest
        // dort etwas. Gemessen, nicht angenommen: ein Abgleich aller `args.X` im
        // Quelltext gegen alle deklarierten Properties hatte am 03.09.2026 genau
        // zwei Ausreisser — `scoring` und `lang` —, und beide sind die an diesem
        // Tag hinzugekommenen Properties.
        TOOL_ARG_KEYS = new Map(
          allTools.map(t => [t.name, new Set(Object.keys(t.inputSchema?.properties ?? {}))])
        );
        if (method !== "tools/list") break katalog;

        // Role-based tool filtering
        const toolRoleMap = {
          embedMemory: ["admin", "team"],
          searchMemory: ["admin", "team", "view"],
          listMemories: ["admin", "team", "view"],
          updateMemory: ["admin", "team"],
          deleteMemories: ["admin"],
          clearMemories: ["admin"],
          countMemories: ["admin", "team", "view"],
          getChapterOverview: ["admin", "team", "view"],
          uploadDocument: ["admin", "team"],
          listDocuments: ["admin", "team", "view"],
          getDocument: ["admin", "team", "view"],
          deleteDocument: ["admin"],
          createReminder: ["admin", "team"],
          listReminders: ["admin", "team", "view"],
          cancelReminder: ["admin", "team"],
          getHistory: ["admin", "team", "view"],
          restoreVersion: ["admin"],
          listDeleted: ["admin"],
          listTeam: ["admin", "team"],
          sendNotification: ["admin", "team"],
          checkNotifications: ["admin", "team", "view"],
          // CRM Tools
          crmSearchCompany: ["admin", "team"],
          crmGetCompany: ["admin", "team", "view"],
          crmCreateCompany: ["admin", "team"],
          crmGetCompanyDeals: ["admin", "team", "view"],
          crmGetCompanyContacts: ["admin", "team", "view"],
          crmSearchContact: ["admin", "team"],
          crmListCompanies: ["admin", "team", "view"],
          crmListPeople:    ["admin", "team", "view"],
          crmGetContact: ["admin", "team", "view"],
          crmCreateContact: ["admin", "team"],
          crmGetPipelines: ["admin", "team", "view"],
          crmCreateDeal: ["admin", "team"],
          crmUpdateDeal: ["admin", "team"],
          crmGetDeal: ["admin", "team", "view"],
          crmAddNote: ["admin", "team"],
          crmCreateActivity: ["admin", "team"],
          crmCheckConnection: ["admin", "team", "view"],
          // Enrichment Tools
          enrichCompany: ["admin", "team"],
          enrichPerson: ["admin", "team"],
          findContacts: ["admin", "team"],
          findEmail: ["admin", "team"],
          verifyEmail: ["admin", "team"],
          discoverSimilar: ["admin", "team"],
          // Lead Scoring Tools (Phase 1b)
          scoreLeads:  ["admin", "team"],
          getTopLeads: ["admin", "team", "view"],
          email_compose: ["admin", "team"],
          // Campaign Tools
          createCampaign:        ["admin", "team"],
          listCampaigns:         ["admin", "team", "view"],
          getCampaign:           ["admin", "team", "view"],
          updateCampaign:        ["admin", "team"],
          addCampaignLeads:      ["admin", "team"],
          getCampaignLeadFields: ["admin", "team", "view"],
          updateCampaignLead:    ["admin", "team"],
          listCampaignLeads:     ["admin", "team", "view"],
          getCampaignLead:       ["admin", "team", "view"],
          // Qualifizierungskette: Status und Signale sind Reads, der Lauf ist ein
          // Write mit Credit-Verbrauch \u2014 deshalb kein "view".
          pipelineStatus:        ["admin", "team", "view"],
          listLeadSignals:       ["admin", "team", "view"],
          pipelineRun:           ["admin", "team"],
          // Signal-Korrektur: Writes, deshalb kein "view". Auch das LOESCHEN
          // bewusst mit "team" — anders als deleteMemories/deleteDocument: ohne
          // es bliebe einem team-Token nur `why_now: null` ueber
          // updateCampaignLead, und das trifft ALLE manuellen Signale des Leads.
          // Genau dieser Umweg hat am 18.09. einen richtigen Beleg mitgenommen.
          updateLeadSignal:      ["admin", "team"],
          deleteLeadSignal:      ["admin", "team"],
          show_callable_leads:   ["admin", "team", "view"],
          // App-private call tool. Listed for admin/team (host hides it from the model
          // via _meta.ui.visibility:["app"] and proxies the iframe's tools/call). Not
          // listed for view/demo — the card's ☎ button is disabled for them and the
          // place_call handler hard-rejects those roles anyway.
          place_call:            ["admin", "team"],
          save_call_outcome:     ["admin", "team"],  // app-private post-call panel
          // Working Memory Tools — session-local, all roles read+write
          setWorkingMemory:      ["admin", "team", "view"],
          getWorkingMemory:      ["admin", "team", "view"],
          // Task Tools — reads for all roles, writes without view
          listTasks:      ["admin", "team", "view"],
          getOpenTasks:   ["admin", "team", "view"],
          createTask:     ["admin", "team"],
          updateTask:     ["admin", "team"],
          setTaskWeights: ["admin", "team"],
          toggleStep:     ["admin", "team"],
          // Weekly Report Tools — reads, all roles. Mirrors toolPermissions; keep in sync.
          getSeoReport:   ["admin", "team", "view"],
          getAeoReport:   ["admin", "team", "view"],
        };

        // Tool annotations (MCP readOnlyHint/destructiveHint/openWorldHint) for
        // registry/client labeling and Claude Connectors directory submission.
        // READ_ONLY_TOOLS is module-scoped (shared with tools/call write metering).
        // Classification rule: reads → readOnlyHint:true; additive writes (create
        // only, nothing overwritten) → destructiveHint:false; destructive = deletes,
        // overwrites existing values, or irreversible real-world effects.
        const DESTRUCTIVE_TOOLS = new Set([
          // Deletes / cancels
          "deleteMemories", "clearMemories", "deleteDocument", "cancelReminder",
          "deleteLeadSignal",
          // Overwrites existing values
          "updateMemory", "restoreVersion", "setWorkingMemory", "updateCampaign",
          "updateCampaignLead", "updateTask", "crmUpdateDeal", "save_call_outcome",
          "updateLeadSignal",
          // Irreversible real-world effects (e-mail dispatch, phone call, credits)
          "email_compose", "place_call",
          // pipelineRun ueberschreibt Lead-Felder ueber update_campaign_lead UND
          // gibt in reveal/resolve Credits aus. Beides faellt unter die Regel
          // oben; ohne diesen Eintrag meldet tools/list destructiveHint:false
          // fuer das einzige Tool dieses Servers, das Geld ausgibt.
          "pipelineRun",
        ]);
        // External-API tools (CRM bridge, enrichment/discovery providers, e-mail
        // dispatch, telephony) — MCP openWorldHint: reaches beyond the workspace.
        const OPEN_WORLD_TOOLS = new Set([
          "crmSearchCompany", "crmGetCompany", "crmCreateCompany", "crmGetCompanyDeals",
          "crmGetCompanyContacts", "crmSearchContact", "crmListCompanies", "crmListPeople",
          "crmGetContact", "crmCreateContact", "crmGetPipelines", "crmCreateDeal",
          "crmUpdateDeal", "crmGetDeal", "crmAddNote", "crmCreateActivity", "crmCheckConnection",
          "enrichCompany", "enrichPerson", "findContacts", "findEmail", "verifyEmail",
          "discoverSimilar", "email_compose", "place_call",
          // pipelineRun ruft ueber campaign-pipeline die Provider (enrich_company,
          // find_contacts, find_email, verify_email, reveal_phone) und die
          // Websuche des Signal-Scanners — dieselbe Aussenwirkung wie die
          // Enrichment-Tools darueber.
          "pipelineRun",
        ]);
        const annotate = (t) => ({
          ...t,
          annotations: {
            ...(READ_ONLY_TOOLS.has(t.name)
              ? { readOnlyHint: true }
              : { readOnlyHint: false, destructiveHint: DESTRUCTIVE_TOOLS.has(t.name) }),
            ...(OPEN_WORLD_TOOLS.has(t.name) ? { openWorldHint: true } : {}),
          },
        });

        // Unauthenticated discovery (no token) returns the FULL catalog so
        // registries can show the complete capability set; execution stays gated.
        // Authenticated calls keep the existing role-based filtering untouched.
        const baseTools = !userToken
          ? allTools
          : userRole === "demo"
            ? allTools.filter(t => DEMO_TOOLS.has(t.name))
            : allTools.filter(t => (toolRoleMap[t.name] || []).includes(userRole));
        const filteredTools = baseTools.map(annotate);
        return json({ jsonrpc: "2.0", id, result: { tools: filteredTools } });
      }

      // -------------------------------------------------------
      // tools/call — DIRECT EDGE FUNCTION CALLS
      // -------------------------------------------------------
      if (method === "tools/call") {
        const { name, arguments: rohArgs = {} } = params;

        // ═══════════════════════════════════════════════════════════════════
        // ALLOWLIST GEGEN inputSchema — fuer ALLE Tools, VOR jedem Handler.
        //
        // Was nicht in `inputSchema.properties` steht, wird verworfen, bevor
        // irgendein Payload gebaut wird. Der Anlass steht in PR #37: ein
        // view-Token konnte ueber `pipelineStatus` ein `action:"run"` in den
        // Body schmuggeln, weil der Dispatch `...args` spreadet und dieser
        // Worker Argumente nirgends gegen das Schema prueft. Dort ist es pro
        // Tool geflickt worden — hier ist es die Regel: alle Tools, ein Ort.
        //
        // ⚠️ NUR DIE OBERSTE EBENE. Verschachtelte Objekte (`updates`,
        // `scoring`, `filters`, `seed`) gehen unveraendert durch; ihre Form
        // prueft das Backend. Ein Schema-Validator waere etwas anderes und
        // gehoert nicht in einen Dispatcher.
        //
        // ⚠️ STILL VERWERFEN, nicht ablehnen. Ein Client, der ein Feld zu viel
        // schickt, bekommt weiterhin sein Ergebnis — ein 400 wuerde bestehende
        // Aufrufe brechen, und der Zweck ist, dass nichts Undeklariertes das
        // Backend erreicht, nicht Erziehung des Clients.
        const erlaubteKeys = TOOL_ARG_KEYS ? TOOL_ARG_KEYS.get(name) : null;
        const args = erlaubteKeys
          ? Object.fromEntries(Object.entries(rohArgs).filter(([k]) => erlaubteKeys.has(k)))
          : rohArgs;
        // ═══════════════════════════════════════════════════════════════════

        // Permission guard
        const toolPermissions = {
          embedMemory: ["admin", "team"], searchMemory: ["admin", "team", "view"],
          listMemories: ["admin", "team", "view"], updateMemory: ["admin", "team"],
          deleteMemories: ["admin"], clearMemories: ["admin"],
          countMemories: ["admin", "team", "view"], getChapterOverview: ["admin", "team", "view"],
          uploadDocument: ["admin", "team"], listDocuments: ["admin", "team", "view"],
          getDocument: ["admin", "team", "view"], deleteDocument: ["admin"],
          createReminder: ["admin", "team"], listReminders: ["admin", "team", "view"],
          cancelReminder: ["admin", "team"],
          getHistory: ["admin", "team", "view"],
          restoreVersion: ["admin"],
          listDeleted: ["admin"],
          listTeam: ["admin", "team"],
          sendNotification: ["admin", "team"],
          checkNotifications: ["admin", "team", "view"],
          crmSearchCompany: ["admin", "team"],
          crmGetCompany: ["admin", "team", "view"],
          crmCreateCompany: ["admin", "team"],
          crmGetCompanyDeals: ["admin", "team", "view"],
          crmGetCompanyContacts: ["admin", "team", "view"],
          crmSearchContact: ["admin", "team"],
          crmListCompanies: ["admin", "team", "view"],
          crmListPeople:    ["admin", "team", "view"],
          crmGetContact: ["admin", "team", "view"],
          crmCreateContact: ["admin", "team"],
          crmGetPipelines: ["admin", "team", "view"],
          crmCreateDeal: ["admin", "team"],
          crmUpdateDeal: ["admin", "team"],
          crmGetDeal: ["admin", "team", "view"],
          crmAddNote: ["admin", "team"],
          crmCreateActivity: ["admin", "team"],
          crmCheckConnection: ["admin", "team", "view"],
          enrichCompany: ["admin", "team"],
          enrichPerson: ["admin", "team"],
          findContacts: ["admin", "team"],
          findEmail: ["admin", "team"],
          verifyEmail: ["admin", "team"],
          discoverSimilar: ["admin", "team"],
          // Lead Scoring Tools (Phase 1b) — mirrors toolRoleMap; keep in sync.
          scoreLeads:  ["admin", "team"],
          getTopLeads: ["admin", "team", "view"],
          email_compose: ["admin", "team"],
          // Campaign Tools
          createCampaign:        ["admin", "team"],
          listCampaigns:         ["admin", "team", "view"],
          getCampaign:           ["admin", "team", "view"],
          updateCampaign:        ["admin", "team"],
          addCampaignLeads:      ["admin", "team"],
          getCampaignLeadFields: ["admin", "team", "view"],
          updateCampaignLead:    ["admin", "team"],
          listCampaignLeads:     ["admin", "team", "view"],
          getCampaignLead:       ["admin", "team", "view"],
          // Spiegel der Karte oben; in Sync halten.
          pipelineStatus:        ["admin", "team", "view"],
          listLeadSignals:       ["admin", "team", "view"],
          pipelineRun:           ["admin", "team"],
          updateLeadSignal:      ["admin", "team"],
          deleteLeadSignal:      ["admin", "team"],
          show_callable_leads:   ["admin", "team", "view"],
          // place_call is app-private: in tools/list with _meta.ui.visibility:["app"]
          // (host hides it from the model, proxies the iframe's tools/call). admin/team
          // only — the place_call handler hard-rejects view/demo as a second gate, and
          // callout-call itself gates each call by the rep's verified caller ID.
          place_call:            ["admin", "team"],
          // save_call_outcome — app-private post-call panel; admin/team only. The
          // handler hard-rejects view/demo, mirroring place_call.
          save_call_outcome:     ["admin", "team"],
          // Working Memory Tools — session-local, all roles read+write
          setWorkingMemory:      ["admin", "team", "view"],
          getWorkingMemory:      ["admin", "team", "view"],
          // Task Tools — reads for all roles, writes without view
          listTasks:      ["admin", "team", "view"],
          getOpenTasks:   ["admin", "team", "view"],
          createTask:     ["admin", "team"],
          updateTask:     ["admin", "team"],
          setTaskWeights: ["admin", "team"],
          toggleStep:     ["admin", "team"],
          // Weekly Report Tools — reads, all roles. Mirrors toolRoleMap; keep in sync.
          getSeoReport:   ["admin", "team", "view"],
          getAeoReport:   ["admin", "team", "view"],
        };

        if (userRole === "demo") {
          if (!DEMO_TOOLS.has(name)) {
            return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "This tool isn't available in the GrowthKit demo. Sign up free at https://app.growthkit.tools to use it with your own data." }], isError: true } });
          }
          // demo + tool in allowlist → erlaubt; role-basierte toolPermissions-Prüfung überspringen.
        } else if (toolPermissions[name] && !toolPermissions[name].includes(userRole)) {
          return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Permission denied: role " + userRole + " cannot use " + name }], isError: true } });
        }

        // Demo-Rate-Limit (nur Demo-Sessions, pro Client-Identitaet, fail-open)
        if (userRole === "demo") {
          const rl = await checkDemoRateLimit(env, request);
          // Strukturiertes Log pro Demo-Call (Workers Logs). Bewusst ohne
          // Token und ohne IP.
          console.log(JSON.stringify({ evt: "demo_tool_call", tool: name, client: demoClient, ua: request.headers.get("user-agent"), rl_blocked: !rl.allowed }));
          if (!rl.allowed) {
            return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "The GrowthKit demo is rate-limited to keep it available for everyone. Please wait a minute and try again — or see https://growthkit.tools/en/pricing to get your own unthrottled workspace." }], isError: true } });
          }
        }

        // Meter mcp_calls on WRITE tools (reads free; enrichment/discover metered on their
        // own metrics; demo has its own rate limit). Hard-cap → block with an upgrade
        // message. Fails open if the meter is unavailable.
        if (userRole !== "demo" && !READ_ONLY_TOOLS.has(name)) {
          const meterUserId = await resolveUserId(userToken);
          if (meterUserId) {
            const mm = await gkMeterMcp(meterUserId, "mcp_calls", MCP_CALLS_LIMIT);
            if (mm.over_limit) {
              return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "You've reached your monthly write limit (" + (mm.effective_limit != null ? mm.effective_limit : MCP_CALLS_LIMIT) + "). Reads remain available — upgrade your plan to keep writing." }], isError: true } });
            }
          }
        }

        // Chapter write guard
        if (name === "embedMemory" || name === "updateMemory") {
          const targetChapter = (args.metadata && args.metadata.chapter) || (args.new_metadata && args.new_metadata.chapter) || "general";
          if (!chapterPerms[userRole].write.includes(targetChapter)) {
            return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Permission denied: cannot write to " + targetChapter + " chapter." }], isError: true } });
          }
          if (name === "embedMemory" && args.items && Array.isArray(args.items)) {
            const blocked = args.items.map(i => (i.metadata && i.metadata.chapter) || "general").filter(ch => !chapterPerms[userRole].write.includes(ch));
            if (blocked.length > 0) {
              return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Permission denied: cannot write to chapters: " + [...new Set(blocked)].join(", ") }], isError: true } });
            }
          }
        }

        // Chapter read guard
        if (name === "searchMemory" || name === "listMemories" || name === "countMemories") {
          const ch = args.metadata_filter && args.metadata_filter.chapter;
          if (ch && !chapterPerms[userRole].read.includes(ch)) {
            return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Permission denied: cannot read " + ch + " chapter." }], isError: true } });
          }
        }

        // Demo-CTA: rotate a soft pricing line into the next successful tool
        // result (appended in json(); never on isError, never a hard block).
        if (isDemo) {
          pendingDemoCta = maybeDemoCta(token, name, demoClient, demoLang);
        }

        // === getChapterOverview — multiple count calls ===
if (name === "getChapterOverview") {
  try {
    const { data, ok } = await callEdge(EDGE_EMBED_URL, { action: "overview", user_token: userToken });
    if (ok && data.success) {
      const readableChapters = chapterPerms[userRole].read;
      const entries = Object.entries(data.chapters).filter(([ch]) => readableChapters.includes(ch));
      const lines = entries.map(([ch, count]) => ch + ": " + count + " memories");
      const structuredContent = {
        chapters: entries.map(([ch, count]) => ({ chapter: ch, count: Number(count) || 0 })),
        total: Number(data.total) || 0,
      };
      return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "\ud83d\udcda Chapter Overview\n" + "\u2500".repeat(30) + "\n" + lines.join("\n") + "\n" + "\u2500".repeat(30) + "\nTotal: " + data.total + " memories" }], structuredContent } });
    }
  } catch (e) { console.error("Overview RPC failed, falling back:", e); }

  // Fallback: individual count calls
  const chapters = ["icp", "strategy", "campaigns", "analytics", "brand", "competitors", "learnings", "general", "pipeline", "signals", "playbook"].filter(ch => chapterPerms[userRole].read.includes(ch));
  const counts = {};
  for (const ch of chapters) {
    try {
      const { data } = await callEdge(EDGE_EMBED_URL, { action: "count", user_token: userToken, metadata_filter: { chapter: ch } });
      counts[ch] = data?.count ?? 0;
    } catch { counts[ch] = "error"; }
  }
  let total = 0;
  try {
    const { data } = await callEdge(EDGE_EMBED_URL, { action: "count", user_token: userToken });
    total = data?.count ?? 0;
  } catch { total = "error"; }
  const overview = chapters.map(ch => ch + ": " + counts[ch] + " memories").join("\n");
  const structuredContent = {
    chapters: chapters.map(ch => ({ chapter: ch, count: typeof counts[ch] === "number" ? counts[ch] : 0 })),
    total: typeof total === "number" ? total : 0,
  };
  return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "\ud83d\udcda Chapter Overview\n" + "\u2500".repeat(30) + "\n" + overview + "\n" + "\u2500".repeat(30) + "\nTotal: " + total + " memories" }], structuredContent } });
}

        // === Reminders — direct Supabase REST ===
        if (name === "createReminder") {
          const userId = await resolveUserId(userToken);
          if (!userId) {
            return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Failed: could not resolve user for token." }], isError: true } });
          }
          const tokenHash = await sha256Hex(userToken);
          const reminder = {
            user_id: userId,
            created_by_token_hash: tokenHash,
            title: args.title,
            description: args.description || null,
            remind_at: args.remind_at,
            repeat: args.repeat || "none",
            channel: args.channel || "email",
            channel_target: args.channel_target || null,
            metadata: args.metadata || {},
            task_id: args.task_id ?? null,
          };
          const res = await fetch(`${env.SUPABASE_URL}/rest/v1/reminders`, { method: "POST", headers: sbHeaders(env, { "Content-Type": "application/json", Prefer: "return=representation" }), body: JSON.stringify(reminder) });
          const data = await res.json();
          return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: res.ok ? `Reminder created: "${args.title}" for ${args.remind_at}${args.task_id ? ` (task ${args.task_id})` : ""} (ID: ${data[0]?.id})` : `Failed: ${JSON.stringify(data)}` }], isError: !res.ok } });
        }
        if (name === "listReminders") {
          const userId = await resolveUserId(userToken);
          if (!userId) {
            return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Failed: could not resolve user for token." }], isError: true } });
          }
          const status = args.status || "pending";
          let query = `${env.SUPABASE_URL}/rest/v1/reminders?user_id=eq.${userId}&order=remind_at.asc&limit=${args.limit || 20}`;
          if (status !== "all") query += `&status=eq.${status}`;
          if (args.task_id) query += `&task_id=eq.${args.task_id}`;
          const res = await fetch(query, { headers: sbHeaders(env) });
          const data = await res.json();
          const result = { content: [{ type: "text", text: res.ok ? JSON.stringify(data) : "Failed to list reminders" }], isError: !res.ok };
          if (res.ok) result.structuredContent = { reminders: Array.isArray(data) ? data : [] };
          return json({ jsonrpc: "2.0", id, result });
        }
        if (name === "cancelReminder") {
          const userId = await resolveUserId(userToken);
          if (!userId) {
            return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Failed: could not resolve user for token." }], isError: true } });
          }
          const res = await fetch(`${env.SUPABASE_URL}/rest/v1/reminders?id=eq.${args.reminder_id}&user_id=eq.${userId}`, { method: "PATCH", headers: sbHeaders(env, { "Content-Type": "application/json", Prefer: "return=minimal" }), body: JSON.stringify({ status: "cancelled" }) });
          return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: res.ok ? `Reminder ${args.reminder_id} cancelled.` : "Failed to cancel." }], isError: !res.ok } });
        }

        // === Task Tools — direct PostgREST RPC (service_role); RPC hashes p_token ===
        // Normalize task RPC output (array OR { tasks } OR { items }) to an array so
        // structuredContent always matches the { tasks: [...] } output schema.
        const asTaskArray = (d) =>
          Array.isArray(d) ? d
          : Array.isArray(d?.tasks) ? d.tasks
          : Array.isArray(d?.items) ? d.items
          : [];
        if (name === "createTask") {
          const { data, ok } = await callRpc("gk_create_task", {
            p_token: userToken,
            p_title: args.title,
            p_detail: args.detail ?? null,
            p_owner: args.owner ?? null,
            p_bucket: args.bucket ?? null,
            p_impact: args.impact ?? null,
            p_confidence: args.confidence ?? null,
            p_effort_constraint: args.effort_constraint ?? null,
            p_effort_nonconstraint: args.effort_nonconstraint ?? null,
            p_related_memory_id: args.related_memory_id ?? null,
            p_steps: args.steps ?? [],
          });
          return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(data) }], isError: !ok } });
        }
        if (name === "listTasks") {
          const { data, ok } = await callRpc("gk_list_tasks", {
            p_token: userToken,
            p_status: args.status ?? null,
            p_bucket: args.bucket ?? null,
            p_owner: args.owner ?? null,
            p_limit: args.limit ?? 50,
          });
          const result = { content: [{ type: "text", text: JSON.stringify(data) }], isError: !ok };
          if (ok) result.structuredContent = { tasks: asTaskArray(data) };
          return json({ jsonrpc: "2.0", id, result });
        }
        if (name === "getOpenTasks") {
          const { data, ok } = await callRpc("gk_get_open_tasks", {
            p_token: userToken,
            p_limit: args.limit ?? 10,
          });
          const result = { content: [{ type: "text", text: JSON.stringify(data) }], isError: !ok };
          if (ok) {
            const sc = { tasks: asTaskArray(data) };
            if (data && !Array.isArray(data) && typeof data.total_open === "number") sc.total_open = data.total_open;
            result.structuredContent = sc;
          }
          return json({ jsonrpc: "2.0", id, result });
        }
        if (name === "updateTask") {
          const { data, ok } = await callRpc("gk_update_task", {
            p_token: userToken,
            p_id: args.id,
            p_status: args.status ?? null,
            p_bucket: args.bucket ?? null,
            p_impact: args.impact ?? null,
            p_confidence: args.confidence ?? null,
            p_effort_constraint: args.effort_constraint ?? null,
            p_effort_nonconstraint: args.effort_nonconstraint ?? null,
            p_owner: args.owner ?? null,
            p_detail: args.detail ?? null,
            p_title: args.title ?? null,
            p_steps: args.steps ?? null,
          });
          return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(data) }], isError: !ok } });
        }
        if (name === "setTaskWeights") {
          const { data, ok } = await callRpc("gk_set_task_weights", {
            p_token: userToken,
            p_w_constraint: args.w_constraint,
            p_w_nonconstraint: args.w_nonconstraint,
            p_label_constraint: args.label_constraint ?? null,
            p_label_nonconstraint: args.label_nonconstraint ?? null,
          });
          return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(data) }], isError: !ok } });
        }
        if (name === "toggleStep") {
          const { data, ok } = await callRpc("gk_toggle_step", {
            p_token: userToken,
            p_id: args.id,
            p_step_id: args.step_id,
            p_done: args.done ?? null,
          });
          return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(data) }], isError: !ok } });
        }

        // === DIRECT EDGE FUNCTION CALLS ===

        // === Campaign Tools — via n8n-embed (consistent with other tools) ===
        // Each tool maps to an n8n-embed action. Token resolution and ownership
        // checks happen inside the Edge Function — symmetrical to n8n-workflow.

        if (name === "addCampaignLeads") {
          // Special handling: leads array contains objects with potentially custom fields.
          // n8n-embed's add_campaign_leads action handles column/metadata splitting.
          const payload = {
            user_token: userToken,
            action: "add_campaign_leads",
            campaign_id: args.campaign_id,
            leads: args.leads,
            source: args.source || "mcp",
          };
          try {
            const { data, ok: edgeOk } = await callEdge(EDGE_EMBED_URL, payload);
            return json({
              jsonrpc: "2.0",
              id,
              result: {
                content: [{ type: "text", text: JSON.stringify(data) }],
                isError: !edgeOk,
              },
            });
          } catch (e) {
            return json({ jsonrpc: "2.0", id, error: { code: -32000, message: "addCampaignLeads error: " + e.message } });
          }
        }

        // === CRM Tools → n8n-proxy ===
        const crmActions = {
          crmSearchCompany: "search_company",
          crmGetCompany: "get_company",
          crmCreateCompany: "create_company",
          crmGetCompanyDeals: "get_company_deals",
          crmGetCompanyContacts: "get_company_contacts",
          crmSearchContact: "search_contact",
          crmListCompanies: "list_companies",
          crmListPeople:    "list_people",
          crmGetContact: "get_contact",
          crmCreateContact: "create_contact",
          crmGetPipelines: "get_pipelines",
          crmCreateDeal: "create_deal",
          crmUpdateDeal: "update_deal",
          crmGetDeal: "get_deal",
          crmAddNote: "add_note",
          crmCreateActivity: "create_activity",
          crmCheckConnection: "check_connection",
        };

        if (crmActions[name]) {
          const crmPayload = {
            user_token: userToken,
            provider: "crm",
            action: crmActions[name],
            params: { ...args },
          };
          // Rename 'term' to match n8n-proxy expectations
          if (args.term) crmPayload.params.term = args.term;
          if (args.id) crmPayload.params.id = args.id;

          try {
            const { data, ok } = await callEdge(EDGE_PROXY_URL, crmPayload);
            const result = { content: [{ type: "text", text: JSON.stringify(data) }], isError: !ok };
            if (ok && name === "crmCheckConnection") {
              const base = (data && typeof data === "object" && !Array.isArray(data)) ? data : {};
              const connected = Boolean(
                base.connected ?? base.success ??
                (typeof base.status === "string" && /connect|^ok$|active/i.test(base.status))
              );
              result.structuredContent = { ...base, connected };
            }
            return json({ jsonrpc: "2.0", id, result });
          } catch (e) {
            return json({ jsonrpc: "2.0", id, error: { code: -32000, message: "CRM error: " + e.message } });
          }
        }

        // === Enrichment Tools → n8n-proxy ===
        const enrichActions = {
          enrichCompany: "enrich_company",
          enrichPerson: "enrich_person",
          findContacts: "find_contacts",
          findEmail: "find_email",
          verifyEmail: "verify_email",
          discoverSimilar: "discover_similar",
        };

        if (enrichActions[name]) {
          // Deprecated-Alias aufloesen, bevor der Payload gebaut wird. Beide
          // Provider-Zweige lesen `name`; `company_name` ist nur noch der
          // Name, den gecachte Tool-Listen schicken. `name` gewinnt, damit ein
          // Client, der beides mitschickt, nicht vom aelteren Wert ueberholt
          // wird.
          const enrichArgs = { ...args };
          if (enrichArgs.company_name !== undefined) {
            if (enrichArgs.name === undefined) enrichArgs.name = enrichArgs.company_name;
            delete enrichArgs.company_name;
          }
          // T1: das Ziel des Rueckschreibens ist KEIN Provider-Parameter. Es
          // geht an n8n-embed, nicht an Hunter oder Apollo.
          const zielLeadId = typeof enrichArgs.campaign_lead_id === "string" && enrichArgs.campaign_lead_id
            ? enrichArgs.campaign_lead_id : null;
          delete enrichArgs.campaign_lead_id;
          const enrichPayload = {
            user_token: userToken,
            provider: "enrichment",
            action: enrichActions[name],
            params: enrichArgs,
          };

          try {
            const { data, ok } = await callEdge(EDGE_PROXY_URL, enrichPayload);

            // ── Rueckschreiben, wenn ein Ziel-Lead bekannt ist ──────────────
            // Ohne Ziel bleibt es beim heutigen Verhalten: nur zurueckgeben.
            // "Kein stiller Write ohne Ziel" (Spec §3 T1).
            let schreib = null;
            if (ok && zielLeadId && ENRICH_WRITE_BACK.has(name)) {
              const aktion = enrichActions[name];
              const { updates, confidence, befund } = enrichUpdates(aktion, data);
              // ⚠️ DREI AUSGAENGE, NICHT ZWEI. "nichts Brauchbares" und "nur
              // generische Postfaecher" sehen beide nach einem leeren `updates`
              // aus, sind aber Verschiedenes: im zweiten Fall HAT der Provider
              // geliefert, es war nur kein Kontakt. Der Fall bekommt deshalb
              // Metadaten (nachvollziehbar, und die Adressen sind fuer den
              // Telefon-Pfad etwas wert) — aber kein Kontaktfeld, damit der
              // Lead reveal-faehig bleibt.
              const nurMetadaten = Object.keys(updates).length === 0 && !!befund;
              if (Object.keys(updates).length === 0 && !nurMetadaten) {
                // Kein Write — und vor allem keine nackten Metadaten. Sonst
                // truege der Lead `enriched_at`, ohne angereichert zu sein.
                schreib = { persisted: false, reason: "no_usable_fields" };
              } else {
                // ⚠️ `provider ?? routed_to`: nur enrich_company/enrich_person
                // reichen ein `provider`-Feld durch; find_contacts und
                // find_email setzen ausschliesslich `routed_to`. Wer hier nur
                // `provider` liest, schreibt in genau diesen beiden Faellen
                // undefined — also die still leere Spalte, gegen die die Spec
                // geschrieben ist.
                Object.assign(updates, baueMeta({
                  provider: String(data?.provider ?? data?.routed_to ?? "unknown"),
                  method: aktion,
                  confidence,
                  raw: {
                    routed_to: data?.routed_to ?? null,
                    routing_reason: data?.routing_reason ?? null,
                    company_domain: data?.company?.domain ?? data?.result?.company?.domain ?? null,
                  },
                }));
                if (befund) {
                  // ⚠️ `kandidaten_anzahl` UND NICHT `kandidaten`. Der Name
                  // `kandidaten` ist in `enrichment_data` bereits vergeben: die
                  // Ueberschreib-Politik in n8n-embed legt dort die
                  // zurueckgehaltenen Werte als OBJEKT ab. Die Spec nannte das
                  // Zahlfeld urspruenglich ebenso; in #54 stand die Kollision
                  // als Befund im Code, entschieden ist sie hier — ein Name fuer
                  // zwei Dinge ist die Verwechslung, die man erst bemerkt, wenn
                  // sie eingetreten ist.
                  //
                  // Praktisch treffen sich beide heute nicht: wo kein
                  // Kontaktfeld geschrieben wird, haelt die Politik nichts
                  // zurueck. "Heute nicht" ist aber kein Zustand, auf den man
                  // einen Namen stellt.
                  updates.enrichment_data = {
                    ...updates.enrichment_data,
                    ergebnis: befund.ergebnis,
                    generische: befund.generische,
                    kandidaten_anzahl: befund.kandidaten_anzahl,
                  };
                }
                try {
                  const { data: wData, ok: wOk } = await callEdge(EDGE_EMBED_URL, {
                    action: "update_campaign_lead",
                    user_token: userToken,
                    // ⚠️ campaign_leads.id, NICHT leads.id — update_campaign_lead
                    // loest ueber die Mitgliedschaftszeile auf. Eine leads.id
                    // trifft dort nichts und endet in lead_not_found.
                    lead_id: zielLeadId,
                    updates,
                    // Die Ueberschreib-Politik aus Spec §4: Kontaktfelder nur
                    // fuellen, wenn leer; die drei Metadaten-Spalten immer.
                    // Ohne `mode` verhaelt sich die Action wie bisher.
                    mode: "enrichment",
                  });
                  schreib = wOk
                    ? {
                        persisted: true,
                        // `contact` sagt, ob ein KONTAKT entstanden ist — ein
                        // geschriebener Datensatz ohne Kontakt ist kein
                        // Misserfolg, aber auch kein Kontakt.
                        ...(aktion === "find_contacts" ? { contact: !befund } : {}),
                        ...(befund ? { reason: befund.ergebnis } : {}),
                        campaign_lead_id: zielLeadId,
                        fields: Object.keys(updates),
                      }
                    : { persisted: false, campaign_lead_id: zielLeadId, error: (wData && wData.error) || "write_failed" };
                } catch (we) {
                  console.error("enrichment write-back error:", we);
                  schreib = { persisted: false, campaign_lead_id: zielLeadId, error: "network_error" };
                }
              }
            }

            // Das Provider-Ergebnis bleibt, wie es war; der Write kommt daneben.
            const nutzlast = (schreib && data && typeof data === "object" && !Array.isArray(data))
              ? { ...data, enrichment_write: schreib }
              : data;
            // ⚠️ EIN GESCHEITERTER WRITE IST EIN FEHLER. Wer eine
            // campaign_lead_id mitgibt, will speichern; isError:false waere hier
            // der stille Erfolg, gegen den dieses Repo sonst ueberall anschreibt.
            // Ein "nichts Brauchbares gefunden" ist dagegen kein Fehler — es
            // steht als reason im Ergebnis.
            const schreibFehler = !!(schreib && schreib.persisted === false && schreib.error);
            return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(nutzlast) }], isError: !ok || schreibFehler } });
          } catch (e) {
            return json({ jsonrpc: "2.0", id, error: { code: -32000, message: "Enrichment error: " + e.message } });
          }
        }

        // ── Email Compose (Phase A: Gmail; Phase B: + Microsoft 365) ──
        // Uses MCP_TO_EDGE_SECRET, not N8N_AUTH_TOKEN. Payload mirrors Edge Function
        // §6.1 contract: { user_token, mode, provider, to, subject, body_html, ... }.
        if (name === "email_compose") {
          // Minimal validation — Edge Function does the authoritative check
          if (!args.mode || !args.to || !args.subject) {
            return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Missing required field: mode, to, and subject are all required." }], isError: true } });
          }
          if (!args.body_html && !args.body_text) {
            return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Missing body: provide at least one of body_html or body_text." }], isError: true } });
          }

          const body = {
            user_token: userToken,
            mode: args.mode,
            provider: args.provider || "auto",
            to: args.to,
            subject: args.subject,
          };
          if (args.body_html) body.body_html = args.body_html;
          if (args.body_text) body.body_text = args.body_text;
          if (args.from) body.from = args.from;
          if (args.thread_id) body.thread_id = args.thread_id;
          if (args.in_reply_to) body.in_reply_to = args.in_reply_to;
          if (args.crm_deal_id) body.crm_deal_id = args.crm_deal_id;

          try {
            const res = await fetch(EDGE_EMAIL_COMPOSE_URL, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${env.MCP_TO_EDGE_SECRET}`,
              },
              body: JSON.stringify(body),
            });
            const data = await res.json();

            if (!res.ok) {
              const errCode = data?.error?.code || res.statusText;
              const errMsg = data?.error?.message || "Unknown error";

              // Special handling: scope_insufficient → user-facing reauth hint
              if (errCode === "scope_insufficient") {
                return json({
                  jsonrpc: "2.0",
                  id,
                  result: {
                    content: [{
                      type: "text",
                      text: "Draft mode requires additional Gmail permissions. Please reconnect your Gmail account: " + (data?.error?.reauth_url || "https://app.growthkit.tools/settings/integrations"),
                    }],
                    isError: true,
                  },
                });
              }

              return json({
                jsonrpc: "2.0",
                id,
                result: {
                  content: [{ type: "text", text: `Email compose failed (${errCode}): ${errMsg}` }],
                  isError: true,
                },
              });
            }

            // Success — format response based on mode
            let text;
            if (data.status === "drafted") {
              text = `Draft created.\nOpen in Gmail: ${data.draft_url}\nDraft ID: ${data.draft_id}\nProvider: ${data.provider}`;
            } else if (data.status === "sent") {
              text = `Email sent.\nMessage ID: ${data.message_id || "—"}\nTracking ID: ${data.tracking_id || "—"}\nProvider: ${data.provider}\nTo: ${args.to}`;
            } else {
              // Fallback — unexpected response shape
              text = JSON.stringify(data);
            }

            return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
          } catch (e) {
            return json({ jsonrpc: "2.0", id, error: { code: -32000, message: "Email compose error: " + e.message } });
          }
        }

        // ── Lead Scoring (Phase 1b) — dedicated dispatch: payload shape differs
        //    from crmActions/enrichActions/toolConfig (no `provider`/`action`
        //    wrapper; Edge Function consumes flat body).
        // \u2500\u2500 Qualifizierungskette \u2500 eigener Dispatch, gleiche Form wie das
        //    Scoring-Paar: flacher Body, kein provider/action-Wrapper. Die Function
        //    unterscheidet die beiden Tools ueber `action`, nicht ueber die URL.
        if (name === "pipelineStatus" || name === "pipelineRun") {
          // ⚠️ REIHENFOLGE IST DIE ROLLENGRENZE. `action` und `user_token` stehen
          // NACH dem Spread, nicht davor. Andersherum entscheidet der Aufrufer:
          // args wird nirgends gegen inputSchema validiert (dieser Worker kennt
          // keine Schema-Validierung), also haette `pipelineStatus` mit
          // {action:"run", stage:"reveal"} eine Stage gefahren — mit einem
          // view-Token, an der Rollen-Map vorbei und ungemetert, weil
          // pipelineStatus in READ_ONLY_TOOLS steht. tests/pipeline-tools.sh
          // faehrt genau diesen Aufruf.
          const payload = { ...args, user_token: userToken, action: name === "pipelineRun" ? "run" : "status" };
          try {
            const { data, ok } = await callEdge(EDGE_CAMPAIGN_PIPELINE_URL, payload);
            return json({
              jsonrpc: "2.0",
              id,
              result: { content: [{ type: "text", text: JSON.stringify(data) }], isError: !ok },
            });
          } catch (e) {
            return json({ jsonrpc: "2.0", id, error: { code: -32000, message: "Pipeline error: " + e.message } });
          }
        }

        if (name === "scoreLeads" || name === "getTopLeads") {
          const url = name === "scoreLeads" ? EDGE_SCORE_LEADS_URL : EDGE_GET_TOP_LEADS_URL;
          const payload = { user_token: userToken, ...args };
          // Ghost-lead default for getTopLeads — override-safe: user can pass
          // filters:{min_completeness:0} to include data-sparse matches.
          if (name === "getTopLeads") {
            payload.filters = payload.filters || {};
            if (payload.filters.min_completeness === undefined) {
              payload.filters.min_completeness = 0.5;
            }
          }
          try {
            const { data, ok } = await callEdge(url, payload);
            return json({
              jsonrpc: "2.0",
              id,
              result: {
                content: [{ type: "text", text: JSON.stringify(data) }],
                isError: !ok,
              },
            });
          } catch (e) {
            return json({
              jsonrpc: "2.0",
              id,
              error: { code: -32000, message: "Lead scoring error: " + e.message },
            });
          }
        }

        // ── Weekly Reports (SEO / AEO) — dedicated dispatch, and deliberately NOT
        //    through callEdge().
        //
        //    callEdge() attaches `Authorization: Bearer ${env.N8N_AUTH_TOKEN}` to every
        //    request — that is how the memory tools (n8n-embed / n8n-search) and the
        //    lead-scoring pair authenticate. get-seo-history / get-aeo-history do NOT
        //    work that way: both are verify_jwt=false and their source states
        //    "NO N8N_AUTH_TOKEN path — that is cron-only". They authenticate solely on
        //    `user_token` in the body.
        //
        //    Sending the bearer anyway would be inert, but it would wire a second,
        //    ineffective auth mechanism onto a body-token endpoint — the kind of drift
        //    that later reads as "this path needs the n8n secret" and binds a secret
        //    rotation to a call that never used it. So: plain fetch, Content-Type only.
        if (name === "getSeoReport" || name === "getAeoReport") {
          const url = name === "getSeoReport" ? EDGE_SEO_HISTORY_URL : EDGE_AEO_HISTORY_URL;
          // Only forward what the caller actually set — the Edge Function applies its own
          // defaults (weeks → 12) and treats an absent `domain` as "all domains".
          const payload = { user_token: userToken };
          if (typeof args.domain === "string" && args.domain) payload.domain = args.domain;
          if (args.weeks !== undefined) payload.weeks = args.weeks;
          try {
            const res = await fetch(url, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            });
            const data = await res.json();
            // Backend errors (401 invalid_token, 400 missing token, 500) surface as MCP
            // errors rather than being swallowed into an empty result. An empty
            // `domains` ({}) is NOT an error — it means this workspace has no reports
            // yet — and passes through as a normal result.
            if (!res.ok) {
              return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Report backend error (" + res.status + "): " + JSON.stringify(data) }], isError: true } });
            }
            return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(data) }] } });
          } catch (e) {
            console.error(name + " error:", e);
            return json({ jsonrpc: "2.0", id, error: { code: -32000, message: "Report error: " + e.message } });
          }
        }

        // === show_callable_leads — MCP-Apps lead call card (Part 2) ===
        // Reuses the same token→user_id scoping callout-call authorizes calls by
        // (resolve_user_token === use_api_token both read user_api_tokens.user_id),
        // so a lead shown here is always one this session may call. Direct PostgREST
        // (mirrors the reminders path) lets us filter contact_phone != null and
        // aggregate across campaigns when no campaign_id is given — neither of which
        // the list_campaign_leads edge action supports. Verified columns only.
        //
        // Identity + phone live on `leads` since the 17.07.2026 n:m split
        // (20260717190208_leads_split_2b_drop_legacy_columns) — read them through the
        // lead_id join, exactly like n8n-embed:list_campaign_leads. `!inner` is load-
        // bearing twice: lead_id is a NOT NULL FK so no membership is ever dropped, and
        // only an inner embed lets the `leads.contact_phone` filter restrict the
        // top-level rows.
        if (name === "show_callable_leads") {
          const userId = await resolveUserId(userToken);
          if (!userId) {
            return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Failed: could not resolve user for token." }], isError: true } });
          }
          const limit = Math.min(Math.max(parseInt(args.limit, 10) || 50, 1), 100);
          const cols = "id,call_count,last_call_at,last_call_status,leads!inner(contact_name,contact_role,company_name,contact_phone)";
          // Ordered by the membership's created_at (a campaign_leads column) rather than
          // company_name: PostgREST cannot order the top level by an embedded column, and
          // ordering server-side is what makes `limit` deterministic. The alphabetical
          // sort the card shows is applied to the returned page below.
          let q = `${env.SUPABASE_URL}/rest/v1/campaign_leads?user_id=eq.${userId}&leads.contact_phone=not.is.null&select=${cols}&order=created_at.desc&limit=${limit}`;
          if (args.campaign_id) q += `&campaign_id=eq.${encodeURIComponent(args.campaign_id)}`;
          try {
            const res = await fetch(q, { headers: sbHeaders(env) });
            const rows = await res.json();
            if (!res.ok) {
              return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Failed to load leads: " + JSON.stringify(rows) }], isError: true } });
            }
            // SPEC-score-fit-sichtbar.md §2: score_fit, fit_gate und fit_gate_min
            // stehen auf jeder Handlungsflaeche VOR score. Die Werte liegen in der
            // View campaign_lead_priority (score, score_fit, completeness,
            // fit_gate, fit_gate_min) und kommen in einer ZWEITEN Abfrage — nicht
            // ueber eine View-Erweiterung und nicht ueber einen zweiten Join.
            // Dasselbe Muster faehrt n8n-embed fuer list_campaign_leads
            // (:2016), aus demselben Grund: die View hat andere Konsumenten.
            const ids = (Array.isArray(rows) ? rows : []).map(r => r.id).filter(Boolean);
            const prio = new Map();
            let prioFehler = null;
            if (ids.length > 0) {
              try {
                const pq = `${env.SUPABASE_URL}/rest/v1/campaign_lead_priority`
                  + `?campaign_lead_id=in.(${ids.join(",")})`
                  + `&select=campaign_lead_id,score,score_fit,fit_gate,fit_gate_min`;
                const pres = await fetch(pq, { headers: sbHeaders(env) });
                const prows = await pres.json();
                if (pres.ok && Array.isArray(prows)) {
                  for (const pr of prows) prio.set(pr.campaign_lead_id, pr);
                } else {
                  prioFehler = "priority_unavailable";
                }
              } catch (pe) {
                console.error("callable leads priority error:", pe);
                prioFehler = "priority_unavailable";
              }
            }
            // Flatten the joined identity back to the top level — the card JS and the
            // structuredContent contract both read flat keys (l.contact_name, …).
            const leads = (Array.isArray(rows) ? rows : []).map(r => {
              const lead = r.leads || {};
              const p = prio.get(r.id);
              const gescort = !!p && p.score_fit !== null && p.score_fit !== undefined;
              return {
                campaign_lead_id: r.id,
                contact_name: lead.contact_name,
                contact_role: lead.contact_role,
                company_name: lead.company_name,
                contact_phone: lead.contact_phone,
                // ⚠️ DIE REIHENFOLGE IST DIE AUSSAGE. Ein Modell liest die erste
                // Zahl, die es sieht, gegen die Schwelle, die es kennt. Stuende
                // `score` zuerst, waere die Erlaeuterung in der Beschreibung ein
                // Nachtrag gegen den Augenschein — und der Augenschein gewinnt.
                score_fit: gescort ? p.score_fit : null,
                fit_gate: gescort ? p.fit_gate === true : false,
                fit_gate_min: p ? (p.fit_gate_min ?? null) : null,
                // ⚠️ `grund` STATT EINER STILLEN NULL. "nicht gescort" und
                // "Priorisierung nicht lesbar" sind zwei Befunde; ohne das Feld
                // saehen beide wie `score_fit: null` aus, und ein fehlender
                // Datenweg liesse sich nicht von einem ungescorten Lead
                // unterscheiden.
                ...(gescort ? {} : { grund: prioFehler ? "Priorisierung nicht lesbar" : "nicht gescort" }),
                // Rangfolge innerhalb des Gates, nicht das Gate-Mass.
                score: p ? (p.score ?? null) : null,
                call_count: r.call_count ?? 0,
                last_call_at: r.last_call_at,
                last_call_status: r.last_call_status,
              };
            }).sort((a, b) => (a.company_name || "").localeCompare(b.company_name || ""));
            const scope = args.campaign_id ? " in this campaign" : " across all campaigns";
            const text = leads.length === 0
              ? "No callable leads" + scope + " (leads need a phone number)."
              : (leads.length === 1 ? "1 callable lead" : leads.length + " callable leads") + scope +
                ". Showing the call card — the user clicks ☎ Anrufen to place a call.";
            return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], structuredContent: { leads } } });
          } catch (e) {
            console.error("show_callable_leads error:", e);
            return json({ jsonrpc: "2.0", id, error: { code: -32000, message: "Backend error: " + e.message } });
          }
        }

        // === place_call — APP-PRIVATE (Part 3) ===
        // In tools/list with _meta.ui.visibility:["app"] → the host hides it from the
        // model and proxies the iframe's tools/call here (a human button click).
        // The gk_ session token is pulled from the session (userToken), NEVER from
        // the iframe payload (sandbox security) — the bridge passes campaign_lead_id
        // only. Forwards 1:1 to the unchanged callout-call edge function.
        if (name === "place_call") {
          // Hard role gate: view is system-wide read-only and demo is never allowed
          // to trigger a real phone call. This is the authoritative check (the card's
          // disabled button is only cosmetic). admin/team may call.
          if (userRole === "view" || userRole === "demo") {
            return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Calling is not available for your role." }], structuredContent: { ok: false, error: "read_only_role" }, isError: true } });
          }
          const leadId = args.campaign_lead_id;
          if (typeof leadId !== "string" || !leadId) {
            return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "campaign_lead_id is required" }], structuredContent: { ok: false, error: "invalid_input" }, isError: true } });
          }
          try {
            const res = await fetch(`${env.SUPABASE_URL}/functions/v1/callout-call`, {
              method: "POST",
              headers: sbHeaders(env, { "Content-Type": "application/json" }),
              body: JSON.stringify({ user_token: userToken, campaign_lead_id: leadId }),
            });
            let data = {};
            try { data = await res.json(); } catch { data = {}; }
            if (res.ok && data && data.ok) {
              return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Call initiated (call_log_id " + data.call_log_id + ")." }], structuredContent: { ok: true, call_log_id: data.call_log_id } } });
            }
            const errCode = (data && data.error) || ("http_" + res.status);
            return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Call failed: " + errCode }], structuredContent: { ok: false, error: errCode, status: res.status }, isError: true } });
          } catch (e) {
            console.error("place_call error:", e);
            return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Call error: " + e.message }], structuredContent: { ok: false, error: "network_error" }, isError: true } });
          }
        }

        // === save_call_outcome — APP-PRIVATE (Post-Call, Block 2b) ===
        // Same app-private pattern as place_call: in tools/list with visibility:["app"],
        // invoked only by the lead-call-card iframe's post-call panel. Pulls the gk_
        // session token server-side (NEVER from the iframe) and forwards to the unchanged
        // save-call-outcome edge function. view/demo hard-rejected (second gate).
        if (name === "save_call_outcome") {
          if (userRole === "view" || userRole === "demo") {
            return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Saving call outcomes is not available for your role." }], structuredContent: { ok: false, error: "read_only_role" }, isError: true } });
          }
          const callLogId = args.call_log_id;
          if (typeof callLogId !== "string" || !callLogId) {
            return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "call_log_id is required" }], structuredContent: { ok: false, error: "invalid_input" }, isError: true } });
          }
          // Whitelist the forwarded fields; the gk_ token comes from the session only.
          const payload = { user_token: userToken, call_log_id: callLogId };
          if (typeof args.disposition === "string" && args.disposition) payload.disposition = args.disposition;
          if (typeof args.notes === "string" && args.notes) payload.notes = args.notes;
          if (args.next_action && typeof args.next_action === "object" && args.next_action.remind_at) {
            payload.next_action = { remind_at: args.next_action.remind_at };
            if (typeof args.next_action.title === "string" && args.next_action.title) payload.next_action.title = args.next_action.title;
          }
          try {
            const res = await fetch(`${env.SUPABASE_URL}/functions/v1/save-call-outcome`, {
              method: "POST",
              headers: sbHeaders(env, { "Content-Type": "application/json" }),
              body: JSON.stringify(payload),
            });
            let data = {};
            try { data = await res.json(); } catch { data = {}; }
            if (res.ok && data && data.ok) {
              return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Call outcome saved." }], structuredContent: { ok: true, campaign_lead_id: data.campaign_lead_id, reminder_created: data.reminder_created === true } } });
            }
            const errCode = (data && data.error) || ("http_" + res.status);
            return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Save failed: " + errCode }], structuredContent: { ok: false, error: errCode, status: res.status }, isError: true } });
          } catch (e) {
            console.error("save_call_outcome error:", e);
            return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Save error: " + e.message }], structuredContent: { ok: false, error: "network_error" }, isError: true } });
          }
        }

        // Map tool names to Edge Function actions and URLs
        const toolConfig = {
          // Memory tools → n8n-embed
          embedMemory:    { url: EDGE_EMBED_URL, action: "embed" },
          listMemories:   { url: EDGE_EMBED_URL, action: "list" },
          updateMemory:   { url: EDGE_EMBED_URL, action: "update" },
          deleteMemories:  { url: EDGE_EMBED_URL, action: "delete" },
          clearMemories:   { url: EDGE_EMBED_URL, action: "clear" },
          countMemories:   { url: EDGE_EMBED_URL, action: "count" },
          // Search → n8n-search
          searchMemory:    { url: EDGE_SEARCH_URL, action: "search" },
          // Document tools → n8n-embed
          uploadDocument:  { url: EDGE_EMBED_URL, action: "upload_document" },
          listDocuments:   { url: EDGE_EMBED_URL, action: "list_documents" },
          getDocument:     { url: EDGE_EMBED_URL, action: "get_document" },
          deleteDocument:  { url: EDGE_EMBED_URL, action: "delete_document" },
          // Versioning
          getHistory:         { url: EDGE_EMBED_URL, action: "get_history" },
          restoreVersion:     { url: EDGE_EMBED_URL, action: "restore_version" },
          listDeleted:        { url: EDGE_EMBED_URL, action: "list_deleted" },
          // Team & Notifications
          listTeam:           { url: EDGE_EMBED_URL, action: "list_team" },
          sendNotification:   { url: EDGE_EMBED_URL, action: "send_notification" },
          checkNotifications: { url: EDGE_EMBED_URL, action: "check_notifications" },
          // Campaign tools → n8n-embed
          createCampaign:        { url: EDGE_EMBED_URL, action: "create_campaign" },
          listCampaigns:         { url: EDGE_EMBED_URL, action: "list_campaigns" },
          getCampaign:           { url: EDGE_EMBED_URL, action: "get_campaign" },
          updateCampaign:        { url: EDGE_EMBED_URL, action: "update_campaign" },
          listCampaignLeads:     { url: EDGE_EMBED_URL, action: "list_campaign_leads" },
          getCampaignLead:       { url: EDGE_EMBED_URL, action: "get_campaign_lead" },
          listLeadSignals:       { url: EDGE_EMBED_URL, action: "list_lead_signals" },
          updateLeadSignal:      { url: EDGE_EMBED_URL, action: "update_lead_signal" },
          deleteLeadSignal:      { url: EDGE_EMBED_URL, action: "delete_lead_signal" },
          getCampaignLeadFields: { url: EDGE_EMBED_URL, action: "get_campaign_lead_fields" },
          updateCampaignLead:    { url: EDGE_EMBED_URL, action: "update_campaign_lead" },
          // Working Memory tools → n8n-embed (clear / list_active not exposed)
          setWorkingMemory:      { url: EDGE_EMBED_URL, action: "working_memory_set" },
          getWorkingMemory:      { url: EDGE_EMBED_URL, action: "working_memory_get" },
        };

        const config = toolConfig[name];
        if (!config) {
          return json({ jsonrpc: "2.0", id, error: { code: -32601, message: "Unknown tool: " + name } });
        }

        // Build payload for Edge Function
        const payload = { user_token: userToken, action: config.action };

        if (name === "embedMemory") {
          // Defensive guard against the historical metadata mis-serialization signature:
          // a <metadata> tag, or a bare {"chapter":"..."} JSON fragment appended to the END
          // of the content instead of being passed in the metadata field. Such writes used
          // to silently fall back to the "general" chapter; now they fail loudly.
          const hasTrailingMetadataArtifact = (text) => {
            if (typeof text !== "string" || !text) return false;
            const tail = text.trimEnd();
            // (a) literal <metadata> tag — never part of legitimate memory content
            if (/<metadata\b/i.test(tail)) return true;
            // (b) bare {"chapter": "..."} JSON object at the very end of the content
            if (/\{\s*"chapter"\s*:\s*"[^"]*"[^{}]*\}\s*$/.test(tail)) return true;
            return false;
          };
          if (args.items && Array.isArray(args.items)) {
            const badIdx = args.items.findIndex(it => hasTrailingMetadataArtifact(it && it.content));
            if (badIdx !== -1) {
              return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `Rejected: items[${badIdx}].content ends with an embedded <metadata>/{"chapter":...} fragment. The chapter must be passed in the metadata field, not serialized into the content. Fix the content and retry.` }], isError: true } });
            }
          } else if (hasTrailingMetadataArtifact(args.content)) {
            return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `Rejected: content ends with an embedded <metadata>/{"chapter":...} fragment. The chapter must be passed in the metadata field, not serialized into the content. Fix the content and retry.` }], isError: true } });
          }

          if (args.metadata && !args.metadata.chapter) args.metadata.chapter = "general";
          if (!args.metadata && args.content) args.metadata = { chapter: "general" };
          if (args.items && Array.isArray(args.items)) {
            args.items = args.items.map(item => ({ ...item, metadata: { chapter: "general", ...(item.metadata || {}) } }));
            payload.items = args.items;
          } else {
            payload.content = args.content;
            payload.metadata = args.metadata;
          }
        } else if (name === "searchMemory") {
          payload.query = args.query;
          payload.match_threshold = args.match_threshold || 0.5;
          payload.match_count = args.limit || 10;
          if (args.metadata_filter) payload.metadata_filter = args.metadata_filter;
        } else if (name === "listMemories") {
          payload.limit = args.limit || 50;
          payload.offset = args.offset || 0;
          if (args.metadata_filter) payload.metadata_filter = args.metadata_filter;
        } else if (name === "updateMemory") {
          payload.embedding_id = args.embedding_id;
          if (args.new_content) payload.new_content = args.new_content;
          if (args.new_metadata) payload.new_metadata = args.new_metadata;
          payload.change_reason = args.change_reason || "Updated via MCP";
        } else if (name === "deleteMemories") {
          payload.embedding_ids = args.embedding_ids;
          payload.change_reason = args.change_reason || "Deleted via MCP";
        } else if (name === "countMemories") {
          if (args.metadata_filter) payload.metadata_filter = args.metadata_filter;
        } else if (name === "uploadDocument") {
          payload.file_base64 = args.file_base64;
          payload.filename = args.filename;
          payload.mime_type = args.mime_type;
          payload.category = args.category || "uploads";
          payload.title = args.title || null;
          payload.description = args.description || null;
          payload.chapter = args.chapter || "general";
          payload.extract_insights = args.extract_insights || false;
        } else if (name === "listDocuments") {
          if (args.category) payload.category = args.category;
          if (args.chapter) payload.chapter = args.chapter;
          if (args.limit) payload.limit = args.limit;
          if (args.offset) payload.offset = args.offset;
        } else if (name === "getDocument") {
          payload.document_id = args.document_id;
        } else if (name === "deleteDocument") {
          payload.document_id = args.document_id;
        }
        // Versioning payloads
        else if (name === "getHistory") {
          payload.embedding_id = args.embedding_id;
        } else if (name === "restoreVersion") {
          payload.version_id = args.version_id;
        } else if (name === "listDeleted") {
          if (args.limit) payload.limit = args.limit;
        }
        // Team & Notification payloads
        else if (name === "listTeam") {
          // No extra params
        } else if (name === "sendNotification") {
          payload.message = args.message;
          if (args.to_prefix) payload.to_prefix = args.to_prefix;
          if (args.context) payload.context = args.context;
          if (args.broadcast) payload.broadcast = args.broadcast;
        } else if (name === "checkNotifications") {
          // No extra params
        } else if (name === "clearMemories") {
          payload.change_reason = args.change_reason || "Cleared all memories via MCP";
          payload.confirm_clear = true;
        }
        // Campaign payloads
        else if (name === "createCampaign") {
          // Forward all known fields; n8n-embed validates required fields
          const fields = ["name", "description", "product_snapshot", "icp_snapshot",
                          "persona_snapshot", "offer", "pain_hypothesis", "messaging_angle",
                          "channels", "start_date", "end_date", "success_metric",
                          "briefing_source", "source_document_id", "notes"];
          for (const f of fields) if (args[f] !== undefined) payload[f] = args[f];
        } else if (name === "listCampaigns") {
          if (args.status) payload.status = args.status;
          if (args.limit) payload.limit = args.limit;
        } else if (name === "getCampaign") {
          payload.campaign_id = args.campaign_id;
        } else if (name === "updateCampaign") {
          if (args.scoring !== undefined) payload.scoring = args.scoring;
          payload.campaign_id = args.campaign_id;
          // ⚠️ ZWEITER FILTER. Die Allowlist oben laesst den Schluessel nur bis
          // hierher; gebaut wird der Payload aus DIESER Liste. Ein Feld, das
          // nur an einer der beiden Stellen steht, liefert einen erfolgreichen
          // Aufruf, der nichts tut.
          const fields = ["name", "description", "offer", "pain_hypothesis", "messaging_angle",
                          "channels", "start_date", "end_date", "success_metric", "status",
                          "icp_snapshot", "persona_snapshot", "product_snapshot", "notes",
                          "fit_gate_min_score"];
          for (const f of fields) if (args[f] !== undefined) payload[f] = args[f];
        } else if (name === "listCampaignLeads") {
          payload.campaign_id = args.campaign_id;
          if (args.lifecycle_stage) payload.lifecycle_stage = args.lifecycle_stage;
          if (args.enrichment_status) payload.enrichment_status = args.enrichment_status;
          if (args.limit) payload.limit = args.limit;
          // Kein Default hier. n8n-embed liest `body.fields ?? 'compact'`; ein
          // zweiter Default an dieser Stelle waere die naechste Stelle, die
          // driftet.
          if (args.fields) payload.fields = args.fields;
        } else if (name === "getCampaignLead") {
          // Das Tool sagt campaign_lead_id, das Backend lead_id — gemeint ist
          // beide Male campaign_leads.id. Der Name im Tool ist der aus
          // ZIEL_LEAD_BESCHREIBUNG: `lead_id` heisst im Katalog sonst leads.id
          // (pipelineStatus top_10, listLeadSignals), und genau diese
          // Verwechslung endet in lead_not_found.
          payload.lead_id = args.campaign_lead_id;
        } else if (name === "getCampaignLeadFields") {
          payload.campaign_id = args.campaign_id;
        } else if (name === "listLeadSignals") {
          if (args.lead_id) payload.lead_id = args.lead_id;
          if (args.campaign_lead_id) payload.campaign_lead_id = args.campaign_lead_id;
          if (args.campaign_id) payload.campaign_id = args.campaign_id;
          if (args.lang) payload.lang = args.lang;
          if (args.active_only !== undefined) payload.active_only = args.active_only;
          if (args.limit) payload.limit = args.limit;
        } else if (name === "updateLeadSignal") {
          // ⚠️ OHNE DIESEN ZWEIG KAEME NUR {user_token, action} AN. Ein Eintrag
          // in toolConfig allein reicht nicht: der Payload wird pro Tool aus
          // einer Whitelist gebaut, und ein Tool ohne Zweig schickt keine
          // Argumente — n8n-embed antwortete dann "signal_id (valid UUID) is
          // required". `updates` geht unveraendert durch; welche Felder
          // schreibbar sind, entscheidet n8n-embed und meldet den Rest in
          // `ignored_fields`. Eine zweite Feldliste hier waere die naechste,
          // die driftet.
          payload.signal_id = args.signal_id;
          payload.updates = args.updates;
        } else if (name === "deleteLeadSignal") {
          payload.signal_id = args.signal_id;
        }
        else if (name === "updateCampaignLead") {
          payload.lead_id = args.lead_id;
          payload.updates = args.updates;
        }
        // Working Memory payloads
        else if (name === "setWorkingMemory") {
          payload.session_id = args.session_id;
          payload.kind = args.kind;
          payload.key = args.key;
          payload.state = args.state;
          payload.ttl_turns = args.ttl_turns ?? null;
          payload.status = args.status ?? "active";
        } else if (name === "getWorkingMemory") {
          payload.session_id = args.session_id;
          payload.kind = args.kind;
          payload.key = args.key;
        }

        console.log("EDGE DIRECT ->", config.action, name);

        try {
          const { data, ok } = await callEdge(config.url, payload);
          const result = { content: [{ type: "text", text: JSON.stringify(data) }], isError: !ok };
          if (ok && name === "countMemories") {
            const sc = { count: Number(data?.count ?? 0) };
            const ch = args.metadata_filter && args.metadata_filter.chapter;
            if (ch) sc.chapter = ch;
            result.structuredContent = sc;
          }
          return json({ jsonrpc: "2.0", id, result });
        } catch (e) {
          console.error("Edge function error:", e);
          return json({ jsonrpc: "2.0", id, error: { code: -32000, message: "Backend error: " + e.message } });
        }
      }

      // =========================================================
      // RESOURCES — Company Context (loaded automatically by MCP clients)
      // =========================================================
      if (method === "resources/list") {
        return json({ jsonrpc: "2.0", id, result: { resources: [
          {
            uri: "growthkit://company/icp",
            name: "Ideal Customer Profile",
            description: "Current ICP definition, buyer personas, target segments, and firmographic criteria.",
            mimeType: "text/plain",
          },
          {
            uri: "growthkit://company/brand-voice",
            name: "Brand Voice & Messaging",
            description: "Brand voice guidelines, tone of voice, CEO messaging strategy, and key messages.",
            mimeType: "text/plain",
          },
          {
            uri: "growthkit://company/positioning",
            name: "Positioning & Strategy",
            description: "Current market positioning, pricing tiers, go-to-market strategy, and competitive differentiation.",
            mimeType: "text/plain",
          },
          {
            uri: "growthkit://company/signals",
            name: "Intent Signals",
            description: "Recent intent signals, lead engagement data, and buying behavior indicators.",
            mimeType: "text/plain",
          },
          {
            uri: "growthkit://company/analytics",
            name: "Sales Analytics & KPIs",
            description: "Current sales KPIs, win rate, pipeline coverage, deal size benchmarks, and performance trends.",
            mimeType: "text/plain",
          },
          {
            uri: "growthkit://system/chapters",
            name: "Memory Chapter Overview",
            description: "Overview of all memory chapters with content counts — shows what knowledge is stored.",
            mimeType: "text/plain",
          },
        ] } });
      }

      if (method === "resources/read") {
        const uri = params?.uri;
        if (!uri) {
          return json({ jsonrpc: "2.0", id, error: { code: -32602, message: "uri parameter is required" } });
        }

        try {
          let content = "";

          if (uri === "growthkit://company/icp") {
            const { data } = await callEdge(EDGE_SEARCH_URL, {
              query: "ideal customer profile buyer persona target audience segment",
              user_token: userToken,
              match_threshold: 0.25,
              match_count: 5,
              metadata_filter: { chapter: "icp" },
              rerank: true,
              rerank_top_k: 3,
            });
            content = formatResourceContent("Ideal Customer Profile", data);
          }

          else if (uri === "growthkit://company/brand-voice") {
            const { data } = await callEdge(EDGE_SEARCH_URL, {
              query: "brand voice tone messaging guidelines key messages",
              user_token: userToken,
              match_threshold: 0.25,
              match_count: 5,
              metadata_filter: { chapter: "brand" },
              rerank: true,
              rerank_top_k: 3,
            });
            content = formatResourceContent("Brand Voice & Messaging", data);
          }

          else if (uri === "growthkit://company/positioning") {
            const { data } = await callEdge(EDGE_SEARCH_URL, {
              query: "positioning pricing go-to-market differentiation strategy",
              user_token: userToken,
              match_threshold: 0.25,
              match_count: 8,
              metadata_filter: { chapter: "strategy" },
              rerank: true,
              rerank_top_k: 3,
            });
            content = formatResourceContent("Positioning & Strategy", data);
          }

          else if (uri === "growthkit://company/signals") {
            const { data } = await callEdge(EDGE_SEARCH_URL, {
              query: "intent signals engagement pricing page demo request buying behavior",
              user_token: userToken,
              match_threshold: 0.25,
              match_count: 8,
              metadata_filter: { chapter: "signals" },
              rerank: true,
              rerank_top_k: 5,
            });
            content = formatResourceContent("Intent Signals & Engagement", data);
          }

          else if (uri === "growthkit://company/analytics") {
            const { data } = await callEdge(EDGE_SEARCH_URL, {
              query: "sales KPIs win rate pipeline coverage deal size forecast benchmarks",
              user_token: userToken,
              match_threshold: 0.25,
              match_count: 8,
              metadata_filter: { chapter: "analytics" },
              rerank: true,
              rerank_top_k: 5,
            });
            content = formatResourceContent("Sales Analytics & KPIs", data);
          }

          else if (uri === "growthkit://system/chapters") {
            const { data } = await callEdge(EDGE_EMBED_URL, {
              action: "overview",
              user_token: userToken,
            });
            content = formatChapterOverview(data);
          }

          // MCP-Apps UI resource (Part 1, SEP-1865). Served with the MCP-Apps
          // profile mimeType text/html;profile=mcp-app so the host renders it in the
          // sandboxed iframe. Deliberately NOT advertised in resources/list — the host
          // resolves it from the show_callable_leads tool's _meta.ui.resourceUri, and
          // keeping it unlisted reduces the chance the model enumerates/reads the card
          // template itself. Static template: the lead data is pushed in by the host as
          // the ui/notifications/tool-result notification (params.structuredContent).
          else if (uri === "ui://growthkit/lead-call-card") {
            // Inject the session role so the card can disable the ☎ button for
            // read-only (view) / demo sessions (cosmetic; place_call also hard-gates
            // server-side). userRole is a fixed enum (admin|team|view|demo) — safe.
            const cardHtml = LEAD_CALL_CARD_HTML.replace("__GK_ROLE__", userRole);
            return json({ jsonrpc: "2.0", id, result: { contents: [{ uri, mimeType: "text/html;profile=mcp-app", text: cardHtml }] } });
          }

          else {
            return json({ jsonrpc: "2.0", id, error: { code: -32602, message: "Unknown resource URI: " + uri } });
          }

          return json({ jsonrpc: "2.0", id, result: { contents: [{ uri, mimeType: "text/plain", text: content }] } });

        } catch (err) {
          console.error("Resource read error:", err);
          return json({ jsonrpc: "2.0", id, error: { code: -32603, message: "Failed to read resource" } });
        }
      }

      return json({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
    }

    // =========================================================
    // OAuth Discovery
    // =========================================================
    if (url.pathname === "/.well-known/oauth-authorization-server" || url.pathname === "/.well-known/openid-configuration") {
      return json({
        issuer: BASE_URL,
        authorization_endpoint: BASE_URL + "/authorize",
        token_endpoint: BASE_URL + "/token",
        registration_endpoint: BASE_URL + "/register",
        response_types_supported: ["code"],
        response_modes_supported: ["query"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        scopes_supported: ["mcp:read", "mcp:write"],
        token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
        service_documentation: "https://modelcontextprotocol.io",
        authorization_response_iss_parameter_supported: true,
      });
    }

    if (url.pathname === "/.well-known/oauth-protected-resource") {
      return json({
        resource: BASE_URL,
        authorization_servers: [BASE_URL],
        bearer_methods_supported: ["header"],
        scopes_supported: ["mcp:read", "mcp:write"],
      });
    }

    // =========================================================
    // Dynamic Client Registration
    // =========================================================
    if (request.method === "POST" && url.pathname === "/register") {
      // Der Endpunkt bleibt offen (MCP-Standard: Clients registrieren sich
      // selbst). Geprueft wird, dass die Metadaten plausibel sind — bei einem
      // Verstoss 400 OHNE Insert und ohne Eintrag ins Rate-Limit.
      let body;
      try { body = await request.json(); } catch { return json({ error: "invalid_client_metadata", error_description: "Body must be JSON." }, 400); }
      if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "invalid_client_metadata" }, 400);
      const { redirect_uris, grant_types, response_types, scope, token_endpoint_auth_method } = body;
      const uriFehler = pruefeRedirectUris(redirect_uris);
      if (uriFehler) return json({ error: "invalid_redirect_uri", error_description: uriFehler }, 400);
      if (token_endpoint_auth_method !== undefined && !["none", "client_secret_post", "client_secret_basic"].includes(token_endpoint_auth_method)) {
        return json({ error: "invalid_client_metadata", error_description: "Unsupported token_endpoint_auth_method." }, 400);
      }
      if (!(await registrierungErlaubt(env, request))) return json({ error: "too_many_requests" }, 429);
      const client_name = bereinigeClientName(body.client_name);
      const client_id = crypto.randomUUID();
      const client_secret = token_endpoint_auth_method === "none" ? undefined : crypto.randomUUID();
      const clientData = {
        client_id, client_secret: client_secret || null,
        redirect_uris: redirect_uris || [], grant_types: grant_types || ["authorization_code"],
        response_types: response_types || ["code"], scope: scope || "mcp:read mcp:write",
        token_endpoint_auth_method: token_endpoint_auth_method || "client_secret_basic",
        client_name: client_name || "MCP Client",
      };
      const insertResponse = await fetch(`${env.SUPABASE_URL}/rest/v1/oauth_clients`, {
        method: "POST",
        headers: sbHeaders(env, { "Content-Type": "application/json", Prefer: "return=minimal" }),
        body: JSON.stringify(clientData),
      });
      if (!insertResponse.ok) { return json({ error: "server_error" }, 500); }
      return json({ client_id, client_secret, client_id_issued_at: Math.floor(Date.now() / 1000), grant_types: clientData.grant_types, redirect_uris: clientData.redirect_uris, response_types: clientData.response_types, scope: clientData.scope, token_endpoint_auth_method: clientData.token_endpoint_auth_method, client_name: clientData.client_name }, 201);
    }

    // =========================================================
    // OAuth Authorize GET
    // =========================================================
    if (request.method === "GET" && url.pathname === "/authorize") {
      const params = Object.fromEntries(url.searchParams.entries());
      const pruefung = await pruefeAuthorize(env, params);
      if (!pruefung.client) {
        logAuthorizeAbgelehnt(pruefung, params);
        return errorPage(pruefung.status, pruefung.code, pruefung.msg);
      }
      const mcpClient = detectMcpClient(url.searchParams.get("redirect_uri"));
      const clientLabel = MCP_CLIENT_LABELS[mcpClient] || "your AI client";
      const lang = (request.headers.get("accept-language") || "").toLowerCase().startsWith("de") ? "de" : "en";
      const pricingUrl = `https://growthkit.tools/${lang}/pricing?utm_source=${encodeURIComponent(mcpClient)}&utm_medium=mcp_oauth&utm_campaign=authorize_screen`;
      console.log(`[authorize] client=${mcpClient} lang=${lang} redirect_uri=${url.searchParams.get("redirect_uri") || ""}`);
      // Wohin weitergeleitet wird, steht als eigene Zeile. client_name waehlt
      // der Client selbst — er erscheint deshalb nur als Selbstauskunft und
      // nie in der Ueberschrift.
      const zielHost = escapeHtml(redirectHost(params.redirect_uri));
      const clientName = escapeHtml(pruefung.client.client_name || "");
      const zielZeile = lang === "de"
        ? `Weiterleitung an: <strong>${zielHost}</strong>${clientName ? `<br>Die Anwendung meldet sich als „${clientName}“.` : ""}`
        : `Redirects to: <strong>${zielHost}</strong>${clientName ? `<br>The application identifies itself as “${clientName}”.` : ""}`;
      return new Response(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Connect to GrowthKit</title><link rel="icon" type="image/svg+xml" href="/favicon.svg"><style>@font-face{font-family:'Inter';font-weight:400;font-display:swap;src:url('https://growthkit.tools/fonts/inter-400-latin.woff2') format('woff2')}@font-face{font-family:'Inter';font-weight:500;font-display:swap;src:url('https://growthkit.tools/fonts/inter-500-latin.woff2') format('woff2')}@font-face{font-family:'Inter';font-weight:600;font-display:swap;src:url('https://growthkit.tools/fonts/inter-600-latin.woff2') format('woff2')}@font-face{font-family:'Montserrat';font-weight:700;font-display:swap;src:url('https://growthkit.tools/fonts/montserrat-700-latin.woff2') format('woff2')}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;font-family:'Inter',system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:hsl(270 40% 97%)}.card{width:100%;max-width:382px;background:#fff;border:1px solid #E6E1ED;border-radius:16px;padding:30px 28px}.brand{display:flex;align-items:center;gap:11px;margin-bottom:18px}.brand img{width:42px;height:42px;border-radius:11px;display:block}.brand span{font-family:'Montserrat',system-ui,sans-serif;font-weight:700;font-size:25px;letter-spacing:-0.02em;color:hsl(270 53% 12%)}.sub{font-size:14px;color:hsl(280 46% 17%);margin:0 0 22px;line-height:1.4}.dest{font-size:13px;color:hsl(280 46% 17%);margin:-12px 0 20px;line-height:1.45;overflow-wrap:anywhere}.lbl{font-size:13px;font-weight:500;color:hsl(280 46% 17%);margin-bottom:7px}input[name=user_token]{width:100%;height:44px;border:1px solid #DED7E8;border-radius:8px;padding:0 13px;font-size:14px;font-family:inherit;color:hsl(270 53% 12%);outline:none;margin-bottom:16px}input[name=user_token]:focus{border-color:hsl(79 100% 50%);box-shadow:0 0 0 3px hsl(79 100% 50% / .25)}button{width:100%;height:46px;border-radius:8px;font-size:15px;cursor:pointer;font-family:'Montserrat',system-ui,sans-serif;font-weight:700}.btn-primary{background:hsl(79 100% 50%);color:hsl(270 53% 12%);border:none;margin-bottom:10px}.btn-demo{background:#fff;color:hsl(280 46% 17%);border:1px solid #DED7E8;font-family:'Inter',sans-serif;font-weight:600}.hint{font-size:12px;color:#8B8398;text-align:center;line-height:1.55;margin:18px 6px 0}.signup{font-size:13px;color:hsl(280 46% 17%);text-align:center;margin:14px 0 0;border-top:1px solid #EFEBF4;padding-top:14px}.signup a{color:hsl(270 53% 12%);font-weight:600;text-decoration:none}#errorMsg{display:none;color:hsl(0 84% 45%);font-size:13px;margin-bottom:10px}</style></head><body><div class="card"><div class="brand"><img src="/favicon.svg" alt="GrowthKit"><span>GrowthKit</span></div><p class="sub">Connect ${escapeHtml(clientLabel)} to GrowthKit MCP</p><p class="dest">${zielZeile}</p><form id="authForm" method="POST" action="/authorize">${ALLOWED_AUTHORIZE_PARAMS.filter((k) => params[k] !== undefined).map((k) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(params[k])}" />`).join("")}<div class="lbl">Your GrowthKit token</div><input id="user_token" name="user_token" placeholder="gk_…" autocomplete="off"><div id="errorMsg">Please enter a valid token (starts with gk_).</div><button type="submit" class="btn-primary">Authorize</button><button type="submit" name="demo" value="1" formnovalidate class="btn-demo">Try the demo (no token)</button></form><p class="hint">Your token identifies your GrowthKit workspace. The demo connects a read-only sample workspace — no signup needed.</p><p class="signup">New to GrowthKit? <a href="${pricingUrl}">See plans &amp; pricing &rarr;</a></p></div><script>document.getElementById("authForm").addEventListener("submit",function(e){if(e.submitter&&e.submitter.name==="demo")return;var t=document.getElementById("user_token").value.trim();if(!t.startsWith("gk_")){e.preventDefault();document.getElementById("errorMsg").style.display="block"}});</script></body></html>`,
        { headers: { "Content-Type": "text/html", ...CORS_HEADERS } }
      );
    }

    // =========================================================
    // OAuth Authorize POST
    // =========================================================
    if (request.method === "POST" && url.pathname === "/authorize") {
      const formData = await request.text();
      const body = Object.fromEntries(new URLSearchParams(formData));
      const { client_id, redirect_uri, state, scope, code_challenge, code_challenge_method, resource, user_token } = body;
      const isDemo = body.demo === "1" || body.demo === 1;

      // Dieselben Pruefungen wie beim GET, noch einmal: die Formularfelder
      // kommen vom Browser und sind Eingaben, nicht die Werte, die der GET
      // geprueft hat.
      const pruefung = await pruefeAuthorize(env, body);
      if (!pruefung.client) {
        logAuthorizeAbgelehnt(pruefung, body);
        return errorPage(pruefung.status, pruefung.code, pruefung.msg);
      }

      // Resolve the effective gk_ token. For the demo path it comes from the
      // server-side secret and is NEVER echoed to the browser.
      let effectiveUserToken;
      if (isDemo) {
        effectiveUserToken = env.DEMO_USER_TOKEN;
        if (!effectiveUserToken) return new Response("<html><body><p>Demo is temporarily unavailable.</p></body></html>", { status: 503, headers: { "Content-Type": "text/html" } });
        } else {
        if (!user_token || !user_token.startsWith("gk_")) {
          const retryUrl = new URL(BASE_URL + "/authorize");
          for (const k of ALLOWED_AUTHORIZE_PARAMS) { if (body[k] !== undefined) retryUrl.searchParams.set(k, body[k]); }
          return new Response(`<html><body><p>Invalid token. <a href="${escapeHtml(retryUrl.toString())}">Try again</a>.</p></body></html>`, { status: 400, headers: { "Content-Type": "text/html" } });
        }
        effectiveUserToken = user_token;
        try {
          const validationResponse = await fetch(EDGE_EMBED_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.N8N_AUTH_TOKEN}` },
            body: JSON.stringify({ action: "validate_token", user_token }),
          });
          if (!validationResponse.ok) return new Response("<html><body><p>Token validation failed.</p></body></html>", { status: 401, headers: { "Content-Type": "text/html" } });
          const validationData = await validationResponse.json();
          if (!validationData.valid) return new Response("<html><body><p>Invalid token.</p></body></html>", { status: 401, headers: { "Content-Type": "text/html" } });
        } catch (e) {
          // Fail-closed: ohne gepruefte Antwort gibt es keinen Code.
          console.error("Token validation error:", e);
          return errorPage(503, "temporarily_unavailable", "The token check is temporarily unavailable. Please try again in a moment.");
        }
      }

      if (scope) {
        const scopes = scope.split(" ");
        if (!scopes.every(s => ["mcp:read", "mcp:write"].includes(s))) return json({ error: "invalid_scope" }, 400);
      }

      // Client/Lang server-side ableiten (POST-Scope hat kein url-Objekt).
      const postClient = detectMcpClient(redirect_uri);
      const postLang = (request.headers.get("accept-language") || "").toLowerCase().startsWith("de") ? "de" : "en";

      const code = crypto.randomUUID();
      await fetch(`${env.SUPABASE_URL}/rest/v1/oauth_codes`, {
        method: "POST",
        headers: sbHeaders(env, { "Content-Type": "application/json", Prefer: "return=minimal" }),
        body: JSON.stringify({ code, client_id, redirect_uri, scope: isDemo ? "mcp:read" : (scope || "mcp:read mcp:write"), code_challenge: code_challenge || null, code_challenge_method: code_challenge_method || null, resource: resource || null, user_token: effectiveUserToken, expires_at: Date.now() + 10 * 60 * 1000, is_demo: isDemo, mcp_client: postClient, lang: postLang }),
      });

      const redirectUrl = new URL(redirect_uri);
      redirectUrl.searchParams.set("code", code);
      if (state) redirectUrl.searchParams.set("state", state);
      redirectUrl.searchParams.set("iss", BASE_URL);
      return Response.redirect(redirectUrl.toString(), 302);
    }

    // =========================================================
    // OAuth Token Endpoint
    // =========================================================
    if (request.method === "POST" && url.pathname === "/token") {
      let body = {};
      const contentType = request.headers.get("content-type") || "";
      if (contentType.includes("application/json")) { body = await request.json(); }
      else if (contentType.includes("application/x-www-form-urlencoded")) { body = Object.fromEntries(new URLSearchParams(await request.text())); }

      let clientIdFromAuth = null;
      const authHeader = request.headers.get("authorization");
      if (authHeader && authHeader.startsWith("Basic ")) {
        try {
          const decoded = atob(authHeader.replace("Basic ", ""));
          const [iid] = decoded.split(":");
          clientIdFromAuth = decodeURIComponent(iid);
        } catch { /* kaputter Basic-Header: clientIdFromAuth bleibt bewusst ungesetzt */ }
      }

      const grant_type = body.grant_type;
      const client_id = clientIdFromAuth || body.client_id;

      if (grant_type === "authorization_code") {
        const code = body.code;
        const code_verifier = body.code_verifier;
        if (!code || !client_id) return json({ error: "invalid_request" }, 400);

        // RPC statt `?code=eq.<wert>`: der Code ist das Einloesegeheimnis des
        // authorization_code-Grants und gehoert nicht in einen Query-String.
        const { data: rows, ok: codeOk } = await callRpc("gk_oauth_code_by_code", { p_code: code });
        if (!codeOk) return json({ error: "server_error" }, 500);
        if (!Array.isArray(rows) || !rows.length) return json({ error: "invalid_grant" }, 400);
        const stored = rows[0];

        // ⚠️ EIN CODE, EIN VERSUCH. Geloescht wird VOR den Pruefungen, nicht
        // danach — auch ein fehlgeschlagener Einloeseversuch verbraucht den
        // Code, sonst liesse er sich mit wechselnden Werten wiederholen.
        // Geloescht wird ueber den nicht-geheimen Handle aus DEMSELBEN Lookup
        // (oauth_codes.id, supabase#124) — nicht ueber den Code selbst.
        await fetch(`${env.SUPABASE_URL}/rest/v1/oauth_codes?id=eq.${stored.id}`, {
          method: "DELETE", headers: sbHeaders(env),
        });

        if (Number(stored.expires_at) < Date.now()) return json({ error: "invalid_grant" }, 400);
        // Der Code ist an den Client gebunden, der ihn angefordert hat, und an
        // dessen redirect_uri. Beide sind Pflicht, nicht "falls mitgeschickt".
        if (stored.client_id !== client_id) return json({ error: "invalid_grant" }, 400);
        if (!body.redirect_uri || stored.redirect_uri !== body.redirect_uri) return json({ error: "invalid_grant" }, 400);
        // PKCE ist Pflicht und nur als S256.
        if (!code_verifier || !stored.code_challenge || stored.code_challenge_method !== "S256") return json({ error: "invalid_grant" }, 400);
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code_verifier));
        const computed = btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        if (computed !== stored.code_challenge) return json({ error: "invalid_grant" }, 400);

        const access_token = crypto.randomUUID();
        const refresh_token = crypto.randomUUID();
        const tokenScope = stored.scope || "mcp:read mcp:write";

        await fetch(`${env.SUPABASE_URL}/rest/v1/oauth_tokens`, {
          method: "POST",
          headers: sbHeaders(env, { "Content-Type": "application/json", Prefer: "return=minimal" }),
          body: JSON.stringify({ access_token, refresh_token, client_id, scope: tokenScope, user_token: stored.user_token, expires_at: Date.now() + 3600 * 1000, refresh_expires_at: Date.now() + 14 * 24 * 3600 * 1000, is_demo: stored.is_demo === true, mcp_client: stored.mcp_client || null, lang: stored.lang || null }),
        });

        return json({ access_token, token_type: "Bearer", expires_in: 3600, refresh_token, scope: tokenScope });
      }

      if (grant_type === "refresh_token") {
        const refresh_token = body.refresh_token;
        if (!refresh_token) return json({ error: "invalid_request" }, 400);

        // RPC statt `?refresh_token=eq.<wert>`. Dieselbe Form wie beim
        // Access-Token-Lookup; die Zeile traegt die id, ueber die der PATCH
        // darunter filtert.
        const { data: tokenRows, ok: refreshOk } = await callRpc("gk_oauth_token_by_refresh", { p_refresh_token: refresh_token });
        if (!refreshOk) return json({ error: "server_error" }, 500);
        if (!Array.isArray(tokenRows) || !tokenRows.length) return json({ error: "invalid_grant" }, 400);
        const storedToken = tokenRows[0];
        if (Number(storedToken.refresh_expires_at) < Date.now()) return json({ error: "invalid_grant" }, 400);
        // Der Refresh-Token gehoert dem Client, dem er ausgestellt wurde. Schickt
        // der Client seine client_id mit, muss sie passen. Fehlt sie, bleibt der
        // Refresh erlaubt: ob die verbreiteten Clients sie beim Refresh senden,
        // ist nicht belegt, und eine Ablehnung hiesse fuer sie stuendlich neu
        // verbinden. Geloggt wird es, damit sichtbar wird, wer sie nicht schickt.
        if (client_id && storedToken.client_id !== client_id) {
          console.log("[token] refresh rejected reason=client_mismatch");
          return json({ error: "invalid_grant" }, 400);
        }
        if (!client_id) console.log(`[token] refresh client_missing token_client=${String(storedToken.client_id || "").slice(0, 64)}`);

        const new_access_token = crypto.randomUUID();
        // Wie beim DELETE oben: geschrieben wird ueber oauth_tokens.id aus dem
        // Lookup, nicht ueber das Refresh-Geheimnis.
        await fetch(`${env.SUPABASE_URL}/rest/v1/oauth_tokens?id=eq.${storedToken.id}`, {
          method: "PATCH",
          headers: sbHeaders(env, { "Content-Type": "application/json", Prefer: "return=minimal" }),
          body: JSON.stringify({ access_token: new_access_token, expires_at: Date.now() + 3600 * 1000 }),
        });

        return json({ access_token: new_access_token, token_type: "Bearer", expires_in: 3600, scope: storedToken.scope || "mcp:read mcp:write" });
      }

      return json({ error: "unsupported_grant_type" }, 400);
    }

    return json({ error: "not_found" }, 404);
  },
};

