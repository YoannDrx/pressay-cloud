-- Two codes claimed at once by the same account could both be consumed.
-- The second claim waits on the entitlement lock, then recomputes with its
-- own transaction start time: when the first claim's transaction started a
-- moment later, its grant "starts in the future" for the second one, is left
-- out of the entitlement, and the second code looks like an improvement.
-- Compare against every live grant of the account, whatever its start.
CREATE OR REPLACE FUNCTION claim_pressay_access(p_account uuid,p_email text,p_hash text)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE c access_campaign%ROWTYPE; v_grant uuid; v_end timestamptz;
BEGIN
  -- All grant writers lock the entitlement first, including concurrent different codes.
  PERFORM 1 FROM entitlement WHERE account_id=p_account FOR UPDATE;
  SELECT * INTO c FROM access_campaign WHERE secret_hash=p_hash FOR UPDATE;
  IF c.id IS NULL OR c.kind<>'access_grant' OR c.status<>'active' OR c.expires_at<=now()
    OR c.redemptions>=c.max_redemptions OR (c.restricted_email IS NOT NULL AND lower(p_email)<>c.restricted_email)
    THEN RAISE EXCEPTION 'access_unavailable'; END IF;
  IF EXISTS(SELECT 1 FROM access_grant WHERE account_id=p_account AND campaign_id=c.id)
    THEN RAISE EXCEPTION 'already_redeemed'; END IF;
  PERFORM recompute_pressay_entitlement(p_account);
  SELECT GREATEST(
      e.valid_until,
      (SELECT max(g.ends_at) FROM access_grant g WHERE g.account_id=p_account AND g.revoked_at IS NULL)
    ) INTO v_end FROM entitlement e WHERE e.account_id=p_account;
  IF v_end>=now()+make_interval(days=>c.duration_days)-interval '1 minute' THEN RAISE EXCEPTION 'access_not_improved'; END IF;
  INSERT INTO access_grant(account_id,campaign_id,source,ends_at)
    VALUES(p_account,c.id,'invitation',now()+make_interval(days=>c.duration_days)) RETURNING id INTO v_grant;
  UPDATE access_campaign SET redemptions=redemptions+1 WHERE id=c.id;
  PERFORM recompute_pressay_entitlement(p_account);
  RETURN v_grant;
END $$;
