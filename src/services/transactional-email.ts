import { createHash, createHmac } from 'node:crypto';
import { getSql } from '../db/client.js';
import { getEnvironment, requireEnvironmentValue } from '../env.js';

export function invitationSecret(key: string) {
  return createHmac(
    'sha256',
    requireEnvironmentValue(
      getEnvironment().PRESSAY_CAMPAIGN_SECRET,
      'PRESSAY_CAMPAIGN_SECRET',
    ),
  )
    .update(key)
    .digest('hex')
    .slice(0, 32)
    .toUpperCase();
}

const copy = {
  payment_due: [
    'Ton paiement Pressay demande une vérification',
    'Vérifie ton moyen de paiement',
    'Le dernier paiement de ton abonnement Stripe est en attente de régularisation. Ouvre la facturation de ton compte pour vérifier le moyen de paiement et le statut de la facture.',
    'Ouvrir la facturation',
    '/account/billing',
  ],
  cancel_scheduled: [
    'La résiliation de ton abonnement Pressay est programmée',
    'Ton abonnement se termine à l’échéance',
    'Ton compte indique la date de fin de la période payée. Tu peux y gérer ton abonnement et retrouver le détail de tes droits.',
    'Consulter mon abonnement',
    '/account/billing',
  ],

  welcome: [
    'Bienvenue dans Pressay',
    'Ta première dictée',
    'Ouvre Pressay, choisis ton micro et dicte une phrase dans l’application où tu écris. Tu peux commencer avec un modèle local.',
    'Installer Pressay',
    '/fr/download',
  ],
  pro: [
    'Ton accès Pressay Pro est actif',
    'Bienvenue dans Pro',
    'Connecte-toi à Pressay avec ce compte pour retrouver tes fonctions Pro. Tu peux consulter ton offre et sa date de fin dans ton espace personnel.',
    'Voir mon accès',
    '/account',
  ],
  free: [
    'Ton compte est passé à Pressay Gratuit',
    'La dictée locale continue',
    'Tu peux continuer à dicter avec tes modèles installés. Retrouve les détails de ton offre dans ton compte.',
    'Consulter mon offre',
    '/account/billing',
  ],
  referral: [
    'Ta récompense de parrainage est disponible',
    'Ton parrainage a porté ses fruits',
    'Ta récompense a été appliquée. Retrouve son type et ses détails dans ton espace parrainage.',
    'Voir ma récompense',
    '/account/referrals',
  ],
} as const;

type MailKind = keyof typeof copy | 'invitation' | 'release';
export function emailContent(
  kind: MailKind,
  origin: string,
  days = 0,
  secret = '',
  version = '',
  locale = 'fr',
) {
  const [subject, heading, body, label, path] =
    kind === 'invitation'
      ? [
          'Tu es invité à tester Pressay Pro',
          'Essaie Pressay Pro',
          `Ton invitation t’offre ${days} jours de Pro à compter de son activation. Ouvre le lien et connecte-toi avec cette adresse. Aucune carte bancaire à renseigner.`,
          'Activer mon accès Pro',
          '/access/' + encodeURIComponent(secret),
        ]
      : kind === 'release'
        ? locale === 'en'
          ? [
              `Pressay ${version} is available`,
              'A new version is ready',
              'Read the release notes and download the latest version for your computer.',
              'View this release',
              `https://github.com/YoannDrx/pressay/releases/tag/${encodeURIComponent(version)}`,
            ]
          : [
              `Pressay ${version} est disponible`,
              'Une nouvelle version est prête',
              'Découvre les changements de cette version et télécharge la mise à jour pour ton ordinateur.',
              'Voir la version',
              `https://github.com/YoannDrx/pressay/releases/tag/${encodeURIComponent(version)}`,
            ]
        : copy[kind];
  const url = new URL(path, origin).href;
  const settings = new URL('/account/security', origin).href;
  const unsubscribe =
    locale === 'en' ? 'Manage release emails' : 'Gérer les emails de mise à jour';
  const footer =
    kind === 'release' ? `<p><a href="${settings}">${unsubscribe}</a></p>` : '';
  const text =
    `${heading}\n\n${body}\n\n${label}\n${url}\n\nPressay` +
    (kind === 'release' ? `\n${unsubscribe} : ${settings}` : '');
  const language = kind === 'release' && locale === 'en' ? 'en' : 'fr';
  const html = `<!doctype html>
<html lang="${language}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${subject}</title></head>
<body style="margin:0;background:#f1f3f5;color:#182129;font:16px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${body}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:28px 12px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;text-align:left;background:#fff;border:1px solid #d5dce1;border-radius:16px">
      <tr><td bgcolor="#15191e" style="padding:20px 28px;color:#f6fafc;border-radius:16px 16px 0 0;font-size:21px;font-weight:650"><span style="color:#76d1ff" aria-hidden="true">●</span>&nbsp; Pressay</td></tr>
      <tr><td style="padding:26px 28px 32px">
        <h1 style="margin:0 0 14px;font-size:28px;line-height:1.2;letter-spacing:-.7px">${heading}</h1>
        <p style="margin:0 0 24px">${body}</p>
        <table role="presentation" cellpadding="0" cellspacing="0"><tr><td bgcolor="#125478" style="border-radius:8px;mso-padding-alt:10px 18px"><a href="${url}" style="display:inline-block;padding:10px 18px;color:#fff;text-decoration:none;font-weight:600">${label}</a></td></tr></table>
        ${footer}
      </td></tr>
    </table>
  </td></tr></table>
</body></html>`;
  return { subject, text, html };
}

