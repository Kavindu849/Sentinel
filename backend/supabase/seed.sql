-- ============================================================================
-- Seed data for development.
-- Lookup tables (materials, subjects), one sample library, sample catalog
-- entries, and shelf locations.
-- The first system_admin must be created via `npm run create-sysadmin`.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Materials
-- ----------------------------------------------------------------------------
insert into public.materials (name) values
  ('Book'),
  ('Magazine'),
  ('Newspaper'),
  ('Audiobook'),
  ('Reference')
on conflict (name) do nothing;

-- ----------------------------------------------------------------------------
-- Subjects (Dewey-style top-level)
-- ----------------------------------------------------------------------------
insert into public.subjects (name) values
  ('General'),
  ('Philosophy'),
  ('Religion'),
  ('Social Sciences'),
  ('Languages'),
  ('Science'),
  ('Technology'),
  ('Arts'),
  ('Literature'),
  ('History')
on conflict (name) do nothing;

-- ----------------------------------------------------------------------------
-- Sample library + shelves
-- ----------------------------------------------------------------------------
insert into public.libraries (name, city, address, contact_email, contact_phone, operating_hours, description)
values (
  'Colombo Public Library',
  'Colombo',
  'Sir Marcus Fernando Mawatha, Colombo 7',
  'info@cpl.example.lk',
  '+94 11 269 5156',
  'Mon-Fri 09:00-19:00, Sat 09:00-13:00',
  'Sample seed library for the demo.'
)
on conflict (name) do nothing;

insert into public.shelf_locations (library_id, code, description)
select l.id, c.code, c.description from public.libraries l
cross join (values
  ('A-01', 'Fiction'),
  ('A-02', 'Non-fiction'),
  ('B-01', 'Childrens'),
  ('C-01', 'Reference'),
  ('D-01', 'Periodicals')
) as c(code, description)
where l.name = 'Colombo Public Library'
on conflict (library_id, code) do nothing;

-- ----------------------------------------------------------------------------
-- Sample catalog items (titles)
-- ----------------------------------------------------------------------------
with mat as (
  select
    (select id from public.materials where name='Book')      as book,
    (select id from public.materials where name='Reference') as reference
), subj as (
  select
    (select id from public.subjects where name='Literature') as lit,
    (select id from public.subjects where name='Science')    as sci,
    (select id from public.subjects where name='History')    as hist,
    (select id from public.subjects where name='Technology') as tech,
    (select id from public.subjects where name='General')    as gen
)
insert into public.catalog_items (title, author, isbn, language, publication_year, material_id, subject_id, description)
select v.title, v.author, v.isbn, v.lang, v.year, v.mid, v.sid, v.descr
from (values
  ('Reef',                               'Romesh Gunesekera', '9781862073080', 'en', 1994, (select book from mat),      (select lit  from subj), 'A coming-of-age novel set in Sri Lanka.'),
  ('Anil''s Ghost',                       'Michael Ondaatje',  '9780375724374', 'en', 2000, (select book from mat),      (select lit  from subj), 'A novel about a forensic anthropologist returning to Sri Lanka.'),
  ('A Brief History of Time',            'Stephen Hawking',   '9780553380163', 'en', 1988, (select book from mat),      (select sci  from subj), 'Popular cosmology classic.'),
  ('Sapiens: A Brief History of Humankind','Yuval Noah Harari','9780099590088', 'en', 2014, (select book from mat),      (select hist from subj), 'Wide-ranging history of our species.'),
  ('Clean Code',                         'Robert C. Martin',  '9780132350884', 'en', 2008, (select book from mat),      (select tech from subj), 'A handbook of agile software craftsmanship.'),
  ('The Pragmatic Programmer',           'Andrew Hunt',       '9780201616224', 'en', 1999, (select book from mat),      (select tech from subj), 'Foundational software engineering book.'),
  ('Oxford English Dictionary',          null,                '9780198611868', 'en', 1989, (select reference from mat), (select gen  from subj), 'Comprehensive English dictionary.'),
  ('History of Sri Lanka',               'K. M. de Silva',    '9789558095010', 'en', 2005, (select book from mat),      (select hist from subj), 'Authoritative history of Sri Lanka.')
) as v(title, author, isbn, lang, year, mid, sid, descr)
on conflict (isbn) do nothing;

-- ----------------------------------------------------------------------------
-- Sample library_items + copies (for the seeded library)
-- ----------------------------------------------------------------------------
insert into public.library_items (library_id, catalog_item_id, shelf_location_id)
select l.id, ci.id, sl.id
from public.libraries l
join public.catalog_items ci on true
left join public.shelf_locations sl on sl.library_id = l.id and sl.code =
  case
    when ci.subject_id = (select id from public.subjects where name='Literature') then 'A-01'
    when ci.subject_id = (select id from public.subjects where name='General')    then 'C-01'
    else 'A-02'
  end
where l.name = 'Colombo Public Library'
on conflict (library_id, catalog_item_id) do nothing;

-- 2 copies per library_item, sequential barcodes
do $$
declare
  r record;
  i int;
begin
  for r in
    select li.id as lid, l.name as lname, ci.title as title
    from public.library_items li
    join public.libraries l on l.id = li.library_id
    join public.catalog_items ci on ci.id = li.catalog_item_id
    where l.name = 'Colombo Public Library'
  loop
    for i in 1..2 loop
      insert into public.copies (library_item_id, barcode, status)
      values (
        r.lid,
        'CMB-' || left(replace(r.lid::text, '-', ''), 8) || '-' || i,
        'available'
      )
      on conflict (barcode) do nothing;
    end loop;
  end loop;
end $$;
