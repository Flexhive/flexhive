// Flexhive — Webhook Stripe : paiement → attribution automatique de la formule
// v1.7 — factures : enregistre chaque paiement membre dans la table payments
// v1.6 — crédits : les passes (à la journée) s'empilent, les abonnements redéfinissent l'allocation
// Déployé automatiquement par Vercel comme fonction serverless (edge).
// Variables d'environnement requises (Vercel → Settings → Environment Variables) :
//   - STRIPE_WEBHOOK_SECRET      : secret du webhook (dashboard Stripe → Développeurs → Webhooks)
//   - SUPABASE_SERVICE_ROLE_KEY  : clé service_role (Supabase → Settings → API)
// Note : le rôle service_role doit avoir GRANT SELECT ON plans, GRANT SELECT, UPDATE ON members
//       et GRANT SELECT, INSERT ON payments.

export const config = { runtime: 'edge' };

const SUPABASE_URL = 'https://omrmdshufhkylgesmafn.supabase.co';

// Lien de paiement membre → nom exact de la formule dans la table plans
const MEMBER_PAYMENT_LINKS = {
  'plink_1Um9c446tjBCF9sN05LJRwLZ': 'Hot Desk 10 jours',
  'plink_1Um9c646tjBCF9sNNIfAXYbS': 'Full Time illimité',
  'plink_1Um9c746tjBCF9sNKBsN5Ln0': 'Day Pass'
};

async function hmacHex(payload, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
  return Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

async function handleCheckout(session, serviceKey) {
  const email = (session.customer_details && session.customer_details.email) || session.customer_email;
  const planName = (session.metadata && session.metadata.plan_name)
    || MEMBER_PAYMENT_LINKS[session.payment_link];
  if (!email) return { skipped: 'email du client manquant' };
  if (!planName) return { skipped: 'lien de paiement inconnu ou formule SaaS (pas un membre)' };
  if (!serviceKey) return { error: 'SUPABASE_SERVICE_ROLE_KEY non configurée' };

  const headers = {
    'apikey': serviceKey,
    'Authorization': 'Bearer ' + serviceKey,
    'Content-Type': 'application/json'
  };

  // 1. Trouver la formule (identifiant, crédits par achat, périodicité)
  const planRes = await fetch(
    SUPABASE_URL + '/rest/v1/plans?select=id,booking_credits,interval&name=eq.' + encodeURIComponent(planName),
    { headers }
  );
  const planText = await planRes.text();
  let plans = null;
  try { plans = JSON.parse(planText); } catch (e) { plans = null; }
  if (!Array.isArray(plans) || plans.length === 0) {
    return { skipped: 'formule introuvable', plan_http: planRes.status, plan_reponse: planText.slice(0, 200) };
  }
  const plan = plans[0];

  // 2. Lire le membre pour connaître ses crédits actuels et son espace
  const memRes = await fetch(
    SUPABASE_URL + '/rest/v1/members?select=id,space_id,credits_remaining&email=ilike.' + encodeURIComponent(email),
    { headers }
  );
  const memText = await memRes.text();
  let mems = null;
  try { mems = JSON.parse(memText); } catch (e) { mems = null; }
  if (!Array.isArray(mems) || mems.length === 0) {
    return { skipped: 'membre introuvable pour cet email', mem_http: memRes.status, email: email };
  }
  const current = (typeof mems[0].credits_remaining === 'number') ? mems[0].credits_remaining : 0;

  // 3. Calcul des crédits : une passe s'ajoute aux existantes, un abonnement redéfinit l'allocation
  const isPass = plan.interval === 'day';
  const newCredits = isPass
    ? current + (typeof plan.booking_credits === 'number' ? plan.booking_credits : 0)
    : (typeof plan.booking_credits === 'number' ? plan.booking_credits : 0);

  // 4. Attribuer la formule et le solde de crédits
  const patchRes = await fetch(
    SUPABASE_URL + '/rest/v1/members?email=ilike.' + encodeURIComponent(email),
    {
      method: 'PATCH',
      headers: { ...headers, 'Prefer': 'return=minimal' },
      body: JSON.stringify({ plan_id: plan.id, credits_remaining: newCredits })
    }
  );
  const patchText = await patchRes.text();

  // 5. Enregistrer le paiement (table payments → factures). Ne bloque jamais l'attribution.
  let paiement = { skipped: 'non exécuté' };
  try {
    const sessionId = session.id || null;
    let dejaPresent = false;
    if (sessionId) {
      const dupRes = await fetch(
        SUPABASE_URL + '/rest/v1/payments?select=id&stripe_session=eq.' + encodeURIComponent(sessionId),
        { headers }
      );
      if (dupRes.ok) {
        const dup = await dupRes.json();
        dejaPresent = Array.isArray(dup) && dup.length > 0;
      }
    }
    if (!dejaPresent) {
      const insRes = await fetch(SUPABASE_URL + '/rest/v1/payments', {
        method: 'POST',
        headers: { ...headers, 'Prefer': 'return=minimal' },
        body: JSON.stringify({
          space_id: mems[0].space_id,
          member_email: email,
          description: planName,
          amount_cents: (typeof session.amount_total === 'number') ? session.amount_total : 0,
          currency: session.currency || 'eur',
          stripe_session: sessionId
        })
      });
      paiement = { ok: insRes.ok, http: insRes.status };
    } else {
      paiement = { ok: true, dedupe: true };
    }
  } catch (e) { paiement = { error: String(e) }; }

  return { ok: patchRes.ok, patch_http: patchRes.status, email: email, formule: planName, credits: newCredits, paiement: paiement, patch_reponse: patchText.slice(0, 200) };
}

export default async function handler(req) {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  const raw = await req.text();
  const sigHeader = req.headers.get('stripe-signature') || '';
  const parts = {};
  sigHeader.split(',').forEach(p => {
    const i = p.indexOf('=');
    if (i > 0) parts[p.slice(0, i).trim()] = p.slice(i + 1);
  });
  const t = parts.t;
  const v1 = parts.v1;
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return new Response('Serveur non configuré (STRIPE_WEBHOOK_SECRET)', { status: 500 });
  if (!t || !v1) return new Response('Signature invalide', { status: 400 });

  // Anti-rejeu : événements de plus de 5 minutes refusés
  const age = Math.abs(Date.now() / 1000 - Number(t));
  if (age > 300) return new Response('Événement trop ancien', { status: 400 });

  const expected = await hmacHex(t + '.' + raw, secret);
  if (!safeEqual(expected, v1)) return new Response('Signature invalide', { status: 400 });

  const event = JSON.parse(raw);
  let result = { received: true };
  try {
    if (event.type === 'checkout.session.completed') {
      result = await handleCheckout(event.data.object, process.env.SUPABASE_SERVICE_ROLE_KEY);
    }
  } catch (e) {
    result = { received: true, handled: false, error: String(e) };
  }
  return new Response(JSON.stringify(result), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  });
}
