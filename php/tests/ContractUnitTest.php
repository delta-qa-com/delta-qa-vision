<?php

declare(strict_types=1);

namespace DeltaQa\Vision\Tests;

use DeltaQa\Vision\CdpSession;
use DeltaQa\Vision\DeltaQaApiException;
use DeltaQa\Vision\DeltaQaConfigurationException;
use DeltaQa\Vision\Relay;
use DeltaQa\Vision\ResourceTooLargeException;
use DeltaQa\Vision\SeleniumPageDriver;
use DeltaQa\Vision\Size;
use DeltaQa\Vision\Vision;
use DeltaQa\Vision\VisionGate;
use DeltaQa\Vision\VisionSettings;
use Facebook\WebDriver\Remote\DesiredCapabilities;
use Facebook\WebDriver\Remote\RemoteExecuteMethod;
use Facebook\WebDriver\Remote\RemoteTargetLocator;
use Facebook\WebDriver\Remote\RemoteWebDriver;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use Symfony\Component\Yaml\Yaml;

/**
 * What the PHP SDK shares with every SDK and with the server, read where it is written once: the shared SHA-256 vectors
 * of `contract/`, the contract `contract/openapi/v1.yaml`, the capture script of `capture/`. Then the unit rules of the
 * SDK: the page left as the test found it, a file read outside the page bounded in size.
 */
final class ContractUnitTest extends TestCase
{
    public const REPOSITORY = __DIR__ . '/../..';

    /** @return array<string, mixed> */
    private static function contract(): array
    {
        return Yaml::parseFile(self::REPOSITORY . '/contract/openapi/v1.yaml');
    }

    public function testTheSha256IsTheServers(): void
    {
        $vectors = json_decode((string) file_get_contents(self::REPOSITORY . '/contract/sha256-vectors.json'), true)['vectors'];
        self::assertNotEmpty($vectors);
        foreach ($vectors as $vector) {
            self::assertSame($vector['sha256'], Relay::sha256Hex(base64_decode($vector['base64'], true)), $vector['name']);
        }
    }

    /** @return list<array{string, string}> */
    public static function routes(): array
    {
        return [['post', '/checks'], ['post', '/resources/missing'], ['put', '/resources/{sha256}']];
    }

    #[DataProvider('routes')]
    public function testTheRoutesAreTheContracts(string $method, string $route): void
    {
        self::assertArrayHasKey($method, self::contract()['paths'][$route], "$method $route");
    }

    /** @return array<string, array{string, list<string>, list<string>}> The schema, the fields the SDK sends or reads, the optional fields it leaves out. */
    public static function schemas(): array
    {
        return [
            'SendCheckRequest' => ['SendCheckRequest', ['appName', 'testKey', 'testName', 'environment', 'commit', 'tag', 'branch', 'baseBranch', 'name', 'url',
                'title', 'html', 'engineStyles', 'resources', 'zones'], ['browser']],
            'Environment' => ['Environment', ['browser', 'width', 'height', 'language', 'timezone', 'colorScheme'], []],
            'SentCheck' => ['SentCheck', ['checkId', 'comparedTo', 'isNew', 'comparisonUrl'], []],
            'ComparedTo' => ['ComparedTo', ['from', 'branch'], []],
            'CitedResource' => ['CitedResource', ['url', 'method', 'requestBodyHash', 'status', 'contentType', 'sha256'], []],
            'DeclareResourcesRequest' => ['DeclareResourcesRequest', ['sha256'], []],
        ];
    }

    /** @param list<string> $sent @param list<string> $leftOut */
    #[DataProvider('schemas')]
    public function testTheFieldsAreTheSchemas(string $schema, array $sent, array $leftOut): void
    {
        $read = self::contract()['components']['schemas'][$schema];
        $properties = array_keys($read['properties']);
        $known = array_merge($sent, $leftOut);
        sort($properties);
        sort($known);
        self::assertSame($known, $properties);
        self::assertSame([], array_diff($read['required'] ?? [], $sent));
    }

    /** @return array<string, array{string|false|null, string}> */
    public static function branchesRefused(): array
    {
        return ['absent' => [null, 'got null'], 'an unset variable' => [false, 'got false'], 'empty' => ['', 'got an empty text']];
    }

