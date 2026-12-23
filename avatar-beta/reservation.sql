-- Draft only: do not apply to production until the beta has been reviewed.
begin;
create table public.avatar_beta_reservations(
  test_day date primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  reserved_at timestamptz not null default now()
);
alter table public.avatar_beta_reservations enable row level security;
revoke all on public.avatar_beta_reservations from public, anon, authenticated;
grant insert on public.avatar_beta_reservations to service_role;
commit;
