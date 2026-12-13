#!/usr/bin/env bash
# One-time: create a self-signed code-signing identity for self-updating builds.
#
#   bash scripts/create-signing-identity.sh "My Vellum Code Signing"
#
# Every release signed with the same identity has the same designated
# requirement, which is what lets an installed app accept the next version.
# No Apple Developer account is needed; the certificate doesn't have to be
# trusted, because release-artifacts.ts signs by hash.
#
# The private key is created inside a dedicated keychain and never written
# elsewhere. That keychain's random password is kept in your login keychain
# (service "vellum-signing-keychain"). Whoever holds the key can publish
# updates your installed app will accept. Back the keychain up if you can't
# afford one manual reinstall after losing it.
set -euo pipefail
umask 077
NAME="${1:?usage: create-signing-identity.sh \"<certificate name>\"}"
KC="$HOME/Library/Keychains/vellum-signing.keychain-db"
SERVICE=vellum-signing-keychain
[ -e "$KC" ] && { echo "ERROR: $KC already exists" >&2; exit 1; }
security find-generic-password -s "$SERVICE" >/dev/null 2>&1 && { echo "ERROR: login keychain already has $SERVICE" >&2; exit 1; }
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
KCPW="$(openssl rand -hex 24)"; P12PW="$(openssl rand -hex 24)"
cat > "$T/cert.cnf" <<CNF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $NAME
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
subjectKeyIdentifier = hash
CNF
openssl req -x509 -newkey rsa:3072 -nodes -days 3650 -keyout "$T/key.pem" -out "$T/cert.pem" -config "$T/cert.cnf" 2>/dev/null
# Legacy PBE so the macOS importer accepts OpenSSL 3 output.
openssl pkcs12 -export -inkey "$T/key.pem" -in "$T/cert.pem" -name "$NAME" -out "$T/id.p12" \
  -passout "pass:$P12PW" -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1
security add-generic-password -s "$SERVICE" -a "$USER" -l "Vellum signing keychain password" -T /usr/bin/security -w "$KCPW"
security create-keychain -p "$KCPW" "$KC"
security set-keychain-settings "$KC"
security unlock-keychain -p "$KCPW" "$KC"
security import "$T/id.p12" -k "$KC" -P "$P12PW" -T /usr/bin/codesign -T /usr/bin/security >/dev/null
# Let codesign use the key without a GUI prompt.
security set-key-partition-list -S apple-tool:,apple: -s -k "$KCPW" "$KC" >/dev/null
HASH="$(openssl x509 -in "$T/cert.pem" -noout -fingerprint -sha1 | sed 's/.*=//; s/://g')"
echo "export VELLUM_MAC_SIGNING_IDENTITY=$HASH"
echo "export VELLUM_MAC_SIGNING_KEYCHAIN=$KC"
echo "Before signing after a reboot: security unlock-keychain -p \"\$(security find-generic-password -s $SERVICE -w)\" \"$KC\""