export function transactionalEmailConfigured(env = getEnvironment()): boolean {
  return Boolean(
    env.RESEND_API_KEY && env.PRESSAY_EMAIL_FROM && env.PRESSAY_EMAIL_WEB_ORIGIN,
  );
}

export async function dispatchEmails() {
  const sql = getSql();
  await sql.query(
    "DELETE FROM transactional_email WHERE created_at<now()-interval '30 days'",
  );
  const env = getEnvironment();
  if (!env.RESEND_API_KEY || !env.PRESSAY_EMAIL_FROM || !env.PRESSAY_EMAIL_WEB_ORIGIN)
    return { configured: false, attempted: 0, accepted: 0 };
  const origin = new URL(env.PRESSAY_EMAIL_WEB_ORIGIN).origin;
  const deadline = Date.now() + 42_000;
  let accepted = 0;
  let attempted = 0;
  while (Date.now() < deadline) {
    const rows = await sql.query(
      `WITH candidate AS (
      SELECT q.id, coalesce(c.restricted_email, contact.email) recipient, c.request_key, c.duration_days, c.secret_hash, sub.locale
      FROM transactional_email q LEFT JOIN access_campaign c ON q.campaign_id=c.id
      LEFT JOIN account_contact contact ON contact.account_id=q.account_id
      LEFT JOIN pressay_account a ON a.id=q.account_id
      LEFT JOIN release_email_subscriber sub ON sub.account_id=q.account_id
      LEFT JOIN entitlement e ON e.account_id=q.account_id
      WHERE q.accepted_at IS NULL AND q.next_attempt_at<=now() AND q.created_at>now()-interval '24 hours'
        AND ($1::text[] IS NULL OR lower(coalesce(c.restricted_email, contact.email)) = ANY($1::text[]))
        AND (q.first_attempt_at IS NULL OR q.first_attempt_at>now()-interval '23 hours')
        AND (q.kind<>'release' OR (sub.account_id IS NOT NULL AND sub.subscribed_at<=q.created_at))
        AND (q.kind<>'referral' OR EXISTS(SELECT 1 FROM referral_reward r WHERE r.id=q.reward_id AND r.status='applied'))
        AND (q.kind<>'payment_due' OR EXISTS(SELECT 1 FROM billing_subscription s WHERE s.account_id=q.account_id AND s.provider='stripe' AND s.status='past_due'))
        AND (q.kind<>'cancel_scheduled' OR EXISTS(SELECT 1 FROM billing_subscription s WHERE s.account_id=q.account_id AND s.provider='stripe' AND s.cancel_at_period_end AND s.current_period_ends_at>now()))
        AND ((c.status='active' AND c.expires_at>now() AND c.redemptions<c.max_redemptions AND c.restricted_email IS NOT NULL)
          OR (a.status='active' AND contact.email IS NOT NULL AND (q.kind NOT IN ('free','pro') OR e.tier=q.kind)))
      ORDER BY q.created_at,q.id LIMIT 1 FOR UPDATE OF q SKIP LOCKED)
      UPDATE transactional_email q SET next_attempt_at=now()+interval '5 minutes',
        attempts=attempts+1,first_attempt_at=coalesce(first_attempt_at,now())
      FROM candidate x WHERE q.id=x.id RETURNING q.id,q.kind,x.recipient,x.request_key,x.duration_days,x.secret_hash,x.locale,q.version`,
      [env.PRESSAY_DEPLOYMENT_ENV === 'staging' ? env.PRESSAY_QA_EMAILS : null],
    );
    const row = rows[0];
    if (!row) break;
    attempted++;
    const secret =
      row.kind === 'invitation' ? invitationSecret(String(row.request_key)) : '';
    if (secret && createHash('sha256').update(secret).digest('hex') !== row.secret_hash)
      continue;
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        signal: AbortSignal.timeout(6000),
        headers: {
          Authorization: 'Bearer ' + env.RESEND_API_KEY,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'pressay/' + String(row.id),
        },
        body: JSON.stringify({
          from: `Pressay <${env.PRESSAY_EMAIL_FROM}>`,
          to: String(row.recipient),
          ...emailContent(
            row.kind as MailKind,
            origin,
            Number(row.duration_days),
            secret,
            String(row.version ?? ''),
            String(row.locale ?? 'fr'),
          ),
        }),
      });
      if (!response.ok) break;
      await sql.query('UPDATE transactional_email SET accepted_at=now() WHERE id=$1', [
        row.id,
      ]);
      accepted++;
    } catch {
      break;
    }
  }
  return { configured: true, attempted, accepted };
}
