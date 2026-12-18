#!/bin/bash
set -eu

target="$1"
label="$2"
out="target/mac/smoke"
key="$RUNNER_TEMP/notary-key.p8"
answer="$out/notary-$label.json"
credentials=(--key "$key" --key-id "$MAC_NOTARY_KEY_ID" --issuer "$MAC_NOTARY_ISSUER_ID")

mkdir -p "$out"
printf '%s\n' "$MAC_NOTARY_KEY" > "$key"
trap 'rm -f "$key"' EXIT

upload="$target"
if [ -d "$target" ]; then
    upload="$RUNNER_TEMP/notarize-$label.zip"
    ditto -c -k --keepParent "$target" "$upload"
fi

xcrun notarytool submit "$upload" "${credentials[@]}" --wait --timeout 20m --output-format json > "$answer" || true
cat "$answer"
id="$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1])).get("id", ""))' "$answer" || true)"
status="$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1])).get("status", ""))' "$answer" || true)"
if [ -n "$id" ]; then
    xcrun notarytool log "$id" "${credentials[@]}" "$out/notary-log-$label.json" || true
fi

if [ "$status" = "Accepted" ]; then
    xcrun stapler staple "$target"
elif [ "$status" = "Invalid" ] || [ "$status" = "Rejected" ]; then
    echo "::error::Apple's notary service answered $status for the $label"
    exit 1
else
    echo "::warning::no verdict from Apple's notary service in time for the $label (status: ${status:-none}), it is signed but not stapled"
fi
