#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -gt 1 ]; then
    echo "usage: $0 [linux|windows]" >&2
    exit 2
fi

PLATFORM="${1:-linux}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${ROOT}/resources/voicevox-helper"
SRC="${ROOT}/tools/tts/voicevox_say.c"
CC="${CC:-gcc}"
MINGW_GCC="${MINGW_GCC:-x86_64-w64-mingw32-gcc}"

case "${PLATFORM}" in
    linux)
        mkdir -p "${OUT}"
        "${CC}" -O2 -Wall -Wextra -o "${OUT}/voicevox_say" "${SRC}" -ldl
        chmod 755 "${OUT}/voicevox_say"
        echo "BUILT=${OUT}/voicevox_say"
        ;;
    windows)
        if command -v "${MINGW_GCC}" >/dev/null 2>&1; then
            WIN_CC="${MINGW_GCC}"
        else
            case "$(uname -s)" in
                MINGW* | MSYS* | CYGWIN*)
                    WIN_CC="${CC}"
                    ;;
                *)
                    echo "missing ${MINGW_GCC} cross-compiler for Windows build" >&2
                    exit 1
                    ;;
            esac
        fi
        mkdir -p "${OUT}"
        "${WIN_CC}" -O2 -Wall -Wextra -o "${OUT}/voicevox_say.exe" "${SRC}" -lshell32
        echo "BUILT=${OUT}/voicevox_say.exe"
        ;;
    *)
        echo "unknown platform ${PLATFORM} (use linux or windows)" >&2
        exit 2
        ;;
esac
