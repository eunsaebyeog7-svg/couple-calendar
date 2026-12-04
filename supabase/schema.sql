-- Supabase 대시보드 > SQL Editor 에 통째로 붙여넣고 한 번 실행하세요. (새 프로젝트 기준)
-- 원칙: 모든 테이블은 RLS 로 막고, 커플 데이터(일정·사진·채팅)는 같은 커플만 봄.
-- auth.users 를 지우면(회원 탈퇴) on delete cascade 로 그 사람 데이터가 함께 지워짐.

-- 새 Supabase 프로젝트는 표 권한을 자동으로 주지 않음 → 로그인한 사용자에게 직접 부여 (실제 허용 범위는 아래 RLS 정책이 정함)
alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;

------------------------------------------------------------------ 프로필 (닉네임)
create table public.profiles (
  id uuid primary key default auth.uid() references auth.users on delete cascade,
  nickname text not null check (char_length(nickname) between 2 and 12),
  created_at timestamptz not null default now()
);
create unique index profiles_nickname_key on public.profiles (lower(nickname));

------------------------------------------------------------------ 커플
create table public.couples (
  id uuid primary key default gen_random_uuid(),
  -- 6자리 랜덤 코드. 충돌하면 new_couple() 이 다시 뽑음.
  code text not null unique default upper(substr(md5(random()::text), 1, 3) || '-' || substr(md5(random()::text), 1, 3)),
  start date,
  colors jsonb not null default '{}'::jsonb,   -- 일정 종류(제목)별 색 {"모닝":"#d9480f"}. set_color() 로만 바꿈
  created_at timestamptz not null default now()
);
create table public.couple_members (
  user_id uuid primary key references auth.users on delete cascade,   -- 한 사람은 한 커플에만
  couple_id uuid not null references public.couples on delete cascade,
  joined_at timestamptz not null default now()
);
create index on public.couple_members (couple_id);

-- 내 커플 id (RLS 에서 재귀 없이 쓰려고 security definer)
create function public.my_couple() returns uuid
language sql stable security definer set search_path = '' as $$
  select couple_id from public.couple_members where user_id = auth.uid()
$$;

------------------------------------------------------------------ 일정 · 기념일 · 오늘의 우리
create table public.events (
  id uuid primary key default gen_random_uuid(),
  couple_id uuid not null references public.couples on delete cascade,
  owner uuid not null default auth.uid() references auth.users on delete cascade,
  shared boolean not null default false,          -- '함께' 일정
  d date not null,
  end_d date,                                     -- 여러 날 일정의 마지막 날
  t time,                                         -- null = 하루 종일
  end_t time,                                     -- 끝나는 시간 (시작보다 이르면 다음 날 끝남, 예: 야간 근무)
  title text not null check (char_length(title) between 1 and 60),
  rep text not null default 'none' check (rep in ('none','weekly','monthly','yearly')),
  imported boolean not null default false,        -- 사진으로 읽어 넣은 일정 (같은 기간을 다시 올리면 바뀜)
  created_at timestamptz not null default now(),
  check (end_d is null or end_d >= d)
);
create index on public.events (couple_id);
create table public.annivs (
  id uuid primary key default gen_random_uuid(),
  couple_id uuid not null references public.couples on delete cascade,
  name text not null check (char_length(name) between 1 and 40),
  d date not null,
  yearly boolean not null default true,
  created_at timestamptz not null default now()
);
create table public.photos (
  couple_id uuid not null references public.couples on delete cascade,
  d date not null,
  path text not null,                             -- Storage 'photos' 버킷: {업로드한 사람 id}/{파일}
  owner uuid not null default auth.uid() references auth.users on delete cascade,
  primary key (couple_id, d)
);
create table public.notes (                       -- 오늘의 한줄: 날짜마다 한 사람에 한 줄
  couple_id uuid not null references public.couples on delete cascade,
  d date not null,
  owner uuid not null default auth.uid() references auth.users on delete cascade,
  body text not null check (char_length(body) between 1 and 100),
  primary key (couple_id, d, owner)
);
create table public.messages (                    -- 둘만의 채팅
  id bigint generated always as identity primary key,
  couple_id uuid not null references public.couples on delete cascade,
  sender uuid not null default auth.uid() references auth.users on delete cascade,
  body text not null check (char_length(body) <= 1000),
  image_path text,                                -- Storage 'photos' 버킷: {보낸 사람 id}/{파일}
  edited boolean not null default false,
  created_at timestamptz not null default now(),
  check (body <> '' or image_path is not null)    -- 글이나 사진 중 하나는 있어야 함
);
create index on public.messages (image_path) where image_path is not null;
create index on public.messages (couple_id, id desc);