    #[DataProvider('branchesRefused')]
    public function testATestWithoutABranchIsRefusedBeforeAnythingIsSent(string|false|null $branch, string $got): void
    {
        try {
            new VisionSettings(id: 'checkout', name: 'Checkout', commit: 'c0ffee', branch: $branch);
            self::fail('a test without a branch');
        } catch (\InvalidArgumentException $refused) {
            self::assertStringContainsString('The setting branch of a Vision test is required, a text that is not empty', $refused->getMessage());
            self::assertStringEndsWith($got, $refused->getMessage());
        }
        self::assertSame('main', (new VisionSettings(id: 'checkout', name: 'Checkout', commit: 'c0ffee', branch: 'main'))->branch);
    }

    public function testOpeningATestSendsNothingAndTouchesNoPage(): void
    {
        $page = new FakePage();
        // Nothing listens on port 9: a request would fail.
        $vision = Vision::open($page, new VisionSettings(id: 'checkout', name: 'Checkout', commit: 'c0ffee', branch: 'main'), self::unreachable());
        self::assertSame([], $page->scripts);
        try {
            $vision->check('');
            self::fail('a check without a name');
        } catch (\InvalidArgumentException $refused) {
            self::assertSame('A check of the Vision API needs its name, a text that is not empty', $refused->getMessage());
        }
        self::assertSame([], $page->scripts);
    }

    public function testSizesAreRefusedWhenTheTestOpens(): void
    {
        $this->expectException(\InvalidArgumentException::class);
        $this->expectExceptionMessage('The size 800x600 is declared twice: each size is one check');
        Vision::open(new FakePage(), new VisionSettings(id: 'checkout', name: 'Checkout', commit: 'c0ffee', branch: 'main',
            sizes: [new Size(800, 600), new Size(800, 600)]), self::unreachable());
    }

    public function testTheAnswerOfACheckIsRead(): void
    {
        $sent = Relay::sentCheck(new Size(800, 600), ['checkId' => 'k1', 'isNew' => false, 'comparedTo' => ['from' => 'BASE_BRANCH', 'branch' => 'main'],
            'comparisonUrl' => 'https://app.delta-qa.example/comparisons/k1'], [], []);
        self::assertSame(['k1', false, 'BASE_BRANCH', 'main', 'https://app.delta-qa.example/comparisons/k1'],
            [$sent->checkId, $sent->isNew, $sent->comparedTo?->from, $sent->comparedTo?->branch, $sent->comparisonUrl]);
        self::assertNull(Relay::sentCheck(new Size(800, 600), ['checkId' => 'k2', 'isNew' => true, 'comparisonUrl' => 'https://x.example/comparisons/k2'], [], [])->comparedTo);
        $this->expectException(DeltaQaApiException::class);
        Relay::sentCheck(new Size(800, 600), ['isNew' => true, 'comparisonUrl' => 'https://x.example/comparisons/k3'], [], []);
    }

    /** @return array<string, string> */
    private static function unreachable(): array
    {
        return ['DELTAQA_API_KEY' => 'dqa_secret', 'DELTAQA_SERVER_URL' => 'http://127.0.0.1:9'];
    }

    public function testThePackageCarriesTheCaptureScript(): void
    {
        $capture = self::REPOSITORY . '/capture/delta-qa-capture.js';
        self::assertFileExists($capture, 'the capture script of the repository');
        self::assertSame(file_get_contents($capture), Relay::captureScript(), 'run scripts/copy_capture.php');
    }

    public function testTheRefererIsTheBrowsersDefaultPolicy(): void
    {
        self::assertSame('https://shop.example/cart?id=1', Relay::refererOf('https://shop.example/cart?id=1#top', 'https://shop.example/a.png'));
        self::assertSame('https://shop.example/', Relay::refererOf('https://shop.example/cart', 'https://cdn.example/a.png'));
        self::assertNull(Relay::refererOf('https://shop.example/cart', 'http://cdn.example/a.png'));
        self::assertNull(Relay::refererOf('about:blank', 'https://cdn.example/a.png'));
    }

