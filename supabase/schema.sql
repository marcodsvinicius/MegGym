-- =====================================================================
-- MegGym — estrutura completa do banco no Supabase (Free Tier)
-- Como usar:
--   1) Supabase → SQL Editor → New query → cole TODO este arquivo → Run.
--   2) Depois rode supabase/seed-catalog.sql para popular os 172 exercícios,
--      12 grupos e 3 divisões de fábrica.
--   3) Opcional (para convidar outros admins): rode supabase/convites.sql.
-- Seguro para rodar mais de uma vez (idempotente) e sobre bancos da v1.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Administradores do catálogo
-- ---------------------------------------------------------------------
create table if not exists public.admins (
  email text primary key,
  invite_code text,
  created_at timestamptz not null default now()
);
alter table public.admins add column if not exists invite_code text;
alter table public.admins add column if not exists created_at timestamptz not null default now();

insert into public.admins (email) values ('marcodsvinicius@gmail.com')
on conflict do nothing;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.admins
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;

-- ---------------------------------------------------------------------
-- 2) Catálogo base: grupos musculares e exercícios
-- ---------------------------------------------------------------------
create table if not exists public.groups (
  id         text primary key,
  name       text not null,
  icon       text,
  color      text,
  position   integer not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.exercises (
  id                 text primary key,
  group_id           text not null references public.groups(id) on update cascade on delete restrict,
  name               text not null,
  description        text not null,
  sets               text,
  reps               text not null,
  rest               text,
  difficulty         text check (difficulty in ('iniciante', 'intermediario', 'avancado')),
  type               text not null default 'reps' check (type in ('reps', 'unilateral', 'tempo')),
  equipment          text[] not null default '{}',
  equipment_any      text[] not null default '{}',
  equipment_optional text[] not null default '{}',
  time_per_side      boolean not null default false,
  groups             text[] not null default '{}',
  pattern            text,
  muscles            jsonb,
  joints             jsonb not null default '{}'::jsonb,
  complexity         integer,
  impact             text,
  easier             text,
  harder             text,
  image              text,
  video              text,
  position           integer not null default 0,
  created_at         timestamptz not null default now()
);

-- Migração suave caso a tabela exercises já existisse na v1
alter table public.exercises add column if not exists type text not null default 'reps';
alter table public.exercises add column if not exists equipment text[] not null default '{}';
alter table public.exercises add column if not exists equipment_any text[] not null default '{}';
alter table public.exercises add column if not exists equipment_optional text[] not null default '{}';
alter table public.exercises add column if not exists time_per_side boolean not null default false;
alter table public.exercises add column if not exists groups text[] not null default '{}';
alter table public.exercises add column if not exists pattern text;
alter table public.exercises add column if not exists muscles jsonb;
alter table public.exercises add column if not exists joints jsonb not null default '{}'::jsonb;
alter table public.exercises add column if not exists complexity integer;
alter table public.exercises add column if not exists impact text;
alter table public.exercises add column if not exists easier text;
alter table public.exercises add column if not exists harder text;

create index if not exists exercises_group_id_idx on public.exercises (group_id);

-- ---------------------------------------------------------------------
-- 3) Perfis dos praticantes (1:1 com auth.users)
-- ---------------------------------------------------------------------
create table if not exists public.profiles (
  id             uuid primary key references auth.users(id) on delete cascade,
  display_name   text not null default '',
  age            integer check (age is null or (age >= 10 and age <= 120)),
  sex            text not null default '',
  equipment      text[] not null default '{}',
  style          text not null default 'energia' check (style in ('energia', 'esportivo', 'pink-money', 'arcade')),
  ranking_opt_in boolean not null default true,
  onboarded      boolean not null default false,
  tour_done      boolean not null default false,
  last_backup_at timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create or replace function public.handle_new_user_profile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name)
  values (
    new.id,
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''), split_part(coalesce(new.email, ''), '@', 1))
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile
  after insert on auth.users
  for each row execute function public.handle_new_user_profile();

-- Garante perfil para contas já criadas antes desta migração
insert into public.profiles (id, display_name)
select id, coalesce(nullif(trim(raw_user_meta_data ->> 'display_name'), ''), split_part(coalesce(email, ''), '@', 1))
from auth.users
on conflict (id) do nothing;

