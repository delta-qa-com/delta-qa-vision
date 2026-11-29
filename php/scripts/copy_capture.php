<?php
// Copies the capture script of the repository (../capture/) into the package.
//
// The one script every Vision SDK carries: the PHP SDK has no page rule of its own. The copy is never
// edited nor committed (.gitignore); tests/ContractUnitTest.php refuses one that is missing or behind.

$root = dirname(__DIR__);
$source = dirname($root) . '/capture/delta-qa-capture.js';
$target = $root . '/src/delta-qa-capture.js';

if (!is_file($source)) {
    fwrite(STDERR, "$source is missing: the capture script lives in capture/ of this repository\n");
    exit(1);
}
$script = file_get_contents($source);
if (!str_contains($script, 'DeltaQaCapture')) {
    fwrite(STDERR, "$source is not the capture script: it declares no DeltaQaCapture\n");
    exit(1);
}
file_put_contents($target, $script);
