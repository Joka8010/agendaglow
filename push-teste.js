// ============================================================
// BUCHIRON AGENDA — botão "Enviar aviso de teste" (Configurações)
// Só funciona para a conta logada, só nos aparelhos DELA, com limite de uso.
// ============================================================
// (Arquivo único, no mesmo estilo das outras funções: não depende de outros arquivos.)
import crypto from "crypto";


const SUPABASE_URL = "https://zmvutobctfjtzkuzoqqm.supabase.co";
const FUSO_PADRAO = "America/Cuiaba";

function b64uEncode(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64uDecode(s) {
  return Buffer.from(String(s || "").replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

function igualSeguro(a, b) {
  const x = Buffer.from(String(a || "")), y = Buffer.from(String(b || ""));
  if (x.length !== y.length || x.length === 0) return false;
  return crypto.timingSafeEqual(x, y);
}

// ---------- Supabase (chave de serviço, só no servidor) ----------
async function rest(path, { method = "GET", body, prefer, token } = {}) {
  const chave = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const headers = { apikey: chave, Authorization: "Bearer " + (token || chave), "Content-Type": "application/json" };
  if (prefer) headers.Prefer = prefer;
  const r = await fetch(SUPABASE_URL + "/rest/v1/" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  const txt = await r.text();
  try { data = txt ? JSON.parse(txt) : null; } catch (e) { data = txt; }
  return { ok: r.ok, status: r.status, data };
}

// ---------- horário no fuso do studio ----------
function fusoValido(tz) {
  if (!tz || typeof tz !== "string") return false;
  try { new Intl.DateTimeFormat("pt-BR", { timeZone: tz }); return true; } catch (e) { return false; }
}
// "AAAA-MM-DD HH:MM" agora, no fuso do studio
function agoraNoFuso(tz, quando = new Date()) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: fusoValido(tz) ? tz : FUSO_PADRAO, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  const p = {}; f.formatToParts(quando).forEach(x => { p[x.type] = x.value; });
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}
// "2026-12-29" -> "29/12"
function dataCurta(iso) { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || "")); return m ? `${m[3]}/${m[2]}` : ""; }
function horaCurta(h) { const m = /^(\d{1,2}):(\d{2})/.exec(String(h || "")); return m ? `${m[1].padStart(2, "0")}:${m[2]}` : ""; }
// tira quebras/controles e limita o tamanho (nada de telefone aqui: só nome e serviço)
function limpaTexto(t, max) {
  const s = String(t == null ? "" : t).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s;
}

// ---------- Web Push (RFC 8030 + VAPID RFC 8292 + criptografia RFC 8291 aes128gcm) ----------
function hostPushPermitido(endpoint) {
  try {
    const u = new URL(endpoint);
    if (u.protocol !== "https:") return false;
    const h = u.hostname.toLowerCase();
    return h === "fcm.googleapis.com" || h.endsWith(".push.apple.com") || h === "push.apple.com" ||
      h.endsWith(".push.services.mozilla.com") || h.endsWith(".notify.windows.com");
  } catch (e) { return false; }
}

function cabecalhoVapid(endpoint, chavePublica, chavePrivada, assunto) {
  const aud = new URL(endpoint).origin;
  const h = b64uEncode(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const p = b64uEncode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: assunto }));
  const pub = b64uDecode(chavePublica);
  if (pub.length !== 65 || pub[0] !== 4) throw new Error("VAPID_PUBLIC_KEY invalida");
  const jwk = { kty: "EC", crv: "P-256", x: b64uEncode(pub.subarray(1, 33)), y: b64uEncode(pub.subarray(33, 65)), d: chavePrivada };
  const key = crypto.createPrivateKey({ key: jwk, format: "jwk" });
  const sig = crypto.sign("sha256", Buffer.from(h + "." + p), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${h}.${p}.${b64uEncode(sig)}, k=${chavePublica}`;
}

function criptografar(texto, p256dh, authKey) {
  const uaPub = b64uDecode(p256dh);
  const authSecret = b64uDecode(authKey);
  if (uaPub.length !== 65 || uaPub[0] !== 4 || authSecret.length < 16) throw new Error("chaves do aparelho invalidas");
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const asPub = ecdh.getPublicKey();
  const segredo = ecdh.computeSecret(uaPub);
  const salt = crypto.randomBytes(16);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPub, asPub]);
  const ikm = Buffer.from(crypto.hkdfSync("sha256", segredo, authSecret, keyInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const dados = Buffer.concat([Buffer.from(texto, "utf8"), Buffer.from([2])]);
  if (dados.length > 3500) throw new Error("mensagem grande demais");
  const c = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const enc = Buffer.concat([c.update(dados), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPub.length]), asPub, enc]);
}

// Envia 1 aviso. Nunca lança erro: devolve { ok, status, gone }.  gone = aparelho não existe mais (404/410)
async function enviarPush(sub, objeto, opcoes = {}) {
  const ok = opcoes.hostPermitido || hostPushPermitido;
  try {
    if (!ok(sub.endpoint)) return { ok: false, status: 0, gone: true, motivo: "endereco nao permitido" };
    const pub = process.env.VAPID_PUBLIC_KEY, priv = process.env.VAPID_PRIVATE_KEY;
    const assunto = process.env.VAPID_SUBJECT || "mailto:contato@buchiron.app";
    if (!pub || !priv) return { ok: false, status: 0, gone: false, motivo: "VAPID nao configurado" };
    const corpo = criptografar(JSON.stringify(objeto), sub.p256dh, sub.auth_key);
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), opcoes.tempoMs || 8000);
    let r;
    try {
      r = await fetch(sub.endpoint, {
        method: "POST", body: corpo, signal: ctrl.signal,
        headers: {
          "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", "Content-Length": String(corpo.length),
          TTL: String(opcoes.ttl || 86400), Urgency: opcoes.urgencia || "high",
          Authorization: cabecalhoVapid(sub.endpoint, pub, priv, assunto),
        },
      });
    } finally { clearTimeout(t); }
    return { ok: r.status >= 200 && r.status < 300, status: r.status, gone: r.status === 404 || r.status === 410 };
  } catch (e) {
    return { ok: false, status: 0, gone: false, motivo: String(e && e.message || e).slice(0, 120) };
  }
}

async function apagarAparelhos(ids) {
  if (!ids || !ids.length) return;
  await rest("push_subscriptions?id=in.(" + ids.join(",") + ")", { method: "DELETE" }).catch(() => {});
}

// ================= ROTA =================

const LIMITE_POR_HORA = 5;

export default async function handler(req, res) {
  if (req.method !== "POST") { res.status(405).json({ erro: "metodo" }); return; }
  try {
    const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (!token) { res.status(401).json({ erro: "faca login" }); return; }
    const chave = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const u = await fetch(SUPABASE_URL + "/auth/v1/user", { headers: { apikey: chave, Authorization: "Bearer " + token } });
    if (!u.ok) { res.status(401).json({ erro: "sessao invalida" }); return; }
    const user = await u.json();
    if (!user || !user.id) { res.status(401).json({ erro: "sessao invalida" }); return; }

    const desde = new Date(Date.now() - 3600 * 1000).toISOString();
    const usos = await rest(`push_teste_uso?user_id=eq.${user.id}&em=gte.${encodeURIComponent(desde)}&select=id`);
    if (usos.ok && usos.data.length >= LIMITE_POR_HORA) { res.status(429).json({ erro: "muitos testes seguidos; tente de novo mais tarde" }); return; }
    await rest("push_teste_uso", { method: "POST", body: { user_id: user.id } });

    let corpo = req.body; if (typeof corpo === "string") { try { corpo = JSON.parse(corpo); } catch (e) { corpo = {}; } }
    const endpoint = corpo && typeof corpo.endpoint === "string" ? corpo.endpoint : "";
    let q = `push_subscriptions?user_id=eq.${user.id}&select=id,endpoint,p256dh,auth_key`;
    if (endpoint) q += `&endpoint=eq.${encodeURIComponent(endpoint)}`;
    const subs = await rest(q);
    const aparelhos = subs.ok && Array.isArray(subs.data) ? subs.data : [];
    if (aparelhos.length === 0) { res.status(404).json({ erro: "aparelho nao cadastrado; ative os avisos neste aparelho primeiro" }); return; }

    const msg = { tipo: "teste", tag: "teste-" + Date.now(), titulo: "Aviso de teste", corpo: "Tudo certo! É assim que você vai ser avisada quando chegar um pedido.", url: "/" };
    const r = await Promise.all(aparelhos.map(x => enviarPush(x, msg, { urgencia: "normal", ttl: 600 })));
    await apagarAparelhos(aparelhos.filter((x, i) => r[i].gone).map(x => x.id));
    const ok = r.filter(x => x.ok).length;
    res.status(200).json({ ok: ok > 0, enviados: ok, falhas: r.length - ok });
  } catch (e) {
    console.error("push-teste:", e && e.message);
    res.status(500).json({ erro: "falha ao enviar o teste" });
  }
}
