#!/usr/bin/env bash
#
# encrypt-user-file.sh
#
# Encrypts a plaintext user-file CSV into the hybrid AES-256-CBC + RSA-OAEP
# ".enc" format expected by FPSx, using the public key at the repo root
# (public_key.pem).
#
# The resulting .enc layout is:
#   [ 256 bytes of RSA-OAEP-encrypted AES key ] [ AES-256-CBC ciphertext of CSV ]
#
# Usage:
#   scripts/encrypt-user-file.sh <path-to-plaintext-csv>
#   scripts/encrypt-user-file.sh user-files/00DXE000000Hf0L_outbound.csv
#
# The output .enc file is written next to the input (same basename, .enc
# extension). The plaintext .csv is left untouched.
#
# Requirements:
#   - openssl (available on macOS / Linux by default)
#   - public_key.pem at the repo root
#
# This script is idempotent: running it again overwrites the .enc file.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
PUBLIC_KEY="${REPO_ROOT}/public_key.pem"

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 <path-to-plaintext-csv>" >&2
  echo "Example: $0 user-files/00DXE000000Hf0L_outbound.csv" >&2
  exit 1
fi

INPUT_CSV="$1"

if [[ ! -f "${INPUT_CSV}" ]]; then
  echo "ERROR: plaintext CSV not found: ${INPUT_CSV}" >&2
  exit 1
fi

if [[ ! -f "${PUBLIC_KEY}" ]]; then
  echo "ERROR: public key not found: ${PUBLIC_KEY}" >&2
  echo "Drop the FPSx public key at the repo root as public_key.pem and retry." >&2
  exit 1
fi

INPUT_DIR="$(cd "$(dirname "${INPUT_CSV}")" && pwd)"
INPUT_BASENAME="$(basename "${INPUT_CSV}")"
STEM="${INPUT_BASENAME%.csv}"

if [[ "${STEM}" == "${INPUT_BASENAME}" ]]; then
  echo "ERROR: input must have a .csv extension (got: ${INPUT_BASENAME})" >&2
  exit 1
fi

OUTPUT_ENC="${INPUT_DIR}/${STEM}.enc"
AES_KEY="${INPUT_DIR}/${STEM}.aes_key.bin"
DATA_FILE="${INPUT_DIR}/${STEM}.csv.data"
KEY_FILE="${INPUT_DIR}/${STEM}.csv.key"

cleanup() {
  rm -f "${AES_KEY}" "${DATA_FILE}" "${KEY_FILE}"
}
trap cleanup EXIT

BACKUP=""
if [[ -f "${OUTPUT_ENC}" ]]; then
  BACKUP="${OUTPUT_ENC}.bak.$(date +%Y%m%d%H%M%S)"
  cp "${OUTPUT_ENC}" "${BACKUP}"
  echo "Existing .enc backed up to: ${BACKUP}"
fi

echo "Encrypting ${INPUT_CSV} -> ${OUTPUT_ENC}"
echo "Using public key: ${PUBLIC_KEY}"

# Generate the 32-byte AES key.
#
# IMPORTANT: `openssl enc -pass file:<key>` reads the key as a *text password*
# and truncates it at the first newline (0x0a) or NUL (0x00) byte. The FPSx
# worker, however, RSA-recovers and uses the full 32 raw bytes. If a random key
# contains a 0x0a or 0x00, the two sides derive different AES keys and the
# worker fails with "pkcs7: invalid padding length N". A random byte hits that
# ~12% of the time, so this manifests as intermittent per-file corruption.
#
# Regenerate until the key contains no 0x0a / 0x00 byte so both sides agree.
tries=0
while :; do
  openssl rand -out "${AES_KEY}" 32
  tries=$((tries + 1))
  if ! xxd -p -c 1 "${AES_KEY}" | grep -qE '^(00|0a)$'; then
    break
  fi
  if [[ "${tries}" -ge 100 ]]; then
    echo "ERROR: could not generate an AES key free of 0x00/0x0a after ${tries} tries" >&2
    exit 1
  fi
done

openssl enc -aes-256-cbc -salt -pbkdf2 -iter 10000 -md sha256 \
  -in "${INPUT_CSV}" -out "${DATA_FILE}" -pass "file:${AES_KEY}"
openssl pkeyutl -encrypt -pubin -inkey "${PUBLIC_KEY}" \
  -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 \
  -in "${AES_KEY}" -out "${KEY_FILE}"
cat "${KEY_FILE}" "${DATA_FILE}" > "${OUTPUT_ENC}"

if [[ -n "${BACKUP}" ]]; then
  rm -f "${BACKUP}"
fi

echo "Done. Output: ${OUTPUT_ENC} ($(wc -c < "${OUTPUT_ENC}" | tr -d ' ') bytes)"
