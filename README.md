# Pomiar dachu (early access) – Grupa Dekarska Kowalscy

Przeglądarkowa aplikacja do zdalnego pomiaru dachów z adresu (EGiB + LiDAR GUGiK).

## Struktura
- `/` – frontend (statyczny, vanilla JS, three.js, Google Maps, Supabase). Hosting: GitHub Pages.
- `server/` – backend FastAPI + roofer w Dockerze (`POST /reconstruct`).
  Skopiuj `docker-compose.example.yml` do `docker-compose.yml` i ustaw własny `API_TOKEN` (ten plik jest w .gitignore).
- `schema.sql` – tabele Supabase (profiles, measurements, RLS).

## Uwaga
- Klucze w `config.js` są publiczne z założenia (Supabase publishable, Google Maps ograniczony referrerem).
- Tokenu serwera nigdy nie commitujemy – wpisuje się go w Ustawieniach aplikacji.
- roofer (3DBAG) jest na licencji GPLv3 – ma znaczenie przy użyciu komercyjnym.
