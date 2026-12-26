#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -gt 1 ]; then
    echo "usage: $0 [linux|windows]" >&2
    exit 2
fi

PLATFORM="${1:-linux}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="${ROOT}/.cache/tts-build"
OUT="${ROOT}/.cache/tts-dist"
CORE_VERSION="0.17.0"
VOICE_MODEL="0.vvm"
CC="${CC:-gcc}"
MINGW_GCC="${MINGW_GCC:-x86_64-w64-mingw32-gcc}"

case "${PLATFORM}" in
    linux)
        TARGET="${OUT}/voicevox-tts-linux-x64"
        ARCHIVE="${OUT}/voicevox-tts-linux-x64.tar.gz"
        CORE="${WORK}/core-linux"
        DOWNLOAD_OS="linux"
        ;;
    windows)
        TARGET="${OUT}/voicevox-tts-windows-x64"
        ARCHIVE="${OUT}/voicevox-tts-windows-x64.zip"
        CORE="${WORK}/core-windows"
        DOWNLOAD_OS="windows"
        ;;
    *)
        echo "unknown platform ${PLATFORM} (use linux or windows)" >&2
        exit 2
        ;;
esac

HOST_ARCH="$(uname -m)"
case "${HOST_ARCH}" in
    x86_64 | amd64)
        ;;
    *)
        echo "unsupported host architecture ${HOST_ARCH} (expected x86_64)" >&2
        exit 2
        ;;
esac

case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
        DOWNLOADER_NAME="download-windows-x64.exe"
        DOWNLOADER_SHA256="4f0ae2758f3149f084cc91556065009553bf81010f58498c89acb6e2289546b6"
        ;;
    Linux)
        DOWNLOADER_NAME="download-linux-x64"
        DOWNLOADER_SHA256="3615f2bba7ff3d4396c02dffb7ce594fde8100dbaf757869bf32d0517d34dc03"
        ;;
    *)
        echo "unsupported host OS $(uname -s) (expected Linux or Windows)" >&2
        exit 2
        ;;
esac
DOWNLOADER_URL="https://github.com/VOICEVOX/voicevox_core/releases/download/${CORE_VERSION}/${DOWNLOADER_NAME}"

if [ "${VOICEVOX_TERMS_ACCEPTED:-}" != "1" ]; then
    echo "Read https://github.com/VOICEVOX/voicevox_vvm/blob/main/README.md and re-run with VOICEVOX_TERMS_ACCEPTED=1." >&2
    exit 1
fi

mkdir -p "${WORK}" "${OUT}"

TMP_DOWNLOADER=""
cleanup() {
    if [ -n "${TMP_DOWNLOADER}" ]; then
        rm -f "${TMP_DOWNLOADER}"
    fi
}
trap cleanup EXIT

DOWNLOADER="${WORK}/${DOWNLOADER_NAME}"
if [ ! -x "${DOWNLOADER}" ] || [ "$(sha256sum "${DOWNLOADER}" | cut -d' ' -f1)" != "${DOWNLOADER_SHA256}" ]; then
    TMP_DOWNLOADER="$(mktemp "${DOWNLOADER}.XXXXXX")"
    curl --fail --location --silent --show-error \
        --proto '=https' --proto-redir '=https' --tlsv1.2 \
        --output "${TMP_DOWNLOADER}" "${DOWNLOADER_URL}"
    if [ "$(sha256sum "${TMP_DOWNLOADER}" | cut -d' ' -f1)" != "${DOWNLOADER_SHA256}" ]; then
        echo "checksum mismatch for ${DOWNLOADER_URL}" >&2
        exit 1
    fi
    chmod +x "${TMP_DOWNLOADER}"
    mv "${TMP_DOWNLOADER}" "${DOWNLOADER}"
    TMP_DOWNLOADER=""
fi

if [ ! -s "${CORE}/models/vvms/${VOICE_MODEL}" ] || [ ! -d "${CORE}/dict/open_jtalk_dic_utf_8-1.11" ] || [ ! -d "${CORE}/c_api/include" ]; then
    (cd "${WORK}" && { yes 2>/dev/null || true; } | "${DOWNLOADER}" --os "${DOWNLOAD_OS}" -o "${CORE}" \
        --only c-api onnxruntime dict models --models-pattern "${VOICE_MODEL}")
    if [ ! -s "${CORE}/models/vvms/${VOICE_MODEL}" ] || [ ! -d "${CORE}/dict/open_jtalk_dic_utf_8-1.11" ] || [ ! -d "${CORE}/c_api/include" ]; then
        echo "the VOICEVOX downloader did not fetch all required files" >&2
        exit 1
    fi
fi

rm -rf "${TARGET}" "${ARCHIVE}"
mkdir -p "${TARGET}"
cp -r "${CORE}/dict/open_jtalk_dic_utf_8-1.11" "${TARGET}/"
cp -r "${CORE}/models/vvms" "${TARGET}/"
cp "${CORE}/models/TERMS.txt" "${TARGET}/VOICEVOX-TERMS.txt"
cp "${CORE}/onnxruntime/TERMS.txt" "${TARGET}/VOICEVOX-ONNXRUNTIME-TERMS.txt"
cp "${CORE}/c_api/LICENSE" "${TARGET}/VOICEVOX-CORE-LICENSE"

if [ "${PLATFORM}" = "windows" ]; then
    cp "${CORE}/c_api/lib/voicevox_core.dll" "${TARGET}/"
    cp "${CORE}/onnxruntime/lib/voicevox_onnxruntime.dll" "${TARGET}/"
    if command -v "${MINGW_GCC}" >/dev/null 2>&1; then
        WIN_CC="${MINGW_GCC}"
    else
        WIN_CC="${CC}"
    fi
    "${WIN_CC}" -O2 -Wall -Wextra -o "${TARGET}/voicevox_say.exe" "${ROOT}/tools/tts/voicevox_say.c" -lshell32
    test -s "${TARGET}/voicevox_say.exe"
    (cd "${OUT}" && zip -r -q "$(basename "${ARCHIVE}")" "$(basename "${TARGET}")")
else
    cp "${CORE}/c_api/lib/libvoicevox_core.so" "${TARGET}/"
    cp "${CORE}"/onnxruntime/lib/libvoicevox_onnxruntime.so* "${TARGET}/"
    "${CC}" -O2 -Wall -Wextra -o "${TARGET}/voicevox_say" "${ROOT}/tools/tts/voicevox_say.c" -ldl
    chmod 755 "${TARGET}/voicevox_say"
    rm -f "${WORK}/check.wav"
    "${TARGET}/voicevox_say" "${TARGET}" 8 "こんにちは" "${WORK}/check.wav"
    test "$(head -c 4 "${WORK}/check.wav")" = "RIFF"
    tar --owner=0 --group=0 --numeric-owner -czf "${ARCHIVE}" -C "${OUT}" "$(basename "${TARGET}")"
fi

echo "ARCHIVE=${ARCHIVE}"
echo "SIZE_BYTES=$(wc -c < "${ARCHIVE}")"
echo "SHA256=$(sha256sum "${ARCHIVE}" | cut -d' ' -f1)"