    public function testTheCookiesAreSentTheLongestPathFirstThenByName(): void
    {
        $session = new class implements CdpSession {
            public function send(string $method, array $params): array
            {
                TestCase::assertSame(['Network.getCookies', ['urls' => ['https://shop.example/a/b.png']]], [$method, $params]);
                return ['cookies' => [['name' => 'z', 'value' => '1', 'path' => '/'], ['name' => 'b', 'value' => '2', 'path' => '/a'],
                    ['name' => 'a', 'value' => '3', 'path' => '/'], ['name' => '', 'value' => 'bare', 'path' => '/']]];
            }
        };
        self::assertSame('b=2; bare; a=3; z=1', Relay::cookieHeader($session, 'https://shop.example/a/b.png'));
    }

    public function testTheGateNamesAMissingKeyAndNeverShowsOne(): void
    {
        try {
            VisionGate::fromEnvironment([]);
            self::fail('a gate without a key');
        } catch (DeltaQaConfigurationException $missing) {
            self::assertStringContainsString('DELTAQA_API_KEY', $missing->getMessage());
        }
        $gate = VisionGate::fromEnvironment(['DELTAQA_API_KEY' => 'dqa_secret', 'DELTAQA_SERVER_URL' => 'http://127.0.0.1:9']);
        self::assertStringNotContainsString('dqa_secret', (string) $gate);
        ob_start();
        var_dump($gate);
        self::assertStringNotContainsString('dqa_secret', (string) ob_get_clean());
        $refusal = $gate->refusal('POST', '/api/vision/v1/checks', 401, '{"code":"UNAUTHORIZED","message":"bad key dqa_secret"}', null);
        self::assertSame('UNAUTHORIZED', $refusal->errorCode);
        self::assertStringNotContainsString('dqa_secret', $refusal->getMessage());
        self::assertStringContainsString('[API key]', $refusal->getMessage());
    }

    // --- The page is left as the test found it -------------------------------------------------------------------

    public function testTheNotesAreErasedWhenAFrameRefusesThem(): void
    {
        $page = new FakePage();
        try {
            Relay::takeSnapshot(new SeleniumPageDriver($page));
            self::fail('a frame that refuses the notes');
        } catch (\RuntimeException $refused) {
            self::assertSame('the frame refused note', $refused->getMessage());
        }
        self::assertContains(['top', 'eraseNotes'], $page->called);
        self::assertContains(['frame', 'eraseNotes'], $page->called);
    }

    public function testAFailedEraseLeavesTheFirstFailureThrown(): void
    {
        $page = new FakePage(eraseFails: true);
        $log = (string) tempnam(sys_get_temp_dir(), 'delta-qa-log');
        $before = ini_set('error_log', $log);
        try {
            Relay::takeSnapshot(new SeleniumPageDriver($page));
            self::fail('a frame that refuses the notes');
        } catch (\RuntimeException $refused) {
            self::assertSame('the frame refused note', $refused->getMessage());
        } finally {
            ini_set('error_log', (string) $before);
        }
        self::assertContains(['top', 'eraseNotes'], $page->called);
        self::assertStringContainsString('the frame refused eraseNotes', (string) file_get_contents($log));
    }

    public function testAResizeThatNeverAppliesIsNamedAndItsListenerRemoved(): void
    {
        $page = new FakePage(resizes: false);
        try {
            (new SeleniumPageDriver($page))->resize(new Size(400, 300));
            self::fail('a resize that never applies');
        } catch (\RuntimeException $never) {
            self::assertSame('The page never applied the size 400x300: no resize event came within 10000 ms', $never->getMessage());
        }
        self::assertSame(10_000, SeleniumPageDriver::RESIZE_TIMEOUT_MS);
        $waits = array_values(array_filter($page->scripts, static fn (string $script): bool => str_contains($script, 'Promise.race')));
        self::assertStringContainsString('setTimeout(() => resolve(false), 10000)', $waits[0]);
        self::assertStringContainsString("removeEventListener('resize', window.__deltaQaOnResize)", $page->scripts[count($page->scripts) - 1]);
        // The timeout's timer is named, then cleared: the page keeps none.
        self::assertStringContainsString('window.__deltaQaResizeTimer = setTimeout(', $waits[0]);
        self::assertStringContainsString('clearTimeout(window.__deltaQaResizeTimer)', $page->scripts[count($page->scripts) - 1]);
    }

