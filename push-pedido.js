// ============================================================
// BUCHIRON AGENDA — aviso de novo pedido do link público
// Chamado pelo Webhook do Supabase quando entra uma linha em "appointments".
// O pedido JÁ está salvo quando isto roda: se qualquer coisa aqui falhar,
// nada acontece com o agendamento (ele continua em "Aguardando aprovação").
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

const LIMITE_10MIN = 5;    // avisos por studio em 10 minutos
const LIMITE_1H = 15;      // avisos por studio em 1 hora
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ignorar(res, motivo) { res.status(200).json({ ok: false, ignorado: motivo }); }

export default async function handler(req, res) {
  if (req.method !== "POST") { res.status(405).json({ erro: "metodo" }); return; }

  // 1) senha do webhook (só existe na Vercel e no Supabase)
  const segredo = process.env.PUSH_WEBHOOK_SECRET;
  const recebido = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!segredo || !igualSeguro(recebido, segredo)) { res.status(401).json({ erro: "nao autorizado" }); return; }

  try {
    let corpo = req.body;
    if (typeof corpo === "string") { try { corpo = JSON.parse(corpo); } catch (e) { corpo = null; } }
    const rec = corpo && corpo.record;
    if (!corpo || corpo.type !== "INSERT" || corpo.table !== "appointments" || !rec || !UUID.test(String(rec.id || ""))) { ignorar(res, "evento"); return; }

    // 2) confere no BANCO (não confia só no que veio no webhook)
    const a = await rest(`appointments?id=eq.${rec.id}&select=*`);
    if (!a.ok) { res.status(500).json({ erro: "banco indisponivel" }); return; }
    const ap = Array.isArray(a.data) ? a.data[0] : null;
    if (!ap) { ignorar(res, "pedido nao existe"); return; }
    if (rec.studio_id && ap.studio_id !== rec.studio_id) { ignorar(res, "studio diferente"); return; }
    if (ap.status !== "pendente") { ignorar(res, "nao esta pendente"); return; }
    if (ap.origem !== "link_publico") { ignorar(res, "nao veio do link publico"); return; }
    if (ap.created_at && Date.now() - new Date(ap.created_at).getTime() > 15 * 60 * 1000) { ignorar(res, "pedido antigo"); return; }
    if (!UUID.test(String(ap.studio_id || ""))) { ignorar(res, "studio invalido"); return; }

    const s = await rest(`studios?id=eq.${ap.studio_id}&select=id,owner_id,timezone`);
    if (!s.ok) { res.status(500).json({ erro: "banco indisponivel" }); return; }
    const studio = Array.isArray(s.data) ? s.data[0] : null;
    if (!studio || !studio.owner_id) { ignorar(res, "studio nao existe"); return; }

    // 3) data e horário precisam ser futuros (no fuso do studio)
    const tz = fusoValido(studio.timezone) ? studio.timezone : FUSO_PADRAO;
    const quando = `${ap.date} ${horaCurta(ap.time)}`;
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(quando) || quando <= agoraNoFuso(tz)) { ignorar(res, "data/horario nao e futuro"); return; }

    // 4) um aviso por pedido (se o webhook repetir, não manda de novo)
    const claim = await rest("push_envios?on_conflict=appointment_id", { method: "POST", prefer: "resolution=ignore-duplicates,return=representation", body: { appointment_id: ap.id, studio_id: ap.studio_id } });
    if (!claim.ok) { res.status(500).json({ erro: "controle de envio indisponivel" }); return; }
    if (!Array.isArray(claim.data) || claim.data.length === 0) { ignorar(res, "duplicado"); return; }
    const fechar = (resultado, ok = 0, falha = 0) => rest(`push_envios?appointment_id=eq.${ap.id}`, { method: "PATCH", body: { resultado, aparelhos_ok: ok, aparelhos_falha: falha } });

    // 5) limite por studio (o pedido continua salvo; só não gera aviso)
    const desde = (min) => new Date(Date.now() - min * 60000).toISOString();
    const r10 = await rest(`push_envios?studio_id=eq.${ap.studio_id}&resultado=neq.limitado&appointment_id=neq.${ap.id}&enviado_em=gte.${encodeURIComponent(desde(10))}&select=appointment_id`);
    const r60 = await rest(`push_envios?studio_id=eq.${ap.studio_id}&resultado=neq.limitado&appointment_id=neq.${ap.id}&enviado_em=gte.${encodeURIComponent(desde(60))}&select=appointment_id`);
    if ((r10.ok && r10.data.length >= LIMITE_10MIN) || (r60.ok && r60.data.length >= LIMITE_1H)) { await fechar("limitado"); ignorar(res, "limite de avisos"); return; }

    // 6) aparelhos DA DONA deste studio (e só dela)
    const sub = await rest(`push_subscriptions?studio_id=eq.${ap.studio_id}&user_id=eq.${studio.owner_id}&select=id,endpoint,p256dh,auth_key`);
    const aparelhos = sub.ok && Array.isArray(sub.data) ? sub.data : [];
    if (aparelhos.length === 0) { await fechar("sem_aparelhos"); res.status(200).json({ ok: true, enviados: 0 }); return; }

    // 7) texto: nome da cliente, serviço, data e horário. NUNCA telefone.
    let nome = "Cliente", servico = "Serviço";
    if (UUID.test(String(ap.client_id || ""))) { const c = await rest(`clients?id=eq.${ap.client_id}&select=name`); if (c.ok && c.data && c.data[0] && c.data[0].name) nome = limpaTexto(c.data[0].name, 40) || nome; }
    if (UUID.test(String(ap.service_id || ""))) { const sv = await rest(`services?id=eq.${ap.service_id}&select=name`); if (sv.ok && sv.data && sv.data[0] && sv.data[0].name) servico = limpaTexto(sv.data[0].name, 50) || servico; }
    const msg = {
      tipo: "pedido", tag: "pedido-" + ap.id, studio: ap.studio_id,
      titulo: "Novo pedido de agendamento",
      corpo: `${nome} — ${servico}, ${dataCurta(ap.date)} às ${horaCurta(ap.time)}. Toque para ver.`,
      url: "/?abrir=aguardando&e=" + ap.studio_id,
    };

    const resultados = await Promise.all(aparelhos.map(x => enviarPush(x, msg)));
    const mortos = aparelhos.filter((x, i) => resultados[i].gone).map(x => x.id);
    await apagarAparelhos(mortos);                          // só apaga o aparelho expirado, nunca dados da agenda
    const okN = resultados.filter(r => r.ok).length;
    await fechar(okN > 0 ? "enviado" : "falhou", okN, resultados.length - okN);
    res.status(200).json({ ok: true, enviados: okN, falhas: resultados.length - okN });
  } catch (e) {
    console.error("push-pedido:", e && e.message);
    res.status(500).json({ erro: "falha ao avisar" });      // o agendamento já está salvo; isto não o afeta
  }
}
