-- Step 12: two more club areas, so the area grid has five even rows.
alter type public.club_area add value if not exists 'reception' before 'other';
alter type public.club_area add value if not exists 'outdoor' before 'other';