alter table public.profiles       enable row level security;
alter table public.couples        enable row level security;
alter table public.couple_members enable row level security;
alter table public.events         enable row level security;
alter table public.annivs         enable row level security;
alter table public.photos         enable row level security;
alter table public.notes          enable row level security;
alter table public.messages       enable row level security;

-- 닉네임은 본인과 연결된 상대만 봄
create policy "read profiles" on public.profiles for select to authenticated
  using (id = auth.uid() or id in (select user_id from public.couple_members where couple_id = public.my_couple()));
create policy "own profile" on public.profiles for insert to authenticated with check (id = auth.uid());
create policy "edit profile" on public.profiles for update to authenticated using (id = auth.uid());

create policy "my couple" on public.couples for select to authenticated using (id = public.my_couple());
create policy "edit couple" on public.couples for update to authenticated using (id = public.my_couple());
revoke update on public.couples from authenticated;
grant update (start) on public.couples to authenticated;           -- 코드는 못 바꿈

create policy "my couple members" on public.couple_members for select to authenticated using (couple_id = public.my_couple());
-- 가입·탈퇴는 아래 함수로만 (insert/delete 정책 없음)

create policy "read events" on public.events for select to authenticated using (couple_id = public.my_couple());
create policy "add events" on public.events for insert to authenticated
  with check (couple_id = public.my_couple() and owner = auth.uid());
create policy "edit events" on public.events for update to authenticated
  using (couple_id = public.my_couple() and (owner = auth.uid() or shared))
  with check (couple_id = public.my_couple());
create policy "delete events" on public.events for delete to authenticated
  using (couple_id = public.my_couple() and (owner = auth.uid() or shared));

create policy "couple annivs" on public.annivs for all to authenticated
  using (couple_id = public.my_couple()) with check (couple_id = public.my_couple());

create policy "read photos" on public.photos for select to authenticated using (couple_id = public.my_couple());
create policy "add photos" on public.photos for insert to authenticated
  with check (couple_id = public.my_couple() and owner = auth.uid());
create policy "replace photos" on public.photos for update to authenticated
  using (couple_id = public.my_couple()) with check (couple_id = public.my_couple() and owner = auth.uid());
create policy "delete photos" on public.photos for delete to authenticated using (couple_id = public.my_couple());

create policy "read notes" on public.notes for select to authenticated using (couple_id = public.my_couple());
create policy "own notes" on public.notes for all to authenticated
  using (couple_id = public.my_couple() and owner = auth.uid()) with check (couple_id = public.my_couple() and owner = auth.uid());

create policy "read messages" on public.messages for select to authenticated using (couple_id = public.my_couple());
-- 사진은 내 폴더에 올린 파일만 붙일 수 있음 (남의 파일 경로를 붙여 읽는 것 방지)
create policy "send messages" on public.messages for insert to authenticated
  with check (couple_id = public.my_couple() and sender = auth.uid()
    and (image_path is null or image_path like auth.uid()::text || '/%'));
create policy "edit messages" on public.messages for update to authenticated
  using (couple_id = public.my_couple() and sender = auth.uid()) with check (couple_id = public.my_couple() and sender = auth.uid());
create policy "delete messages" on public.messages for delete to authenticated
  using (couple_id = public.my_couple() and sender = auth.uid());
revoke update on public.messages from authenticated;
grant update (body, edited) on public.messages to authenticated;   -- 보낸 사람·시각·사진은 못 바꿈

-- 새 커플 공간 (코드가 겹치면 다시 뽑기)
create function public.new_couple() returns public.couples
language plpgsql security definer set search_path = '' as $$
declare c public.couples;
begin
  loop
    begin
      insert into public.couples default values returning * into c;
      return c;
    exception when unique_violation then null;
    end;
  end loop;
end $$;
revoke execute on function public.new_couple() from public, anon, authenticated;

