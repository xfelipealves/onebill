create table if not exists bills (
  id             bigint generated always as identity (start with 1001) primary key,
  external_ref   text,
  -- Equal to external_ref. Null only when the fault harness plays an ERP that has no unique key.
  unique_ref     text unique,
  supplier_id    text   not null,
  invoice_number text   not null,
  invoice_date   date   not null,
  due_date       date,
  po_number      text,
  currency       text   not null,
  total_cents    bigint not null,
  bank_account   text,
  created_at     timestamptz not null default now()
);
create index if not exists bills_supplier on bills (supplier_id);
create index if not exists bills_ref on bills (external_ref);
