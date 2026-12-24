create table if not exists invoices (
  id          uuid primary key default gen_random_uuid(),
  filename    text not null,
  sha256      text not null unique,
  pdf         bytea not null,
  status      text not null default 'reading' check (status in ('reading', 'read', 'failed')),
  segments    jsonb,
  extraction  jsonb,
  -- Which model read it, from where, at what cost.
  reader      jsonb,
  -- The last answer of the rules. Approval asks them again.
  decision    jsonb,
  error       text,
  rejected_by text,
  created_at  timestamptz not null default now()
);

-- One approved action. Its id is the reference the ERP keeps, and it never changes.
create table if not exists operations (
  id              uuid primary key default gen_random_uuid(),
  invoice_id      uuid not null unique references invoices,
  supplier_id     text not null,
  invoice_key     text not null,
  bill            jsonb not null,
  args_hash       text not null,
  approver        text not null,
  note            text,
  grant_token     text not null,
  state           text not null default 'approved' check (state in ('approved', 'posting', 'unknown', 'posted', 'refused', 'parked')),
  -- Counts every claim and never goes back. A worker may only write while this is still its number.
  attempt         int  not null default 0,
  tries_left      int  not null,
  lease_until     timestamptz,
  next_attempt_at timestamptz not null default now(),
  bill_id         text,
  last_error      text,
  crash_demo      boolean not null default false,
  created_at      timestamptz not null default now(),
  -- The same invoice in two PDFs is still one invoice.
  unique (supplier_id, invoice_key)
);
create index if not exists operations_due on operations (next_attempt_at) where state in ('approved', 'posting', 'unknown');

create table if not exists events (
  id         bigint generated always as identity primary key,
  invoice_id uuid not null references invoices,
  kind       text not null,
  actor      text not null,
  detail     text not null default '',
  at         timestamptz not null default clock_timestamp()
);
create index if not exists events_invoice on events (invoice_id, id);

create or replace function events_are_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'events are append-only';
end $$;
create or replace trigger events_no_change before update or delete on events for each row execute function events_are_append_only();
create or replace trigger events_no_truncate before truncate on events for each statement execute function events_are_append_only();
