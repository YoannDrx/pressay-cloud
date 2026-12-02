import {
  queueLatestRelease,
  setReleaseEmails,
  releaseEmailSubscribed,
} from '../src/services/release-email.ts';
import { z } from 'zod';
import { purgeExpiredRecords } from '../src/services/retention.ts';
import { dispatchEmails } from '../src/services/transactional-email.ts';
import { createCampaign, claimAccess } from '../src/services/operations.ts';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';
import { SignJWT } from 'jose';
const sqlQuery = vi.hoisted(() => vi.fn());
vi.mock('../src/db/client.ts', () => ({ getSql: () => ({ query: sqlQuery }) }));
import app from '../src/app.ts';
import { clearEnvironmentCacheForTests } from '../src/env.ts';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

describe.skipIf(!process.env.OPERATIONS_TEST_DATABASE_URL)(
  'operations ledger on PostgreSQL',
  () => {
    const schema = `operations_test_${randomUUID().replaceAll('-', '')}`;
    const pool = new pg.Pool({
      connectionString: process.env.OPERATIONS_TEST_DATABASE_URL,
      options: `-c search_path=${schema}`,
    });
    let a: string, b: string, c: string;
    beforeAll(async () => {
      await pool.query<Record<string, unknown>>(`CREATE SCHEMA ${schema}`);
      sqlQuery.mockImplementation(
        async (sql: string, values: unknown[]) =>
          (await pool.query<Record<string, unknown>>(sql, values)).rows,
      );
      for (const file of (await readdir(new URL('../migrations', import.meta.url)))
        .filter((f) => f.endsWith('.sql'))
        .sort()) {
        await pool.query<Record<string, unknown>>(
          await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8'),
        );
      }
    });
    afterAll(async () => {
      await pool.query<Record<string, unknown>>(
        `DROP SCHEMA IF EXISTS ${schema} CASCADE`,
      );
      await pool.end();
    });
    beforeEach(async () => {
      await pool.query<Record<string, unknown>>(
        'TRUNCATE "user",pressay_account,access_campaign,operations_owner,referral_reversal CASCADE',
      );
      const ids = [];
      for (let i = 0; i < 3; i++) {
        const id = randomUUID();
        ids.push(id);
        await pool.query<Record<string, unknown>>(
          'INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$1,$2,true)',
          [id, `${id}@example.test`],
        );
        await pool.query<Record<string, unknown>>(
          'INSERT INTO pressay_account(id,auth_user_id) VALUES($1::uuid,$1::text)',
          [id],
        );
        await pool.query<Record<string, unknown>>(
          'INSERT INTO entitlement(account_id) VALUES($1)',
          [id],
        );
      }
      [a, b, c] = ids as [string, string, string];
    });
    it('sends one restricted invitation across a retry, grants Pro on claim and queues the return to Free', async () => {
      vi.stubEnv('DATABASE_URL', 'postgresql://example.test/test');
      vi.stubEnv('RESEND_API_KEY', 'local-mail-fixture');
      vi.stubEnv('PRESSAY_EMAIL_FROM', 'pressay@example.test');
      vi.stubEnv('PRESSAY_EMAIL_WEB_ORIGIN', 'https://web.example.test');
      vi.stubEnv('PRESSAY_CAMPAIGN_SECRET', 'local-campaign-test-key-32-characters');
      clearEnvironmentCacheForTests();
      const email = 'friend@example.test';
      const messages: { to: string; subject: string; text: string }[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn((_url: string, init: RequestInit) => {
          if (typeof init.body !== 'string') throw new Error('Expected email JSON');
          messages.push(
            z
              .object({
                from: z.literal('Pressay <pressay@example.test>'),
                to: z.email(),
                subject: z.string(),
                text: z.string(),
              })
              .parse(JSON.parse(init.body)),
          );
          return Promise.resolve(Response.json({ id: randomUUID() }));
        }),
      );
      try {
        await pool.query(
          'INSERT INTO account_contact(account_id,email) VALUES($1,$2)',
          [b, email],
        );
        const input = {
          kind: 'access_grant',
          delivery: 'email',
          durationDays: 14,
          maxRedemptions: 1,
          restrictedEmail: email,
          reason: 'Essai de traduction',
          idempotencyKey: randomUUID(),
        } as const;
        const created = await createCampaign(a, input, randomUUID());
        expect(created.secret).toBeUndefined();
        expect((await createCampaign(a, input, randomUUID())).id).toBe(created.id);
        expect((await entitlement(b)).tier).toBe('free');
        await dispatchEmails();
        await dispatchEmails();
        const invitations = messages.filter((message) =>
          message.subject.includes('invité'),
        );
        expect(invitations).toHaveLength(1);
        expect(invitations[0]?.to).toBe(email);
        const secret = /https:\/\/web\.example\.test\/access\/([A-F0-9]+)/.exec(
          invitations[0]?.text ?? '',
        )?.[1];
        if (!secret) throw new Error('Invitation link missing');
        await expect(claimAccess(c, 'another@example.test', secret)).rejects.toThrow();
        await claimAccess(b, email, secret);
        expect((await entitlement(b)).tier).toBe('pro');
        expect((await purgeExpiredRecords()).restrictedEmails).toBe(1);
        await dispatchEmails();
        await pool.query(
          'SELECT revoke_pressay_grant(id) FROM access_grant WHERE account_id=$1',
          [b],
        );
        expect((await entitlement(b)).tier).toBe('free');
        await dispatchEmails();
        expect(messages.map((m) => m.subject)).toContain(
          'Ton accès Pressay Pro est actif',
        );
        expect(messages.map((m) => m.subject)).toContain(
          'Ton compte est passé à Pressay Gratuit',
        );
      } finally {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        clearEnvironmentCacheForTests();
      }
    });
    it('retries a provider outage and sends each current billing or referral notice once', async () => {
      vi.stubEnv('DATABASE_URL', 'postgresql://example.test/test');
      vi.stubEnv('RESEND_API_KEY', 'local-mail-fixture');
      vi.stubEnv('PRESSAY_EMAIL_FROM', 'pressay@example.test');
      vi.stubEnv('PRESSAY_EMAIL_WEB_ORIGIN', 'https://web.example.test');
      clearEnvironmentCacheForTests();
      const messages: string[] = [];
      const keys: string[] = [];
      let unavailable = true;
      vi.stubGlobal(
        'fetch',
        vi.fn((_url: string, init: RequestInit) => {
          keys.push(new Headers(init.headers).get('idempotency-key') ?? '');
          if (unavailable) return Promise.resolve(new Response(null, { status: 503 }));
          if (typeof init.body !== 'string') throw new Error('Missing email body');
          const mail = z.object({ subject: z.string() }).parse(JSON.parse(init.body));
          messages.push(mail.subject);
          return Promise.resolve(Response.json({ id: randomUUID() }));
        }),
      );
      try {
        await pool.query(
          "INSERT INTO account_contact(account_id,email) VALUES($1,'friend@example.test')",
          [b],
        );
        expect(await dispatchEmails()).toMatchObject({ attempted: 1, accepted: 0 });
        expect(await dispatchEmails()).toMatchObject({ attempted: 0 });
        unavailable = false;
        await pool.query('UPDATE transactional_email SET next_attempt_at=now()');
        expect(await dispatchEmails()).toMatchObject({ accepted: 1 });
        expect(keys[0]).toBeTruthy();
        expect(keys[0]).toBe(keys[1]);
        await pool.query(
          "INSERT INTO billing_subscription(account_id,provider,provider_subscription_id,provider_product_id,status,billing_interval,current_period_ends_at,provider_event_occurred_at) VALUES($1,'stripe','sub_qa','prod_qa','active','month',now()+interval '20 days',now())",
          [b],
        );
        await pool.query(
          "UPDATE billing_subscription SET status='past_due' WHERE account_id=$1",
          [b],
        );
        await pool.query(
          'UPDATE billing_subscription SET cancel_at_period_end=true WHERE account_id=$1',
          [b],
        );
        await pool.query(
          'UPDATE billing_subscription SET cancel_at_period_end=true WHERE account_id=$1',
          [b],
        );
        const attribution = await pool.query<{ id: string }>(
          'INSERT INTO referral_attribution(referrer_id,referee_id) VALUES($1,$2) RETURNING id',
          [a, b],
        );
        await pool.query(
          "INSERT INTO referral_reward(account_id,attribution_id,side,kind) VALUES($1,$2,'referee','grant')",
          [b, attribution.rows[0]?.id],
        );
        await pool.query(
          "UPDATE referral_reward SET status='applied' WHERE account_id=$1",
          [b],
        );
        await dispatchEmails();
        await dispatchEmails();
        expect(messages.sort()).toEqual(
          [
            'Bienvenue dans Pressay',
            'Ton paiement Pressay demande une vérification',
            'La résiliation de ton abonnement Pressay est programmée',
            'Ta récompense de parrainage est disponible',
          ].sort(),
        );
      } finally {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        clearEnvironmentCacheForTests();
      }
    });
    it('sends a stable release only to an opted-in account and honours unsubscribe before dispatch', async () => {
      vi.stubEnv('DATABASE_URL', 'postgresql://example.test/test');
      vi.stubEnv('RESEND_API_KEY', 'local-mail-fixture');
      vi.stubEnv('PRESSAY_EMAIL_FROM', 'pressay@example.test');
      vi.stubEnv('PRESSAY_EMAIL_WEB_ORIGIN', 'https://web.example.test');
      clearEnvironmentCacheForTests();
      let version = 'v3.0.0';
      const messages: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string, init: RequestInit) => {
          if (url.startsWith('https://api.github.com/'))
            return Promise.resolve(
              Response.json({
                tag_name: version,
                published_at: new Date().toISOString(),
                draft: false,
                prerelease: false,
              }),
            );
          if (typeof init.body !== 'string') throw new Error('Expected email body');
          messages.push(
            z.object({ subject: z.string() }).parse(JSON.parse(init.body)).subject,
          );
          return Promise.resolve(Response.json({ id: randomUUID() }));
        }),
      );
      try {
        expect(await releaseEmailSubscribed(b)).toBe(false);
        await pool.query(
          'INSERT INTO account_contact(account_id,email) VALUES($1,$2)',
          [b, 'inbox@example.test'],
        );
        await setReleaseEmails(b, 'en');
        await pool.query(
          "UPDATE release_email_subscriber SET subscribed_at=now()-interval '1 minute'",
        );
        expect(await queueLatestRelease()).toBe(1);
        expect(await queueLatestRelease()).toBe(0);
        await dispatchEmails();
        expect(messages).toContain('Pressay v3.0.0 is available');
        version = 'v3.0.1';
        expect(await queueLatestRelease()).toBe(1);
        await setReleaseEmails(b, null);
        await dispatchEmails();
        expect(messages).not.toContain('Pressay v3.0.1 is available');
      } finally {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
        clearEnvironmentCacheForTests();
      }
    });
    async function campaign(hash: string, days = 30, email: string | null = null) {
      const id = randomUUID();
      await pool.query<Record<string, unknown>>(
        "INSERT INTO access_campaign(id,request_key,kind,delivery,secret_hash,duration_days,restricted_email,max_redemptions,expires_at,status) VALUES($1,$1,'access_grant','code',$2,$3,$4,1,now()+interval '30 days','active')",
        [id, hash, days, email],
      );
      return id;
    }
    async function claim(account: string, hash: string, email = 'test@example.test') {
      return pool.query<Record<string, unknown>>(
        'SELECT claim_pressay_access($1,$2,$3)',
        [account, email, hash],
      );
    }
    async function entitlement(account: string) {
      return (
        (
          await pool.query<Record<string, unknown>>(
            'SELECT tier,source,valid_until FROM entitlement WHERE account_id=$1',
            [account],
          )
        ).rows[0] ?? {}
      );
    }
    async function attribute() {
      await pool.query<Record<string, unknown>>(
        "INSERT INTO referral_code(account_id,code) VALUES($1,'ABCDEF123456')",
        [a],
      );
      return pool.query<Record<string, unknown>>(
        "SELECT attribute_pressay_referral($1,'ABCDEF123456',now()) AS ok",
        [b],
      );
    }
    async function api(path: string, method = 'GET', body?: unknown) {
      process.env.DATABASE_URL = 'postgresql://example.test/test';
      process.env.PRESSAY_INTERNAL_JWT_SECRET =
        'local-operations-test-key-32-characters';
      process.env.PRESSAY_INTERNAL_JWT_ISSUER = 'https://press-say.app/internal';
      process.env.PRESSAY_CAMPAIGN_SECRET = 'local-campaign-test-key-32-characters';
      process.env.RATE_LIMIT_HMAC_SECRET = 'local-rate-limit-test-key-32-characters';
      process.env.PRESSAY_REFERRALS_ENABLED = 'true';
      process.env.PRESSAY_OPERATIONS_OWNER_EMAILS = 'Owner@Example.com';
      clearEnvironmentCacheForTests();
      const token = await new SignJWT({
        email: 'owner@example.com',
        email_verified: true,
        token_use: 'pressay_web_proxy',
        // Administrators have an Authenticator app.
        pressay_two_factor: true,
        sid: 'session',
        pressay_step_up_method: 'totp',
        pressay_step_up_at: Math.floor(Date.now() / 1000),
      })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(a)
        .setIssuer('https://press-say.app/internal')
        .setAudience('pressay-api')
        .setIssuedAt()
        .setExpirationTime('2m')
        .sign(new TextEncoder().encode(process.env.PRESSAY_INTERNAL_JWT_SECRET));
      return app.request(`/v1/${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    }
    it('serves the actual administrative SQL and handles external identities without local contact metadata', async () => {
      for (const path of [
        'admin/overview',
        'admin/users',
        'admin/campaigns',
        'admin/referrals',
        'admin/billing/events',
        'admin/health',
        'admin/audit-log',
        `admin/users/${b}`,
        'referrals/me',
      ]) {
        const response = await api(path);
        expect(response.status, `${path}: ${await response.text()}`).toBe(200);
      }
    });
    it('creates, claims and audits an invitation through the authenticated API', async () => {
      const response = await api('admin/campaigns', 'POST', {
        kind: 'access_grant',
        idempotencyKey: randomUUID(),
        reason: 'Integration test',
      });
      expect(response.status, await response.clone().text()).toBe(201);
      const created = (await response.json()) as { id: string; secret: string };
      expect(
        (await api('access/claim', 'POST', { secret: created.secret })).status,
      ).toBe(200);
      expect((await entitlement(a)).tier).toBe('pro');
      expect(
        (
          await api(`admin/campaigns/${created.id}/revoke`, 'POST', {
            reason: 'Test revocation',
          })
        ).status,
      ).toBe(200);
      expect((await entitlement(a)).tier).toBe('pro');
      expect(
        (await pool.query('SELECT * FROM operations_audit')).rowCount,
      ).toBeGreaterThan(2);
    });
    it('serializes simultaneous claims and consumes one code only once', async () => {
      await campaign('one');
      const results = await Promise.allSettled([claim(a, 'one'), claim(b, 'one')]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(
        (
          await pool.query<Record<string, unknown>>(
            'SELECT redemptions FROM access_campaign',
          )
        ).rows[0]?.redemptions,
      ).toBe(1);
      expect(
        (await pool.query<Record<string, unknown>>('SELECT * FROM access_grant'))
          .rowCount,
      ).toBe(1);
    });
    it('does not consume a second equal-duration code in concurrent claims', async () => {
      await campaign('first');
      await campaign('second');
      const results = await Promise.allSettled([claim(a, 'first'), claim(a, 'second')]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect((await pool.query('SELECT * FROM access_grant')).rowCount).toBe(1);
    });
    it('counts a grant that starts a moment later when judging a second code', async () => {
      // What a concurrent claim sees: the other claim's grant was stamped with
      // a transaction start time slightly after its own.
      await pool.query<Record<string, unknown>>(
        "INSERT INTO access_grant(account_id,source,starts_at,ends_at) VALUES($1,'invitation',now()+interval '2 seconds',now()+interval '30 days 2 seconds')",
        [a],
      );
      await campaign('late');
      await expect(claim(a, 'late')).rejects.toThrow('access_not_improved');
      expect(
        (
          await pool.query<Record<string, unknown>>(
            'SELECT redemptions FROM access_campaign',
          )
        ).rows[0]?.redemptions,
      ).toBe(0);
    });
    it('rejects expired, revoked and email-restricted codes without consumption', async () => {
      const id = await campaign('limited', 30, 'allowed@example.test');
      await expect(claim(a, 'limited')).rejects.toThrow('access_unavailable');
      await pool.query<Record<string, unknown>>(
        "UPDATE access_campaign SET expires_at=now()-interval '1 day' WHERE id=$1",
        [id],
      );
      await expect(claim(a, 'limited', 'allowed@example.test')).rejects.toThrow(
        'access_unavailable',
      );
      await pool.query<Record<string, unknown>>(
        "UPDATE access_campaign SET expires_at=now()+interval '1 day',status='revoked' WHERE id=$1",
        [id],
      );
      await expect(claim(a, 'limited', 'allowed@example.test')).rejects.toThrow(
        'access_unavailable',
      );
      expect(
        (
          await pool.query<Record<string, unknown>>(
            'SELECT redemptions FROM access_campaign',
          )
        ).rows[0]?.redemptions,
      ).toBe(0);
    });
    it('does not shorten paid rights or consume a non-improving code', async () => {
      await pool.query<Record<string, unknown>>(
        "INSERT INTO billing_subscription(account_id,provider,provider_subscription_id,provider_product_id,status,billing_interval,current_period_ends_at,provider_event_occurred_at) VALUES($1,'stripe','sub_paid','prod_test','active','year',now()+interval '300 days',now())",
        [a],
      );
      await campaign('gift');
      await expect(claim(a, 'gift')).rejects.toThrow('access_not_improved');
      expect(
        (
          await pool.query<Record<string, unknown>>(
            'SELECT redemptions FROM access_campaign',
          )
        ).rows[0]?.redemptions,
      ).toBe(0);
      await pool.query<Record<string, unknown>>(
        'SELECT recompute_pressay_entitlement($1)',
        [a],
      );
      expect((await entitlement(a)).source).toBe('stripe');
    });
    it('revokes a grant independently and preserves an overlapping paid subscription', async () => {
      await campaign('gift', 90);
      await claim(a, 'gift');
      await pool.query<Record<string, unknown>>(
        "INSERT INTO billing_subscription(account_id,provider,provider_subscription_id,provider_product_id,status,billing_interval,current_period_ends_at,provider_event_occurred_at) VALUES($1,'stripe','sub_paid','prod_test','active','month',now()+interval '20 days',now())",
        [a],
      );
      await pool.query<Record<string, unknown>>(
        'SELECT revoke_pressay_grant(id) FROM access_grant',
      );
      expect((await entitlement(a)).source).toBe('stripe');
    });
    it('retains the first referrer and rejects self-attribution', async () => {
      expect((await attribute()).rows[0]?.ok).toBe(true);
      await pool.query<Record<string, unknown>>(
        "INSERT INTO referral_code(account_id,code) VALUES($1,'SECOND123456')",
        [c],
      );
      expect(
        (
          await pool.query<Record<string, unknown>>(
            "SELECT attribute_pressay_referral($1,'SECOND123456',now()) AS ok",
            [b],
          )
        ).rows[0]?.ok,
      ).toBe(false);
      expect(
        (
          await pool.query<Record<string, unknown>>(
            "SELECT attribute_pressay_referral($1,'ABCDEF123456',now()) AS ok",
            [a],
          )
        ).rows[0]?.ok,
      ).toBe(false);
    });
    it('creates exactly two rewards across duplicate and concurrent payments', async () => {
      await attribute();
      await Promise.all([
        pool.query<Record<string, unknown>>(
          "SELECT record_pressay_referral_payment('in_first',$1,now(),799,'eur')",
          [b],
        ),
        pool.query<Record<string, unknown>>(
          "SELECT record_pressay_referral_payment('in_first',$1,now(),799,'eur')",
          [b],
        ),
      ]);
      await pool.query<Record<string, unknown>>(
        "SELECT record_pressay_referral_payment('in_renewal',$1,now()+interval '30 days',799,'eur')",
        [b],
      );
      expect(
        (await pool.query<Record<string, unknown>>('SELECT * FROM referral_reward'))
          .rowCount,
      ).toBe(2);
      await pool.query<Record<string, unknown>>(
        "UPDATE referral_reward SET status='processing',kind='grant'",
      );
      await pool.query<Record<string, unknown>>(
        'SELECT apply_pressay_referral_grant(id) FROM referral_reward',
      );
      await pool.query<Record<string, unknown>>(
        'SELECT apply_pressay_referral_grant(id) FROM referral_reward',
      );
      expect(
        (await pool.query<Record<string, unknown>>('SELECT * FROM access_grant'))
          .rowCount,
      ).toBe(2);
      await pool.query<Record<string, unknown>>(
        "SELECT reverse_pressay_referral('in_first')",
      );
      expect((await entitlement(a)).tier).toBe('free');
      expect(
        (
          await pool.query<Record<string, unknown>>(
            "SELECT * FROM referral_reward WHERE status='cancelled'",
          )
        ).rowCount,
      ).toBe(2);
    });
    it('keeps applied and uncertain credits in review across repeated reversals', async () => {
      await attribute();
      await pool.query(
        "SELECT record_pressay_referral_payment('in_credit',$1,now(),799,'eur')",
        [b],
      );
      await pool.query(
        "UPDATE referral_reward SET kind='credit',status='applied',stripe_transaction_id='cbtxn_test',applied_at=now() WHERE side='referee'",
      );
      await pool.query(
        "UPDATE referral_reward SET kind='credit',status='failed',first_attempt_at=now(),attempts=1 WHERE side='referrer'",
      );
      for (let delivery = 0; delivery < 3; delivery++) {
        await pool.query("SELECT reverse_pressay_referral('in_credit')");
        expect(
          (
            await pool.query<{ n: number }>(
              "SELECT count(*)::int AS n FROM referral_reward WHERE status='review'",
            )
          ).rows[0]?.n,
        ).toBe(2);
      }
      // Also recover the historical state left by the old repeated-delivery bug.
      await pool.query("UPDATE referral_reward SET status='cancelled'");
      await pool.query("SELECT reverse_pressay_referral('in_credit')");
      expect(
        (
          await pool.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM referral_reward WHERE status='review'",
          )
        ).rows[0]?.n,
      ).toBe(2);
    });
    it('suppresses reward if a refund arrived before the invoice webhook', async () => {
      await attribute();
      await pool.query<Record<string, unknown>>(
        "SELECT reverse_pressay_referral('in_first')",
      );
      await pool.query<Record<string, unknown>>(
        "SELECT record_pressay_referral_payment('in_first',$1,now(),799,'eur')",
        [b],
      );
      expect(
        (await pool.query<Record<string, unknown>>('SELECT * FROM referral_reward'))
          .rowCount,
      ).toBe(0);
    });
    it('erases external identities without allowing a JWT to recreate their account', async () => {
      await pool.query('INSERT INTO account_contact(account_id,email) VALUES($1,$2)', [
        a,
        'verified@example.test',
      ]);
      await pool.query('SELECT request_pressay_account_deletion($1)', [a]);
      await pool.query(
        "UPDATE account_deletion_job SET state='processing' WHERE account_id=$1",
        [a],
      );
      await pool.query('DELETE FROM "user" WHERE id=$1', [a]);
      expect(
        (
          await pool.query<Record<string, unknown>>(
            'SELECT complete_pressay_account_deletion($1) AS completed',
            [a],
          )
        ).rows[0]?.completed,
      ).toBe(true);
      expect(
        (await pool.query('SELECT * FROM account_contact WHERE account_id=$1', [a]))
          .rowCount,
      ).toBe(0);
      await expect(
        pool.query('SELECT bootstrap_pressay_web_account($1)', [a]),
      ).rejects.toThrow('account_not_active');
    });
    it('does not reassign ownership when the original owner is deleted', async () => {
      await pool.query<Record<string, unknown>>(
        'INSERT INTO operations_owner(account_id) VALUES($1)',
        [a],
      );
      await pool.query<Record<string, unknown>>(
        'DELETE FROM pressay_account WHERE id=$1',
        [a],
      );
      await pool.query<Record<string, unknown>>(
        'INSERT INTO operations_owner(account_id) VALUES($1) ON CONFLICT DO NOTHING',
        [b],
      );
      expect(
        (
          await pool.query<Record<string, unknown>>(
            'SELECT account_id FROM operations_owner',
          )
        ).rows,
      ).toEqual([{ account_id: null }]);
    });
  },
);
