#!/usr/bin/env bash
set -euo pipefail

UUID="desktop-calendar-terminal@local"
DEST="$HOME/.local/share/gnome-shell/extensions/$UUID"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

mkdir -p "$DEST"
cp "$SCRIPT_DIR/extension/"* "$DEST/"
chmod +x "$DEST/eds-helper.py"

# Enable extension in gsettings (preserving existing enabled extensions)
CURRENT="$(gsettings get org.gnome.shell enabled-extensions)"
if [[ "$CURRENT" != *"'$UUID'"* ]]; then
    if [[ "$CURRENT" == "@as []" || "$CURRENT" == "[]" ]]; then
        gsettings set org.gnome.shell enabled-extensions "['$UUID']"
    else
        UPDATED="${CURRENT%]}"", '$UUID']"
        gsettings set org.gnome.shell enabled-extensions "$UPDATED"
    fi
fi

echo "Instalado em: $DEST"
echo "Encerre a sessão (logout) e entre novamente para ativar o widget no GNOME."
