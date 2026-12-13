// Flexhive — Webhook Stripe : paiement → attribution automatique de la formule
// v1.4 — identification de la formule via le lien de paiement + mode diagnostic GET
// Déployé automatiquement par Vercel comme fonction serverless (edge).
// Variables d'environnement requises (Vercel → Settings → Environment Variables) :
//   - STRIPE_WEBHOOK_SECRET      : secret du webhook (dashboard Stripe → Développeurs → Webhooks)
//   - SUPABASE_SERVICE_ROLE_KEY  : clé service_role (Supabase → Settings → API)
// Diagnostic temporaire (à retirer avant le mode live) :
//   GET /api/stripe-webhook?debug=1                     → état des variables
//   GET /api/stripe-webhook?debug=1&plan=X&email=Y       → rejoue l'attribution en direct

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

  // 1. Trouver la formule par son nom
  const planRes = await fetch(
    SUPABASE_URL + '/rest/v1/plans?select=id&name=eq.' + encodeURIComponent(planName),
    { headers }
  );
  const planText = await planRes.text();
  let plans = null;
  try { plans = JSON.parse(planText); } catch (e) { plans = null; }
  if (!Array.isArray(plans) || plans.length === 0) {
    return { skipped: 'formule introuvable', plan_http: planRes.status, plan_reponse: planText.slice(0, 200) };
  }

  // 2. Attribuer la formule au membre correspondant à l'email
  const patchRes = await fetch(
    SUPABASE_URL + '/rest/v1/members?email=ilike.' + encodeURIComponent(email),
    {
      method: 'PATCH',
      headers: { ...headers, 'Prefer': 'return=minimal' },
      body: JSON.stringify({ plan_id: plans[0].id })
    }
  );
  const patchText = await patchRes.text();
  return { ok: patchRes.ok, patch_http: patchRes.status, email: email, formule: planName, patch_reponse: patchText.slice(0, 200) };
}

function debugInfo() {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return {
    webhook_secret: secret ? (secret.length + ' caracteres') : 'ABSENT',
    service_key: serviceKey ? (serviceKey.length + ' caracteres, prefixe ' + serviceKey.slice(0, 3)) : 'ABSENT'
  };
}

export default async function handler(req) {
  const url = new URL(req.url);

  // Mode diagnostic (temporaire) : GET ?debug=1
  if (req.method === 'GET') {
    if (url.searchParams.get('debug') !== '1') {
      return new Response('Method not allowed', { status: 405 });
    }
    const info = debugInfo();
    const plan = url.searchParams.get('plan');
    const email = url.searchParams.get('email');
    if (plan && email) {
      try {
        info.attribution = await handleCheckout(
          { metadata: { plan_name: plan }, payment_link: null, customer_details: { email: email }, customer_email: null },
          process.env.SUPABASE_SERVICE_ROLE_KEY
        );
      } catch (e) {
        info.attribution = { erreur: String(e) };
      }
    }
    return new Response(JSON.stringify(info), { status: 200, headers: { 'content-type': 'application/json' } });
  }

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
