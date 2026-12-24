# Dante Control Linux

Interfaccia web e backend Node.js/Linux ispirata a **Dante Controller**, progettata per configurare e diagnosticare reti audio **Dante** (ARC `UDP 4440`, ConMon `UDP 8700`, Avahi/mDNS `UDP 5353`) e includere una **Virtual Soundcard AES67** (`RTP L16/L24`, `SAP/SDP UDP 9875`) con bridge opzionale Dante ARC/ConMon.

> **Nessuna modalità demo:** l'applicazione si avvia vuota e opera esclusivamente su socket UDP reali, preset XML o nodi rilevati/aggiunti esplicitamente.

---

## Funzionalità Principali

### 1. Controllo Rete Dante
- **Routing (`Routing`):** matrice crosspoint Tx → Rx con patch diagonale, filtri Tx/Rx, indicatori stato (`Connesso`, `Multicast`, `Sample rate mismatch`, `Limite flussi`, `Device Lock`), livelli dBFS reali e blocco automatico del loopback sullo stesso dispositivo.
- **Clock Status (`Clock Status`):** elezione IEEE 1588 PTPv2 (BMCA automatico), gestione `Preferred Leader` e `Enable Sync to External`, monitoraggio `Offset (µs)`, `Jitter (µs)`, `Freq. (ppm)` e contatore `Cambi GM`.
- **Device Info (`Device Info` & `Device View`):** ricerca dispositivi, sincronizzazione manuale (`Sync`), `Identify`, stato `UDP ACK/NACK/TIMEOUT`, gestione completa di:
  - nome nodo e nomi canali Tx/Rx
  - sample rate (`44.1` – `192 kHz`), encoding (`PCM16`/`PCM24`/`PCM32`), latenza (`0.15` – `5.0 ms`)
  - configurazione clock, AES67 (`239.x`), flussi multicast
  - rete primaria/secondaria, modalità switch (`Switched`/`Redundant`) e `Device Lock` (PIN 4 cifre)
- **Network Status (`Network Status`):** banda stimata Tx/Rx, verifica subnet primaria, stato link e velocità (`100M` / `1G` / `10G`), errori Rx/CRC/Drop dalla telemetria ConMon.
- **Events (`Events`):** registro cronologico di operazioni routing, clock, network, multicast, AES67, preset e sicurezza.
- **Linux Host (`Linux Host`):**
  - **Interfacce & CLI:** rilevamento interfacce host e comandi pronti per `avahi-browse`, `ptp4l`, PipeWire.
  - **Packet Inspector:** probe ARC diretto (`GET_DEVICE_NAME`), `Connetti Nodo IP` (sync completa ARC + ConMon), query raw mDNS (`_netaudio-arc._udp.local`) e hex dump dei frame binari TX/RX (`ARC`, `ConMon`, `mDNS`, `SAP/SDP`).
  - **Preset XML:** salvataggio persistente su `.data/presets.json`, importazione ed esportazione XML compatibile con snapshot routing/multicast.

### 2. Virtual Soundcard AES67 (`Virtual Soundcard`)
- **Motore RTP RFC-3550 reale (`UDP`):** trasmette e riceve pacchetti PCM big-endian (`L24` / `L16`, `48 kHz` / `96 kHz`, `ptime` `1 ms` / `0.25 ms`).
  - **Flussi Tx:** sorgente selezionabile tra silenzio (`0 PCM`), tono sinusoidale di riferimento `1 kHz (-20 dBFS)` o `Pink Noise (-20 dBFS)`, copia SDP RFC-4566.
  - **Flussi Rx:** conteggio pacchetti ricevuti/persi/fuori ordine, jitter RFC-3550 (`µs`), banda misurata (`Mbps`) e **livelli Peak/RMS dBFS calcolati dai byte PCM reali**.