    // --- A file read outside the page ----------------------------------------------------------------------------

    public function testAFileReadOutsideThePageIsReadWhole(): void
    {
        $answer = self::readOutside('whole');
        self::assertSame([200, 'image/png', 'PNG'], [$answer->status, $answer->contentTypeHeader, $answer->data]);
    }

    public function testAFileTooLargeIsCutWhileItIsRead(): void
    {
        $this->expectException(ResourceTooLargeException::class);
        $this->expectExceptionMessage('more than the 31457280 bytes');
        self::readOutside('endless');
    }

    public function testAFileDeclaredTooLargeIsNotRead(): void
    {
        $this->expectException(ResourceTooLargeException::class);
        $this->expectExceptionMessage('weighs 40000000 bytes');
        self::readOutside('declared');
    }

    /** Reads a file of a local server answering as $answer says (tests/server/raw.php). */
    private static function readOutside(string $answer): mixed
    {
        $socket = stream_socket_server('tcp://127.0.0.1:0');
        $name = (string) stream_socket_get_name($socket, false);
        $port = (int) substr($name, strrpos($name, ':') + 1);
        fclose($socket);
        $server = proc_open([PHP_BINARY, __DIR__ . '/server/raw.php', (string) $port, $answer], [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']], $pipes);
        try {
            for ($tries = 0; $tries < 100 && @fsockopen('127.0.0.1', $port) === false; $tries++) {
                usleep(50_000);
            }
            $noCookies = new class implements CdpSession {
                public function send(string $method, array $params): array
                {
                    return ['cookies' => []];
                }
            };
            return (new \ReflectionMethod(Relay::class, 'readOutside'))->invoke(null, $noCookies, 'ua', "http://127.0.0.1:$port/a.png", 'http://127.0.0.1/');
        } finally {
            proc_terminate($server);
            proc_close($server);
        }
    }
}

/**
 * A Chrome page seen by php-webdriver, without a browser: a top document and one frame. The frame refuses the notes,
 * then (on demand) their erase; the page gets (on demand) no resize event.
 */
final class FakePage extends RemoteWebDriver
{
    private const ELEMENT_KEY = 'element-6066-11e4-a52e-4f735466cecf';
    /** @var list<array{string, string}> */
    public array $called = [];
    /** @var list<string> */
    public array $scripts = [];
    public bool $inFrame = false;

    public function __construct(private readonly bool $eraseFails = false, private readonly bool $resizes = true)
    {
        $this->capabilities = DesiredCapabilities::chrome();
    }

    public function getCapabilities()
    {
        return $this->capabilities;
    }

    public function executeCustomCommand($endpointUrl, $method = 'GET', $params = [])
    {
        return ['result' => ['value' => false]];
    }

    public function switchTo()
    {
        return new class(new RemoteExecuteMethod($this), $this) extends RemoteTargetLocator {
            public function __construct(RemoteExecuteMethod $executor, private readonly FakePage $page)
            {
                parent::__construct($executor, $page, true);
            }

            public function defaultContent()
            {
                $this->page->inFrame = false;
                return $this->page;
            }

            public function frame($frame)
            {
                $this->page->inFrame = true;
                return $this->page;
            }
        };
    }

    public function executeScript($script, array $arguments = [])
    {
        $this->scripts[] = $script;
        $where = $this->inFrame ? 'frame' : 'top';
        if (preg_match('/DeltaQaCapture\.(\w+)\.apply/', $script, $named) === 1) {
            $this->called[] = [$where, $named[1]];
            if ($where === 'frame' && ($named[1] === 'note' || ($named[1] === 'eraseNotes' && $this->eraseFails))) {
                throw new \RuntimeException("the frame refused {$named[1]}");
            }
            return [];
        }
        return match (true) {
            $script === 'return window === window.top' => !$this->inFrame,
            $script === 'return document.URL' => $this->inFrame ? 'https://ads.example/' : 'https://shop.example/',
            $script === 'return [window.innerWidth, window.innerHeight]' => [800, 600],
            str_contains($script, 'Promise.race') => $this->resizes,
            str_ends_with($script, 'return tags;') => $this->inFrame ? [] : [[self::ELEMENT_KEY => 'frame-1']],
            default => null,
        };
    }
}
