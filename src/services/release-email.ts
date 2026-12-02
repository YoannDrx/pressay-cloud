import { z } from 'zod';
import { getSql } from '../db/client.js';
import { accountId } from './operations.js';

export async function releaseEmailSubscribed(userId: string) {
  const account = await accountId(userId);
  const rows = await getSql().query(
    'SELECT 1 FROM release_email_subscriber WHERE account_id=$1',
    [account],
  );
  return rows.length > 0;
}

export async function setReleaseEmails(userId: string, locale: 'fr' | 'en' | null) {
  const account = await accountId(userId);
  if (locale === null) {
    await getSql().query('DELETE FROM release_email_subscriber WHERE account_id=$1', [
      account,
    ]);
  } else {
    await getSql().query(
      `INSERT INTO release_email_subscriber(account_id,locale) VALUES($1,$2)
      ON CONFLICT(account_id) DO UPDATE SET locale=excluded.locale`,
      [account, locale],
    );
  }
}

const releaseInfo = z.object({
  tag_name: z.string().regex(/^v?\d+\.\d+\.\d+$/),
  published_at: z.iso.datetime(),
  draft: z.literal(false),
  prerelease: z.literal(false),
});

export async function queueLatestRelease() {
  const sql = getSql();
  if (!(await sql.query('SELECT 1 FROM release_email_subscriber LIMIT 1')).length)
    return 0;
  const response = await fetch(
    'https://api.github.com/repos/YoannDrx/pressay/releases/latest',
    {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Pressay-release-email',
      },
      signal: AbortSignal.timeout(6000),
    },
  );
  if (!response.ok) throw new Error('Public release feed unavailable');
  const release = releaseInfo.parse(await response.json());
  const rows = await sql.query(
    `WITH recipients AS (
      INSERT INTO release_email_notice(account_id,version)
      SELECT account_id,$1 FROM release_email_subscriber WHERE subscribed_at<$2::timestamptz
      ON CONFLICT DO NOTHING RETURNING account_id
    ) INSERT INTO transactional_email(kind,account_id,version)
      SELECT 'release',account_id,$1 FROM recipients RETURNING id`,
    [release.tag_name, release.published_at],
  );
  return rows.length;
}
