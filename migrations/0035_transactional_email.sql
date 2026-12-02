ALTER TABLE access_campaign DROP CONSTRAINT access_campaign_delivery_check;
ALTER TABLE access_campaign ADD CHECK (delivery IN ('code','link','email'));
ALTER TABLE access_campaign ADD CHECK (delivery <> 'email' OR kind='access_grant');

-- Claims and email events commit together. Resolve verified contact details
-- at dispatch time so this queue never contains addresses or invitation URLs.
CREATE TABLE transactional_email (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 kind text NOT NULL CHECK (kind IN ('welcome','invitation','pro','free','referral','release','payment_due','cancel_scheduled')),
 account_id uuid REFERENCES pressay_account(id) ON DELETE CASCADE,
 campaign_id uuid UNIQUE REFERENCES access_campaign(id) ON DELETE CASCADE,
 reward_id uuid UNIQUE REFERENCES referral_reward(id) ON DELETE CASCADE,
 version text,
 created_at timestamptz NOT NULL DEFAULT now(),
 first_attempt_at timestamptz,
 next_attempt_at timestamptz NOT NULL DEFAULT now(),
 accepted_at timestamptz,
 attempts integer NOT NULL DEFAULT 0,
 CHECK ((kind='referral') = (reward_id IS NOT NULL)),
 CHECK ((kind='invitation') = (campaign_id IS NOT NULL)),
 CHECK (num_nonnulls(account_id,campaign_id)=1)
);
CREATE INDEX transactional_email_ready ON transactional_email(next_attempt_at) WHERE accepted_at IS NULL;

CREATE FUNCTION queue_pressay_email() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='access_campaign' THEN
   INSERT INTO transactional_email(kind,campaign_id) VALUES('invitation',NEW.id) ON CONFLICT(campaign_id) DO NOTHING;
 ELSIF TG_TABLE_NAME='billing_subscription' THEN
   IF NEW.status='past_due' AND OLD.status IS DISTINCT FROM NEW.status THEN
     INSERT INTO transactional_email(kind,account_id) VALUES('payment_due',NEW.account_id);
   END IF;
   IF NEW.cancel_at_period_end AND NOT OLD.cancel_at_period_end THEN
     INSERT INTO transactional_email(kind,account_id) VALUES('cancel_scheduled',NEW.account_id);
   END IF;
 ELSIF TG_TABLE_NAME='entitlement' THEN
   INSERT INTO transactional_email(kind,account_id) VALUES(NEW.tier,NEW.account_id);
 ELSIF TG_TABLE_NAME='account_contact' THEN
   INSERT INTO transactional_email(kind,account_id) VALUES('welcome',NEW.account_id);
 ELSE
   INSERT INTO transactional_email(kind,account_id,reward_id) VALUES('referral',NEW.account_id,NEW.id) ON CONFLICT(reward_id) DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER new_invitation_email AFTER INSERT ON access_campaign FOR EACH ROW
 WHEN (NEW.status='active' AND NEW.delivery='email') EXECUTE FUNCTION queue_pressay_email();
CREATE TRIGGER invitation_email AFTER UPDATE OF status ON access_campaign FOR EACH ROW
 WHEN (NEW.status='active' AND OLD.status<>'active' AND NEW.delivery='email') EXECUTE FUNCTION queue_pressay_email();
CREATE TRIGGER billing_update_email AFTER UPDATE OF status,cancel_at_period_end ON billing_subscription FOR EACH ROW
 WHEN (NEW.provider='stripe') EXECUTE FUNCTION queue_pressay_email();
CREATE TRIGGER tier_email AFTER UPDATE OF tier ON entitlement FOR EACH ROW
 WHEN (NEW.tier IS DISTINCT FROM OLD.tier) EXECUTE FUNCTION queue_pressay_email();
CREATE TRIGGER welcome_email AFTER INSERT ON account_contact FOR EACH ROW EXECUTE FUNCTION queue_pressay_email();
CREATE TRIGGER referral_email AFTER UPDATE OF status ON referral_reward FOR EACH ROW
 WHEN (NEW.status='applied' AND OLD.status<>'applied') EXECUTE FUNCTION queue_pressay_email();

CREATE TABLE release_email_subscriber (
 account_id uuid PRIMARY KEY REFERENCES pressay_account(id) ON DELETE CASCADE,
 locale text NOT NULL CHECK (locale IN ('fr','en')),
 subscribed_at timestamptz NOT NULL DEFAULT now()
);
-- Separate from the short-lived dispatch queue so its retention cannot
-- reannounce the latest release to the same subscriber.
CREATE TABLE release_email_notice (
 account_id uuid REFERENCES pressay_account(id) ON DELETE CASCADE,
 version text NOT NULL,
 PRIMARY KEY (account_id,version)
);
