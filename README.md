# Navigatore Navetta

Navigatore per i giri della navetta di Capodanno a Carpi. Scegli un giro di andata o di ritorno, premi **Avvia** e ti guida fermata per fermata, con le indicazioni a voce in italiano.

- **La mappa è dentro l'app**: solo la parte di Carpi con gli indirizzi dei giri. Non usa Google Maps né altri servizi esterni.
- **La posizione arriva solo dal GPS del telefono** e non esce dal telefono.
- **I percorsi si calcolano sul telefono**, anche quando sbagli strada. Dopo la prima apertura funziona senza internet.
- **È protetta da password**, perché contiene nomi e indirizzi di casa.

## Metterlo online (una volta sola)

Il GPS funziona solo da un indirizzo `https://`, quindi l'app va pubblicata su Cloudflare, come il sito delle prenotazioni.

1. Nel pannello Cloudflare vai su *Workers & Pages*, *Create*, *Import a repository* e scegli questo repository.
2. Imposta **Build command** `npm run build` e **Deploy command** `npm run deploy`, con branch `main`.
3. A pubblicazione finita, nel Worker apri *Settings*, *Variables and Secrets* e aggiungi `APP_PASSWORD`, tipo *Secret*, con almeno 8 caratteri. Finché manca, il sito resta chiuso.
4. Apri dal telefono `https://navigatore-navetta.<tuo-sottodominio>.workers.dev`, scrivi la password e consenti la posizione.
5. Facoltativo: dal menu del browser scegli *Aggiungi a schermata Home* per usarla a tutto schermo.

Ogni push su `main` aggiorna l'app da solo. Se cambi `APP_PASSWORD`, tutti i telefoni devono inserirla di nuovo.

## Prima di partire

- **La festa è impostata da Air Fresch, Strada Statale Romana Sud 98.** Se il punto non è giusto, tocca *Sposta la festa* in fondo all'elenco dei giri: cerca il civico, trascina la mappa o premi *Sono qui* quando sei sul posto. Resta salvato su quel telefono; per cambiarlo per tutti, modifica `festa` in `data/places.json`.
- **Prova un giro con Anteprima**: un'auto finta percorre l'itinerario.
- Tieni il telefono in carica e l'app aperta in primo piano: a schermo spento il browser ferma il GPS.

## Cambiare i giri

I giri sono in `data/trips.json`, lo stesso formato del file scaricato dalla pagina admin. Sostituiscilo e fai push. Se compare una via nuova la build si ferma e dice quale, e online resta la versione di prima: aggiungila in `data/places.json` con le sue coordinate. L'ordine delle fermate dentro un giro lo sceglie l'app, prendendo il più veloce.

## Sviluppo

```bash
npm install
npm run dev
```

`npm test` esegue i test, `npm run typecheck` controlla i tipi. Per provare anche la password: copia `.dev.vars.example` in `.dev.vars` e lancia `npm run preview`.

| Cartella | Cosa contiene |
| --- | --- |
| `client/` | l'app: mappa (`mapstyle.ts`), percorsi (`roads.ts`), indicazioni (`guidance.ts`), GPS (`gps.ts`, `tracker.ts`), schermate (`main.ts`) |
| `src/` | il Worker che chiede la password |
| `data/` | giri e luoghi |
| `public/data/` | mappa, strade e civici di Carpi, già pronti |
| `tools/` | gli script che li hanno generati |

Per rigenerare la mappa servono Python e `pip install pyarrow shapely requests`:

```bash
python tools/fetch_overture.py overture
```

```bash
python tools/build_map.py overture
```

## Limiti

- Non conosce il traffico, i lavori in corso e le chiusure di stanotte. La segnaletica sulla strada ha sempre la precedenza.
- Fuori dalla zona coperta (circa 7 × 9 km) la guida si mette in attesa e riparte quando rientri.

## Dati e licenze

Strade, edifici e aree: © OpenStreetMap e Overture Maps Foundation (ODbL). Civici: ANNCSU via OpenAddresses (CC BY 4.0). Mappa disegnata con MapLibre GL JS (BSD). Carattere Google Sans Flex (OFL).
