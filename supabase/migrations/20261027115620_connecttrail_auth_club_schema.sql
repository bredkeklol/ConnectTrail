-- ConnectTrail authentication and club onboarding schema.
-- Apply with the Supabase CLI or paste this migration into the Supabase SQL editor.

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA public TO authenticated, service_role;
GRANT USAGE ON SCHEMA private TO authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name text,
  phone text,
  avatar_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.clubs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(trim(name)) >= 2),
  logo_url text,
  description text,
  country text,
  city text,
  district text,
  address text,
  phone text,
  email text,
  website text,
  created_by uuid NOT NULL REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  instagram text,
  facebook text
);

CREATE TABLE IF NOT EXISTS public.club_members (
  club_id uuid NOT NULL REFERENCES public.clubs(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  member_role text NOT NULL DEFAULT 'member' CHECK (member_role IN ('admin', 'assistant', 'member')),
  membership_status text NOT NULL DEFAULT 'pending' CHECK (membership_status IN ('pending', 'approved', 'rejected')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  display_name text,
  phone text,
  avatar_url text,
  PRIMARY KEY (club_id, user_id)
);

CREATE INDEX IF NOT EXISTS clubs_created_by_idx ON public.clubs (created_by);
CREATE INDEX IF NOT EXISTS club_members_user_id_idx ON public.club_members (user_id);

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clubs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.club_members ENABLE ROW LEVEL SECURITY;

-- This helper lives in the non-exposed private schema to avoid recursive
-- club_members RLS checks. The fixed empty search_path prevents object shadowing.
CREATE OR REPLACE FUNCTION private.is_club_manager(p_club_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.club_members cm
    WHERE cm.club_id = p_club_id
      AND cm.user_id = (SELECT auth.uid())
      AND cm.membership_status = 'approved'
      AND cm.member_role IN ('admin', 'assistant')
  );
$function$;

REVOKE ALL ON FUNCTION private.is_club_manager(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.is_club_manager(uuid) TO authenticated;

DROP POLICY IF EXISTS profiles_select_own ON public.profiles;
CREATE POLICY profiles_select_own ON public.profiles
  FOR SELECT TO authenticated USING (id = (SELECT auth.uid()));
DROP POLICY IF EXISTS profiles_insert_own ON public.profiles;
CREATE POLICY profiles_insert_own ON public.profiles
  FOR INSERT TO authenticated WITH CHECK (id = (SELECT auth.uid()));
DROP POLICY IF EXISTS profiles_update_own ON public.profiles;
CREATE POLICY profiles_update_own ON public.profiles
  FOR UPDATE TO authenticated
  USING (id = (SELECT auth.uid()))
  WITH CHECK (id = (SELECT auth.uid()));

DROP POLICY IF EXISTS clubs_select_authenticated ON public.clubs;
CREATE POLICY clubs_select_authenticated ON public.clubs
  FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS clubs_insert_own ON public.clubs;
CREATE POLICY clubs_insert_own ON public.clubs
  FOR INSERT TO authenticated WITH CHECK (created_by = (SELECT auth.uid()));
DROP POLICY IF EXISTS clubs_update_manager ON public.clubs;
CREATE POLICY clubs_update_manager ON public.clubs
  FOR UPDATE TO authenticated
  USING (created_by = (SELECT auth.uid()) OR private.is_club_manager(id))
  WITH CHECK (created_by = (SELECT auth.uid()) OR private.is_club_manager(id));
DROP POLICY IF EXISTS clubs_delete_manager ON public.clubs;
CREATE POLICY clubs_delete_manager ON public.clubs
  FOR DELETE TO authenticated USING (created_by = (SELECT auth.uid()));

DROP POLICY IF EXISTS club_members_select ON public.club_members;
CREATE POLICY club_members_select ON public.club_members
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR private.is_club_manager(club_id));
DROP POLICY IF EXISTS club_members_insert ON public.club_members;
CREATE POLICY club_members_insert ON public.club_members
  FOR INSERT TO authenticated
  WITH CHECK (
    (user_id = (SELECT auth.uid()) AND member_role = 'member' AND membership_status = 'pending')
    OR
    (user_id = (SELECT auth.uid()) AND member_role = 'admin' AND membership_status = 'approved'
      AND EXISTS (
        SELECT 1 FROM public.clubs c
        WHERE c.id = club_members.club_id AND c.created_by = (SELECT auth.uid())
      ))
  );
DROP POLICY IF EXISTS club_members_update_manager ON public.club_members;
CREATE POLICY club_members_update_manager ON public.club_members
  FOR UPDATE TO authenticated
  USING (private.is_club_manager(club_id))
  WITH CHECK (private.is_club_manager(club_id));
DROP POLICY IF EXISTS club_members_delete ON public.club_members;
CREATE POLICY club_members_delete ON public.club_members
  FOR DELETE TO authenticated
  USING (user_id = (SELECT auth.uid()) OR private.is_club_manager(club_id));

REVOKE ALL ON public.profiles, public.clubs, public.club_members FROM anon;
GRANT SELECT, INSERT, UPDATE ON public.profiles TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.clubs, public.club_members TO authenticated, service_role;

-- Keep the app's existing profile-to-membership display/photo sync on fresh installs.
CREATE OR REPLACE FUNCTION private.sync_profile_media_to_memberships()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  UPDATE public.club_members
  SET display_name = NEW.full_name,
      phone = NEW.phone,
      avatar_url = NEW.avatar_url
  WHERE user_id = NEW.id;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.sync_profile_media_to_memberships() FROM PUBLIC, anon, authenticated;
DO $trigger$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'sync_profile_media_to_memberships'
      AND tgrelid = 'public.profiles'::regclass
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER sync_profile_media_to_memberships
      AFTER UPDATE OF full_name, phone, avatar_url ON public.profiles
      FOR EACH ROW EXECUTE FUNCTION private.sync_profile_media_to_memberships();
  END IF;
END;
$trigger$;
