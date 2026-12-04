// Edge Function "claim": Besitz eines Chess.com-Profils prüfen und dem Konto zuordnen.
// Ablauf: start -> Code erzeugen; Nutzer trägt Code ins Chess.com-Profilfeld "Ort" (oder "Name") ein;
// verify -> öffentliches Profil abrufen und Code vergleichen; release -> Zuordnung lösen; delete -> Konto löschen.
import { createClient } from 'jsr:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const UA = 'Schachlernen/1.0 (+https://github.com/lukaslevermann-png/schachlernen)';
async function chessProfile(u: string) {
  // Zeitstempel und no-cache umgehen zwischengespeicherte (veraltete) Antworten.
  const r = await fetch('https://api.chess.com/pub/player/' + encodeURIComponent(u) + '?t=' + Date.now(), {
    headers: { 'User-Agent': UA, Accept: 'application/json', 'Cache-Control': 'no-cache', Pragma: 'no-cache' },
    cache: 'no-store',
  });
  if (r.status === 404 || r.status === 410) return null;
  if (!r.ok) throw new Error('chess.com ' + r.status);
  return await r.json();
}
function newCode() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = crypto.getRandomValues(new Uint8Array(6));
  return 'SL-' + [...b].map((x) => abc[x % abc.length]).join('');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST' && !req.url.includes('health=1')) return json({ error: 'Nur POST.' }, 405);

  const url = new URL(req.url);
  if (url.searchParams.get('health') === '1') {
    try { const who = (url.searchParams.get('u') || 'erik').toLowerCase().slice(0, 50); const p = await chessProfile(who); return json({ chesscom: p ? 'ok' : 'not found', location: p?.location ?? null }); }
    catch (e) { return json({ chesscom: String((e as Error).message) }, 502); }
  }
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  });
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data: { user } } = await admin.auth.getUser(token);
  if (!user) return json({ error: 'Bitte melde dich an.' }, 401);

  const body = await req.json().catch(() => ({}));
  try {
    if (body.action === 'start') {
      const raw = body.username;
      const u = String(raw ?? '').normalize('NFKC').replace(/[​-‍⁠﻿\s]/g, '').replace(/^.*chess\.com\/(?:member|players?|profile)\//i, '').replace(/[/?#].*$/, '').replace(/^@/, '').replace(/[‐-―−]/g, '-').toLowerCase();
      console.log('claim start', JSON.stringify({ raw: String(raw ?? '').slice(0, 80), u }));
      if (!u || u.length > 50) return json({ error: `Bitte gib deinen Chess.com-Spielernamen ein (empfangen: „${String(raw ?? '').slice(0, 60)}“).` }, 400);
      const p = await chessProfile(u);
      if (!p) return json({ error: `Kein Chess.com-Konto „${u}“ gefunden. Gib bitte deinen Spielernamen ein, nicht die E-Mail-Adresse.` }, 404);
      const code = newCode();
      const { error } = await admin.from('claims').upsert({ user_id: user.id, chess_username: u, code, created_at: new Date().toISOString() });
      if (error) throw error;
      const { data: other } = await admin.from('profiles').select('id').eq('chess_username', u).neq('id', user.id).maybeSingle();
      return json({ username: p.username ?? u, code, takenByOther: !!other });
    }

    if (body.action === 'verify') {
      const { data: c } = await admin.from('claims').select('*').eq('user_id', user.id).maybeSingle();
      if (!c) return json({ error: 'Es gibt keine offene Bestätigung. Bitte starte neu.' }, 400);
      if (Date.now() - new Date(c.created_at).getTime() > 24 * 3600e3) return json({ error: 'Der Code ist abgelaufen. Bitte starte neu.' }, 410);
      const p = await chessProfile(c.chess_username);
      const fields = `${p?.location ?? ''} ${p?.name ?? ''}`.toUpperCase();
      console.log('claim verify', JSON.stringify({ u: c.chess_username, location: p?.location ?? null }));
      if (!fields.includes(c.code)) {
        return json({ ok: false, error: `Code noch nicht gefunden. Chess.com zeigt im Feld „Ort“ gerade: „${p?.location || 'leer'}“. Chess.com übernimmt Änderungen mit einigen Minuten Verzögerung – bitte in 1–3 Minuten erneut prüfen.` });
      }
      // Wer das Profil nachweislich kontrolliert, bekommt es – eine frühere Zuordnung wird gelöst.
      await admin.from('profiles').update({ chess_username: null, chess_verified_at: null }).eq('chess_username', c.chess_username).neq('id', user.id);
      const { error } = await admin.from('profiles').upsert({ id: user.id, chess_username: c.chess_username, chess_verified_at: new Date().toISOString() });
      if (error) throw error;
      await admin.from('claims').delete().eq('user_id', user.id);
      return json({ ok: true, username: c.chess_username });
    }

    if (body.action === 'release') {
      await admin.from('profiles').update({ chess_username: null, chess_verified_at: null }).eq('id', user.id);
      await admin.from('claims').delete().eq('user_id', user.id);
      return json({ ok: true });
    }

    if (body.action === 'delete') {
      const { error } = await admin.auth.admin.deleteUser(user.id);
      if (error) throw error;
      return json({ ok: true });
    }

    return json({ error: 'Unbekannte Aktion.' }, 400);
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    if (msg.startsWith('chess.com')) return json({ error: 'Chess.com ist gerade nicht erreichbar. Bitte später erneut versuchen.' }, 502);
    console.error(e);
    return json({ error: 'Serverfehler. Bitte später erneut versuchen.' }, 500);
  }
});
