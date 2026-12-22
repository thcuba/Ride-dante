# Ride-dante

Un controller Dante che gira nel browser. Serve a fare su Linux quello che di solito si fa con Dante Controller: vedere i dispositivi, guardare la matrice di routing, controllare chi fa da orologio nella rete, e avere pronti i comandi giusti per far parlare la macchina con la rete Dante.

## Cosa c'è dentro

L'interfaccia è a schede:

- **Routing** — la matrice: canali in uscita da una parte, ingressi dall'altra, le sottoscrizioni in mezzo. Si clicca una casella e si collega un canale a un altro.
- **Clock Status** — chi fa da master dell'orologio e come sta andando il PTP.
- **Device Info** — la scheda del singolo dispositivo: modello, versioni, canali, flussi multicast.
- **Network Status** — indirizzi, maschere, sottoreti che non tornano.
- **Events** — il registro di quello che succede.
- **Linux Host** — la parte più concreta: legge le interfacce di rete della macchina, lancia la scansione mDNS, manda una sonda ARC a un dispositivo, e prepara i comandi da copiare (regole UFW, ptp4l, PipeWire/AES67, ethtool).

I preset si esportano in XML e restano in `.data/presets.json` (gli ultimi 30).

## Com'è fatto

- `server.ts` — server Express, con Vite in sviluppo. Poche API: `/api/health`, `/api/network/interfaces`, `/api/network/scan`, `/api/presets`, `/api/dante/probe`, `/api/dante/mdns-browse`. Le ultime due parlano davvero in UDP: sonda ARC sulla porta 4440, query mDNS per `_netaudio-arc._udp.local`.
- `src/App.tsx` e `src/components/` — React 19, Vite, Tailwind. Una vista per scheda.
- `src/utils/danteEngine.ts` — i conti: sottoreti, banda dei flussi, indirizzi multicast, stato dell'orologio, import/export dei preset, comandi Linux da copiare.
- `src/utils/danteProtocol.ts` — com'è fatto un pacchetto Dante ARC e come si legge (più ConMon, mDNS, SAP/SDP).
- `src/data/seedNetwork.ts` — una rete di esempio (console Yamaha QL5, stagebox Rio, un DAW con PipeWire, un amplificatore, una scheda AVIO, un ricevitore Shure) per poter lavorare anche senza niente di collegato.

## Come si avvia

```bash
npm install
npm run dev        # http://localhost:3000
```

In produzione:

```bash
npm run build
NODE_ENV=production npm start
```

Sul Linux conviene avere `avahi-utils` (per `avahi-browse`), `linuxptp` (per `ptp4l`) e PipeWire (per `pw-cli`). Se mancano, l'app te lo dice e resta in modalità simulazione.

## Cosa non fa

- La matrice e i dispositivi che vedi sono quelli di esempio: le sottoscrizioni restano in memoria nella pagina e non vengono scritte su un dispositivo Dante vero. Le cose che parlano con la rete sono la sonda ARC, la query mDNS e la scansione.
- Non è il Dante Controller di Audinate e non usa i protocolli chiusi di Audinate: sta su quello che si sa dell'ARC (UDP 4440), su mDNS e su AES67/PTP.
- Non c'è autenticazione: chi arriva sulla porta vede l'app. Tienila in LAN, non inoltrarla su internet.

## Due note

- `metadata.json`, `.env.example` e `@google/genai` sono avanzi del generatore con cui è nato lo scheletro del progetto: l'app non li usa.
- I test ci sono (`src/utils/*.test.ts`, scritti con `node:test`) ma non c'è ancora uno script `npm test` che li faccia partire.
