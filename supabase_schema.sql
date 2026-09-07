-- 사부작사부작 - Supabase 스키마 (v2)
-- 아이디/비밀번호 기반 자체 로그인 (Supabase Auth 이메일 인증 대신)
-- Supabase 대시보드 > SQL Editor 에서 이 파일 내용을 통째로 붙여넣고 실행하세요.
-- (v1 스키마를 이미 실행하셨다면 아래 drop 구문이 그걸 정리해줘요)

drop function if exists public.signup_user(text, text, text, text, text, text, text);
drop function if exists public.login_user(text, text);
drop function if exists public.change_password(text, text, text);
drop function if exists public.complete_walk(text, text, text, numeric, int, int, text);
drop table if exists public.course_reviews cascade;
drop table if exists public.walk_records cascade;
drop table if exists public.profiles cascade;

-- 1) 회원 프로필 (아이디를 기본키로 사용)
create table public.profiles (
  id text primary key,               -- 사용자가 정한 아이디
  password text not null,            -- RPC 함수 안에서만 다뤄지고 외부에는 노출 안 됨
  name text not null,
  birth text,
  phone text,
  address text,
  hood text,                         -- 동네 인증 시 저장되는 짧은 동 이름 (예: 성수1가동)
  stamps int not null default 0,
  stamp_total int not null default 12,
  walks int not null default 0,
  dist_km numeric not null default 0,
  time_min int not null default 0,
  created_at timestamptz not null default now()
);

-- 2) 산책 기록
create table public.walk_records (
  id bigint generated always as identity primary key,
  user_id text not null references public.profiles(id) on delete cascade,
  course_id text not null,
  course_name text not null,
  dist_km numeric not null,
  duration_min int not null,
  walked_on date not null default current_date,
  created_at timestamptz not null default now()
);

-- 3) 코스 리뷰 (실제 완주 후 남긴 리뷰만 저장)
create table public.course_reviews (
  id bigint generated always as identity primary key,
  course_id text not null,
  user_id text not null references public.profiles(id) on delete cascade,
  user_name text not null,
  rating int not null check (rating between 1 and 5),
  body text,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.walk_records enable row level security;
alter table public.course_reviews enable row level security;

create policy "public read profiles" on public.profiles for select using (true);
create policy "public read walk records" on public.walk_records for select using (true);
create policy "public read reviews" on public.course_reviews for select using (true);

-- 랭킹에 필요한 컬럼만 공개 (비밀번호/전화번호/주소/생년월일은 숨김)
revoke all on public.profiles from anon, authenticated;
grant select (id, name, hood, stamps, stamp_total, walks, dist_km, time_min, created_at) on public.profiles to anon, authenticated;

revoke all on public.walk_records from anon, authenticated;
grant select on public.walk_records to anon, authenticated;

revoke all on public.course_reviews from anon, authenticated;
grant select on public.course_reviews to anon, authenticated;

-- ---------- RPC 함수 (쓰기는 전부 이 함수들을 통해서만) ----------

create or replace function public.signup_user(
  p_id text, p_pw text, p_name text, p_birth text, p_phone text, p_address text, p_hood text
) returns table(id text, name text, hood text, stamps int, stamp_total int, walks int, dist_km numeric, time_min int)
language plpgsql security definer as $$
begin
  if exists (select 1 from public.profiles pr where pr.id = p_id) then
    raise exception 'duplicate_id';
  end if;
  insert into public.profiles(id, password, name, birth, phone, address, hood)
  values (p_id, p_pw, p_name, p_birth, p_phone, p_address, p_hood);
  return query
    select pr.id, pr.name, pr.hood, pr.stamps, pr.stamp_total, pr.walks, pr.dist_km, pr.time_min
    from public.profiles pr where pr.id = p_id;
end; $$;

create or replace function public.login_user(p_id text, p_pw text)
returns table(id text, name text, hood text, stamps int, stamp_total int, walks int, dist_km numeric, time_min int)
language plpgsql security definer as $$
begin
  return query
    select pr.id, pr.name, pr.hood, pr.stamps, pr.stamp_total, pr.walks, pr.dist_km, pr.time_min
    from public.profiles pr where pr.id = p_id and pr.password = p_pw;
end; $$;

create or replace function public.change_password(p_id text, p_old_pw text, p_new_pw text)
returns boolean language plpgsql security definer as $$
declare affected int;
begin
  update public.profiles set password = p_new_pw where id = p_id and password = p_old_pw;
  get diagnostics affected = row_count;
  return affected > 0;
end; $$;

create or replace function public.complete_walk(
  p_user_id text, p_course_id text, p_course_name text, p_dist_km numeric, p_duration_min int,
  p_rating int, p_review text
) returns table(stamps int, stamp_total int, walks int, dist_km numeric, time_min int)
language plpgsql security definer as $$
begin
  update public.profiles set
    stamps = least(profiles.stamp_total, profiles.stamps + 1),
    walks = profiles.walks + 1,
    dist_km = profiles.dist_km + p_dist_km,
    time_min = profiles.time_min + p_duration_min
  where profiles.id = p_user_id;

  insert into public.walk_records(user_id, course_id, course_name, dist_km, duration_min)
  values (p_user_id, p_course_id, p_course_name, p_dist_km, p_duration_min);

  if p_review is not null and length(trim(p_review)) > 0 then
    insert into public.course_reviews(course_id, user_id, user_name, rating, body)
    select p_course_id, p_user_id, pr.name, p_rating, p_review from public.profiles pr where pr.id = p_user_id;
  end if;

  return query
    select pr.stamps, pr.stamp_total, pr.walks, pr.dist_km, pr.time_min
    from public.profiles pr where pr.id = p_user_id;
end; $$;

grant execute on function public.signup_user(text, text, text, text, text, text, text) to anon, authenticated;
grant execute on function public.login_user(text, text) to anon, authenticated;
grant execute on function public.change_password(text, text, text) to anon, authenticated;
grant execute on function public.complete_walk(text, text, text, numeric, int, int, text) to anon, authenticated;
