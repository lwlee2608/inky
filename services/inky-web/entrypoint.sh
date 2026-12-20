#!/bin/sh

# nginx replaces the request path with any path in BACKEND_URL, so allow only an origin
BACKEND_URL=$(echo "$BACKEND_URL" | sed 's#/*$##')
if ! echo "$BACKEND_URL" | grep -qE '^https?://[^/]+$'; then
    echo "[entrypoint] BACKEND_URL must be an origin such as http://server:8080, got '${BACKEND_URL}'" >&2
    exit 1
fi
export BACKEND_URL

# Extract DNS resolver from /etc/resolv.conf for nginx dynamic resolution
# (needed for dynamic upstreams like docker-compose service names or
# Railway internal hostnames such as <service>.railway.internal)
RAW=$(grep nameserver /etc/resolv.conf | head -1 | awk '{print $2}')
if [ -z "$RAW" ]; then
    RAW="127.0.0.11"
fi
if echo "$RAW" | grep -q ':'; then
    export DNS_RESOLVER="[$RAW]"
else
    export DNS_RESOLVER="$RAW"
fi

echo "[entrypoint] PORT=${PORT} BACKEND_URL=${BACKEND_URL} DNS_RESOLVER=${DNS_RESOLVER}"

exec /docker-entrypoint.sh "$@"
