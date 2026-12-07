-- Quotes & Invoices: follow-up status per quotation (Purchased / Follow up / Call back / Other),
-- set from the dropdown on the quotes list. Separate from the document status (draft/sent/...).
alter table public.lb_quotes add column if not exists follow_status text
  check (follow_status in ('purchased', 'follow_up', 'call_back', 'other'));
