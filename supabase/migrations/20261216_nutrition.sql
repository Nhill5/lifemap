-- Nutrition: diet phases with daily targets, meals (Muse plans, the user eats
-- or skips, or adds food), and a daily water total.
-- Every table is owner-only (RLS user_id = auth.uid()), like the rest.

-- A diet phase. The plan for a date is the one whose range contains it.
CREATE TABLE IF NOT EXISTS public.nutrition_plans (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  start_date  date NOT NULL,
  end_date    date,
  kcal        numeric CHECK (kcal IS NULL OR kcal >= 0),
  protein_g   numeric CHECK (protein_g IS NULL OR protein_g >= 0),
  carbs_g     numeric CHECK (carbs_g IS NULL OR carbs_g >= 0),
  fat_g       numeric CHECK (fat_g IS NULL OR fat_g >= 0),
  water_ml    numeric CHECK (water_ml IS NULL OR water_ml >= 0),
  bucket_id   uuid REFERENCES public.buckets(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date IS NULL OR end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS idx_nutrition_plans_user ON public.nutrition_plans(user_id, start_date);

CREATE TABLE IF NOT EXISTS public.meals (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  date        date NOT NULL,
  time        time,
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  items       text CHECK (items IS NULL OR char_length(items) <= 500),
  kcal        numeric CHECK (kcal IS NULL OR kcal >= 0),
  protein_g   numeric CHECK (protein_g IS NULL OR protein_g >= 0),
  carbs_g     numeric CHECK (carbs_g IS NULL OR carbs_g >= 0),
  fat_g       numeric CHECK (fat_g IS NULL OR fat_g >= 0),
  status      text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'eaten', 'skipped', 'dropped')),
  on_plan     boolean NOT NULL DEFAULT true,
  eaten_at    timestamptz,
  added_by    text NOT NULL DEFAULT 'you',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_meals_user_date ON public.meals(user_id, date);

-- One running water total per day.
CREATE TABLE IF NOT EXISTS public.water_logs (
  user_id     uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  date        date NOT NULL,
  ml          numeric NOT NULL DEFAULT 0 CHECK (ml >= 0),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, date)
);

ALTER TABLE public.nutrition_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meals           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.water_logs      ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE POLICY owner_only ON public.nutrition_plans TO authenticated
    USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE POLICY owner_only ON public.meals TO authenticated
    USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE POLICY owner_only ON public.water_logs TO authenticated
    USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.nutrition_plans TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.meals           TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.water_logs      TO authenticated;
