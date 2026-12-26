-- The budget app's table and the functions it needs. It can share a Supabase project with another app.
-- Each person can only ever see and change their own rows.
create table public.budget_docs (
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  path       text not null check (path ~ '^(months|manual|ticks|rules|refunds|debts|limits|settings|plan|goals|subs|tx/\d{4}-\d\d)$'),
  data       jsonb not null check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 524288),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (user_id, path)
);
alter table public.budget_docs enable row level security;
revoke all on public.budget_docs from public, anon, authenticated;
grant select, insert, update on public.budget_docs to authenticated;
create policy "own rows" on public.budget_docs for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Merges b into a, field by field, so edits made on two devices are both kept.
create or replace function public.merge_json(a jsonb, b jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
begin
  if jsonb_typeof(a) is distinct from 'object' or jsonb_typeof(b) is distinct from 'object' then
    return b;
  end if;
  return a || coalesce(
    (select jsonb_object_agg(e.key, case when a ? e.key then public.merge_json(a -> e.key, e.value) else e.value end)
     from jsonb_each(b) e), '{}'::jsonb);
end $$;
revoke execute on function public.merge_json(jsonb, jsonb) from public, anon;
grant execute on function public.merge_json(jsonb, jsonb) to authenticated;

-- Runs as the signed-in person, so the policy above applies. A null value marks a removed entry.
create function public.save_budget(changes jsonb) returns void
language sql security invoker set search_path = '' as $$
  insert into public.budget_docs as d (path, data)
  select key, value from jsonb_each(changes) order by key
  on conflict (user_id, path) do update
    set data = public.merge_json(d.data, excluded.data), updated_at = clock_timestamp();
$$;
revoke all on function public.save_budget(jsonb) from public, anon;
grant execute on function public.save_budget(jsonb) to authenticated;

-- Optional: linked banks, used only by supabase/functions/bank. Nobody can read this table from the app.
create table public.bank_links (
  id       uuid primary key default gen_random_uuid(),
  user_id  uuid not null references auth.users(id) on delete cascade,
  bank     text not null check (bank in ('hsbc', 'barclays')),
  state    uuid unique,
  session  uuid,
  accounts jsonb not null default '[]',
  headers  jsonb not null default '[]',
  until    timestamptz not null,
  made     timestamptz not null default now()
);
create index bank_links_user on public.bank_links (user_id);
alter table public.bank_links enable row level security;
revoke all on public.bank_links from public, anon, authenticated;
grant select, insert, update, delete on public.bank_links to service_role;
