create table public.animation_projects (
  id text primary key,
  user_id uuid references auth.users(id) on delete cascade default auth.uid(),
  project jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.animation_projects
  add column if not exists user_id uuid references auth.users(id) on delete cascade;
alter table public.animation_projects
  alter column user_id set default auth.uid();

alter table public.animation_projects enable row level security;
revoke all on public.animation_projects from anon;
grant select, insert, update, delete on public.animation_projects to authenticated;

drop policy if exists "Allow anonymous project access" on public.animation_projects;
drop policy if exists "Users manage their own projects" on public.animation_projects;

create policy "Users manage their own projects"
  on public.animation_projects
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create table if not exists public.user_settings (
  user_id uuid primary key references auth.users(id) on delete cascade default auth.uid(),
  preferences jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.user_settings enable row level security;
revoke all on public.user_settings from anon;
grant select, insert, update, delete on public.user_settings to authenticated;

drop policy if exists "Users manage their own settings" on public.user_settings;

create policy "Users manage their own settings"
  on public.user_settings
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
