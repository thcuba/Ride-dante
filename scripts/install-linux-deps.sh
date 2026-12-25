#!/usr/bin/env bash
# install-linux-deps.sh — Installer dipendenze Linux per Dante Control Linux + AES67 Virtual Soundcard
# Supporta: Debian/Ubuntu/Mint/Pop!_OS (apt), Fedora/RHEL/Rocky/Alma (dnf), Arch/Manjaro/EndeavourOS (pacman)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

IFACE=""
PTP_DOMAIN="0"
APP_PORT="3000"
APP_USER="${SUDO_USER:-$(id -un)}"
WITH_PIPEWIRE_CONFIG=false
WITH_SYSTEMD=false
CONFIGURE_UFW=false
WITH_RAVENNA_ALSA=false
SKIP_NPM=false
DRY_RUN=false

log() { printf '\033[1;36m[INFO]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[AVVISO]\033[0m %s\n' "$*"; }
err() { printf '\033[1;31m[ERRORE]\033[0m %s\n' "$*" >&2; }

usage() {
  cat <<'EOF'
Uso: bash scripts/install-linux-deps.sh [opzioni]

Opzioni:
  --iface <nome>          Interfaccia di rete Dante/AES67 (default: rilevata automaticamente)
  --ptp-domain <0-127>    Dominio PTPv2 AES67 (default: 0)
  --port <1024-65535>     Porta HTTP locale (default: 3000)
  --with-pipewire-config  Installa ~/.config/pipewire/pipewire.conf.d/50-aes67-vsoundcard.conf
  --with-systemd          Installa e abilita il servizio systemd dante-control-linux.service
  --configure-ufw         Apre le porte LAN necessarie se UFW è attivo (4440, 8700, 5353, 9875, 5004, 319-320, 3000)
  --with-ravenna-alsa     Installa dipendenze build e prepara istruzioni/header per RAVENNA/AES67 ALSA (kernel)
  --skip-npm              Salta npm install e npm run build
  --dry-run               Mostra tutte le operazioni senza modificare il sistema
  -h, --help              Mostra questo aiuto
EOF
}

run_cmd() {
  if [[ "${DRY_RUN}" == "true" ]]; then
    printf '[DRY-RUN]'
    for arg in "$@"; do
      printf ' %q' "${arg}"
    done
    printf '\n'
    return 0
  fi
  "$@"
}

run_privileged() {
  if [[ "$(id -u)" -eq 0 ]]; then
    run_cmd "$@"
  elif [[ "${DRY_RUN}" == "true" ]]; then
    run_cmd sudo "$@"
  elif command -v sudo >/dev/null 2>&1; then
    run_cmd sudo "$@"
  else
    err "Privilegi root o sudo richiesti per eseguire: $*"
    exit 1
  fi
}

validate_iface() {
  local val="$1"
  if [[ ! "${val}" =~ ^[a-zA-Z0-9._-]{1,32}$ ]]; then
    err "Nome interfaccia non valido: '${val}'."
    exit 1
  fi
}

validate_int_range() {
  local name="$1"
  local val="$2"
  local min="$3"
  local max="$4"
  if [[ ! "${val}" =~ ^[0-9]+$ ]] || (( val < min || val > max )); then
    err "${name} non valido: '${val}' (ammesso ${min}-${max})."
    exit 1
  fi
}

escape_sed() {
  printf '%s' "$1" | sed -e 's/[&|\\]/\\&/g'
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --iface)
      [[ $# -ge 2 ]] || { err "Manca il valore per --iface"; exit 1; }
      IFACE="$2"
      shift 2
      ;;
    --ptp-domain)
      [[ $# -ge 2 ]] || { err "Manca il valore per --ptp-domain"; exit 1; }
      PTP_DOMAIN="$2"
      shift 2
      ;;
    --port)
      [[ $# -ge 2 ]] || { err "Manca il valore per --port"; exit 1; }
      APP_PORT="$2"
      shift 2
      ;;
    --with-pipewire-config)
      WITH_PIPEWIRE_CONFIG=true
      shift
      ;;
    --with-systemd)
      WITH_SYSTEMD=true
      shift
      ;;
    --configure-ufw)
      CONFIGURE_UFW=true
      shift
      ;;
    --with-ravenna-alsa)
      WITH_RAVENNA_ALSA=true
      shift
      ;;
    --skip-npm)
      SKIP_NPM=true
      shift
      ;;
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      err "Opzione sconosciuta: $1"
      usage
      exit 1
      ;;
  esac