-- 처음 로그인하면 혼자 쓰는 커플 공간을 만들어 둠 (상대가 코드로 들어오면 둘이 됨)
create function public.ensure_couple() returns public.couples
language plpgsql security definer set search_path = '' as $$
declare c public.couples;
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  select * into c from public.couples where id = public.my_couple();
  if found then return c; end if;
  c := public.new_couple();
  insert into public.couple_members (user_id, couple_id) values (auth.uid(), c.id);
  return c;
end $$;

-- 상대 코드로 연결: 내 공간의 일정·기념일·사진을 상대 공간으로 옮기고 합침
create function public.join_couple(p_code text) returns public.couples
language plpgsql security definer set search_path = '' as $$
declare target public.couples; old uuid := public.my_couple();
begin
  select * into target from public.couples where code = upper(trim(p_code));
  if not found then raise exception 'code_not_found'; end if;
  if target.id = old then raise exception 'own_code'; end if;
  if (select count(*) from public.couple_members where couple_id = target.id) >= 2 then raise exception 'couple_full'; end if;
  -- 이미 연결된 사람이 다른 코드를 넣으면 상대 데이터까지 옮겨지므로 막음 (먼저 연결 끊기)
  if (select count(*) from public.couple_members where couple_id = old) >= 2 then raise exception 'already_linked'; end if;
  -- 새로 연결되는 사람이 예전 상대와의 채팅을 못 보게, 연결할 때 채팅은 비우고 시작
  delete from public.messages where couple_id = target.id;
  if old is not null then
    update public.events set couple_id = target.id where couple_id = old;
    update public.annivs set couple_id = target.id where couple_id = old;
    update public.notes set couple_id = target.id where couple_id = old;
    update public.photos set couple_id = target.id
      where couple_id = old and d not in (select d from public.photos where couple_id = target.id);
    if target.start is null then
      update public.couples set start = (select start from public.couples where id = old) where id = target.id returning * into target;
    end if;
    update public.couples set colors = (select colors from public.couples where id = old) || colors where id = target.id returning * into target;
    delete from public.couple_members where user_id = auth.uid();   -- 빈 공간은 아래 트리거가 지움
  end if;
  insert into public.couple_members (user_id, couple_id) values (auth.uid(), target.id);
  return target;
end $$;