-- ---------------------------------------------------------------------
-- 4) Exercícios criados pelo usuário
-- ---------------------------------------------------------------------
create table if not exists public.custom_exercises (
  id                 text primary key,
  owner_id           uuid not null references auth.users(id) on delete cascade,
  created_by         text not null default '',
  group_id           text not null,
  name               text not null,
  description        text not null default '',
  sets               text,
  reps               text,
  rest               text,
  difficulty         text,
  type               text not null default 'reps' check (type in ('reps', 'unilateral', 'tempo')),
  equipment          text[] not null default '{}',
  equipment_any      text[] not null default '{}',
  equipment_optional text[] not null default '{}',
  time_per_side      boolean not null default false,
  image              text,
  video              text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists custom_exercises_owner_idx on public.custom_exercises (owner_id);

-- ---------------------------------------------------------------------
-- 5) Treinos (fichas) e Divisões (estruturas): fábrica + comunidade + privados
--    owner_id NULL = treino/divisão de fábrica do MegGym
-- ---------------------------------------------------------------------
create table if not exists public.workouts (
  id                 text primary key,
  owner_id           uuid references auth.users(id) on delete cascade,
  created_by         text not null default 'MegGym',
  visibility         text not null default 'private' check (visibility in ('private', 'public')),
  name               text not null,
  description        text not null default '',
  notes              text not null default '',
  rest_seconds       integer not null default 60,
  items              jsonb not null default '[]'::jsonb,
  groups             text[] not null default '{}',
  copied_from        text,
  copied_from_name   text,
  copied_from_author text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists workouts_owner_idx on public.workouts (owner_id);
create index if not exists workouts_visibility_idx on public.workouts (visibility);

create table if not exists public.structures (
  id                 text primary key,
  owner_id           uuid references auth.users(id) on delete cascade,
  created_by         text not null default 'MegGym',
  visibility         text not null default 'private' check (visibility in ('private', 'public')),
  name               text not null,
  description        text not null default '',
  duration           integer,
  workout_ids        text[] not null default '{}',
  copied_from        text,
  copied_from_name   text,
  copied_from_author text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists structures_owner_idx on public.structures (owner_id);
create index if not exists structures_visibility_idx on public.structures (visibility);

-- ---------------------------------------------------------------------
-- 6) Histórico de sessões concluídas (privado por usuário; usado pela RPC de ranking)
-- ---------------------------------------------------------------------
create table if not exists public.workout_history (
  id                  text primary key,
  user_id             uuid not null references auth.users(id) on delete cascade,
  session_id          text not null,
  workout_id          text not null,
  workout_name        text not null,
  workout_description text not null default '',
  exercise_count      integer not null default 0 check (exercise_count >= 0),
  note                text not null default '',
  exercises           jsonb not null default '[]'::jsonb,
  started_at          timestamptz not null,
  finished_at         timestamptz not null,
  updated_at          timestamptz not null default now(),
  constraint workout_history_dates_chk check (finished_at >= started_at),
  constraint workout_history_user_session_uk unique (user_id, session_id)
);
create index if not exists workout_history_user_finished_idx on public.workout_history (user_id, finished_at desc);
create index if not exists workout_history_finished_idx on public.workout_history (finished_at desc);

-- ---------------------------------------------------------------------
-- 7) Estado consolidado do app por usuário (otimizado para o Free Tier)
--    Reúne plano seguido, salvos, sessão ativa, descanso, cargas e observações
--    em 1 única linha por usuário para reduzir requisições e egress.
-- ---------------------------------------------------------------------
create table if not exists public.user_app_state (
  user_id        uuid primary key references auth.users(id) on delete cascade,
  plan           jsonb,
  saved          jsonb not null default '{"workouts":[],"structures":[]}'::jsonb,
  active_session jsonb,
  active_rest    jsonb,
  workout_notes  jsonb not null default '{}'::jsonb,
  exercise_notes jsonb not null default '{}'::jsonb,
  exercise_loads jsonb not null default '{}'::jsonb,
  weight_log     jsonb not null default '{}'::jsonb,
  updated_at     timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 8) Segurança (RLS)
-- ---------------------------------------------------------------------
alter table public.admins           enable row level security;
alter table public.groups           enable row level security;
alter table public.exercises        enable row level security;
alter table public.profiles         enable row level security;
alter table public.custom_exercises enable row level security;
alter table public.workouts         enable row level security;
alter table public.structures       enable row level security;
alter table public.workout_history  enable row level security;
alter table public.user_app_state   enable row level security;

-- Catálogo: leitura pública, escrita apenas admins
drop policy if exists "groups: leitura pública" on public.groups;
drop policy if exists "groups: admins escrevem" on public.groups;
create policy "groups: leitura pública" on public.groups for select using (true);
create policy "groups: admins escrevem" on public.groups for all
  to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "exercises: leitura pública" on public.exercises;
