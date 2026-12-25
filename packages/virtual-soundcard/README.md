# AES67 Virtual Soundcard (Standalone Package)

Self-contained **AES67 RTP/SAP Virtual Soundcard** package with an independent web console, Express server, optional Dante ARC/ConMon bridge, Linux audio host diagnostics, and ASIO bridge configuration console.

It has **zero imports outside this directory**, so it can be built, packaged, and deployed separately from **Dante Control Linux**.

> Note: This package provides real UDP/AES67 RTP transport, SAP/SDP announcements, ARC/ConMon compatibility bridging, and ASIO latency/bridge configuration. It is not a signed Windows kernel/COM ASIO DLL.

## Requirements

- **Node.js** `>= 22.18.0`
- Default HTTP port: `3001` (override with `VSOUNDCARD_PORT` or `PORT`)
- Default bind host: `127.0.0.1` (override with `VSOUNDCARD_HOST`)

## Commands

```bash
# Install standalone dependencies
npm install

# Verify zero external relative imports
npm run check:isolation

# Type-check frontend and backend
npm run lint

# Build the standalone web console into dist/
npm run build

# Start server + built UI at http://127.0.0.1:3001
npm run start

# Create release tarball (.tar.gz) + SHA-256 checksum
npm run pack:archive
```

## API Endpoints

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Service status, version, host platform, and UI availability |
| `GET` | `/api/network/interfaces` | Available IPv4 network interfaces |
| `GET` | `/api/vsoundcard/status` | Live AES67 engine status, Tx/Rx stats, SAP streams, and host tools |
| `POST` | `/api/vsoundcard/config` | Validate and save configuration |
| `POST` | `/api/vsoundcard/start` | Start RTP/SAP engine and optional ARC/ConMon bridge |
| `POST` | `/api/vsoundcard/stop` | Send SAP delete packet and stop sockets |
| `POST` | `/api/vsoundcard/sap-announce` | Send a manual SAP/SDP announcement |
| `DELETE` | `/api/vsoundcard/discovered` | Clear discovered SAP streams |

## Interoperability With Dante Control Linux

This package runs completely independently from **Dante Control Linux** (neither app imports or bundles the other). When the optional Dante ARC/ConMon bridge is enabled (`UDP 4440` / `UDP 8700`), **Dante Control Linux** discovers and routes it over real UDP like any external Dante node.