-- 일정 종류별 색 정하기 (null = 자동 색으로). 색 형식을 여기서 검사해서 화면에 이상한 값이 못 들어감
create function public.set_color(p_title text, p_color text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_color is not null and p_color !~ '^#[0-9a-f]{6}$' then raise exception 'bad_color'; end if;
  if length(p_title) not between 1 and 60 then raise exception 'bad_title'; end if;
  update public.couples set colors = case when p_color is null then colors - p_title else colors || jsonb_build_object(p_title, p_color) end
  where id = public.my_couple();
end $$;

-- 연결 끊기: 내가 만든 내 일정만 들고 새 공간으로. 함께 일정·기념일·사진은 상대에게 남음.
create function public.leave_couple() returns public.couples
language plpgsql security definer set search_path = '' as $$
declare old uuid := public.my_couple(); c public.couples;
begin
  if old is null then raise exception 'no_couple'; end if;
  if (select count(*) from public.couple_members where couple_id = old) < 2 then raise exception 'not_linked'; end if;
  c := public.new_couple();
  update public.events set couple_id = c.id where couple_id = old and owner = auth.uid() and not shared;
  update public.couple_members set couple_id = c.id, joined_at = now() where user_id = auth.uid();
  return c;
end $$;

-- 마지막 사람이 나가면(연결 이동·탈퇴) 빈 커플 공간과 남은 데이터 삭제
create function public.drop_empty_couple() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.couples c where c.id = old.couple_id
    and not exists (select 1 from public.couple_members m where m.couple_id = c.id);
  return null;
end $$;
create trigger drop_empty_couple after delete or update of couple_id on public.couple_members
  for each row execute function public.drop_empty_couple();

------------------------------------------------------------------ Apple 로그인 탈퇴 처리용 토큰
-- Apple 은 탈퇴 시 토큰 철회(revoke)를 요구. 로그인 직후 받은 refresh token 을 저장해 두고
-- delete-account 함수(service role)만 읽음. 앱은 아래 함수로 쓰기만 가능.
create table public.apple_tokens (
  user_id uuid primary key references auth.users on delete cascade,
  refresh_token text not null,
  updated_at timestamptz not null default now()
);
alter table public.apple_tokens enable row level security;   -- 정책 없음 = 앱에서 못 읽음
create function public.save_apple_token(p_token text) returns void
language sql security definer set search_path = '' as $$
  insert into public.apple_tokens (user_id, refresh_token) values (auth.uid(), p_token)
  on conflict (user_id) do update set refresh_token = excluded.refresh_token, updated_at = now();
$$;

-- 사진으로 읽은 일정 넣기: 그 기간의 내 예전 사진 일정을 지우고 새로 넣음. 한 번에 처리돼서 중간에 실패해도 예전 일정이 남음.
-- security invoker → 위 RLS 정책이 그대로 적용. 직접 입력·수정한 일정(imported=false)과 함께 일정은 건드리지 않음.
create function public.import_events(p_from date, p_to date, p_rows jsonb) returns void
language sql security invoker set search_path = '' as $$
  delete from public.events where owner = auth.uid() and imported and not shared and d between p_from and p_to;
  insert into public.events (couple_id, d, end_d, t, end_t, title, imported)
  select public.my_couple(), (r->>'d')::date, nullif(r->>'end_d', '')::date, nullif(r->>'t', '')::time, nullif(r->>'end_t', '')::time, r->>'title', true
  from jsonb_array_elements(p_rows) r;
$$;

------------------------------------------------------------------ 채팅 알림 (웹 푸시)
create table public.push_subs (                   -- 알림을 켠 기기(브라우저)마다 한 줄. 보내기는 서버 함수 notify 가 함
  endpoint text primary key check (endpoint like 'https://%' and char_length(endpoint) <= 1000),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  p256dh text not null check (char_length(p256dh) <= 200),
  auth text not null check (char_length(auth) <= 100),
  created_at timestamptz not null default now()
);
create index on public.push_subs (user_id);
alter table public.push_subs enable row level security;
create policy "own push" on public.push_subs for select to authenticated using (user_id = auth.uid());
create policy "drop push" on public.push_subs for delete to authenticated using (user_id = auth.uid());
revoke insert, update on public.push_subs from authenticated;
-- 저장은 함수로만: 같은 기기에 다른 사람이 로그인하면 그 기기의 구독은 새로 로그인한 사람 것으로 바뀜
create function public.save_push(p_endpoint text, p_p256dh text, p_auth text) returns void
language sql security definer set search_path = '' as $$
  insert into public.push_subs (endpoint, user_id, p256dh, auth) values (p_endpoint, auth.uid(), p_p256dh, p_auth)
  on conflict (endpoint) do update set user_id = auth.uid(), p256dh = excluded.p256dh, auth = excluded.auth;
$$;

------------------------------------------------------------------ 함수 권한
revoke execute on function public.ensure_couple(), public.join_couple(text), public.leave_couple(),
  public.save_apple_token(text), public.my_couple(), public.import_events(date, date, jsonb), public.set_color(text, text), public.save_push(text, text, text) from public, anon;
grant execute on function public.ensure_couple(), public.join_couple(text), public.leave_couple(),
  public.save_apple_token(text), public.my_couple(), public.import_events(date, date, jsonb), public.set_color(text, text), public.save_push(text, text, text) to authenticated;

------------------------------------------------------------------ 사진 저장소 (Storage)
insert into storage.buckets (id, name, public) values ('photos', 'photos', false);

-- 오늘의 우리·채팅 사진: 내 폴더에만 올리고, 같은 커플이 등록한 사진만 볼 수 있음
create policy "photos upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "photos read" on storage.objects for select to authenticated
  using (bucket_id = 'photos' and ((storage.foldername(name))[1] = auth.uid()::text
    or exists (select 1 from public.photos p where p.path = name and p.couple_id = public.my_couple())
    or exists (select 1 from public.messages m where m.image_path = name and m.couple_id = public.my_couple())));
create policy "photos delete" on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and ((storage.foldername(name))[1] = auth.uid()::text
    or exists (select 1 from public.photos p where p.path = name and p.couple_id = public.my_couple())));
-- ponytail: 연결할 때 날짜가 겹쳐 버려진 사진 파일, 비워진 채팅의 사진 파일은 저장소에 남음(올린 사람만 읽힘, 탈퇴 때 삭제). 쌓이면 주기적 정리 함수 추가.

------------------------------------------------------------------ 실시간 (상대가 바꾸면 바로 반영)
alter publication supabase_realtime add table public.events, public.annivs, public.photos, public.couples, public.couple_members, public.notes, public.messages;
