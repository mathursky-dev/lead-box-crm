-- Quotes & Invoices: attach files (proposal PDF, video, images...) to a quotation.
-- Files stay normal Documents (lb-docs bucket, Documents library, inbox "Select from Documents");
-- quote_id just links them to a quotation. Deleting the quotation keeps the files in the library.
alter table public.lb_documents add column if not exists quote_id uuid references public.lb_quotes(id) on delete set null;
create index if not exists lb_documents_quote on public.lb_documents (quote_id) where quote_id is not null;
