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

## Pubblicazione

Serve HTTPS (geolocalizzazione, service worker e push lo richiedono).
`render.yaml` descrive un servizio Render con disco persistente; in alternativa qualsiasi
host Node con disco o un Postgres (`DATABASE_URL`).

## iPhone

Apri il sito in Safari › Condividi › **Aggiungi alla schermata Home**, poi apri l'app da lì
e attiva le notifiche da PROFILO. Su iOS le web app non ricevono la posizione in background:
gli avvisi di prossimità funzionano con l'app aperta (le push dal server arrivano sempre).
