-- Schachlernen: Konten, beanspruchte Chess.com-Profile und synchronisierte Trainingsdaten

-- Ein Profil pro Konto. chess_username wird nur von der Edge Function "claim" gesetzt (Service-Rolle),
-- nachdem der Besitz des Chess.com-Profils bewiesen wurde. Eindeutig: ein Chess.com-Profil gehört höchstens einem Konto.
create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  chess_username text unique,
  chess_verified_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;
create policy "Eigenes Profil lesen" on public.profiles
  for select to authenticated using ((select auth.uid()) = id);

-- Offene Beanspruchung: Code, den der Nutzer in sein Chess.com-Profil einträgt.
create table public.claims (
  user_id uuid primary key references auth.users on delete cascade,
  chess_username text not null,
  code text not null,
  created_at timestamptz not null default now()
);
alter table public.claims enable row level security;
create policy "Eigenen Claim lesen" on public.claims
  for select to authenticated using ((select auth.uid()) = user_id);

-- Trainingsdaten (Fehler-Scan, Aufgabenfortschritt, Wochenplan, Einstellungen) für den Abgleich zwischen Geräten.
create table public.user_data (
  user_id uuid primary key references auth.users on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.user_data enable row level security;
create policy "Eigene Daten lesen" on public.user_data
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Eigene Daten anlegen" on public.user_data
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Eigene Daten ändern" on public.user_data
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Profil automatisch bei der Registrierung anlegen.
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id) values (new.id);
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();
