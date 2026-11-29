/**
 * Delta-QA — what the capture script and a Vision SDK pass each other: the values its functions take
 * and give, as JSON. Types only, without any import: the build emits their declarations
 * (`delta-qa-capture-protocol.d.ts`), which each SDK copies beside the script, so that the two never
 * describe the same value twice.
 */
/** A frame the SDK read: the mark set on its live tag, its HTML, its address. */
export interface ReadFrame {
    readonly mark: string;
    readonly html: string;
    readonly url: string;
}
/** What the document of a frame cites, the addresses its style texts cite included, and the origin it reads from. */
export interface Cited {
    /** The origin of the document (`self.origin`): `"null"` for an opaque one. */
    readonly origin: string;
    /** The address of the document, the `Referer` of an address read outside the page. */
    readonly url: string;
    /**
     * Each address cited, absolute, without its fragment, `http:` or `https:` only, once: those of the
     * DOM, then those of its style texts, in their order.
     */
    readonly urls: string[];
}
/** A sheet read outside the page: its bytes, the `Content-Type` it came with, the address it came from after its redirections. */
export interface ReadSheet {
    readonly base64: string;
    readonly contentType: string;
    readonly url: string;
}
/** What the page's `fetch` gave for an address: the response, a redirection it cannot follow, a refusal, or a failure. */
export type InPage = {
    readonly url: string;
    readonly status: number;
    readonly contentType: string;
    readonly base64: string;
} | {
    readonly url: string;
    readonly redirected: true;
} | {
    readonly url: string;
    readonly refused: string;
} | {
    readonly url: string;
    readonly failure: string;
};
/** The environment the page is laid out in: its size, its language, its time zone, its theme, its density, its user agent. */
export interface PageEnvironment {
    readonly width: number;
    readonly height: number;
    readonly language: string;
    readonly timezone: string;
    readonly dark: boolean;
    readonly devicePixelRatio: number;
    readonly userAgent: string;
}
