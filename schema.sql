create table public.animation_projects (
  id text primary key,
  project jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.animation_projects enable row level security;
grant select, insert, update, delete on public.animation_projects to anon;

create policy "Allow anonymous project access"
  on public.animation_projects
  for all
  to anon
  using (true)
  with check (true);