done

validate_int_range "ptp-domain" "${PTP_DOMAIN}" 0 127
validate_int_range "port" "${APP_PORT}" 1024 65535

if [[ -z "${IFACE}" ]]; then
  if command -v ip >/dev/null 2>&1; then
    IFACE="$(ip route show default 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="dev"){print $(i+1); exit}}' || true)"
  fi
  IFACE="${IFACE:-eth0}"
fi
validate_iface "${IFACE}"

log "Directory progetto: ${APP_DIR}"
log "Interfaccia rete:   ${IFACE}"
log "Dominio PTPv2:      ${PTP_DOMAIN}"
log "Porta HTTP locale:  ${APP_PORT}"

# 1. Rilevamento distribuzione Linux
PKG_MGR=""
DISTRO_NAME="sconosciuta"
if [[ -r /etc/os-release ]]; then
  # shellcheck disable=SC1091
  . /etc/os-release
  DISTRO_NAME="${PRETTY_NAME:-${ID:-linux}}"
fi

if command -v apt-get >/dev/null 2>&1; then
  PKG_MGR="apt"
elif command -v dnf >/dev/null 2>&1; then
  PKG_MGR="dnf"
elif command -v pacman >/dev/null 2>&1; then
  PKG_MGR="pacman"
else
  warn "Package manager non riconosciuto (${DISTRO_NAME}). Installa manualmente: avahi, linuxptp, pipewire, wireplumber, alsa-utils, iproute2."
fi

# 2. Installazione pacchetti di sistema Linux (mDNS/Avahi, PTPv2, PipeWire, ALSA)
if [[ "${PKG_MGR}" == "apt" ]]; then
  log "Rilevato ${DISTRO_NAME} (apt-get). Installazione pacchetti audio e rete..."
  run_privileged apt-get update
  run_privileged apt-get install -y --no-install-recommends \
    avahi-daemon \
    avahi-utils \
    libnss-mdns \
    linuxptp \
    pipewire \
    pipewire-pulse \
    wireplumber \
    alsa-utils \
    iproute2 \
    ca-certificates \
    curl
  if [[ "${WITH_RAVENNA_ALSA}" == "true" ]]; then
    log "Installazione dipendenze build per driver kernel RAVENNA/AES67 ALSA..."
    run_privileged apt-get install -y --no-install-recommends \
      build-essential git cmake pkg-config libasound2-dev libboost-system-dev libboost-thread-dev \
      "linux-headers-$(uname -r)" || warn "Header kernel linux-headers-$(uname -r) non trovati nei repository."
  fi
elif [[ "${PKG_MGR}" == "dnf" ]]; then
  log "Rilevato ${DISTRO_NAME} (dnf). Installazione pacchetti audio e rete..."
  run_privileged dnf install -y \
    avahi \
    avahi-tools \
    nss-mdns \
    linuxptp \
    pipewire \
    pipewire-pulseaudio \
    wireplumber \
    alsa-utils \
    iproute \
    ca-certificates \
    curl
  if [[ "${WITH_RAVENNA_ALSA}" == "true" ]]; then
    log "Installazione dipendenze build per driver kernel RAVENNA/AES67 ALSA..."
    run_privileged dnf install -y \
      gcc gcc-c++ make git cmake pkgconf-pkg-config alsa-lib-devel boost-devel "kernel-devel-$(uname -r)" \
      || warn "Pacchetto kernel-devel-$(uname -r) non trovato."
  fi
elif [[ "${PKG_MGR}" == "pacman" ]]; then
  log "Rilevato ${DISTRO_NAME} (pacman). Installazione pacchetti audio e rete..."
  run_privileged pacman -Sy --needed --noconfirm \
    avahi \
    nss-mdns \
    linuxptp \
    pipewire \
    pipewire-pulse \
    wireplumber \
    alsa-utils \
    iproute2 \
    ca-certificates \
    curl
  if [[ "${WITH_RAVENNA_ALSA}" == "true" ]]; then
    log "Installazione dipendenze build per driver kernel RAVENNA/AES67 ALSA..."
    run_privileged pacman -S --needed --noconfirm \
      base-devel git cmake pkgconf alsa-lib boost linux-headers \
      || warn "Verifica gli header corrispondenti al tuo kernel (linux-lts-headers / linux-zen-headers)."
  fi
