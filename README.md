# Mój dzień na komputer

Aplikacja na Windows, Maca i Linuksa. Okno pokazuje [mojdzien-xi.vercel.app](https://mojdzien-xi.vercel.app) (Twoja strona na Vercelu),
więc zawsze masz najnowszą wersję i te same profile z PIN-em co na stronie.
Bez internetu otwiera się wbudowana kopia, która zapisuje wpisy tylko na tym komputerze.

## Pobranie

Po każdej zmianie w gałęzi `main` GitHub sam buduje aplikację (zakładka **Actions**, plik do pobrania na dole przebiegu):

- Windows: `Moj-dzien-…-win-x64.exe` (instalator) albo `…-win-x64.zip` (bez instalacji: rozpakuj i uruchom `MojDzien.exe`),
- Mac: `…-mac-….dmg`,
- Linux: `…-linux-….AppImage`.

Aplikacja nie ma podpisu cyfrowego, więc Windows może pokazać okno „System Windows ochronił ten komputer”:
kliknij „Więcej informacji”, potem „Uruchom mimo to”.

## Dla programisty

```
npm install
npm start          # uruchomienie
npm run dist:win   # instalator Windows (najlepiej na Windowsie)
```

Kopia offline to `app/offline.html` (ten sam plik co aplikacja w Claude).

## Strona internetowa (Vercel)

Folder `web/` to ta sama aplikacja jako strona. Vercel buduje ją sam po każdej zmianie w `main`
(projekt z katalogiem głównym `web`).

- `web/index.html`: aplikacja,
- `web/api/mojdzien`: profile z nazwą i PIN-em (wymaga bazy Upstash Redis podpiętej w Vercel, zakładka Storage),
- `web/api/mojdzien/film`: wyszukiwanie filmów (Wikidata, a z kluczem `TMDB_API_KEY` także platformy),
- promocje w zakładce Kody są pobierane z kuplaptopa.pl.