- **Annunci e Discovery SAP/SDP (`UDP 9875`, `239.255.255.255`):** annuncio periodico RFC-2974, invio pacchetto di rimozione (`T=1`) allo stop, decodifica flussi in rete e sottoscrizione rapida con `Ricevi Stream`.
- **Bridge Dante ARC/ConMon opzionale (`:4440` / `:8700`):** espone la scheda virtuale come nodo Dante interrogabile dalla matrice **Routing** (con tutti i canali Tx/Rx configurati e livelli live ConMon).
- **Integrazione Linux:** rilevamento automatico sull'host di `pipewire`, `pw-cli`, `pactl`, `jackd`, `aplay`, `arecord`, `ptp4l`, moduli kernel `snd_aloop` e `ravenna_lkm`, con esportazione e download delle configurazioni:
  - `50-aes67-vsoundcard.conf` (`PipeWire` `module-rtp-sink` / `module-rtp-source`)
  - `aes67-daemon.json` (`aes67-linux-daemon` / driver kernel RAVENNA ALSA)
  - `aes67-ptp4l.cfg` (PTPv2 IEEE 1588-2008)

---

## Requisiti

- **Node.js** `>= 22` (esecuzione nativa TypeScript erasable in produzione)
- **Linux** consigliato per discovery `avahi-browse`, socket multicast LAN, `ptp4l` e integrazione PipeWire/ALSA
- Porta HTTP locale: `3000` (configurabile via variabile `PORT`)

---

## Avvio e Build

```bash
# Installa le dipendenze
npm install

# Avvio in sviluppo (Express + Vite middleware su http://localhost:3000)
npm run dev

# Controllo TypeScript
npm run lint

# Build produzione frontend + avvio server
npm run build
npm run start
```

---

## Test Automatici

### Test unitari (codec ARC, ConMon, mDNS, XML, RTP/SAP/SDP AES67, validatori)
```bash
npx --yes tsx --test src/utils/danteEngine.test.ts src/utils/danteProtocol.test.ts src/utils/aes67Engine.test.ts
```

### Test end-to-end su nodo Dante virtuale CLI
Avvia un nodo Dante virtuale locale (`127.0.0.1:4440` ARC + `:8700` ConMon) ed esegue la verifica completa di sync, telemetria, comandi ARC, rilettura round-trip e rifiuti di sicurezza HTTP 400 (con il server in esecuzione su `:3000`):

```bash
npx --yes tsx scripts/virtual-dante-network.ts
```

Per mantenere il nodo virtuale attivo e testarlo manualmente dall'interfaccia web:

```bash
npx --yes tsx scripts/virtual-dante-network.ts --serve
```

---

## API Backend (`server.ts`)

| Metodo | Endpoint | Descrizione |
| --- | --- | --- |
| `GET` | `/api/health` | Stato server locale |
| `GET` | `/api/network/interfaces` | Elenco interfacce IPv4 dell'host |
| `POST` | `/api/network/scan` | Diagnostica e scansione host Linux |
| `GET` / `POST` / `DELETE` | `/api/presets` / `/api/presets/:id` | Persistenza preset XML locali |
| `POST` | `/api/dante/discover` | Discovery mDNS (`avahi-browse` + raw `UDP 5353`) e sync nodi |
| `POST` | `/api/dante/probe` | Probe diretto ARC `GET_DEVICE_NAME` (`UDP 4440`) |
| `POST` | `/api/dante/mdns-browse` | Query raw PTR `_netaudio-arc._udp.local` |
| `POST` | `/api/dante/sync-device` | Sync completa singolo IP (ARC + ConMon) |
| `POST` | `/api/dante/telemetry` | Polling telemetria ConMon (`UDP 8700`) |
| `POST` | `/api/dante/arc-send` | Invio comandi ARC binari validati tramite allowlist |
| `GET` | `/api/vsoundcard/status` | Stato live motore AES67, metriche Tx/Rx, discovery SAP, tool Linux |
| `POST` | `/api/vsoundcard/config` | Salva e valida configurazione Virtual Soundcard |
| `POST` | `/api/vsoundcard/start` | Avvia transceiver RTP/SAP (+ bridge ARC/ConMon opzionale) |
| `POST` | `/api/vsoundcard/stop` | Invia SAP delete e arresta tutti i socket |
| `POST` | `/api/vsoundcard/sap-announce` | Invio manuale annuncio SAP/SDP |
| `DELETE` | `/api/vsoundcard/discovered` | Svuota la lista flussi SAP rilevati |