fi

# 3. Verifica Node.js >= 22
NODE_BIN="$(command -v node || true)"
if [[ -z "${NODE_BIN}" ]]; then
  warn "Node.js non trovato. Installa Node.js >= 22 (es. tramite nvm o pacchetto ufficiale NodeSource) prima di avviare l'app."
  if [[ "${DRY_RUN}" == "false" && "${SKIP_NPM}" == "false" ]]; then
    exit 1
  fi
else
  NODE_OK="$("${NODE_BIN}" -p 'const [maj,min]=process.versions.node.split(".").map(Number); maj>22||(maj===22&&min>=18)' 2>/dev/null || echo false)"
  if [[ "${NODE_OK}" != "true" ]]; then
    warn "Versione Node.js rilevata: $("${NODE_BIN}" -v). Per 'npm run start' nativo su server.ts è richiesto Node.js >= 22.18.0."
  else
    log "Node.js OK: $("${NODE_BIN}" -v) (${NODE_BIN})"
  fi
fi

# 4. Abilita Avahi per discovery mDNS Dante
if command -v systemctl >/dev/null 2>&1 && [[ -d /run/systemd/system ]]; then
  log "Abilitazione e avvio avahi-daemon..."
  run_privileged systemctl enable --now avahi-daemon || warn "Impossibile avviare avahi-daemon automaticamente."
else
  warn "systemd non attivo in questo ambiente: avahi-daemon non avviato automaticamente."
fi

# 5. Configurazione /etc/linuxptp/aes67.cfg
PTP_TEMPLATE="${APP_DIR}/deploy/aes67-ptp4l.cfg.template"
if [[ -f "${PTP_TEMPLATE}" ]]; then
  log "Installazione configurazione PTPv2 AES67 in /etc/linuxptp/aes67.cfg..."
  run_privileged mkdir -p /etc/linuxptp
  if [[ "${DRY_RUN}" == "true" ]]; then
    log "[DRY-RUN] Genererebbe /etc/linuxptp/aes67.cfg con domainNumber=${PTP_DOMAIN}"
  else
    TMP_PTP="$(mktemp)"
    sed "s/__PTP_DOMAIN__/$(escape_sed "${PTP_DOMAIN}")/g" "${PTP_TEMPLATE}" > "${TMP_PTP}"
    run_privileged install -m 0644 "${TMP_PTP}" /etc/linuxptp/aes67.cfg
    rm -f "${TMP_PTP}"
  fi
fi

# 6. Configurazione PipeWire Virtual Soundcard AES67 (opzionale)
if [[ "${WITH_PIPEWIRE_CONFIG}" == "true" ]]; then
  PW_TEMPLATE="${APP_DIR}/deploy/50-aes67-vsoundcard.conf.template"
  TARGET_HOME="$(eval echo "~${APP_USER}")"
  PW_DIR="${TARGET_HOME}/.config/pipewire/pipewire.conf.d"
  PW_DEST="${PW_DIR}/50-aes67-vsoundcard.conf"
  if [[ -f "${PW_TEMPLATE}" ]]; then
    log "Installazione profilo PipeWire AES67 in ${PW_DEST}..."
    if [[ "${DRY_RUN}" == "true" ]]; then
      log "[DRY-RUN] Scriverebbe ${PW_DEST} con local.ifname=\"${IFACE}\""
    else
      mkdir -p "${PW_DIR}"
      sed "s/__IFACE__/$(escape_sed "${IFACE}")/g" "${PW_TEMPLATE}" > "${PW_DEST}"
      if [[ "$(id -u)" -eq 0 && -n "${SUDO_USER:-}" ]]; then
        chown -R "${SUDO_USER}:${SUDO_USER}" "${TARGET_HOME}/.config/pipewire"
      fi
    fi
  fi
fi

