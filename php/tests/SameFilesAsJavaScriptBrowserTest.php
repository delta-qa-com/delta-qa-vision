<?php

declare(strict_types=1);

namespace DeltaQa\Vision\Tests;

use DeltaQa\Vision\CheckSettings;
use DeltaQa\Vision\Vision;
use DeltaQa\Vision\VisionSettings;
use Facebook\WebDriver\Chrome\ChromeDriver;
use Facebook\WebDriver\Chrome\ChromeOptions;
use Facebook\WebDriver\Remote\DesiredCapabilities;
use PHPUnit\Framework\TestCase;

/**
 * The same page, in the same Google Chrome, taken by the PHP SDK on php-webdriver and by the JavaScript SDK on Playwright:
 * the same HTML, the same resources with the same SHA-256, the same zone — the proof, across languages, that every SDK
 * sends the same files. The JavaScript side is played by test/conformance/take-with-playwright.mjs of the JavaScript SDK,
 * on its build (dist/). It opens Chrome by the ChromeDriver WEBDRIVER_CHROME_DRIVER names: it plays only where they are.
 */
final class SameFilesAsJavaScriptBrowserTest extends TestCase
{
    private const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    private const JS_SDK = ContractUnitTest::REPOSITORY . '/js';

    /** @var list<resource> */
    private static array $servers = [];
    private static ?ChromeDriver $driver = null;
    private static string $shop = '';
    private static string $gate = '';
    private static string $log = '';

    public static function setUpBeforeClass(): void
    {
        if (!self::plays()) {
            return;
        }
        $cdnPort = self::freePort();
        $cdn = "http://127.0.0.1:$cdnPort";
        self::serve($cdnPort, [
            '/theme.css' => ['text/css', '@import "more.css"; .t { background: url(t.png) }'],
            '/more.css' => ['text/css', '.m { color: red }'],
            '/t.png' => ['image/png', self::png('t')],
            '/w.png' => ['image/png', self::png('w')],
            '/widget' => ['text/html', '<!doctype html><html><body><img src="/w.png"><b>widget</b></body></html>'],
        ]);
        $shopPort = self::freePort();
        self::serve($shopPort, [
            '/shop' => ['text/html', '<!doctype html><html><head><title>Shop</title><link rel="stylesheet" href="/main.css"><link rel="stylesheet" href="'
                . "$cdn/theme.css\"></head>\n      <body><img id=\"logo\" src=\"/logo.png\"><input id=\"name\" value=\"\"><p id=\"price\">42 €</p>"
                . "<time id=\"now\">12:00</time>\n      <iframe src=\"$cdn/widget\" width=\"100\" height=\"40\"></iframe></body></html>"],
            '/main.css' => ['text/css', '.a { background: url(/bg.png) }'],
            '/logo.png' => ['image/png', self::png('logo')],
            '/bg.png' => ['image/png', self::png('bg')],
        ]);
        self::$shop = "http://127.0.0.1:$shopPort/shop";
        $gatePort = self::freePort();
        self::$log = (string) tempnam(sys_get_temp_dir(), 'delta-qa-gate');
        self::$servers[] = self::start($gatePort, ['DELTAQA_TEST_LOG' => self::$log]);
        self::$gate = "http://127.0.0.1:$gatePort";
        $options = (new ChromeOptions())->addArguments(['--headless=new', '--window-size=1280,720', '--force-device-scale-factor=1']);
        $capabilities = DesiredCapabilities::chrome();
        $capabilities->setCapability(ChromeOptions::CAPABILITY, $options);
        self::$driver = ChromeDriver::start($capabilities);
    }

    public static function tearDownAfterClass(): void
    {
        self::$driver?->quit();
        foreach (self::$servers as $server) {
            proc_terminate($server);
        }
    }

    protected function setUp(): void
    {
        if (!self::plays()) {
            self::markTestSkipped('needs Google Chrome, the build of the JavaScript SDK (npm run build) and WEBDRIVER_CHROME_DRIVER naming a ChromeDriver');
        }
        file_put_contents(self::$log, '');
    }

    public function testACheckOnPhpWebdriverSendsWhatTheJavaScriptSdkSendsOnPlaywright(): void
    {
        self::$driver->get(self::$shop);
        self::$driver->executeScript("document.getElementById('name').value = 'Ada'");

        $vision = Vision::open(self::$driver, new VisionSettings(id: 'shop', name: 'Shop', commit: 'c0ffee', branch: 'main'), self::env());
        $sent = $vision->check('Shop', new CheckSettings(ignore: ['#now']))->sizes;

        self::assertSame([['k1', true]], array_map(static fn ($size) => [$size->checkId, $size->isNew], $sent));
        $check = self::only('POST', '/api/vision/v1/checks');
        self::assertSame(['shop', 'Shop', 'c0ffee', 'main', 'Shop'], [$check['testKey'], $check['testName'], $check['commit'], $check['branch'], $check['name']]);
        $reference = self::takenByJavaScript($check['environment']['width'], $check['environment']['height']);
        self::assertSame($reference['html'], $check['html']);
        self::assertSame(self::identified($reference['resources']), self::identified($check['resources']));
        self::assertEquals($reference['zones'], $check['zones']);
        self::assertStringContainsString('Ada', $check['html']);
        self::assertStringContainsString('widget', $check['html']);
        self::assertStringNotContainsString('cd_frame_id_', $check['html']);
        self::assertCount(7, $check['resources']);
    }

