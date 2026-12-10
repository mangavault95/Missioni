# Missioni

Le faccende di casa trasformate in missioni, per due giocatori.

- **Mappa** con stile neon/lavanda (MapLibre + tile OpenFreeMap, nessuna API key)
- **Missioni** con titolo, obiettivi multipli, posizione, tipo, ricompensa in $, cuori, urgenza, scadenza
- **Notifiche push** (nuova missione, missione compiuta, bonifici, promemoria appuntamenti)
- **Avvisi di prossimità** quando passi vicino al luogo di una tua missione
- **Agenda** condivisa con promemoria
- **Bimba**: pasti (biberon/seno/pappa), medicine con intervallo minimo tra le dosi, pannolini
- **Banca**: saldo, bonifici, negozio di premi da comprare con i dollari guadagnati
- Posizione condivisa (facoltativa) tra i due giocatori, aggiornamenti in tempo reale

## Avvio locale

```bash
npm install
npm start          # http://localhost:3000
```

Al primo avvio si configurano i due giocatori, il nome della bimba e un PIN condiviso.

## Variabili d'ambiente

| Variabile | Default | Note |
|---|---|---|
| `PORT` | 3000 | |
| `DATA_DIR` | `./data` | dove viene salvato `db.json` |
| `DATABASE_URL` | – | se impostata usa Postgres al posto del file |
| `TZ` | – | consigliato `Europe/Rome` (testo dei promemoria) |
| `VAPID_SUBJECT` | `mailto:missioni@example.com` | contatto per il servizio push |

Le chiavi VAPID per le push vengono generate al primo avvio e salvate nel database.

## Pubblicazione gratuita

Serve HTTPS (geolocalizzazione, service worker e push lo richiedono).

- **Server**: Render, piano *free* (`render.yaml`). Il server fa un ping a se stesso ogni
  10 minuti (`RENDER_EXTERNAL_URL`) per non andare in sospensione.
- **Database**: Postgres gratuito su [Neon](https://neon.tech). Copia la *connection string*
  e incollala su Render come variabile `DATABASE_URL`. Senza, il server usa un file che
  Render cancella a ogni riavvio (l'app lo segnala in PROFILO).

## Avvisi di arrivo con l'app Comandi (iPhone)

In PROFILO › *Avvisi di arrivo ad app chiusa* ogni luogo salvato ha un link personale
`/api/arrive?k=…&place=…`. Un'automazione *Arrivo* dell'app Comandi che apre quel link
(azione *Ottieni contenuto dell'URL*) fa partire una notifica push se in quel luogo
c'è una tua missione attiva.

## iPhone

Apri il sito in Safari › Condividi › **Aggiungi alla schermata Home**, poi apri l'app da lì
e attiva le notifiche da PROFILO. Su iOS le web app non ricevono la posizione in background:
gli avvisi di prossimità funzionano con l'app aperta (le push dal server arrivano sempre).

## Calendario di iPhone

- **iPhone → app**: nell'Agenda, *Collega calendario* accetta il link `webcal://` di un
  calendario iCloud reso pubblico (Calendario › Calendari › ⓘ › Calendario pubblico).
  Gli eventi (anche ricorrenti) si aggiornano ogni 15 minuti, in sola lettura.
- **App → iPhone**: `/api/calendar.ics?k=…` è un feed a cui iscriversi dal Calendario di iPhone
  (appuntamenti dell'app e missioni con scadenza).