# 7. Regole firewall UFW (solo se richiesto esplicitamente)
if [[ "${CONFIGURE_UFW}" == "true" ]]; then
  if command -v ufw >/dev/null 2>&1; then
    log "Configurazione porte UFW per Dante / AES67 / UI locale..."
    run_privileged ufw allow "${APP_PORT}/tcp" comment "Dante Control Linux UI"
    run_privileged ufw allow 4440/udp comment "Dante ARC"
    run_privileged ufw allow 8700/udp comment "Dante ConMon"
    run_privileged ufw allow 5353/udp comment "mDNS Dante"
    run_privileged ufw allow 9875/udp comment "AES67 SAP/SDP"
    run_privileged ufw allow 5004:5020/udp comment "AES67 RTP"
    run_privileged ufw allow 319:320/udp comment "PTPv2 IEEE 1588"
  else
    warn "UFW non installato: salto configurazione firewall."
  fi
fi

# 8. Installazione dipendenze Node.js e build produzione
if [[ "${SKIP_NPM}" == "false" && -n "${NODE_BIN}" ]]; then
  log "Installazione dipendenze npm e build frontend..."
  if [[ -f "${APP_DIR}/package-lock.json" ]]; then
    run_cmd npm --prefix "${APP_DIR}" ci
  else
    run_cmd npm --prefix "${APP_DIR}" install
  fi
  run_cmd npm --prefix "${APP_DIR}" run build
fi

# 9. Servizio systemd (opzionale)
if [[ "${WITH_SYSTEMD}" == "true" ]]; then
  SVC_TEMPLATE="${APP_DIR}/deploy/dante-control-linux.service.template"
  SVC_DEST="/etc/systemd/system/dante-control-linux.service"
  if [[ -f "${SVC_TEMPLATE}" && -n "${NODE_BIN}" ]]; then
    log "Installazione servizio systemd in ${SVC_DEST}..."
    if [[ "${DRY_RUN}" == "true" ]]; then
      log "[DRY-RUN] Genererebbe e abiliterebbe ${SVC_DEST} (User=${APP_USER}, Port=${APP_PORT})"
    else
      TMP_SVC="$(mktemp)"
      sed \
        -e "s|__APP_USER__|$(escape_sed "${APP_USER}")|g" \
        -e "s|__APP_DIR__|$(escape_sed "${APP_DIR}")|g" \
        -e "s|__PORT__|$(escape_sed "${APP_PORT}")|g" \
        -e "s|__NODE_BIN__|$(escape_sed "${NODE_BIN}")|g" \
        "${SVC_TEMPLATE}" > "${TMP_SVC}"
      run_privileged install -m 0644 "${TMP_SVC}" "${SVC_DEST}"
      rm -f "${TMP_SVC}"
      if command -v systemctl >/dev/null 2>&1 && [[ -d /run/systemd/system ]]; then
        run_privileged systemctl daemon-reload
        run_privileged systemctl enable --now dante-control-linux.service
      fi
    fi
  else
    warn "Impossibile installare il servizio systemd (template o Node.js mancante)."
  fi
fi

# 10. Istruzioni finali per moduli kernel opzionali RAVENNA/AES67 ALSA
if [[ "${WITH_RAVENNA_ALSA}" == "true" ]]; then
  cat <<EOF

Dipendenze di compilazione installate per il driver kernel RAVENNA/AES67 ALSA.
Per compilare e caricare il modulo del tuo kernel corrente (operazione manuale con root):
  git clone https://github.com/MergingTechnologies/ravenna-alsa-lkm.git /tmp/ravenna-alsa-lkm
  make -C /tmp/ravenna-alsa-lkm/driver
  sudo insmod /tmp/ravenna-alsa-lkm/driver/MergingRavennaALSA.ko

Per il daemon userspace AES67 (compatibile col JSON generato dalla scheda Virtual Soundcard):
  https://github.com/bondoph/aes67-linux-daemon
EOF
fi

cat <<EOF

Setup completato.
Comandi utili:
  Avvio manuale:       npm run start
  Sviluppo:            npm run dev
  PTPv2 AES67:         sudo ptp4l -i ${IFACE} -f /etc/linuxptp/aes67.cfg -m
  Discovery Dante:     avahi-browse -r -t _netaudio-arc._udp
  Riavvio PipeWire:    systemctl --user restart pipewire pipewire-pulse wireplumber
  Test locale app:     npx --yes tsx scripts/virtual-dante-network.ts
EOF
