# Ride-dante

This tool allows you to perform tasks on Linux that are typically handled using Dante Controller: viewing devices, checking the routing matrix, identifying the network clock master, and generating the necessary commands to enable your machine to communicate with a Dante network.

## What’s inside

The interface is organized into tabs:

- Routing — the matrix: output channels on one side, inputs on the other, with subscriptions in between. Simply click a cell to connect one channel to another.
- Clock Status — shows which device is the clock master and the status of the PTP (Precision Time Protocol).
- Device Info — details for individual devices, including model, versions, channels, and multicast streams.
- Network Status — displays addresses, subnet masks, and identifies potential subnet mismatches.
- Events — a log of system activity.
- Linux Host — the most practical section: it detects the machine's network interfaces, initiates an mDNS scan, sends an ARC probe to a device, and generates commands for you to copy (covering UFW rules, ptp4l, PipeWire/AES67, and ethtool).

Presets can be exported as XML files; the last 30 presets are saved in .data/presets.json.

## How it’s built

- server.ts — an Express server (using Vite for development). It provides a small set of APIs: /api/health, /api/network/interfaces, /api/network/scan, /api/presets, /api/dante/probe, and /api/dante/mdns-browse. The latter two interact directly via UDP: sending an ARC probe on port 4440 and performing an mDNS query for _netaudio-arc._udp.local.
- src/App.tsx and src/components/ — built using React 19, Vite, and Tailwind. Each tab corresponds to a specific view.
- src/utils/danteEngine.ts — calculations: subnets, stream bandwidth, multicast addresses, clock status, preset import/export, and Linux commands.
- src/utils/danteProtocol.ts — the structure of a Dante ARC packet and how to parse it (along with ConMon, mDNS, and SAP/SDP).
- src/data/seedNetwork.ts — a sample network (Yamaha QL5 console, Rio stagebox, a DAW using PipeWire, an amplifier, an AVIO adapter, and a Shure receiver) that allows you to work even when no hardware is connected.

## How to get started

    npm install
    npm run dev        # http://localhost:3000

For production:

    npm run build
    NODE_ENV=production npm start

On Linux, it is recommended to have avahi-utils (for avahi-browse), linuxptp (for ptp4l), and PipeWire (for pw-cli) installed. If these are missing, the app will notify you and remain in simulation mode.

## Limitations

- The matrix and devices displayed are for demonstration purposes only: subscriptions are stored in the page's memory and are not written to actual Dante hardware. The only components that interact with the network are the ARC probe, mDNS queries, and the network scanner.
- This is not Audinate’s Dante Controller and does not use Audinate’s proprietary protocols; it relies on known information regarding ARC (UDP 4440), mDNS, and AES67/PTP.
