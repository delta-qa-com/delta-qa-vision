#!/usr/bin/env bash
# Builds the content of the PHP mirror (github.com/delta-qa-com/delta-qa-vision-php) in <dir>: what a
# Composer user installs, nothing else. Packagist reads composer.json at the root of a repository: php/
# cannot be one, the mirror is.
#
# Usage: scripts/php-mirror.sh <dir>
set -euo pipefail

target="${1:?Give the directory of the mirror content}"
root="$(cd "$(dirname "$0")/.." && pwd)"

mkdir -p "$target"
php "$root/php/scripts/copy_capture.php"
cp -R "$root/php/src" "$target/src"
cp "$root/php/LICENSE" "$root/php/NOTICE" "$root/php/README.md" "$target/"
# The mirror carries no tests: its composer.json names neither them nor what only they need.
php -r '
  $c = json_decode(file_get_contents($argv[1]), true, flags: JSON_THROW_ON_ERROR);
  unset($c["require-dev"], $c["autoload-dev"]);
  file_put_contents($argv[2], json_encode($c, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES) . "\n");
' "$root/php/composer.json" "$target/composer.json"
test -f "$target/src/delta-qa-capture.js" || { echo "The capture script is missing from the mirror" >&2; exit 1; }