---

## Struttura del Progetto

```text
server.ts                              # Server Express, route Dante/AES67, socket UDP e Vite middleware
scripts/virtual-dante-network.ts       # Harness CLI esterno per test end-to-end ARC/ConMon
src/
  App.tsx                              # Stato rete, polling ConMon, dispatch ARC, toast e navigazione
  types/dante.ts                       # Tipi condivisi
  components/
    TopBar.tsx                         # Navigazione principale
    RoutingMatrix.tsx                  # Matrice crosspoint Tx/Rx
    ClockStatusView.tsx                # Stato PTPv2 / BMCA
    DeviceInfoView.tsx                 # Tabella dispositivi e azioni rapide
    DeviceViewModal.tsx                # Configurazione dettagliata per dispositivo
    NetworkStatusView.tsx              # Diagnostica rete, link ed errori
    VirtualSoundcardView.tsx           # Virtual Soundcard AES67 (Tx/Rx, SAP, Integrazione Linux)
    EventsView.tsx                     # Registro eventi
    LinuxHostView.tsx                  # Interfacce, Packet Inspector e Preset XML
    AddDeviceModal.tsx                 # Aggiunta manuale dispositivo
  server/
    virtualSoundcardService.ts         # Motore Node.js RTP/SAP AES67 e bridge ARC/ConMon
  utils/
    danteWire.ts                       # Codec binari ARC/ConMon/mDNS e validatori condivisi
    danteProtocol.ts                   # Wrapper/log per Packet Inspector
    danteEngine.ts                     # Risoluzione routing, BMCA, banda, XML e comandi Linux
    aes67Engine.ts                     # Codec RTP/SAP/SDP, meter PCM, jitter e generatori config Linux
    *.test.ts                          # Suite di test node:test
```

---

## Sicurezza e Validazione

- Nessun forwarding UDP arbitrario: il server applica una allowlist rigida di opcode ARC e valida ogni parametro (nomi RFC, etichette senza `@`, sample rate, encoding, latenze, PIN 4 cifre, porte `1024–65535`).
- Destinazioni di rete consentite:
  - **Unicast Dante ARC / ConMon:** solo LAN privata RFC1918 (`10.x`, `172.16–31.x`, `192.168.x`), link-local Dante (`169.254.x.x` escluso `169.254.169.254`) e loopback (`127.0.0.1`).
  - **Multicast AES67 / Dante:** solo `239.x.x.x`.
  - IP pubblici, `0.0.0.0`, broadcast e endpoint di metadati cloud vengono rifiutati con `HTTP 400`.
- Nessuna esecuzione tramite shell stringhe: i tool di sistema vengono invocati solo con `execFile` e argomenti fissi sanitizzati.

---

## Note sull'Uso Reale su Hardware Linux

- **DAW Linux (Reaper, Ardour, Carla):** il motore interno gestisce il trasporto RTP/SAP AES67 in userspace; per esporre una vera scheda audio di sistema è necessario installare in locale il file generato per **PipeWire** (`~/.config/pipewire/pipewire.conf.d/50-aes67-vsoundcard.conf`) oppure il driver kernel **RAVENNA/AES67 ALSA** (`aes67-linux-daemon`).
- **Compatibilità hardware Dante:** poiché il protocollo Dante ARC/ConMon non è ufficialmente pubblico, i primi test con hardware fisico di produttori specifici possono richiedere piccoli adattamenti di opcode in base alla versione firmware.

Pull requests are welcome. One fix or one feature per PR, built and tested 