    public function testANameSentAgainInTheTestIsSentASecondTimeWithoutAnError(): void
    {
        self::$driver->get(self::$shop);
        $vision = Vision::open(self::$driver, new VisionSettings(id: 'shop', name: 'Shop', commit: 'c0ffee', branch: 'main'), self::env());

        $vision->check('Shop');
        $again = $vision->check('Shop');

        self::assertSame('Shop', $again->name);
        self::assertSame(['Shop', 'Shop'], array_map(static fn (array $check): string => $check['name'], self::all('POST', '/api/vision/v1/checks')));
    }

    public function testACheckFromAFrameIsRefusedNamingHowToComeBack(): void
    {
        self::$driver->get(self::$shop);
        $vision = Vision::open(self::$driver, new VisionSettings(id: 'frame', name: 'Frame', commit: 'c0ffee', branch: 'main'), self::env());
        self::$driver->switchTo()->frame(0);
        try {
            $vision->check('Frame');
            self::fail('a check from a frame');
        } catch (\LogicException $refused) {
            self::assertStringContainsString('check from the top document', $refused->getMessage());
        } finally {
            self::$driver->switchTo()->defaultContent();
        }
    }

    /** The build as a whole, never one of its files: a file renamed by the JavaScript SDK fails the script loudly, it never skips the test. */
    private static function plays(): bool
    {
        return is_dir('/Applications/Google Chrome.app') && is_dir(self::JS_SDK . '/dist/esm') && is_file((string) getenv('WEBDRIVER_CHROME_DRIVER'));
    }

    /** @return array<string, string> */
    private static function env(): array
    {
        return ['DELTAQA_API_KEY' => 'dqa_test', 'DELTAQA_SERVER_URL' => self::$gate];
    }

    private static function png(string $name): string
    {
        return base64_decode(self::PNG, true) . $name;
    }

    private static function freePort(): int
    {
        $socket = stream_socket_server('tcp://127.0.0.1:0');
        $port = (int) substr((string) stream_socket_get_name($socket, false), strrpos((string) stream_socket_get_name($socket, false), ':') + 1);
        fclose($socket);
        return $port;
    }

    /** @param array<string, array{string, string}> $files */
    private static function serve(int $port, array $files): void
    {
        $routes = (string) tempnam(sys_get_temp_dir(), 'delta-qa-site');
        file_put_contents($routes, json_encode(array_map(static fn (array $file): array => [$file[0], base64_encode($file[1])], $files)));
        self::$servers[] = self::start($port, ['DELTAQA_TEST_ROUTES' => $routes]);
    }

    /** @param array<string, string> $env @return resource */
    private static function start(int $port, array $env)
    {
        $server = proc_open([PHP_BINARY, '-S', "127.0.0.1:$port", __DIR__ . '/server/router.php'], [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']],
            $pipes, null, $env);
        for ($tries = 0; $tries < 100 && @fsockopen('127.0.0.1', $port) === false; $tries++) {
            usleep(50_000);
        }
        return $server;
    }

    /** @return array<string, mixed> What the JavaScript SDK sends of the page, at this size. */
    private static function takenByJavaScript(int $width, int $height): array
    {
        $command = array_merge(['node', self::JS_SDK . '/test/conformance/take-with-playwright.mjs', self::$shop, (string) $width, (string) $height, 'Ada', '#now']);
        $node = proc_open($command, [1 => ['pipe', 'w']], $pipes);
        $out = stream_get_contents($pipes[1]);
        fclose($pipes[1]);
        self::assertSame(0, proc_close($node), 'the JavaScript SDK took the page');
        return json_decode((string) $out, true, 512, JSON_THROW_ON_ERROR);
    }

    /** @param list<array<string, mixed>> $resources @return list<string> Each resource by what identifies the file sent. */
    private static function identified(array $resources): array
    {
        $identified = array_map(static fn (array $r): string => "{$r['url']} {$r['status']} " . ($r['contentType'] ?? '') . " {$r['sha256']}", $resources);
        sort($identified);
        return $identified;
    }

    /** @return array<string, mixed> */
    private static function only(string $method, string $path): array
    {
        $matching = self::all($method, $path);
        self::assertCount(1, $matching, "$method $path");
        return $matching[0];
    }

    /** @return list<array<string, mixed>> The bodies of the requests the gate received on this route, in their order. */
    private static function all(string $method, string $path): array
    {
        $lines = array_filter(explode("\n", (string) file_get_contents(self::$log)));
        $matching = array_values(array_filter(array_map(static fn (string $line): array => json_decode($line, true), $lines),
            static fn (array $received): bool => $received[0] === $method && $received[1] === $path));
        return array_map(static fn (array $received): array => json_decode(base64_decode($received[2], true), true), $matching);
    }
}
