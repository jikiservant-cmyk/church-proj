-- Church Projection — Supabase schema (already applied to your project).
-- Re-run in the Supabase SQL editor if you ever reset the database.

create table if not exists bible_verses (
  id bigint generated always as identity primary key,
  book text not null,
  chapter int not null,
  verse int not null,
  reference text not null,
  luganda text not null,
  english text not null,
  created_at timestamptz default now()
);
create index if not exists bible_verses_luganda_idx
  on bible_verses using gin (to_tsvector('simple', lower(luganda)));

create table if not exists songs (
  id bigint generated always as identity primary key,
  title text not null,
  author text,
  language text default 'lug',
  lyrics text not null,
  created_at timestamptz default now()
);

create table if not exists projection_state (
  id int primary key default 1,
  mode text not null default 'idle',
  payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz default now()
);
insert into projection_state (id, mode, payload)
  values (1, 'idle', '{}'::jsonb)
  on conflict (id) do nothing;

alter publication supabase_realtime add table projection_state;

-- Anonymous (browser anon key) access policies for this internal tool.
alter table if exists projection_state enable row level security;
drop policy if exists anon_all_projection_state on projection_state;
create policy anon_all_projection_state on projection_state for all to anon using (true) with check (true);

alter table if exists bible_verses enable row level security;
drop policy if exists anon_read_bible_verses on bible_verses;
create policy anon_read_bible_verses on bible_verses for select to anon using (true);

alter table if exists songs enable row level security;
drop policy if exists anon_all_songs on songs;
create policy anon_all_songs on songs for all to anon using (true) with check (true);

-- Sample seed data.
insert into bible_verses (book, chapter, verse, reference, luganda, english) values
('Yokana', 3, 16, 'Yokana 3:16', 'Kubanga Katonda yatagaza ensi nnyo, n''awa Omwana we yekka azaliddwa, baliwo abamukkiriza balye okutaggwaawo, wabula balabe obulamu obutaggwaawo.', 'For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.'),
('Zabbuli', 23, 1, 'Zabbuli 23:1', 'Mukama ye mufuleeze wange, sirina kubula.', 'The Lord is my shepherd; I shall not want.'),
('Bafiripi', 4, 13, 'Bafiripi 4:13', 'Nsobola byonna mu Oyo ampulira amaanyi, Kristo.', 'I can do all things through Christ who strengthens me.'),
('Yeremiya', 29, 11, 'Yeremiya 29:11', 'Kubanga mbitegedde ebirowoozo bye ndowooza mbisoboledde, by''emirembe ne si by''okubiwa, okubawa essuubi n''obulokozi.', 'For I know the thoughts that I think toward you, saith the Lord, thoughts of peace, and not of evil, to give you an expected end.'),
('Baroma', 8, 28, 'Baroma 8:28', 'Era tuumye nti eri abagazi ba Katonda byonna bibeegatta ku kirungi, abo abayitiddwa okusinza ekigendererwa kye.', 'And we know that all things work together for good to them that love God, to them who are the called according to his purpose.');

insert into songs (title, author, language, lyrics) values
('Tukutendereza', null, 'lug', 'Tukutendereza, Mukama\nTukwebaza, Ssaabasajja\nOli wungi nnyo, Yesu wange\nTukutendereza, Mukama'),
('Yesu Ssiwa', null, 'lug', 'Yesu ssiwa, ompulira amaanyi\nToliwa, ggwe Okuwona\nNkwatibwa, mu mikono gyo\nYesu ssiwa, ompulira amaanyi'),
('Katonda Omwana', null, 'lug', 'Katonda Omwana, nkwatibwa\nMu kuyita okwo, nsobola\nGgwe Ompulira amaanyi\nKatonda Omwana, nkwatibwa');
