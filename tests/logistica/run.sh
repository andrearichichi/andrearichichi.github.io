#!/bin/sh
# Esegue i test dei bilanci con Node se c'è, altrimenti con JavaScriptCore (incluso in macOS).
cd "$(dirname "$0")/../.." || exit 1
if command -v node >/dev/null 2>&1; then
  exec node tests/logistica/bilanci.test.js
fi
JSC=/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc
[ -x "$JSC" ] || { echo "Serve Node.js oppure macOS (JavaScriptCore)"; exit 1; }
exec "$JSC" assets/logistica/bilanci-core.js tests/logistica/bilanci.test.js
