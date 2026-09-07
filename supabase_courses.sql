-- 사부작사부작 - 실제 공공데이터 기반 코스 테이블
-- Supabase 대시보드 > SQL Editor 에서 실행하세요.

create table public.courses (
  id uuid primary key default gen_random_uuid(),
  source text not null,           -- 'park' | 'road'
  type text not null,             -- 'park' | 'alley' (홈 화면 필터 카테고리)
  name text not null,
  address text,
  lat numeric not null,
  lng numeric not null,
  path jsonb,                     -- [{lat,lng}, ...] 도로는 시작~끝 2점, 공원은 null
  area_sqm numeric,               -- 공원 면적(㎡), 도로는 null
  length_m numeric,               -- 도로 연장(m), 공원은 null
  created_at timestamptz not null default now()
);

alter table public.courses enable row level security;
create policy "courses are viewable by everyone" on public.courses for select using (true);
-- 공개 카탈로그라 시드/갱신용으로 anon insert도 열어둡니다 (민감정보 없음).
create policy "anyone can insert courses" on public.courses for insert with check (true);

create index courses_lat_lng_idx on public.courses (lat, lng);
