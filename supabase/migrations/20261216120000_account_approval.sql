-- Manual account approval without email/SMTP.
-- New auth users are created as `pending`; an administrator approves them from
-- Supabase Dashboard -> Table Editor -> account_approvals.

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA private TO authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.account_approvals (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL DEFAULT '',
  account_type text NOT NULL DEFAULT 'participant' CHECK (account_type IN ('participant', 'club')),
  full_name text,
  club_name text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  reviewed_by text
);

CREATE INDEX IF NOT EXISTS account_approvals_status_idx ON public.account_approvals (status);

ALTER TABLE public.account_approvals ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.account_approvals FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.account_approvals TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.account_approvals TO service_role;

DROP POLICY IF EXISTS account_approvals_select_own ON public.account_approvals;
CREATE POLICY account_approvals_select_own ON public.account_approvals
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- Existing accounts are approved once so current users are not locked out.
-- New accounts are inserted as pending by the trigger below.
INSERT INTO public.account_approvals (user_id, email, account_type, full_name, club_name, status, created_at)
SELECT
  id,
  COALESCE(email, ''),
  CASE WHEN raw_user_meta_data->>'account_type' = 'club' THEN 'club' ELSE 'participant' END,
  raw_user_meta_data->>'full_name',
  raw_user_meta_data->>'club_name',
  'approved',
  COALESCE(created_at, now())
FROM auth.users
ON CONFLICT (user_id) DO NOTHING;

CREATE OR REPLACE FUNCTION private.create_account_approval()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  INSERT INTO public.account_approvals (user_id, email, account_type, full_name, club_name, status)
  VALUES (
    NEW.id,
    COALESCE(NEW.email, ''),
    CASE WHEN NEW.raw_user_meta_data->>'account_type' = 'club' THEN 'club' ELSE 'participant' END,
    NEW.raw_user_meta_data->>'full_name',
    NEW.raw_user_meta_data->>'club_name',
    'pending'
  )
  ON CONFLICT (user_id) DO NOTHING;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.create_account_approval() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS create_account_approval ON auth.users;
CREATE TRIGGER create_account_approval
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION private.create_account_approval();
