// Devolve a chave PÚBLICA dos avisos (é pública por natureza; a privada nunca sai da Vercel).
export default async function handler(req, res) {
  if (req.method !== "GET") { res.status(405).json({ erro: "metodo" }); return; }
  const chave = process.env.VAPID_PUBLIC_KEY;
  if (!chave) { res.status(503).json({ erro: "avisos ainda nao configurados" }); return; }
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({ chave });
}
