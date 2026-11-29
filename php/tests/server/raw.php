<?php

declare(strict_types=1);

// A local server for the unit tests of a file read outside the page: it answers every request the way its argument
// names — a whole small file, a body that never ends, or a size declared beyond the limit — until it is stopped.

[, $port, $answer] = $argv;
$server = stream_socket_server("tcp://127.0.0.1:$port");
while ($client = @stream_socket_accept($server, -1)) {
    fread($client, 65_536);
    @fwrite($client, match ($answer) {
        'whole' => "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: 3\r\nConnection: close\r\n\r\nPNG",
        'endless' => "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nConnection: close\r\n\r\n",
        'declared' => "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: 40000000\r\nConnection: close\r\n\r\n",
    });
    if ($answer === 'endless') {
        $chunk = str_repeat("\0", 1_048_576);
        for ($sent = 0; $sent < 64 && @fwrite($client, $chunk) !== false; $sent++) {
        }
    }
    fclose($client);
}
