#!/usr/bin/env bash
set -e
for attempt in 1 2 3; do
  timeout 20s openssl s_client -connect erp.powergrid.gov.bd:443 -servername erp.powergrid.gov.bd -showcerts </dev/null > /tmp/erp-peer.txt 2>/tmp/erp-connect.log || true
  awk '/BEGIN CERTIFICATE/ { count++ } count == 1 { print } /END CERTIFICATE/ && count == 1 { exit }' /tmp/erp-peer.txt > /tmp/erp-leaf.pem
  if openssl x509 -in /tmp/erp-leaf.pem -noout 2>/dev/null; then
    break
  fi
  cat /tmp/erp-connect.log >&2
  if [ "$attempt" -eq 3 ]; then
    echo "Could not retrieve the ERP TLS peer certificate." >&2
    exit 1
  fi
  echo "ERP peer certificate unavailable on attempt $attempt. Retrying."
  sleep "$((attempt * 3))"
done
current_cert=/tmp/erp-leaf.pem
: > /tmp/erp-chain.pem
verified=0
for depth in 1 2 3 4; do
  issuer_url="$(openssl x509 -in "$current_cert" -noout -ext authorityInfoAccess | sed -n 's/.*CA Issuers - URI:\([^[:space:]]*\).*/\1/p' | head -n 1)"
  if [ -z "$issuer_url" ]; then
    break
  fi
  case "$issuer_url" in
    http://crt.sectigo.com/*|https://crt.sectigo.com/*|http://*.i.lencr.org/*|https://*.i.lencr.org/*) ;;
    *) echo "Unexpected ERP certificate issuer URL: $issuer_url" >&2; exit 1 ;;
  esac
  curl --fail --silent --show-error --location --proto '=http,https' --connect-timeout 10 --max-time 20 --retry 2 --retry-max-time 45 "$issuer_url" --output /tmp/erp-next-issuer.crt
  if openssl x509 -in /tmp/erp-next-issuer.crt -noout >/dev/null 2>&1; then
    openssl x509 -in /tmp/erp-next-issuer.crt -out /tmp/erp-next-issuer.pem
  else
    openssl x509 -inform DER -in /tmp/erp-next-issuer.crt -out /tmp/erp-next-issuer.pem
  fi
  if [ "$depth" -eq 1 ]; then
    cp /tmp/erp-next-issuer.pem /tmp/erp-issuer.pem
  fi
  cat /tmp/erp-next-issuer.pem >> /tmp/erp-chain.pem
  if openssl verify -verify_hostname erp.powergrid.gov.bd -purpose sslserver -CAfile /etc/ssl/certs/ca-certificates.crt -untrusted /tmp/erp-chain.pem /tmp/erp-leaf.pem; then
    verified=1
    break
  fi
  cp /tmp/erp-next-issuer.pem /tmp/erp-current-issuer.pem
  current_cert=/tmp/erp-current-issuer.pem
done
if [ "$verified" -ne 1 ]; then
  echo "Could not build a trusted ERP certificate chain." >&2
  exit 1
fi
python - <<'PY'
import socket
import ssl
import time
host = "erp.powergrid.gov.bd"
context = ssl.create_default_context()
context.load_verify_locations(cafile="/tmp/erp-issuer.pem")
context.verify_flags |= ssl.VERIFY_X509_PARTIAL_CHAIN
for attempt in range(1, 4):
    try:
        with socket.create_connection((host, 443), timeout=20) as connection:
            with context.wrap_socket(connection, server_hostname=host) as secure:
                print("Verified ERP TLS peer:", secure.getpeercert()["issuer"])
        break
    except (TimeoutError, ConnectionError) as error:
        if attempt == 3:
            raise
        print(f"ERP TLS connection attempt {attempt} failed: {error}. Retrying.", flush=True)
        time.sleep(attempt * 3)
PY
echo "BEGD_ERP_INTERMEDIATE_CERT=/tmp/erp-issuer.pem" >> "$GITHUB_ENV"