drop policy if exists "exercises: admins escrevem" on public.exercises;
create policy "exercises: leitura pública" on public.exercises for select using (true);
create policy "exercises: admins escrevem" on public.exercises for all
  to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "admins: cada um vê o próprio" on public.admins;
create policy "admins: cada um vê o próprio" on public.admins for select
  to authenticated using (lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')));

-- Perfis: 100% privado (ranking usa RPC SECURITY DEFINER sem expor PII)
drop policy if exists "profiles: dono lê" on public.profiles;
drop policy if exists "profiles: dono cria" on public.profiles;
drop policy if exists "profiles: dono edita" on public.profiles;
create policy "profiles: dono lê" on public.profiles for select
  to authenticated using (id = auth.uid());
create policy "profiles: dono cria" on public.profiles for insert
  to authenticated with check (id = auth.uid());
create policy "profiles: dono edita" on public.profiles for update
  to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- Exercícios customizados: apenas do dono
drop policy if exists "custom_exercises: dono gerencia" on public.custom_exercises;
create policy "custom_exercises: dono gerencia" on public.custom_exercises for all
  to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- Treinos: públicos e de fábrica são visíveis; privados só para o dono; só dono/admin escreve
drop policy if exists "workouts: leitura" on public.workouts;
drop policy if exists "workouts: dono cria" on public.workouts;
drop policy if exists "workouts: dono edita" on public.workouts;
drop policy if exists "workouts: dono apaga" on public.workouts;
create policy "workouts: leitura" on public.workouts for select
  to authenticated using (visibility = 'public' or owner_id is null or owner_id = auth.uid());
create policy "workouts: dono cria" on public.workouts for insert
  to authenticated with check (owner_id = auth.uid() or (owner_id is null and public.is_admin()));
create policy "workouts: dono edita" on public.workouts for update
  to authenticated using (owner_id = auth.uid() or (owner_id is null and public.is_admin()))
  with check (owner_id = auth.uid() or (owner_id is null and public.is_admin()));
create policy "workouts: dono apaga" on public.workouts for delete
  to authenticated using (owner_id = auth.uid() or (owner_id is null and public.is_admin()));

-- Divisões: mesmas regras de visibilidade e posse
drop policy if exists "structures: leitura" on public.structures;
drop policy if exists "structures: dono cria" on public.structures;
drop policy if exists "structures: dono edita" on public.structures;
drop policy if exists "structures: dono apaga" on public.structures;
create policy "structures: leitura" on public.structures for select
  to authenticated using (visibility = 'public' or owner_id is null or owner_id = auth.uid());
create policy "structures: dono cria" on public.structures for insert
  to authenticated with check (owner_id = auth.uid() or (owner_id is null and public.is_admin()));
create policy "structures: dono edita" on public.structures for update
  to authenticated using (owner_id = auth.uid() or (owner_id is null and public.is_admin()))
  with check (owner_id = auth.uid() or (owner_id is null and public.is_admin()));
create policy "structures: dono apaga" on public.structures for delete
  to authenticated using (owner_id = auth.uid() or (owner_id is null and public.is_admin()));

-- Histórico e estado consolidado: estritamente privados
drop policy if exists "workout_history: dono gerencia" on public.workout_history;
create policy "workout_history: dono gerencia" on public.workout_history for all
  to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "user_app_state: dono gerencia" on public.user_app_state;
create policy "user_app_state: dono gerencia" on public.user_app_state for all
  to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ---------------------------------------------------------------------
-- 9) Ranking de consistência (RPC SECURITY DEFINER — zero vazamento de PII)
--    Critério:
--      - 10 pts por dia ativo no período
--      -  2 pts por sessão concluída no período (teto de 2 sessões/dia para pontos)
--      -  3 pts por dia de sequência atual (streak, teto de 30 dias)
--    Retorna Top 50 + garante a posição do próprio usuário quando opt-in.
-- ---------------------------------------------------------------------
create or replace function public.get_ranking(
  p_period text default 'week',
  p_tz     text default 'America/Sao_Paulo'
)
returns table (
  rank_pos       integer,
  display_name   text,
  is_me          boolean,
  points         integer,
  sessions_count integer,
  active_days    integer,
  streak_days    integer
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_period text := case when p_period in ('week', 'month', 'all') then p_period else 'week' end;
  v_tz     text := coalesce(nullif(trim(p_tz), ''), 'America/Sao_Paulo');
  v_today  date;
  v_since  date;
begin
  -- Valida o fuso horário informado; se inválido, usa America/Sao_Paulo
  if not exists (select 1 from pg_timezone_names where name = v_tz) then
    v_tz := 'America/Sao_Paulo';
  end if;

  v_today := (now() at time zone v_tz)::date;
  v_since := case
    when v_period = 'week'  then date_trunc('week',  now() at time zone v_tz)::date
    when v_period = 'month' then date_trunc('month', now() at time zone v_tz)::date
    else date '1970-01-01'
  end;

  return query
  with eligible_profiles as (
    select p.id, trim(p.display_name) as name, p.created_at
    from public.profiles p
    where p.ranking_opt_in = true
      and p.onboarded = true
      and trim(coalesce(p.display_name, '')) <> ''
  ),
  valid_history as (
    select
      h.user_id,
      (h.finished_at at time zone v_tz)::date as local_day
    from public.workout_history h
    join eligible_profiles ep on ep.id = h.user_id
    where h.exercise_count > 0
      and h.finished_at <= now() + interval '1 day'
  ),
  period_stats as (
    select
      user_id,
      count(*)::integer as sessions_count,
      count(distinct local_day)::integer as active_days
    from valid_history
    where local_day >= v_since
    group by user_id
  ),
  distinct_days as (
    select distinct user_id, local_day
    from valid_history
    where local_day <= v_today
  ),
  numbered_days as (
    select
      user_id,
      local_day,
      row_number() over (partition by user_id order by local_day desc) as rn
    from distinct_days
  ),
  latest_day as (
    select user_id, max(local_day) as last_day
    from distinct_days
    group by user_id
  ),
  streaks as (
    select
      nd.user_id,
      count(*)::integer as streak_days
    from numbered_days nd
    join latest_day ld on ld.user_id = nd.user_id
    where ld.last_day >= (v_today - 1)
      and nd.local_day = (ld.last_day - (nd.rn - 1)::integer)
    group by nd.user_id
  ),
  scored as (
    select
      ep.id,
      ep.name as display_name,
      (ep.id = auth.uid()) as is_me,
      coalesce(ps.sessions_count, 0) as sessions_count,
      coalesce(ps.active_days, 0) as active_days,
      coalesce(st.streak_days, 0) as streak_days,
      (
        coalesce(ps.active_days, 0) * 10
        + least(coalesce(ps.sessions_count, 0), coalesce(ps.active_days, 0) * 2) * 2
        + case when coalesce(ps.active_days, 0) > 0 then least(coalesce(st.streak_days, 0), 30) * 3 else 0 end
      )::integer as points,
      ep.created_at
    from eligible_profiles ep
    left join period_stats ps on ps.user_id = ep.id
    left join streaks st on st.user_id = ep.id
    where coalesce(ps.sessions_count, 0) > 0 or ep.id = auth.uid()
  ),
  ranked as (
    select
      row_number() over (
        order by s.points desc, s.active_days desc, s.streak_days desc, s.sessions_count desc, s.created_at asc
      )::integer as rank_pos,
      s.display_name,
      s.is_me,
      s.points,
      s.sessions_count,
      s.active_days,
      s.streak_days
    from scored s
  )
  select r.rank_pos, r.display_name, r.is_me, r.points, r.sessions_count, r.active_days, r.streak_days
  from ranked r
  where r.rank_pos <= 50 or r.is_me
  order by r.rank_pos asc;
end;
$$;

revoke all on function public.get_ranking(text, text) from public;
grant execute on function public.get_ranking(text, text) to authenticated;

-- ---------------------------------------------------------------------
-- 10) Imagens (Storage): bucket público, só admins enviam/apagam
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('exercise-images', 'exercise-images', true, 5242880,
        array['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
on conflict (id) do nothing;

drop policy if exists "imagens: admins enviam" on storage.objects;
drop policy if exists "imagens: admins alteram" on storage.objects;
drop policy if exists "imagens: admins apagam" on storage.objects;
create policy "imagens: admins enviam" on storage.objects for insert
  to authenticated with check (bucket_id = 'exercise-images' and public.is_admin());
create policy "imagens: admins alteram" on storage.objects for update
  to authenticated using (bucket_id = 'exercise-images' and public.is_admin());
create policy "imagens: admins apagam" on storage.objects for delete
  to authenticated using (bucket_id = 'exercise-images' and public.is_admin());
